"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { format, addYears } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import { leaseSchema, type LeaseInput, type LeaseValues } from "@/lib/schemas";
import { Input, Select, Textarea } from "@/components/ui/FormField";
import Button from "@/components/ui/Button";
import PendingFilesInput from "@/components/PendingFilesInput";
import { uploadPendingFiles } from "@/lib/uploadPending";

type Props = {
  mode?: "create" | "edit";
  leaseId?: string;
  initial?: Partial<LeaseValues>;
  /** Shown instead of the tenant/unit pickers when editing. */
  context?: { tenantName?: string; unitLabel?: string; propertyName?: string };
};

export default function LeaseForm({ mode = "create", leaseId, initial, context }: Props) {
  const router = useRouter();
  const params = useSearchParams();
  const supabase = createClient();
  const [tenants, setTenants] = useState<any[]>([]);
  const [units, setUnits] = useState<any[]>([]);
  const [agreementFiles, setAgreementFiles] = useState<File[]>([]);
  const isEdit = mode === "edit";

  const today = format(new Date(), "yyyy-MM-dd");
  const oneYear = format(addYears(new Date(), 1), "yyyy-MM-dd");
  const originalRent = initial?.monthly_rent;

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<LeaseValues, any, LeaseInput>({
    resolver: zodResolver(leaseSchema),
    defaultValues: {
      tenant_id: initial?.tenant_id ?? params?.get("tenant_id") ?? "",
      unit_id: initial?.unit_id ?? params?.get("unit_id") ?? "",
      start_date: initial?.start_date ?? today,
      end_date: initial?.end_date ?? oneYear,
      monthly_rent: initial?.monthly_rent,
      security_deposit: initial?.security_deposit,
      rent_due_day: initial?.rent_due_day ?? 1,
      notes: initial?.notes ?? "",
    },
  });

  useEffect(() => {
    // Editing keeps the lease on its existing tenant and unit, so neither list
    // is needed — and the current unit is occupied, so it wouldn't be offered.
    if (isEdit) return;
    supabase
      .from("tenants")
      .select("id, full_name")
      .order("full_name", { ascending: true })
      .then(({ data }) => setTenants(data || []));
    supabase
      .from("units")
      .select("id, unit_label, status, properties(name)")
      .eq("status", "vacant")
      .then(({ data }) => setUnits(data || []));
  }, [isEdit]);

  const rentNow = Number(watch("monthly_rent"));
  const rentChanged =
    isEdit &&
    originalRent !== undefined &&
    Number.isFinite(rentNow) &&
    rentNow !== Number(originalRent);

  async function onSubmit(values: LeaseInput) {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      toast.error("Not authenticated");
      return;
    }

    if (isEdit) {
      // Tenant and unit are deliberately not updated here: moving a lease to a
      // different unit would leave unit occupancy wrong. Everything else —
      // the rent above all — is editable.
      const { error: updateError } = await supabase
        .from("leases")
        .update({
          start_date: values.start_date,
          end_date: values.end_date,
          monthly_rent: values.monthly_rent,
          security_deposit: values.security_deposit ?? null,
          rent_due_day: values.rent_due_day ?? 1,
          notes: values.notes || null,
        })
        .eq("id", leaseId!);

      if (updateError) {
        toast.error(updateError.message);
        return;
      }

      toast.success(
        rentChanged ? `Rent updated to $${rentNow.toLocaleString()}/mo` : "Lease updated"
      );
      router.push(values.tenant_id ? `/tenants/${values.tenant_id}` : "/tenants");
      router.refresh();
      return;
    }

    const { data: lease, error } = await supabase
      .from("leases")
      .insert({
        owner_id: user.id,
        tenant_id: values.tenant_id,
        unit_id: values.unit_id,
        start_date: values.start_date,
        end_date: values.end_date,
        monthly_rent: values.monthly_rent,
        security_deposit: values.security_deposit ?? null,
        rent_due_day: values.rent_due_day ?? 1,
        notes: values.notes || null,
      })
      .select("id")
      .single();

    if (error || !lease) {
      toast.error(error?.message || "Failed to create lease");
      return;
    }

    await supabase.from("units").update({ status: "occupied" }).eq("id", values.unit_id);

    if (agreementFiles.length > 0) {
      await uploadPendingFiles(
        supabase,
        user.id,
        lease.id,
        "lease",
        agreementFiles.map((file) => ({ file, documentType: "lease" }))
      );
    }

    toast.success(
      agreementFiles.length > 0
        ? `Lease created with ${agreementFiles.length} file${agreementFiles.length === 1 ? "" : "s"}`
        : "Lease created"
    );
    const tenantId = values.tenant_id;
    router.push(`/tenants/${tenantId}`);
    router.refresh();
  }

  return (
    <form
      onSubmit={handleSubmit(onSubmit)}
      className="bg-white border border-stone-200 rounded-xl p-5 sm:p-6 space-y-4"
      noValidate
    >
      {!isEdit && tenants.length === 0 && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">
          No tenants yet.{" "}
          <Link href="/tenants/new" className="underline font-medium">
            Add a tenant first
          </Link>
          .
        </div>
      )}

      {!isEdit && units.length === 0 && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">
          No vacant units available.{" "}
          <Link href="/properties/new" className="underline font-medium">
            Add a property
          </Link>{" "}
          or end an existing lease first.
        </div>
      )}

      {isEdit ? (
        <>
          {/* Kept on the form so they submit unchanged, but not editable: the
              unit's occupancy is derived from the lease that points at it. */}
          <input type="hidden" {...register("tenant_id")} />
          <input type="hidden" {...register("unit_id")} />
          <div className="rounded-md bg-stone-50 border border-stone-200 px-3 py-2 text-sm">
            <div className="text-stone-500 text-xs mb-0.5">Lease</div>
            <div className="font-medium">
              {context?.tenantName || "Tenant"}
              {context?.propertyName ? ` — ${context.propertyName}` : ""}
              {context?.unitLabel && context.unitLabel !== "Main"
                ? ` · ${context.unitLabel}`
                : ""}
            </div>
            <div className="text-xs text-stone-500 mt-0.5">
              To move this lease to a different tenant or unit, end it and create a new one.
            </div>
          </div>
        </>
      ) : (
        <>
          <Select
            label="Tenant"
            required
            error={errors.tenant_id?.message}
            {...register("tenant_id")}
          >
            <option value="">Select tenant</option>
            {tenants.map((t: any) => (
              <option key={t.id} value={t.id}>
                {t.full_name}
              </option>
            ))}
          </Select>

          <Select label="Unit" required error={errors.unit_id?.message} {...register("unit_id")}>
            <option value="">Select vacant unit</option>
            {units.map((u: any) => (
              <option key={u.id} value={u.id}>
                {u.properties?.name} — {u.unit_label}
              </option>
            ))}
          </Select>
        </>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Input
          label="Start date"
          type="date"
          required
          error={errors.start_date?.message}
          {...register("start_date")}
        />
        <Input
          label="End date"
          type="date"
          required
          error={errors.end_date?.message}
          {...register("end_date")}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Input
          label="Monthly rent"
          type="number"
          step="0.01"
          inputMode="decimal"
          required
          hint={
            isEdit && originalRent !== undefined
              ? `Currently $${Number(originalRent).toLocaleString()}/mo`
              : undefined
          }
          error={errors.monthly_rent?.message}
          {...register("monthly_rent")}
        />
        <Input
          label="Security deposit"
          type="number"
          step="0.01"
          inputMode="decimal"
          error={errors.security_deposit?.message}
          {...register("security_deposit")}
        />
        <Input
          label="Due day (1-31)"
          type="number"
          inputMode="numeric"
          error={errors.rent_due_day?.message}
          {...register("rent_due_day")}
        />
      </div>

      {rentChanged && (
        <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-900">
          <div className="font-medium mb-0.5">
            This changes the rent for the whole lease
          </div>
          <p className="text-amber-900/80">
            Rent owed will be recalculated at ${rentNow.toLocaleString()}/mo for every month of
            this lease, past months included, so earlier months may flip between paid and
            partial. Recorded payments are not touched.{" "}
            {originalRent !== undefined && (
              <>
                Use this to correct a wrong amount. If instead the rent{" "}
                <em>changes from a date</em> (a renewal), close this lease and use{" "}
                <strong>Renew lease</strong> so the old months keep the old rent.
              </>
            )}
          </p>
        </div>
      )}

      <Textarea label="Notes" rows={2} error={errors.notes?.message} {...register("notes")} />

      {!isEdit && (
        <PendingFilesInput
          files={agreementFiles}
          onChange={setAgreementFiles}
          label="Signed rental agreement"
          hint="Attach the signed lease PDF or photos. Max 10 MB each."
        />
      )}

      <div className="flex flex-col-reverse sm:flex-row gap-2 pt-2">
        <Link
          href={isEdit && initial?.tenant_id ? `/tenants/${initial.tenant_id}` : "/tenants"}
          className="inline-flex items-center justify-center px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
        >
          Cancel
        </Link>
        <Button type="submit" loading={isSubmitting} size="lg">
          {isEdit ? "Save changes" : "Create lease"}
        </Button>
      </div>
    </form>
  );
}
