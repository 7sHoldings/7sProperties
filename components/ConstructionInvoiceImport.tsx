"use client";

import { useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { FileUp, Loader2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import Button from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/FormField";
import { CONSTRUCTION_CATEGORIES } from "@/components/forms/ConstructionExpenseForm";
import {
  buildNotes,
  groupByCategory,
  round2,
  type ParsedInvoice,
  type ParsedLine,
} from "@/lib/invoiceParser";

type Props = {
  projectId: string;
  projectName: string;
};

type Row = ParsedLine & { include: boolean; id: number };

const CATEGORY_OPTIONS = CONSTRUCTION_CATEGORIES.map((c) => ({
  value: c,
  label: c.replace(/_/g, " "),
}));

export default function ConstructionInvoiceImport({ projectId, projectName }: Props) {
  const supabase = createClient();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [invoice, setInvoice] = useState<ParsedInvoice | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [vendor, setVendor] = useState("");
  const [date, setDate] = useState("");

  function reset() {
    setFile(null);
    setInvoice(null);
    setRows([]);
    setVendor("");
    setDate("");
    if (inputRef.current) inputRef.current.value = "";
  }

  async function handleFile(picked: File) {
    setReading(true);
    setFile(picked);
    try {
      const form = new FormData();
      form.append("file", picked);
      const res = await fetch("/api/construction/parse-invoice", {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Could not read that PDF");
        reset();
        return;
      }
      const parsed = data as ParsedInvoice;
      setInvoice(parsed);
      // Safety stock starts unticked; everything else starts counted.
      setRows(parsed.lines.map((l, i) => ({ ...l, id: i, include: !l.skipped })));
      setVendor(parsed.vendor || "");
      setDate(parsed.invoiceDate || new Date().toISOString().slice(0, 10));
      if (parsed.lines.length === 0) {
        toast.warning("No priced lines were found in that PDF — check it's the right file.");
      }
    } catch {
      toast.error("Could not reach the server to read that PDF");
      reset();
    } finally {
      setReading(false);
    }
  }

  const included = useMemo(() => rows.filter((r) => r.include), [rows]);
  const groups = useMemo(() => groupByCategory(included.map((r) => ({ ...r, skipped: false }))), [included]);
  const countedTotal = useMemo(
    () => round2(included.reduce((s, r) => s + r.amount, 0)),
    [included]
  );
  const excludedTotal = useMemo(
    () => round2(rows.filter((r) => !r.include).reduce((s, r) => s + r.amount, 0)),
    [rows]
  );
  const statedTotal = invoice?.statedTotal ?? null;
  const gap = statedTotal !== null ? round2(statedTotal - countedTotal) : null;

  function setRow(id: number, patch: Partial<Row>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function save() {
    if (included.length === 0) {
      toast.error("Nothing is ticked to add");
      return;
    }
    if (!date) {
      toast.error("Pick a date for these expenses");
      return;
    }
    setSaving(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        toast.error("Not authenticated");
        return;
      }

      const payload = groups.map((g) => ({
        owner_id: user.id,
        project_id: projectId,
        expense_date: date,
        amount: g.amount,
        category: g.category,
        description: `${g.items.length} item${g.items.length === 1 ? "" : "s"} — ${g.category.replace(/_/g, " ")}${
          invoice?.invoiceNumber ? ` (inv ${invoice.invoiceNumber})` : ""
        }`,
        vendor: vendor || null,
        notes: buildNotes(g, invoice?.invoiceNumber ?? null),
      }));

      const { data: created, error } = await supabase
        .from("construction_expenses")
        .insert(payload)
        .select("id, amount");
      if (error) {
        toast.error(error.message);
        return;
      }

      // File the source PDF against the largest row it produced, so it shows
      // up as that expense's receipt — somewhere the user can actually find
      // it — rather than sitting in storage with no screen to reach it from.
      if (file && created && created.length > 0) {
        try {
          const largest = [...created].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
          const path = `${user.id}/construction_expense/${largest.id}/${Date.now()}-${file.name}`;
          const { error: upErr } = await supabase.storage
            .from("documents")
            .upload(path, file, { contentType: "application/pdf" });
          if (upErr) throw upErr;
          await supabase.from("documents").insert({
            owner_id: user.id,
            construction_expense_id: largest.id,
            construction_project_id: projectId,
            document_type: "receipt",
            file_name: file.name,
            file_path: path,
            file_size: file.size,
            mime_type: "application/pdf",
            notes: `Supplier invoice — ${payload.length} expense row${payload.length === 1 ? "" : "s"} imported from it`,
          });
        } catch {
          // The expenses are already saved; a failed file copy must not undo
          // them, but the user should know the PDF didn't get filed.
          toast.warning("Expenses added, but the PDF itself could not be filed");
        }
      }

      toast.success(
        `Added ${payload.length} expense row${payload.length === 1 ? "" : "s"} ($${countedTotal.toLocaleString()}) to ${projectName}`
      );
      setOpen(false);
      reset();
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
      >
        <FileUp className="w-4 h-4" />
        Import supplier PDF
      </button>
    );
  }

  return (
    <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-stone-100 flex items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">Import build costs — {projectName}</h2>
          <p className="text-xs text-stone-500">
            Nothing is saved until you press Add. Check every line first.
          </p>
        </div>
        <button
          onClick={() => {
            setOpen(false);
            reset();
          }}
          className="text-stone-400 hover:text-stone-700"
          aria-label="Close"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!invoice ? (
        <div className="p-6 text-center">
          <input
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
          <button
            onClick={() => inputRef.current?.click()}
            disabled={reading}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800 disabled:opacity-60"
          >
            {reading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileUp className="w-4 h-4" />}
            {reading ? "Reading the PDF..." : "Choose a supplier PDF"}
          </button>
          <p className="text-xs text-stone-500 mt-3">
            Text-based PDFs up to 10 MB. A scanned photo of an invoice can&apos;t be read.
          </p>
        </div>
      ) : (
        <>
          <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3 border-b border-stone-100 bg-stone-50">
            <Input
              label="Supplier"
              value={vendor}
              onChange={(e) => setVendor(e.target.value)}
              placeholder="Supplier name"
            />
            <Input
              label="Expense date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              hint={invoice.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : undefined}
            />
          </div>

          <div className="px-4 py-3 border-b border-stone-100 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Counting <strong>{included.length}</strong> of {rows.length} lines —{" "}
              <strong>${countedTotal.toLocaleString()}</strong>
            </span>
            {excludedTotal > 0 && (
              <span className="text-stone-500">Not counted: ${excludedTotal.toLocaleString()}</span>
            )}
            {statedTotal !== null && (
              <span className={gap && Math.abs(gap) > 0.5 ? "text-amber-700" : "text-green-700"}>
                Invoice total ${statedTotal.toLocaleString()}
                {gap && Math.abs(gap) > 0.5
                  ? ` — $${Math.abs(gap).toLocaleString()} of it isn't counted (tax, delivery or unticked lines)`
                  : " — matches"}
              </span>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 sticky top-0">
                <tr>
                  <th className="w-10 px-3 py-2"></th>
                  <th className="text-left px-3 py-2 font-medium">Item</th>
                  <th className="text-left px-3 py-2 font-medium w-40">Category</th>
                  <th className="text-right px-3 py-2 font-medium w-28">Amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    className={`border-t border-stone-100 ${r.include ? "" : "bg-stone-50/70 text-stone-400"}`}
                  >
                    <td className="px-3 py-2 align-top">
                      <input
                        type="checkbox"
                        checked={r.include}
                        onChange={(e) => setRow(r.id, { include: e.target.checked })}
                        className="mt-1"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <div className={r.include ? "" : "line-through"}>{r.description}</div>
                      <div className="text-xs text-stone-400">
                        {r.quantity !== null && r.unitPrice !== null
                          ? `${r.quantity} × $${r.unitPrice.toFixed(2)}`
                          : "amount only"}
                        {r.skipReason && (
                          <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                            {r.skipReason}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <Select
                        options={CATEGORY_OPTIONS}
                        value={r.category}
                        onChange={(e) => setRow(r.id, { category: e.target.value })}
                        disabled={!r.include}
                      />
                    </td>
                    <td className="px-3 py-2 text-right align-top">
                      <input
                        type="number"
                        step="0.01"
                        value={r.amount}
                        onChange={(e) => setRow(r.id, { amount: Number(e.target.value) })}
                        disabled={!r.include}
                        className="w-24 px-2 py-1 text-sm text-right border border-stone-200 rounded disabled:bg-stone-50"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-4 py-3 border-t border-stone-100 bg-stone-50">
            <div className="text-xs font-medium text-stone-600 mb-1.5">
              Will be added as {groups.length} expense row{groups.length === 1 ? "" : "s"}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <span
                  key={g.category}
                  className="text-xs px-2 py-1 rounded bg-white border border-stone-200"
                >
                  {g.category.replace(/_/g, " ")} ${g.amount.toLocaleString()}
                </span>
              ))}
            </div>
          </div>

          <div className="px-4 py-3 flex flex-col-reverse sm:flex-row gap-2 justify-end">
            <button
              onClick={reset}
              className="px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
            >
              Choose a different PDF
            </button>
            <Button onClick={save} loading={saving} size="lg">
              Add {groups.length} row{groups.length === 1 ? "" : "s"} to {projectName}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
