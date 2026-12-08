"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Download, FileUp, Loader2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import Button from "@/components/ui/Button";
import {
  TEMPLATE_HEADERS,
  round2,
  type LedgerImport,
  type ProjectRef,
} from "@/lib/ledgerImport";
import LedgerReview, {
  buildReviewRows,
  expandAssignments,
  type ReviewRow,
} from "@/components/LedgerReview";

type Props = {
  projectId: string;
  projectName: string;
};

const TEMPLATE_FILENAME = "build-costs-template.csv";

export default function ConstructionInvoiceImport({ projectId, projectName }: Props) {
  const supabase = createClient();
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [projects, setProjects] = useState<ProjectRef[]>([]);
  const [ledger, setLedger] = useState<LedgerImport | null>(null);
  const [rows, setRows] = useState<ReviewRow[]>([]);

  // Other builds are needed so a tagged cost reaches the right house.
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

  /** The tags this owner's builds answer to, for the template and the prompt. */
  const tagExamples = useMemo(() => {
    const names = projects.map((p) => p.propertyName || p.name).filter(Boolean);
    return names.length ? names : [projectName];
  }, [projects, projectName]);

  const promptText = useMemo(() => {
    const single = tagExamples[0];
    const other = tagExamples[1];
    const shared = other ? `"${single} and ${other}"` : `"${single}"`;
    return [
      "Fill in the attached build-cost template from the construction document I'm sending with it.",
      "",
      "Rules:",
      `- Keep the header row exactly as it is: ${TEMPLATE_HEADERS.join(", ")}. Do not add, rename or reorder columns.`,
      "- One row per transaction.",
      "- Date: YYYY-MM-DD.",
      "- Description: the supplier or payee. Memo: what it was for.",
      "- Category: use the category shown in the document, in its own wording.",
      `- Tag: which house the cost belongs to — ${tagExamples
        .map((t) => `"${t}"`)
        .join(", ")}${other ? `, or ${shared} if it covers both` : ""}.`,
      "- Amount: costs as negative numbers, e.g. -4250.00",
      "- Do NOT include loan draws, deposits, transfers in, or refunds. Only money spent on the build.",
      "- Keep the final TOTAL OUTFLOWS row and set it to the document's own outflow total, so the upload can check nothing was missed.",
      "",
      "Return it as a CSV file I can download.",
    ].join("\n");
  }, [tagExamples]);

  function downloadTemplate() {
    const today = new Date().toISOString().slice(0, 10);
    const a1 = tagExamples[0] || projectName;
    const a2 = tagExamples[1] || a1;
    const data = [
      [...TEMPLATE_HEADERS],
      [today, "1001", "Main Street Lumber", "framing pack", "Framing", a1, "-4250.00"],
      [today, "", "International Plumbing", "rough ins", "Plumbing", a2, "-9860.00"],
      [today, "", "Copley Surveying", "form surveys", "Misc.", `${a1} and ${a2}`, "-600.00"],
      ["", "", "TOTAL OUTFLOWS", "", "", "", "-14710.00"],
    ];
    const csv = data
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
    a.download = TEMPLATE_FILENAME;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Template downloaded — fill it in, then upload it below");
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(promptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Could not copy — select the text and copy it manually");
    }
  }

  function reset() {
    setFile(null);
    setLedger(null);
    setRows([]);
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
        toast.error(data.error || "Could not read that file", { duration: 10000 });
        reset();
        return;
      }
      const led = data as LedgerImport;
      setLedger(led);
      setRows(buildReviewRows(led, projects, projectId));
    } catch {
      toast.error("Could not reach the server to read that file");
      reset();
    } finally {
      setReading(false);
    }
  }

  const assignments = useMemo(() => expandAssignments(rows), [rows]);
  const total = useMemo(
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
  const rowCount = useMemo(
    () =>
      new Set(assignments.map((a) => `${a.projectId}|${a.row.category || "Uncategorised"}`)).size,
    [assignments]
  );

  function setRow(index: number, patch: Partial<ReviewRow>) {
    setRows((prev) => prev.map((r) => (r.index === index ? { ...r, ...patch } : r)));
  }

  async function save() {
    if (assignments.length === 0) {
      toast.error("Nothing is assigned to a build");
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

      // One expense per build per category, with the lines kept in the notes.
      const buckets = new Map<
        string,
        { projectId: string; category: string; rows: typeof assignments }
      >();
      for (const a of assignments) {
        const category = a.row.category.trim() || "other";
        const key = `${a.projectId}|${category}`;
        const bucket = buckets.get(key) || { projectId: a.projectId, category, rows: [] };
        bucket.rows.push(a);
        buckets.set(key, bucket);
      }

      const fallbackDate = new Date().toISOString().slice(0, 10);
      const payload = Array.from(buckets.values()).map((b) => {
        const amount = round2(b.rows.reduce((s, r) => s + r.amount, 0));
        const dates = b.rows.map((r) => r.row.date).filter(Boolean).sort() as string[];
        const notes = b.rows
          .map((r) => {
            const share = r.row.assignment === "split" ? " (split share)" : "";
            return `• ${r.row.date || ""} ${r.row.description}${
              r.row.memo ? ` — ${r.row.memo}` : ""
            } — $${r.amount.toFixed(2)}${share}`;
          })
          .join("\n");
        return {
          owner_id: user.id,
          project_id: b.projectId,
          expense_date: dates[dates.length - 1] || fallbackDate,
          amount,
          category: b.category,
          description: `${b.rows.length} transaction${b.rows.length === 1 ? "" : "s"} — ${b.category}`,
          vendor: null,
          notes: `Imported from ${file?.name || "the build-cost template"}\n${notes}`,
        };
      });

      const { data: created, error } = await supabase
        .from("construction_expenses")
        .insert(payload)
        .select("id, amount");
      if (error) {
        toast.error(error.message);
        return;
      }

      // File the source against the largest row it produced, so it is reachable
      // from the expenses panel rather than orphaned in storage.
      if (file && created && created.length > 0) {
        try {
          const largest = [...created].sort((a, b) => Number(b.amount) - Number(a.amount))[0];
          const path = `${user.id}/construction_expense/${largest.id}/${Date.now()}-${file.name}`;
          const { error: upErr } = await supabase.storage
            .from("documents")
            .upload(path, file, { contentType: file.type || "text/csv" });
          if (upErr) throw upErr;
          await supabase.from("documents").insert({
            owner_id: user.id,
            construction_expense_id: largest.id,
            construction_project_id: projectId,
            document_type: "receipt",
            file_name: file.name,
            file_path: path,
            file_size: file.size,
            mime_type: file.type || "text/csv",
            notes: `Imported source — ${payload.length} expense row${payload.length === 1 ? "" : "s"} created from it`,
          });
        } catch {
          toast.warning("Expenses added, but the file itself could not be stored");
        }
      }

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

      {!ledger ? (
        <div className="p-4 sm:p-5 space-y-5">
          {/* Step 1 */}
          <Step n={1} title="Download the blank template">
            <button
              onClick={downloadTemplate}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm bg-teal-700 text-white rounded-md hover:bg-teal-800"
            >
              <Download className="w-4 h-4" />
              Download template
            </button>
            <p className="text-xs text-stone-500 mt-2">
              This is the only file this page accepts. Its columns are{" "}
              <span className="font-mono">{TEMPLATE_HEADERS.join(", ")}</span>.
            </p>
          </Step>

          {/* Step 2 */}
          <Step n={2} title="Have Claude fill it in from your document">
            <p className="text-xs text-stone-500 mb-2">
              Give Claude your builder&apos;s PDF, CSV or Excel file <em>together with</em> the
              blank template, and paste this prompt. A scanned or photographed document is fine —
              Claude can read it.
            </p>
            <div className="relative">
              <pre className="text-xs bg-stone-50 border border-stone-200 rounded-md p-3 pr-20 whitespace-pre-wrap font-mono max-h-48 overflow-y-auto">
                {promptText}
              </pre>
              <button
                onClick={copyPrompt}
                className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-1 text-xs bg-white border border-stone-200 rounded hover:bg-stone-50"
              >
                {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </Step>

          {/* Step 3 */}
          <Step n={3} title="Upload the filled template here">
            <input
              ref={inputRef}
              type="file"
              accept=".csv,.tsv,.txt,.xlsx,.xlsm,text/csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFile(f);
              }}
            />
            <button
              onClick={() => inputRef.current?.click()}
              disabled={reading}
              className="inline-flex items-center gap-2 px-3 py-2 text-sm border border-stone-300 rounded-md hover:bg-stone-50 disabled:opacity-60"
            >
              {reading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <FileUp className="w-4 h-4" />
              )}
              {reading ? "Checking the file..." : "Upload filled template"}
            </button>
            <p className="text-xs text-stone-500 mt-2">
              CSV or Excel, up to 10 MB. Anything that isn&apos;t this template is refused, so a
              wrong file can never land in your build costs.
            </p>
          </Step>
        </div>
      ) : (
        <>
          <div className="px-4 py-3 border-b border-stone-100 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Importing <strong>${total.toLocaleString()}</strong> as <strong>{rowCount}</strong>{" "}
              expense row{rowCount === 1 ? "" : "s"}
            </span>
            {ledger.statedOutflows != null && (
              <span
                className={
                  Math.abs(ledger.statedOutflows - total) > 0.5
                    ? "text-amber-700"
                    : "text-green-700"
                }
              >
                Template says outflows ${ledger.statedOutflows.toLocaleString()}
                {Math.abs(ledger.statedOutflows - total) > 0.5
                  ? ` — $${Math.abs(round2(ledger.statedOutflows - total)).toLocaleString()} difference, check before saving`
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

          <LedgerReview rows={rows} projects={projects} onChange={setRow} />

          <div className="px-4 py-3 border-t border-stone-100 flex flex-col-reverse sm:flex-row gap-2 justify-end">
            <button
              onClick={reset}
              className="px-4 py-2 text-sm border border-stone-200 rounded-md hover:bg-stone-50"
            >
              Choose a different file
            </button>
            <Button onClick={save} loading={saving} size="lg">
              Add {rowCount} row{rowCount === 1 ? "" : "s"}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <div className="shrink-0 w-6 h-6 rounded-full bg-teal-700 text-white text-xs font-medium flex items-center justify-center">
        {n}
      </div>
      <div className="min-w-0 flex-1">
        <div className="font-medium text-sm mb-1.5">{title}</div>
        {children}
      </div>
    </div>
  );
}
