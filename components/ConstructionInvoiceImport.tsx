"use client";

import { useEffect, useMemo, useRef, useState } from "react";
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
import type { LedgerImport, ProjectRef } from "@/lib/ledgerImport";
import LedgerReview, {
  buildReviewRows,
  expandAssignments,
  type ReviewRow,
} from "@/components/LedgerReview";

type Props = {
  projectId: string;
  projectName: string;
};

type InvoiceRow = ParsedLine & { include: boolean; id: number };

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
  const [projects, setProjects] = useState<ProjectRef[]>([]);

  // PDF path
  const [invoice, setInvoice] = useState<ParsedInvoice | null>(null);
  const [invoiceRows, setInvoiceRows] = useState<InvoiceRow[]>([]);
  const [vendor, setVendor] = useState("");
  const [date, setDate] = useState("");

  // CSV / Excel path
  const [ledger, setLedger] = useState<LedgerImport | null>(null);
  const [ledgerRows, setLedgerRows] = useState<ReviewRow[]>([]);

  // Other builds are needed so a tagged cost can go to the right house.
  useEffect(() => {
    if (!open) return;
    supabase
      .from("construction_projects")
      .select("id, name, properties(name)")
      .order("name")
      .then(({ data }) => {
        setProjects(
          (data || []).map((p: any) => ({
            id: p.id,
            name: p.name,
            propertyName: p.properties?.name ?? null,
          }))
        );
      });
  }, [open]);

  /**
   * A blank file in exactly the shape the importer reads. Filling this in —
   * by hand, or by handing a builder's PDF to Claude and asking for it back as
   * this template — avoids any guessing at import time.
   */
  function downloadTemplate() {
    const tagExamples = projects.length
      ? projects.slice(0, 2).map((p) => p.propertyName || p.name)
      : ["503 W Spruce St", "505 W Spruce St"];
    const both = tagExamples.join(" and ");
    const today = new Date().toISOString().slice(0, 10);

    const rows = [
      ["Date", "Num", "Description", "Memo", "Category", "Tag", "Amount"],
      [today, "1001", "Main Street Lumber", "framing pack", "Framing", tagExamples[0], "-4250.00"],
      [
        today,
        "",
        "International Plumbing",
        "rough ins",
        "Plumbing",
        tagExamples[1] || tagExamples[0],
        "-9860.00",
      ],
      [today, "", "Copley Surveying", "form surveys", "Misc.", both, "-600.00"],
      ["", "", "TOTAL OUTFLOWS", "", "", "", "-14710.00"],
    ];

    const csv = rows
      .map((r) =>
        r
          .map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell))
          .join(",")
      )
      .join("\n");

    const blob = new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "build-costs-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  function reset() {
    setFile(null);
    setInvoice(null);
    setInvoiceRows([]);
    setLedger(null);
    setLedgerRows([]);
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
        toast.error(data.error || "Could not read that file", { duration: 8000 });
        reset();
        return;
      }

      if (data.kind === "ledger") {
        const led = data as LedgerImport;
        setLedger(led);
        setLedgerRows(buildReviewRows(led, projects, projectId));
        setDate(new Date().toISOString().slice(0, 10));
      } else {
        const parsed = data as ParsedInvoice;
        setInvoice(parsed);
        setInvoiceRows(parsed.lines.map((l, i) => ({ ...l, id: i, include: !l.skipped })));
        setVendor(parsed.vendor || "");
        setDate(parsed.invoiceDate || new Date().toISOString().slice(0, 10));
        if (parsed.lines.length === 0) {
          toast.warning("No priced lines were found — check it's the right file.");
        }
      }
    } catch {
      toast.error("Could not reach the server to read that file");
      reset();
    } finally {
      setReading(false);
    }
  }

  // Re-run tag matching if the project list arrives after the file.
  useEffect(() => {
    if (ledger && projects.length > 0 && ledgerRows.some((r) => r.matched.length === 0)) {
      setLedgerRows((prev) =>
        prev.map((r) => {
          const rebuilt = buildReviewRows({ ...ledger, rows: [r] }, projects, projectId)[0];
          return r.matched.length === 0 ? { ...r, matched: rebuilt.matched } : r;
        })
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects.length]);

  // ---- invoice (PDF) totals ----
  const includedInvoice = useMemo(() => invoiceRows.filter((r) => r.include), [invoiceRows]);
  const invoiceGroups = useMemo(
    () => groupByCategory(includedInvoice.map((r) => ({ ...r, skipped: false }))),
    [includedInvoice]
  );
  const invoiceTotal = useMemo(
    () => round2(includedInvoice.reduce((s, r) => s + r.amount, 0)),
    [includedInvoice]
  );

  // ---- ledger (CSV/Excel) totals ----
  const assignments = useMemo(() => expandAssignments(ledgerRows), [ledgerRows]);
  const ledgerTotal = useMemo(
    () => round2(assignments.reduce((s, a) => s + a.amount, 0)),
    [assignments]
  );
  const perProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of assignments) {
      map.set(a.projectId, round2((map.get(a.projectId) || 0) + a.amount));
    }
    return Array.from(map.entries()).map(([id, amount]) => ({
      id,
      amount,
      name: projects.find((p) => p.id === id)?.name || "Unknown build",
    }));
  }, [assignments, projects]);
  const ledgerRowCount = useMemo(() => {
    const keys = new Set(assignments.map((a) => `${a.projectId}|${a.row.category || "Uncategorised"}`));
    return keys.size;
  }, [assignments]);

  const isLedger = ledger !== null;

  function setLedgerRow(index: number, patch: Partial<ReviewRow>) {
    setLedgerRows((prev) => prev.map((r) => (r.index === index ? { ...r, ...patch } : r)));
  }
  function setInvoiceRow(id: number, patch: Partial<InvoiceRow>) {
    setInvoiceRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  async function save() {
    setSaving(true);
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) {
        toast.error("Not authenticated");
        return;
      }

      let payload: any[] = [];

      if (isLedger) {
        if (assignments.length === 0) {
          toast.error("Nothing is assigned to a build");
          return;
        }
        // One expense per build per category, keeping the lines in the notes.
        const buckets = new Map<string, { projectId: string; category: string; rows: typeof assignments }>();
        for (const a of assignments) {
          const category = a.row.category.trim() || "other";
          const key = `${a.projectId}|${category}`;
          const bucket = buckets.get(key) || { projectId: a.projectId, category, rows: [] };
          bucket.rows.push(a);
          buckets.set(key, bucket);
        }
        payload = Array.from(buckets.values()).map((b) => {
          const amount = round2(b.rows.reduce((s, r) => s + r.amount, 0));
          const dates = b.rows.map((r) => r.row.date).filter(Boolean).sort() as string[];
          const notes = b.rows
            .map((r) => {
              const share = r.row.assignment === "split" ? " (split share)" : "";
              return `• ${r.row.date || ""} ${r.row.description}${r.row.memo ? ` — ${r.row.memo}` : ""} — $${r.amount.toFixed(2)}${share}`;
            })
            .join("\n");
          return {
            owner_id: user.id,
            project_id: b.projectId,
            expense_date: dates[dates.length - 1] || date,
            amount,
            category: b.category,
            description: `${b.rows.length} transaction${b.rows.length === 1 ? "" : "s"} — ${b.category}`,
            vendor: null,
            notes: `Imported from ${ledger?.rows.length ? file?.name || "an export" : "an export"}\n${notes}`,
          };
        });
      } else {
        if (includedInvoice.length === 0) {
          toast.error("Nothing is ticked to add");
          return;
        }
        if (!date) {
          toast.error("Pick a date for these expenses");
          return;
        }
        payload = invoiceGroups.map((g) => ({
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
      }

      const { data: created, error } = await supabase
        .from("construction_expenses")
        .insert(payload)
        .select("id, amount");
      if (error) {
        toast.error(error.message);
        return;
      }

      // File the source document against the largest row it produced, so it is
      // reachable from the expenses panel rather than orphaned in storage.
      if (file && created && created.length > 0) {
        try {
          const largest = [...created].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
          const path = `${user.id}/construction_expense/${largest.id}/${Date.now()}-${file.name}`;
          const { error: upErr } = await supabase.storage
            .from("documents")
            .upload(path, file, { contentType: file.type || "application/octet-stream" });
          if (upErr) throw upErr;
          await supabase.from("documents").insert({
            owner_id: user.id,
            construction_expense_id: largest.id,
            construction_project_id: projectId,
            document_type: "receipt",
            file_name: file.name,
            file_path: path,
            file_size: file.size,
            mime_type: file.type || "application/octet-stream",
            notes: `Imported source — ${payload.length} expense row${payload.length === 1 ? "" : "s"} created from it`,
          });
        } catch {
          toast.warning("Expenses added, but the file itself could not be stored");
        }
      }

      const total = isLedger ? ledgerTotal : invoiceTotal;
      toast.success(
        `Added ${payload.length} expense row${payload.length === 1 ? "" : "s"} ($${total.toLocaleString()})`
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
        Import build costs
      </button>
    );
  }

  return (
    <div className="bg-white border border-stone-200 rounded-xl overflow-hidden">
      <div className="px-4 py-3 border-b border-stone-100 flex items-center justify-between gap-3">
        <div>
          <h2 className="font-medium">Import build costs — {projectName}</h2>
          <p className="text-xs text-stone-500">
            Nothing is saved until you press Add. Check the lines first.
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

      {!invoice && !ledger ? (
        <div className="p-6 text-center">
          <input
            ref={inputRef}
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,.xlsm,.pdf,text/csv,application/pdf"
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
            {reading ? "Reading the file..." : "Choose a file"}
          </button>
          <p className="text-xs text-stone-500 mt-3 max-w-md mx-auto">
            <strong>CSV or Excel is best</strong> — an accounting export already has its own
            dates, categories and tags, so the figures come across exactly. PDFs are read too,
            but only if they contain real text; a scanned invoice can&apos;t be read.
          </p>
          <div className="mt-4 pt-4 border-t border-stone-100 max-w-md mx-auto">
            <button onClick={downloadTemplate} className="text-sm text-teal-700 hover:underline">
              Download a blank template
            </button>
            <p className="text-xs text-stone-500 mt-1">
              For costs that only exist on paper: fill this in (or have Claude fill it from the
              builder&apos;s PDF) and upload it here. One file can hold many suppliers and both
              houses — the <strong>Tag</strong> column decides which build each row goes to.
            </p>
          </div>
        </div>
      ) : isLedger ? (
        <>
          <div className="px-4 py-3 border-b border-stone-100 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Importing <strong>${ledgerTotal.toLocaleString()}</strong> as{" "}
              <strong>{ledgerRowCount}</strong> expense row{ledgerRowCount === 1 ? "" : "s"}
            </span>
            {ledger?.statedOutflows != null && (
              <span
                className={
                  Math.abs(ledger.statedOutflows - ledgerTotal) > 0.5
                    ? "text-amber-700"
                    : "text-green-700"
                }
              >
                File says outflows ${ledger.statedOutflows.toLocaleString()}
                {Math.abs(ledger.statedOutflows - ledgerTotal) > 0.5
                  ? ` — $${Math.abs(round2(ledger.statedOutflows - ledgerTotal)).toLocaleString()} difference`
                  : " — matches"}
              </span>
            )}
          </div>

          {perProject.length > 0 && (
            <div className="px-4 py-2 border-b border-stone-100 bg-stone-50 flex flex-wrap gap-1.5">
              {perProject.map((p) => (
                <span
                  key={p.id}
                  className="text-xs px-2 py-1 rounded bg-white border border-stone-200"
                >
                  {p.name}: ${p.amount.toLocaleString()}
                </span>
              ))}
            </div>
          )}

          <LedgerReview rows={ledgerRows} projects={projects} onChange={setLedgerRow} />
        </>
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
              hint={invoice?.invoiceNumber ? `Invoice ${invoice.invoiceNumber}` : undefined}
            />
          </div>

          <div className="px-4 py-3 border-b border-stone-100 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Counting <strong>{includedInvoice.length}</strong> of {invoiceRows.length} lines —{" "}
              <strong>${invoiceTotal.toLocaleString()}</strong>
            </span>
            {invoice?.statedTotal != null && (
              <span
                className={
                  Math.abs(invoice.statedTotal - invoiceTotal) > 0.5
                    ? "text-amber-700"
                    : "text-green-700"
                }
              >
                Invoice total ${invoice.statedTotal.toLocaleString()}
                {Math.abs(invoice.statedTotal - invoiceTotal) > 0.5
                  ? ` — $${Math.abs(round2(invoice.statedTotal - invoiceTotal)).toLocaleString()} not counted (tax, delivery or unticked lines)`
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
                {invoiceRows.map((r) => (
                  <tr
                    key={r.id}
                    className={`border-t border-stone-100 ${r.include ? "" : "bg-stone-50/70 text-stone-400"}`}
                  >
                    <td className="px-3 py-2 align-top">
                      <input
                        type="checkbox"
                        checked={r.include}
                        onChange={(e) => setInvoiceRow(r.id, { include: e.target.checked })}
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
                        onChange={(e) => setInvoiceRow(r.id, { category: e.target.value })}
                        disabled={!r.include}
                      />
                    </td>
                    <td className="px-3 py-2 text-right align-top">
                      <input
                        type="number"
                        step="0.01"
                        value={r.amount}
                        onChange={(e) => setInvoiceRow(r.id, { amount: Number(e.target.value) })}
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
              Will be added as {invoiceGroups.length} expense row
              {invoiceGroups.length === 1 ? "" : "s"}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {invoiceGroups.map((g) => (
                <span
                  key={g.category}
                  className="text-xs px-2 py-1 rounded bg-white border border-stone-200"
                >
                  {g.category.replace(/_/g, " ")} ${g.amount.toLocaleString()}
                </span>
              ))}
            </div>
          </div>
        </>
      )}

      {(invoice || ledger) && (
        <div className="px-4 py-3 border-t border-stone-100 flex flex-col-reverse sm:flex-row gap-2 justify-end">
          <button
            onClick={reset}
            className="px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
          >
            Choose a different file
          </button>
          <Button onClick={save} loading={saving} size="lg">
            {isLedger
              ? `Add ${ledgerRowCount} row${ledgerRowCount === 1 ? "" : "s"}`
              : `Add ${invoiceGroups.length} row${invoiceGroups.length === 1 ? "" : "s"} to ${projectName}`}
          </Button>
        </div>
      )}
    </div>
  );
}
