"use client";

import { useMemo, useState } from "react";
import {
  matchProjects,
  type LedgerImport,
  type LedgerRow,
  type ProjectRef,
} from "@/lib/ledgerImport";

export type Assignment = "skip" | "split" | string; // string = a project id

export type ReviewRow = LedgerRow & {
  include: boolean;
  assignment: Assignment;
  matched: ProjectRef[];
};

/** Each row's share of each build, once assignment and splitting are applied. */
export function expandAssignments(
  rows: ReviewRow[]
): Array<{ projectId: string; row: ReviewRow; amount: number }> {
  const out: Array<{ projectId: string; row: ReviewRow; amount: number }> = [];
  for (const row of rows) {
    if (!row.include || row.isInflow) continue;
    if (row.assignment === "skip") continue;
    if (row.assignment === "split") {
      const targets = row.matched.length > 0 ? row.matched : [];
      if (targets.length === 0) continue;
      // Split evenly, giving the rounding remainder to the first build so the
      // parts always add back to the original amount to the cent.
      const each = Math.floor((row.amount / targets.length) * 100) / 100;
      const remainder = Math.round((row.amount - each * targets.length) * 100) / 100;
      targets.forEach((t, i) => {
        out.push({
          projectId: t.id,
          row,
          amount: Math.round((each + (i === 0 ? remainder : 0)) * 100) / 100,
        });
      });
      continue;
    }
    out.push({ projectId: row.assignment, row, amount: row.amount });
  }
  return out;
}

/** Suggest where a row belongs from its tag, defaulting to the open project. */
export function suggestAssignment(matched: ProjectRef[], currentProjectId: string): Assignment {
  if (matched.length === 0) return currentProjectId;
  if (matched.length === 1) return matched[0].id;
  return "split";
}

export function buildReviewRows(
  ledger: LedgerImport,
  projects: ProjectRef[],
  currentProjectId: string
): ReviewRow[] {
  return ledger.rows.map((r) => {
    const matched = matchProjects(r.tag, projects);
    return {
      ...r,
      matched,
      include: !r.isInflow,
      assignment: r.isInflow ? "skip" : suggestAssignment(matched, currentProjectId),
    };
  });
}

type Props = {
  rows: ReviewRow[];
  projects: ProjectRef[];
  onChange: (index: number, patch: Partial<ReviewRow>) => void;
};

export default function LedgerReview({ rows, projects, onChange }: Props) {
  const [showInflows, setShowInflows] = useState(false);
  const visible = useMemo(
    () => rows.filter((r) => showInflows || !r.isInflow),
    [rows, showInflows]
  );
  const inflowCount = rows.filter((r) => r.isInflow).length;

  return (
    <>
      {inflowCount > 0 && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-sm text-amber-900 flex items-center justify-between gap-3">
          <span>
            <strong>{inflowCount}</strong> row{inflowCount === 1 ? "" : "s"} are money coming in
            (loan draws, refunds) and are excluded from build cost.
          </span>
          <button
            onClick={() => setShowInflows((v) => !v)}
            className="underline whitespace-nowrap"
          >
            {showInflows ? "Hide them" : "Show them"}
          </button>
        </div>
      )}

      <div className="max-h-96 overflow-y-auto">
        <table className="w-full text-sm">
          <thead className="bg-stone-50 sticky top-0">
            <tr>
              <th className="w-10 px-3 py-2"></th>
              <th className="text-left px-3 py-2 font-medium w-24">Date</th>
              <th className="text-left px-3 py-2 font-medium">Payee / memo</th>
              <th className="text-left px-3 py-2 font-medium w-36">Category</th>
              <th className="text-left px-3 py-2 font-medium w-36">Counts as</th>
              <th className="text-left px-3 py-2 font-medium w-44">Goes to</th>
              <th className="text-right px-3 py-2 font-medium w-28">Amount</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => {
              const muted = r.isInflow || !r.include || r.assignment === "skip";
              return (
                <tr
                  key={r.index}
                  className={`border-t border-stone-100 ${muted ? "bg-stone-50/70 text-stone-400" : ""}`}
                >
                  <td className="px-3 py-2 align-top">
                    <input
                      type="checkbox"
                      checked={r.include && !r.isInflow}
                      disabled={r.isInflow}
                      onChange={(e) => onChange(r.index, { include: e.target.checked })}
                      className="mt-1"
                    />
                  </td>
                  <td className="px-3 py-2 align-top whitespace-nowrap">{r.date || "—"}</td>
                  <td className="px-3 py-2">
                    <div className={muted ? "line-through" : "font-medium"}>
                      {r.description || "—"}
                    </div>
                    {r.memo && <div className="text-xs text-stone-500">{r.memo}</div>}
                    {r.isInflow && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                        money in — not a cost
                      </span>
                    )}
                    {r.needsReview && !r.isInflow && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                        counted as a cost — wording reads like money in, check it
                      </span>
                    )}
                    {r.tag && <div className="text-xs text-stone-400 mt-0.5">tag: {r.tag}</div>}
                  </td>
                  <td className="px-3 py-2 align-top">
                    <input
                      value={r.category}
                      onChange={(e) => onChange(r.index, { category: e.target.value })}
                      disabled={muted || r.entryType === "builder_payment"}
                      placeholder={r.entryType === "builder_payment" ? "—" : "Uncategorised"}
                      className="w-full px-2 py-1 text-sm border border-stone-200 rounded disabled:bg-stone-50"
                    />
                  </td>
                  <td className="px-3 py-2 align-top">
                    <select
                      value={r.entryType}
                      onChange={(e) =>
                        onChange(r.index, {
                          entryType: e.target.value as ReviewRow["entryType"],
                        })
                      }
                      disabled={muted}
                      className="w-full px-2 py-1 text-sm border border-stone-200 rounded bg-white disabled:bg-stone-50"
                    >
                      <option value="cost">Build cost</option>
                      <option value="builder_payment">Paid to builder</option>
                    </select>
                  </td>
                  <td className="px-3 py-2 align-top">
                    <select
                      value={r.assignment}
                      onChange={(e) => onChange(r.index, { assignment: e.target.value })}
                      disabled={r.isInflow || !r.include}
                      className="w-full px-2 py-1 text-sm border border-stone-200 rounded bg-white disabled:bg-stone-50"
                    >
                      {r.matched.length > 1 && (
                        <option value="split">
                          Split {r.matched.length} ways
                        </option>
                      )}
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                      <option value="skip">Don&apos;t import</option>
                    </select>
                  </td>
                  <td className="px-3 py-2 text-right align-top">
                    <input
                      type="number"
                      step="0.01"
                      value={r.amount}
                      onChange={(e) => onChange(r.index, { amount: Number(e.target.value) })}
                      disabled={muted}
                      className="w-24 px-2 py-1 text-sm text-right border border-stone-200 rounded disabled:bg-stone-50"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
