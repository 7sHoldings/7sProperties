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

/**
 * Categories arrive from three places — the app's own chips (`materials`), a
 * typed-in custom name, and whatever an imported report called it ("Building
 * Materials"). Grouping on the raw string splits a trade in two, and the
 * display already strips underscores and capitalises, so "landscaping" and
 * "Landscaping" look identical while counting separately.
 *
 * This produces one label per trade, whatever spelling it arrived in.
 */
const CATEGORY_SYNONYMS: Record<string, string> = {
  // Same trade, different source.
  materials: "Building Materials",
  "building materials": "Building Materials",
  other: "Misc.",
  misc: "Misc.",
  "misc.": "Misc.",
  permits: "Permits",
  permit: "Permits",
  "builder permit": "Permits",
  labor: "Labor",
  labour: "Labor",
  hvac: "HVAC",
  "gc fee": "GC Fee",
  "windows doors": "Windows And Doors",
  "doors and trim": "Doors And Trim",
};

export function normalizeCategory(raw: string | null | undefined): string {
  const cleaned = String(raw || "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Uncategorised";

  const synonym = CATEGORY_SYNONYMS[cleaned.toLowerCase()];
  if (synonym) return synonym;

  // Title case, leaving words that are already capitalised alone so
  // "HVAC" and "Misc." survive.
  return cleaned
    .split(" ")
    .map((w) => (/[A-Z]/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}
