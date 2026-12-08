"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { format } from "date-fns";
import { createClient } from "@/lib/supabase/client";
import {
  constructionExpenseSchema,
  type ConstructionExpenseInput,
  type ConstructionExpenseValues,
} from "@/lib/schemas";
import { Input, Select, Textarea } from "@/components/ui/FormField";
import Button from "@/components/ui/Button";
import Drawer from "@/components/ui/Drawer";
import { entryTypeOf, isMissingPaidBy, paidByOf } from "@/lib/construction";
import PendingFilesInput from "@/components/PendingFilesInput";
import DocumentUpload from "@/components/DocumentUpload";
import { uploadPendingFiles } from "@/lib/uploadPending";

export const CONSTRUCTION_CATEGORIES = [
  "land",
  "permits",
  "design",
  "foundation",
  "framing",
  "roofing",
  "electrical",
  "plumbing",
  "hvac",
  "insulation",
  "drywall",
  "flooring",
  "cabinets",
  "appliances",
  "paint",
  "windows_doors",
  "landscaping",
  "labor",
  "materials",
  "inspection",
  "other",
];

const CUSTOM_SENTINEL = "__custom__";
const CATEGORY_OPTIONS = [
  ...CONSTRUCTION_CATEGORIES.map((c) => ({
    value: c,
    label: c.replace(/_/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
  })),
  { value: CUSTOM_SENTINEL, label: "Custom…" },
];

const QUICK_CHIPS: { value: string; label: string }[] = [
  { value: "materials", label: "Materials" },
  { value: "labor", label: "Labor" },
  { value: "permits", label: "Permits" },
  { value: "framing", label: "Framing" },
  { value: "electrical", label: "Electrical" },
  { value: "plumbing", label: "Plumbing" },
];

type EditInitial = {
  id: string;
  expense_date: string;
  amount: number;
  category: string;
  description: string;
  vendor: string;
  notes: string;
  entry_type?: "cost" | "builder_payment";
  paid_by?: "owner" | "builder";
};


type Props = {
  projectId: string;
  open: boolean;
  onClose: () => void;
  mode?: "create" | "edit";
  initial?: EditInitial;
  /** What a newly added row counts as, set by the panel it opens from. */
  defaultEntryType?: "cost" | "builder_payment";
  vendorSuggestions?: string[];
};

function emptyDefaults(
  projectId: string,
  entryType: "cost" | "builder_payment" = "cost"
): ConstructionExpenseValues {
  return {
    project_id: projectId,
    entry_type: entryType,
    paid_by: "owner",
    expense_date: format(new Date(), "yyyy-MM-dd"),
    amount: undefined,
    category: "materials",
    description: "",
    vendor: "",
    notes: "",
  };
}

export default function ConstructionExpenseForm({
  projectId,
  open,
  onClose,
  mode = "create",
  initial,
  defaultEntryType = "cost",
  vendorSuggestions = [],
}: Props) {
  const router = useRouter();
  const supabase = createClient();
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [addAnother, setAddAnother] = useState(false);
  const vendorListId = useId();
  const amountRef = useRef<HTMLInputElement | null>(null);

  // If we're editing an expense whose category isn't in the standard list,
  // treat it as a custom label and prefill the free-form input.
  const initialIsCustom =
    mode === "edit" &&
    !!initial?.category &&
    !CONSTRUCTION_CATEGORIES.includes(initial.category);
  const [customCategory, setCustomCategory] = useState(
    initialIsCustom ? String(initial?.category ?? "") : ""
  );

  const {
    register,
    handleSubmit,
    reset,
    setValue,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ConstructionExpenseValues, any, ConstructionExpenseInput>({
    resolver: zodResolver(constructionExpenseSchema),
    defaultValues:
      mode === "edit" && initial
        ? {
            project_id: projectId,
            entry_type: entryTypeOf(initial),
            paid_by: paidByOf(initial),
            expense_date: initial.expense_date,
            amount: initial.amount,
            category: initialIsCustom ? CUSTOM_SENTINEL : initial.category,
            description: initial.description,
            vendor: initial.vendor,
            notes: initial.notes,
          }
        : emptyDefaults(projectId, defaultEntryType),
  });

  useEffect(() => {
    if (!open) return;
    if (mode === "edit" && initial) {
      const isCustom = !CONSTRUCTION_CATEGORIES.includes(initial.category);
      reset({
        project_id: projectId,
        expense_date: initial.expense_date,
        amount: initial.amount,
        category: isCustom ? CUSTOM_SENTINEL : initial.category,
        description: initial.description,
        vendor: initial.vendor,
        notes: initial.notes,
      });
      setCustomCategory(isCustom ? initial.category : "");
    } else {
      reset(emptyDefaults(projectId, defaultEntryType));
      setPendingFiles([]);
      setCustomCategory("");
    }
  }, [open, mode, initial, projectId, reset]);

  const selectedCategory = watch("category");
  const entryType = watch("entry_type");
  const paidBy = watch("paid_by");
  const { ref: amountRegisterRef, ...amountRegister } = register("amount");

  async function onSubmit(values: ConstructionExpenseInput) {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      toast.error("Not authenticated");
      return;
    }

    // If Custom is picked, use the typed label; snake-cased so it matches
    // the shape of the built-in categories.
    let finalCategory = values.category;
    if (values.category === CUSTOM_SENTINEL) {
      const trimmed = customCategory.trim();
      if (!trimmed) {
        toast.error("Enter a name for the custom category");
        return;
      }
      finalCategory = trimmed
        .toLowerCase()
        .replace(/[^a-z0-9\s_-]/g, "")
        .replace(/[\s-]+/g, "_")
        .replace(/^_+|_+$/g, "");
      if (!finalCategory) {
        toast.error("Custom category name is invalid");
        return;
      }
    }

    const payload = {
      entry_type: values.entry_type,
      // An advance is always the owner paying the builder; only a cost can
      // have been settled by either of them.
      paid_by: values.entry_type === "builder_payment" ? "owner" : values.paid_by,
      expense_date: values.expense_date,
      amount: values.amount,
      category: finalCategory,
      description: values.description,
      vendor: values.vendor || null,
      notes: values.notes || null,
    };

    // paid_by is newer than some deployments. If it is not there yet, save the
    // rest of the row rather than losing the entry -- but never silently
    // change a value the owner typed.
    const { paid_by, ...payloadWithoutPaidBy } = payload;

    if (mode === "edit" && initial) {
      let { error } = await supabase
        .from("construction_expenses")
        .update(payload)
        .eq("id", initial.id);
      if (error && isMissingPaidBy(error)) {
        ({ error } = await supabase
          .from("construction_expenses")
          .update(payloadWithoutPaidBy)
          .eq("id", initial.id));
        if (!error) toast.warning("Saved, but 'who paid' needs migration v17 applied.");
      }
      if (error) {
        toast.error(error.message);
        return;
      }
      if (pendingFiles.length > 0) {
        await uploadPendingFiles(
          supabase,
          user.id,
          initial.id,
          "construction_expense",
          pendingFiles
        );
      }
      toast.success("Expense updated");
      onClose();
      router.refresh();
      return;
    }

    let { data: created, error } = await supabase
      .from("construction_expenses")
      .insert({ owner_id: user.id, project_id: projectId, ...payload })
      .select()
      .single();
    if (error && isMissingPaidBy(error)) {
      ({ data: created, error } = await supabase
        .from("construction_expenses")
        .insert({ owner_id: user.id, project_id: projectId, ...payloadWithoutPaidBy })
        .select()
        .single());
      if (!error) toast.warning("Saved, but 'who paid' needs migration v17 applied.");
    }
    if (error) {
      toast.error(error.message);
      return;
    }

    if (pendingFiles.length > 0) {
      await uploadPendingFiles(
        supabase,
        user.id,
        created.id,
        "construction_expense",
        pendingFiles
      );
    }

    toast.success(
      pendingFiles.length > 0
        ? `Expense logged with ${pendingFiles.length} file${pendingFiles.length === 1 ? "" : "s"}`
        : "Expense logged"
    );

    router.refresh();

    if (addAnother) {
      const today = format(new Date(), "yyyy-MM-dd");
      reset({
        ...emptyDefaults(projectId, defaultEntryType),
        expense_date: today,
        category: values.category,
        vendor: values.vendor || "",
      });
      setPendingFiles([]);
      setTimeout(() => amountRef.current?.focus(), 50);
    } else {
      onClose();
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={mode === "edit" ? "Edit build expense" : "Log build expense"}
      subtitle={
        mode === "edit"
          ? "Update this construction cost"
          : "Track materials, labor, permits, and more"
      }
    >
      <form onSubmit={handleSubmit(onSubmit)} className="flex flex-col h-full" noValidate>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <Select
            label="Entry type"
            required
            options={[
              { value: "cost", label: "Build cost — materials, labour, permits" },
              { value: "builder_payment", label: "Paid to builder — advance or draw" },
            ]}
            hint={
              entryType === "builder_payment"
                ? "Kept out of the build cost. It funds the work the builder then spends, so counting it as cost as well would double it."
                : "Counts toward what this house cost."
            }
            error={errors.entry_type?.message}
            {...register("entry_type")}
          />

          <div className={entryType === "builder_payment" ? "hidden" : undefined}>
            <Select
              label="Who paid for it"
              required
              options={[
                { value: "owner", label: "I paid for it myself" },
                { value: "builder", label: "The builder paid for it" },
              ]}
              hint={
                paidBy === "builder"
                  ? "Comes out of the advances you gave him, so it counts against them."
                  : "Your own money. The advances you gave the builder never covered it."
              }
              error={errors.paid_by?.message}
              {...register("paid_by")}
            />
          </div>

          <div className={entryType === "builder_payment" ? "hidden" : undefined}>
            <div className="text-xs font-medium text-stone-600 mb-1.5">Quick category</div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_CHIPS.map((chip) => {
                const active = selectedCategory === chip.value;
                return (
                  <button
                    key={chip.value}
                    type="button"
                    onClick={() =>
                      setValue("category", chip.value, { shouldValidate: true })
                    }
                    className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
                      active
                        ? "bg-teal-700 text-white border-teal-700"
                        : "bg-white border-stone-200 text-stone-700 hover:border-teal-400 hover:bg-stone-50"
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Date"
              type="date"
              required
              error={errors.expense_date?.message}
              {...register("expense_date")}
            />
            <Input
              label="Amount"
              type="number"
              step="0.01"
              inputMode="decimal"
              placeholder="0.00"
              required
              error={errors.amount?.message}
              {...amountRegister}
              ref={(el) => {
                amountRegisterRef(el);
                amountRef.current = el;
              }}
            />
          </div>

          <Select
            label="Category"
            required
            options={CATEGORY_OPTIONS}
            error={errors.category?.message}
            {...register("category")}
          />

          {selectedCategory === CUSTOM_SENTINEL && (
            <Input
              label="Custom category name"
              required
              placeholder="e.g. site survey"
              value={customCategory}
              onChange={(e) => setCustomCategory(e.target.value)}
              hint="Free-form label. Saved lower-case with underscores so it groups on reports."
            />
          )}

          <Input
            label="Description"
            required
            placeholder="e.g. 2x4 lumber for second floor framing"
            error={errors.description?.message}
            {...register("description")}
          />

          <Input
            label="Vendor"
            list={vendorSuggestions.length > 0 ? vendorListId : undefined}
            placeholder="e.g. Home Depot"
            error={errors.vendor?.message}
            {...register("vendor")}
          />
          {vendorSuggestions.length > 0 && (
            <datalist id={vendorListId}>
              {vendorSuggestions.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          )}

          <Textarea label="Notes" rows={2} error={errors.notes?.message} {...register("notes")} />

          {mode === "edit" && initial ? (
            <DocumentUpload constructionExpenseId={initial.id} />
          ) : (
            <PendingFilesInput
              files={pendingFiles}
              onChange={setPendingFiles}
              label="Receipt / photo"
              hint="Attach invoice, receipt, or progress photo. Max 10 MB each."
            />
          )}
        </div>

        <footer className="border-t border-stone-200 px-5 py-3 bg-stone-50 flex flex-col-reverse sm:flex-row sm:items-center gap-2">
          {mode === "create" && (
            <label className="inline-flex items-center gap-2 text-xs text-stone-600 mr-auto select-none">
              <input
                type="checkbox"
                checked={addAnother}
                onChange={(e) => setAddAnother(e.target.checked)}
                className="rounded border-stone-300"
              />
              Add another after saving
            </label>
          )}
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center px-3 py-1.5 text-sm border border-stone-200 bg-white rounded-md hover:bg-stone-100"
          >
            Cancel
          </button>
          <Button type="submit" loading={isSubmitting}>
            {mode === "edit"
              ? "Save changes"
              : addAnother
                ? "Save & add another"
                : "Save expense"}
          </Button>
        </footer>
      </form>
    </Drawer>
  );
}
