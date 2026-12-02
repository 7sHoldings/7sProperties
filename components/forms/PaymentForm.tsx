"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { format } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { paymentSchema, type PaymentInput, type PaymentValues } from "@/lib/schemas";
import { Input, Select, Textarea } from "@/components/ui/FormField";
import Button from "@/components/ui/Button";
import PendingFilesInput from "@/components/PendingFilesInput";
import { uploadPendingFiles } from "@/lib/uploadPending";
import {
  PAYMENT_TYPE_LABELS,
  PAYMENT_TYPE_MIGRATION,
  PRORATED_MIGRATION,
  computeProration,
  daysInMonthOf,
  isMissingColumn,
  writePaymentRow,
} from "@/lib/payments";

const TYPES = [
  { value: "rent", label: "Rent" },
  { value: "prorated", label: "Prorated rent" },
  { value: "deposit", label: "Security deposit" },
];

const METHODS = [
  { value: "bank_transfer", label: "Bank transfer" },
  { value: "check", label: "Check" },
  { value: "cash", label: "Cash" },
  { value: "venmo", label: "Venmo" },
  { value: "zelle", label: "Zelle" },
  { value: "paypal", label: "PayPal" },
  { value: "other", label: "Other" },
];

type Props = {
  mode: "create" | "edit";
  paymentId?: string;
  initial?: Partial<PaymentValues>;
};

export default function PaymentForm({ mode, paymentId, initial }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const supabase = createClient();
  const [leases, setLeases] = useState<any[]>([]);
  const [leasesLoaded, setLeasesLoaded] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const today = format(new Date(), "yyyy-MM-dd");
  const thisMonth = format(new Date(), "yyyy-MM");

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting },
  } = useForm<PaymentValues, any, PaymentInput>({
    resolver: zodResolver(paymentSchema),
    defaultValues: {
      lease_id: initial?.lease_id ?? params?.get("lease_id") ?? "",
      payment_type: initial?.payment_type ?? (params?.get("type") === "deposit" ? "deposit" : "rent"),
      payment_date: initial?.payment_date ?? today,
      for_month: initial?.for_month ? String(initial.for_month).slice(0, 7) : thisMonth,
      amount: initial?.amount,
      payment_method: initial?.payment_method ?? "bank_transfer",
      reference_number: initial?.reference_number ?? "",
      notes: initial?.notes ?? "",
      period_start: initial?.period_start ?? "",
      period_end: initial?.period_end ?? "",
    },
  });

  useEffect(() => {
    supabase
      .from("leases")
      .select(
        "id, monthly_rent, security_deposit, start_date, end_date, status, tenants(full_name), units(unit_label, properties(name))"
      )
      .order("status", { ascending: true })
      .then(({ data }) => {
        setLeases(data || []);
        setLeasesLoaded(true);
      });
  }, []);

  const paymentType = watch("payment_type");
  const selectedLeaseId = watch("lease_id");
  const forMonth = watch("for_month");
  const isDeposit = paymentType === "deposit";
  const isProrated = paymentType === "prorated";
  const selectedLease = leases.find((l: any) => l.id === selectedLeaseId);
  const leaseDeposit = Number(selectedLease?.security_deposit) || 0;
  const leaseRent = Number(selectedLease?.monthly_rent) || 0;

  const monthKey = /^\d{4}-\d{2}$/.test(String(forMonth || "")) ? String(forMonth) : "";
  const [monthYear, monthNum] = monthKey ? monthKey.split("-").map(Number) : [0, 0];
  const daysInSelectedMonth = monthKey ? daysInMonthOf(monthYear, monthNum) : 0;
  const dailyRate =
    leaseRent > 0 && daysInSelectedMonth > 0 ? leaseRent / daysInSelectedMonth : 0;

  const periodStart = watch("period_start");
  const periodEnd = watch("period_end");

  // Default the period to the part of the month the lease actually covers: a
  // move-in runs from the start date to month end, a move-out from month start
  // to the end date.
  const suggestedPeriod = (() => {
    if (!monthKey || !selectedLease) return null;
    const firstOfMonth = `${monthKey}-01`;
    const lastOfMonth = `${monthKey}-${String(daysInSelectedMonth).padStart(2, "0")}`;
    const leaseStart = String(selectedLease.start_date || "").slice(0, 10);
    const leaseEnd = String(selectedLease.end_date || "").slice(0, 10);
    const startsThisMonth = leaseStart.startsWith(monthKey);
    const endsThisMonth = leaseEnd.startsWith(monthKey);
    return {
      start: startsThisMonth ? leaseStart : firstOfMonth,
      end: endsThisMonth ? leaseEnd : lastOfMonth,
    };
  })();

  // Fill the dates once the month and lease are known, without overwriting
  // dates the user has already set.
  const appliedSuggestion = useRef<string>("");
  useEffect(() => {
    if (!isProrated || !suggestedPeriod) return;
    const key = `${selectedLeaseId}|${monthKey}`;
    if (appliedSuggestion.current === key) return;
    appliedSuggestion.current = key;
    setValue("period_start", suggestedPeriod.start);
    setValue("period_end", suggestedPeriod.end);
  }, [isProrated, selectedLeaseId, monthKey, suggestedPeriod?.start, suggestedPeriod?.end]);

  const proration = isProrated
    ? computeProration(leaseRent, String(periodStart || ""), String(periodEnd || ""))
    : null;

  // Keep Amount in step with the calculation, but never clobber a figure the
  // user typed themselves: only overwrite what this effect last wrote.
  const lastAutoAmount = useRef<number | null>(null);
  useEffect(() => {
    if (!isProrated || !proration) return;
    const current = watch("amount");
    const currentNum = Number(current);
    const untouched =
      current === "" ||
      current === undefined ||
      current === null ||
      (lastAutoAmount.current !== null && currentNum === lastAutoAmount.current);
    if (!untouched) return;
    lastAutoAmount.current = proration.amount;
    setValue("amount", proration.amount, { shouldValidate: true });
  }, [isProrated, proration?.amount]);

  async function onSubmit(values: PaymentInput) {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      toast.error("Not authenticated");
      return;
    }

    const payload = {
      lease_id: values.lease_id,
      payment_date: values.payment_date,
      for_month: `${values.for_month}-01`,
      amount: values.amount,
      payment_method: values.payment_method || null,
      reference_number: values.reference_number || null,
      notes: values.notes || null,
    };
    // payment_type only goes on the row when the column exists. A rent payment
    // falls back to the pre-v13 shape; a deposit or prorated payment is never
    // silently saved as rent, since that would overstate rent collected.
    // Proration detail is only meaningful on a prorated row; anything else
    // explicitly clears it, so changing a payment's type doesn't leave stale
    // period data behind.
    const prorationFields =
      values.payment_type === "prorated" && proration
        ? {
            period_start: values.period_start || null,
            period_end: values.period_end || null,
            prorated_rent: proration.amount,
          }
        : { period_start: null, period_end: null, prorated_rent: null };

    const withTypeField = (withType: boolean, withProration = true) => {
      const base = withType ? { ...payload, payment_type: values.payment_type } : payload;
      return withProration ? { ...base, ...prorationFields } : base;
    };
    const PRORATION_COLUMNS = ["period_start", "period_end", "prorated_rent"];
    /**
     * Run a write, dropping the proration columns if the database doesn't have
     * them yet. The payment is still saved with the right type and amount —
     * only the stored period detail is lost, never a wrong value.
     */
    const withProrationFallback =
      (run: (fields: Record<string, any>) => PromiseLike<{ data: any; error: any }>) =>
      async (withType: boolean) => {
        const res = await run(withTypeField(withType));
        if (res.error && isMissingColumn(res.error, PRORATION_COLUMNS)) {
          return run(withTypeField(withType, false));
        }
        return res;
      };

    const typeLabel = PAYMENT_TYPE_LABELS[values.payment_type].toLowerCase();
    const describeFailure = (missingColumn: boolean, typeNotAllowed: boolean) => {
      if (typeNotAllowed) {
        return `Saving a ${typeLabel} payment needs the ${PRORATED_MIGRATION} migration. It applies automatically when the latest deploy lands — try again in a minute.`;
      }
      if (missingColumn) {
        return `Saving a ${typeLabel} payment needs the ${PAYMENT_TYPE_MIGRATION} migration to be applied first.`;
      }
      return null;
    };

    if (mode === "create") {
      const {
        data: created,
        error,
        missingColumn,
        typeNotAllowed,
      } = await writePaymentRow(
        withProrationFallback((fields) =>
          supabase
            .from("payments")
            .insert({ owner_id: user.id, ...fields })
            .select()
            .single()
        ),
        values.payment_type
      );
      if (error) {
        toast.error(describeFailure(missingColumn, typeNotAllowed) || error.message);
        return;
      }

      if (pendingFiles.length > 0) {
        await uploadPendingFiles(supabase, user.id, created.id, "payment", pendingFiles);
      }

      const noun =
        values.payment_type === "deposit"
          ? "Deposit"
          : values.payment_type === "prorated"
            ? "Prorated rent"
            : "Payment";
      toast.success(
        pendingFiles.length > 0
          ? `${noun} recorded with ${pendingFiles.length} file${pendingFiles.length === 1 ? "" : "s"}`
          : `${noun} recorded`
      );
      router.push("/payments");
      router.refresh();
      return;
    }

    const { error, missingColumn, typeNotAllowed } = await writePaymentRow(
      withProrationFallback((fields) =>
        supabase.from("payments").update(fields).eq("id", paymentId!).select().single()
      ),
      values.payment_type
    );
    if (error) {
      toast.error(describeFailure(missingColumn, typeNotAllowed) || error.message);
      return;
    }
    toast.success("Payment updated");
    router.push("/payments");
    router.refresh();
  }

  if (mode === "create" && leasesLoaded && leases.length === 0) {
    return (
      <div className="bg-white border border-stone-200 rounded-xl p-6 text-center">
        <h2 className="text-lg font-medium mb-2">No active leases yet</h2>
        <p className="text-sm text-stone-600 mb-4">
          You need a lease (a tenant connected to a unit) before you can record a rent payment.
          Tenants and properties on their own aren&apos;t enough.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Link
            href="/leases/new"
            className="px-4 py-2 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800"
          >
            + Create a lease
          </Link>
          <Link
            href="/tenants"
            className="px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
          >
            Go to tenants
          </Link>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="bg-white border border-stone-200 rounded-xl p-5 sm:p-6 space-y-4"
      noValidate
    >
      <Select
        label="Payment type"
        required
        options={TYPES}
        hint={
          isDeposit
            ? "Security deposits are held for the tenant — they are tracked separately from rent and left out of income totals."
            : isProrated
              ? "Part of a month, e.g. a mid-month move-in or move-out. Counts as rent income, but the month won't be flagged as underpaid."
              : "Regular monthly rent. Counts toward rent collection and income."
        }
        error={errors.payment_type?.message}
        {...register("payment_type")}
      />

      <Select label="Lease" required error={errors.lease_id?.message} {...register("lease_id")}>
        <option value="">Select tenant/property</option>
        {leases.map((l: any) => (
          <option key={l.id} value={l.id}>
            {l.tenants?.full_name} — {l.units?.properties?.name}
            {l.status !== "active" ? ` (${l.status})` : ""} ($
            {Number(l.monthly_rent).toLocaleString()}/mo)
          </option>
        ))}
      </Select>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input
          label="Payment date"
          type="date"
          required
          error={errors.payment_date?.message}
          {...register("payment_date")}
        />
        <Input
          label="For month"
          type="month"
          required
          hint={
            isDeposit
              ? "Which month to file this deposit under"
              : "Which rent month this payment covers"
          }
          error={errors.for_month?.message}
          {...register("for_month")}
        />
      </div>

      {isProrated && (
        <div className="rounded-md border border-sky-200 bg-sky-50/60 p-3 space-y-3">
          <div className="text-sm font-medium text-sky-900">Days covered</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="From"
              type="date"
              min={monthKey ? `${monthKey}-01` : undefined}
              max={
                monthKey
                  ? `${monthKey}-${String(daysInSelectedMonth).padStart(2, "0")}`
                  : undefined
              }
              error={errors.period_start?.message}
              {...register("period_start")}
            />
            <Input
              label="To"
              type="date"
              min={monthKey ? `${monthKey}-01` : undefined}
              max={
                monthKey
                  ? `${monthKey}-${String(daysInSelectedMonth).padStart(2, "0")}`
                  : undefined
              }
              error={errors.period_end?.message}
              {...register("period_end")}
            />
          </div>
          {proration ? (
            <p className="text-sm text-sky-900">
              <strong>{proration.days}</strong> of {proration.daysInMonth} days × $
              {proration.dailyRate.toFixed(2)}/day ={" "}
              <strong>${proration.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}</strong>
              <span className="block text-xs text-sky-900/70 mt-0.5">
                Rent owed for this month becomes ${proration.amount.toLocaleString()} instead of $
                {leaseRent.toLocaleString()}. The amount below is filled in for you — change it if
                they paid something different.
              </span>
            </p>
          ) : (
            <p className="text-xs text-sky-900/70">
              {leaseRent > 0
                ? "Pick the first and last day this payment covers."
                : "Choose a lease to work out the daily rate."}
            </p>
          )}
        </div>
      )}

      <Input
        label="Amount"
        type="number"
        step="0.01"
        inputMode="decimal"
        required
        hint={
          isDeposit
            ? leaseDeposit > 0
              ? `Deposit on this lease: $${leaseDeposit.toLocaleString()}`
              : undefined
            : isProrated
              ? undefined
              : selectedLease
                ? `Monthly rent: $${leaseRent.toLocaleString()}`
                : undefined
        }
        error={errors.amount?.message}
        {...register("amount")}
      />

      <Select label="Method" options={METHODS} {...register("payment_method")} />

      <Input
        label="Reference / check #"
        error={errors.reference_number?.message}
        {...register("reference_number")}
      />
      <Textarea label="Notes" rows={2} error={errors.notes?.message} {...register("notes")} />

      {mode === "create" && (
        <PendingFilesInput
          files={pendingFiles}
          onChange={setPendingFiles}
          label={isDeposit ? "Deposit proof / check images" : "Payment proof / check images"}
          hint="Attach screenshots, check photos, or ACH confirmations. Max 10 MB each."
        />
      )}

      <div className="flex flex-col-reverse sm:flex-row gap-2 pt-2">
        <Link
          href="/payments"
          className="inline-flex items-center justify-center px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
        >
          Cancel
        </Link>
        <Button type="submit" loading={isSubmitting} size="lg">
          {mode === "create"
            ? isDeposit
              ? "Save deposit"
              : isProrated
                ? "Save prorated rent"
                : "Save payment"
            : "Save changes"}
        </Button>
      </div>
    </form>
  );
}
