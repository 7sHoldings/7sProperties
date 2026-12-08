// Build cost vs money handed to the builder.
//
// `construction_expenses.entry_type` is added by
// supabase/v16-construction-entry-type.sql. Rows written before it have no
// value, and those are all costs — which is why an unknown value reads as
// 'cost' rather than throwing or disappearing.

export type EntryType = "cost" | "builder_payment";

export const ENTRY_TYPE_LABELS: Record<EntryType, string> = {
  cost: "Build cost",
  builder_payment: "Paid to builder",
};

export function entryTypeOf(row: any): EntryType {
  return row?.entry_type === "builder_payment" ? "builder_payment" : "cost";
}

export function isBuilderPayment(row: any): boolean {
  return entryTypeOf(row) === "builder_payment";
}

export type BuildTotals = {
  /** What the house cost: materials, labour, permits. */
  cost: number;
  /** Advances and draws handed to the builder. */
  paidToBuilder: number;
  /**
   * Paid minus cost. Positive means the builder holds money not yet spent;
   * negative means they have spent beyond what they have been given.
   */
  balance: number;
};

export function splitTotals(rows: any[]): BuildTotals {
  let cost = 0;
  let paidToBuilder = 0;
  for (const r of rows || []) {
    const amount = Number(r.amount) || 0;
    if (isBuilderPayment(r)) paidToBuilder += amount;
    else cost += amount;
  }
  return {
    cost: round2(cost),
    paidToBuilder: round2(paidToBuilder),
    balance: round2(paidToBuilder - cost),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
