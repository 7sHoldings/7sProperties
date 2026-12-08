"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Download, FileUp, Loader2, X } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import Button from "@/components/ui/Button";
import { isMissingPaidBy } from "@/lib/construction";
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

/** What a pending import would re-create that the build already holds. */
type ClashReport = {
  rows: number;
  amount: number;
  /** Which earlier file those rows came from, where the notes still say. */
  files: string[];
  /** The lookup itself failed, so "no clashes" would be a guess. */
  checkFailed: boolean;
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
  const [knownCategories, setKnownCategories] = useState<string[]>([]);
  const [projectSpent, setProjectSpent] = useState<number | null>(null);
  // One file comes from one place: a builder's report is what he paid for, a
  // stack of till receipts is what the owner paid for. Asking once beats a
  // column in the template that every row has to repeat.
  const [costsPaidBy, setCostsPaidBy] = useState<"owner" | "builder">("builder");
  // Rows this file would create that the build already has. Nothing is written
  // while this is non-empty unless the owner says so explicitly.
  const [clashes, setClashes] = useState<ClashReport | null>(null);
  const [overrideClash, setOverrideClash] = useState(false);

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

    // The categories already in use, so a receipt that carries none is filed
    // under the same names as everything else instead of inventing new ones.
    supabase
      .from("construction_expenses")
      .select("category, amount, project_id")
      .then(({ data }) => {
        const rowsIn = (data || []) as any[];
        const seen = new Map<string, number>();
        for (const r of rowsIn) {
          const c = String(r.category || "").trim();
          if (c) seen.set(c, (seen.get(c) || 0) + 1);
        }
        setKnownCategories(
          Array.from(seen.entries())
            .sort((a, b) => b[1] - a[1])
            .map(([c]) => c)
        );
        setProjectSpent(
          rowsIn
            .filter((r) => r.project_id === projectId)
            .reduce((s, r) => s + Number(r.amount), 0)
        );
      });
  }, [open, projectId]);

  /** The tags this owner's builds answer to, for the template and the prompt. */
  const tagExamples = useMemo(() => {
    const names = projects.map((p) => p.propertyName || p.name).filter(Boolean);
    return names.length ? names : [projectName];
  }, [projects, projectName]);

  /**
   * One prompt for every kind of source — an accounting report, supplier
   * invoices, or a pile of receipt photos. Keeping it to a single prompt means
   * there is nothing to pick between and nothing to get wrong.
   */
  const promptText = useMemo(() => {
    const other = tagExamples[1];
    const shared = other ? `"${tagExamples[0]} and ${other}"` : `"${tagExamples[0]}"`;
    const categoryRule = knownCategories.length
      ? `- Category: if the document shows one, use its wording. If it doesn't — receipts usually don't — choose the closest of the ones I already use: ${knownCategories.join(", ")}.`
      : "- Category: if the document shows one, use its wording. If it doesn't, use a short trade name such as Plumbing, Roof, Paint, Building Materials.";

    return [
      "Fill in the attached build-cost template from the documents I'm sending with it.",
      "",
      "The documents may be an accounting report, supplier invoices, or photos of till receipts — possibly several at once. Handle whichever I send, and put them all in the one template.",
      "",
      "Rules:",
      `- Keep the header row exactly as it is: ${TEMPLATE_HEADERS.join(", ")}. Do not add, rename or reorder columns.`,
      "- One row per transaction. For a till receipt that means one row for the whole receipt, using the total actually paid including tax — not one row per item on it.",
      "- Date: YYYY-MM-DD, the date on the document.",
      "- Description: the shop or supplier. Memo: what was bought.",
      "- Num: the receipt or invoice number if there is one, otherwise leave it blank.",
      categoryRule,
      `- Tag: which house the cost belongs to — ${tagExamples
        .map((t) => `"${t}"`)
        .join(", ")}${other ? `, or ${shared} when it genuinely covers both` : ""}.`,
      ...(other
        ? [
            "- Read the memo, not just the tag, when deciding the house. A report may tag every row to both houses while the memo says which one it was for — \"505 exterior\", \"interior paint 503\", \"503 trim out\". The memo wins.",
            "- If the same supplier, memo and amount appears twice on the same date, that is normally one charge per house. Tag both: splitting it evenly gives the same answer, and it avoids inventing which house got which.",
          ]
        : []),
      "- Amount: costs as negative numbers, e.g. -4250.00",
      "- Type: leave it as \"Build cost\" for anything spent on the house. Use \"Paid to builder\" for an advance or draw I handed to the builder — that is money I gave him, not what the house cost, and it is kept in its own section.",
      "- A supplier's own progress payment (\"JDA Cabinets — draw\") is a Build cost, not a payment to the builder. The distinction is who received it: my builder, or a supplier.",
      "- Do NOT include money coming IN — loan draws the builder received from the bank, deposits, transfers in, or refunds.",
      "- Keep the final TOTAL OUTFLOWS row and set it to the total of every row you added, so the upload can check nothing was missed.",
      "- Do not guess. If a figure is unreadable, or you can't tell which house a cost belongs to, leave that row out and list it at the end of your reply so I can tell you.",
      "",
      ...(other
        ? [
            "If the document covers more than one house, give me one CSV per house: put each house's own charges in its file at the full amount, and halve every shared charge between them, to the cent, so the files add back to the document's total exactly.",
            "",
          ]
        : []),
      "Return it as a CSV file I can download.",
    ].join("\n");
  }, [tagExamples, knownCategories]);

  function downloadTemplate() {
    const today = new Date().toISOString().slice(0, 10);
    const a1 = tagExamples[0] || projectName;
    const a2 = tagExamples[1] || a1;
    const data = [
      [...TEMPLATE_HEADERS, "Type"],
      [today, "1001", "Main Street Lumber", "framing pack", "Framing", a1, "-4250.00", "Build cost"],
      [today, "", "International Plumbing", "rough ins", "Plumbing", a2, "-9860.00", "Build cost"],
      [today, "", "Copley Surveying", "form surveys", "Misc.", `${a1} and ${a2}`, "-600.00", "Build cost"],
      [today, "", "Advance to builder", "draw #1", "", a1, "-25000.00", "Paid to builder"],
      ["", "", "TOTAL OUTFLOWS", "", "", "", "-39710.00", ""],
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
    setClashes(null);
    setOverrideClash(false);
    if (inputRef.current) inputRef.current.value = "";
  }

  async function handleFile(picked: File) {
    setReading(true);
    setFile(picked);
    setClashes(null);
    setOverrideClash(false);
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
  const costAssignments = useMemo(
    () => assignments.filter((a) => a.row.entryType === "cost"),
    [assignments]
  );
  const paymentAssignments = useMemo(
    () => assignments.filter((a) => a.row.entryType === "builder_payment"),
    [assignments]
  );
  const costTotal = useMemo(
    () => round2(costAssignments.reduce((s, a) => s + a.amount, 0)),
    [costAssignments]
  );
  const paymentTotal = useMemo(
    () => round2(paymentAssignments.reduce((s, a) => s + a.amount, 0)),
    [paymentAssignments]
  );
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
      new Set(
        costAssignments.map((a) => `${a.projectId}|${a.row.category || "Uncategorised"}`)
      ).size + paymentAssignments.length,
    [costAssignments, paymentAssignments]
  );

  /**
   * A second upload of the same report is the easy mistake to make, and it is
   * invisible afterwards: the totals simply double. So before writing, ask the
   * database which of these rows it already holds -- matched on build, date,
   * amount and description, which survives the file being renamed.
   */
  async function findClashes(
    candidates: { project_id: string; expense_date: string; amount: number; description: string }[]
  ): Promise<ClashReport> {
    const projectIds = Array.from(new Set(candidates.map((c) => c.project_id)));
    const { data, error } = await supabase
      .from("construction_expenses")
      .select("project_id, expense_date, amount, description, notes")
      .in("project_id", projectIds);
    if (error) {
      // Never block a legitimate import on a failed lookup, but do not claim
      // the file is clean either.
      return { rows: 0, amount: 0, files: [], checkFailed: true };
    }
    const key = (r: any) =>
      `${r.project_id}|${r.expense_date}|${Number(r.amount).toFixed(2)}|${String(r.description).trim()}`;
    const existing = new Map<string, any>();
    (data || []).forEach((r) => existing.set(key(r), r));

    let rowsHit = 0;
    let amount = 0;
    const files = new Set<string>();
    for (const c of candidates) {
      const hit = existing.get(key(c));
      if (!hit) continue;
      rowsHit += 1;
      amount += Number(c.amount) || 0;
      const first = String(hit.notes || "").split("\n")[0];
      if (first.startsWith("Imported from ")) files.add(first.slice("Imported from ".length));
    }
    return { rows: rowsHit, amount: round2(amount), files: Array.from(files), checkFailed: false };
  }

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
      for (const a of costAssignments) {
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
          entry_type: "cost",
          paid_by: costsPaidBy,
          expense_date: dates[dates.length - 1] || fallbackDate,
          amount,
          category: b.category,
          description: `${b.rows.length} transaction${b.rows.length === 1 ? "" : "s"} — ${b.category}`,
          vendor: null,
          notes: `Imported from ${file?.name || "the build-cost template"}\n${notes}`,
        };
      });

      // Payments to the builder stay one row per transaction: there are few of
      // them, and the date and amount of each is the whole point.
      const paymentPayload = paymentAssignments.map((a) => ({
        owner_id: user.id,
        project_id: a.projectId,
        entry_type: "builder_payment",
        // Handing money over is the owner paying, whoever spends it later.
        paid_by: "owner",
        expense_date: a.row.date || fallbackDate,
        amount: a.amount,
        category: "builder_payment",
        description: a.row.description || "Payment to builder",
        vendor: null,
        notes: [a.row.memo, `Imported from ${file?.name || "the build-cost template"}`]
          .filter(Boolean)
          .join("\n"),
      }));

      const report = await findClashes([...payload, ...paymentPayload]);
      if (report.rows > 0 && !overrideClash) {
        setClashes(report);
        toast.error("This looks like it has been imported already — nothing was saved");
        return;
      }
      if (report.checkFailed) {
        toast.warning("Could not check for duplicates; compare the totals after saving.");
      }

      let { data: created, error } = await supabase
        .from("construction_expenses")
        .insert([...payload, ...paymentPayload])
        .select("id, amount");
      if (error && isMissingPaidBy(error)) {
        // paid_by is newer than some deployments. Import the rows anyway --
        // losing a whole file over one field would be the worse outcome.
        const strip = ({ paid_by, ...rest }: any) => rest;
        ({ data: created, error } = await supabase
          .from("construction_expenses")
          .insert([...payload.map(strip), ...paymentPayload.map(strip)])
          .select("id, amount"));
        if (!error) toast.warning("Imported, but 'who paid' needs migration v17 applied.");
      }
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

      const n = payload.length + paymentPayload.length;
      toast.success(
        `Added ${n} row${n === 1 ? "" : "s"} — $${costTotal.toLocaleString()} build cost` +
          (paymentTotal > 0 ? `, $${paymentTotal.toLocaleString()} paid to builder` : "")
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
              Attach the blank template <em>together with</em> whatever you have — a builder&apos;s
              report, supplier invoices, or photos of till receipts, several at once — and paste
              this prompt. Scans and phone photos are fine; Claude reads those too.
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
            {projectSpent !== null && projectSpent > 0 && (
              <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 mt-2">
                {projectName} already has <strong>${projectSpent.toLocaleString()}</strong>{" "}
                recorded. Nothing here checks for receipts you have entered before, so leave out
                anything already in the list below.
              </p>
            )}
          </Step>
        </div>
      ) : (
        <>
          <div className="px-4 py-3 border-b border-stone-100 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span>
              Build cost <strong>${costTotal.toLocaleString()}</strong>
              {paymentTotal > 0 && (
                <>
                  {" · "}paid to builder{" "}
                  <strong>${paymentTotal.toLocaleString()}</strong>
                </>
              )}{" "}
              — {rowCount} row{rowCount === 1 ? "" : "s"}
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

          {clashes && clashes.rows > 0 && (
            <div className="px-4 py-3 border-b border-rose-200 bg-rose-50">
              <div className="text-sm font-medium text-rose-900">
                Already imported — nothing was saved
              </div>
              <p className="text-sm text-rose-800 mt-1">
                {clashes.rows} of these {rowCount} row{rowCount === 1 ? "" : "s"} are already in
                this build, worth ${clashes.amount.toLocaleString()}
                {clashes.files.length > 0 && <> (from {clashes.files.join(", ")})</>}. Saving again
                would count that money twice.
              </p>
              <label className="flex items-start gap-2 mt-2 text-sm text-rose-900">
                <input
                  type="checkbox"
                  checked={overrideClash}
                  onChange={(e) => setOverrideClash(e.target.checked)}
                  className="mt-0.5 rounded border-rose-300"
                />
                <span>
                  These really are separate charges that happen to match — add them anyway
                </span>
              </label>
            </div>
          )}

          <div className="px-4 py-3 border-b border-stone-100">
            <div className="text-xs font-medium text-stone-600 mb-1.5">
              Who paid for the costs in this file?
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["builder", "The builder paid"],
                  ["owner", "I paid myself"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setCostsPaidBy(value)}
                  className={`text-xs px-3 py-1.5 rounded-full border ${
                    costsPaidBy === value
                      ? "bg-teal-700 text-white border-teal-700"
                      : "bg-white text-stone-700 border-stone-200 hover:bg-stone-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="text-xs text-stone-500 mt-1.5">
              {costsPaidBy === "builder"
                ? "A report from the builder — these come out of the advances you gave him."
                : "Your own receipts — these were never covered by the advances."}
            </p>
          </div>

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
