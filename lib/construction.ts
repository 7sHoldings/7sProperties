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

/**
 * Who actually handed over the money for a build cost.
 *
 * `construction_expenses.paid_by` is added by
 * supabase/v17-construction-paid-by.sql. Until that migration runs the column
 * is simply absent from a `select("*")`, so the value is inferred instead:
 * rows the importer wrote carry a note naming the file they came from, and a
 * builder's report is by definition what the builder paid. Everything else
 * reads as the owner's own spending, which is what a hand-entered row is.
 */
export type PaidBy = "owner" | "builder";

export const PAID_BY_LABELS: Record<PaidBy, string> = {
  owner: "Paid by me",
  builder: "Paid by builder",
};

export function paidByOf(row: any): PaidBy {
  if (row?.paid_by === "builder") return "builder";
  if (row?.paid_by === "owner") return "owner";
  // Column not there yet - fall back to where the row came from.
  return String(row?.notes || "").startsWith("Imported from") ? "builder" : "owner";
}

/**
 * True when a write failed only because `paid_by` is not in the database yet
 * -- the migration has not run, or PostgREST is still serving a stale schema.
 * The row itself is fine; it just has to go in without that one field.
 */
export function isMissingPaidBy(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const text = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`;
  if (code === "42703" || code === "PGRST204") return /paid_by/.test(text) || code === "PGRST204";
  return /paid_by/.test(text) && /(column|schema cache)/i.test(text);
}

/** As isMissingPaidBy, for the older entry_type column (v16). */
export function isMissingEntryType(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const text = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`;
  if (code === "42703" || code === "PGRST204") return /entry_type/.test(text) || code === "PGRST204";
  return /entry_type/.test(text) && /(column|schema cache)/i.test(text);
}

/**
 * Projects with their expense rows, carrying entry_type so a caller can tell
 * build cost from money handed to the builder. Falls back to the bare amount
 * where the column is not there yet: a page that reads every row as a cost is
 * wrong by the advances, but a page that fails to load shows the owner
 * nothing at all, which is worse.
 */
export async function selectProjectsWithExpenses(supabase: any, columns: string) {
  const first = await supabase
    .from("construction_projects")
    .select(`${columns}, construction_expenses(amount, entry_type)`);
  if (!first.error || !isMissingEntryType(first.error)) return first;
  return supabase
    .from("construction_projects")
    .select(`${columns}, construction_expenses(amount)`);
}

/**
 * Construction expense rows from a date onward, carrying entry_type where the
 * column exists. Same fallback reasoning as selectProjectsWithExpenses.
 */
export async function selectConstructionExpensesSince(supabase: any, since: string) {
  const first = await supabase
    .from("construction_expenses")
    .select("amount, expense_date, entry_type")
    .gte("expense_date", since);
  if (!first.error || !isMissingEntryType(first.error)) return first;
  return supabase
    .from("construction_expenses")
    .select("amount, expense_date")
    .gte("expense_date", since);
}

/** One line item inside a row the importer rolled up. */
export type ImportedLine = {
  date: string | null;
  description: string;
  amount: number | null;
};

/**
 * The importer groups a file's rows into one expense per trade and keeps the
 * individual charges as bullet lines in the notes, so "19 transactions —
 * Misc. $5,086.09" is the only thing on screen and the nineteen charges
 * behind it cannot be read. This parses them back out.
 *
 * A line looks like:
 *   • 2026-11-18 Lowes — two mirrors (half of shared charge) — $86.58
 * The description itself contains dashes, so the amount is taken from the end
 * and the date from the start, leaving whatever is between them untouched.
 */
export function importedLinesOf(row: any): ImportedLine[] {
  const notes = String(row?.notes || "");
  if (!notes.includes("•")) return [];
  const out: ImportedLine[] = [];
  for (const raw of notes.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("•")) continue;
    let rest = line.replace(/^•\s*/, "");

    let amount: number | null = null;
    const money = rest.match(/\s[—–-]\s\$(-?[\d,]+(?:\.\d{1,2})?)\s*$/);
    if (money && money.index !== undefined) {
      const parsed = Number(money[1].replace(/,/g, ""));
      if (Number.isFinite(parsed)) {
        amount = parsed;
        rest = rest.slice(0, money.index).trim();
      }
    }

    let date: string | null = null;
    const day = rest.match(/^(\d{4}-\d{2}-\d{2})\s+/);
    if (day) {
      date = day[1];
      rest = rest.slice(day[0].length);
    }

    const description = rest.trim();
    if (description || amount !== null) out.push({ date, description, amount });
  }
  return out;
}

export type BuildTotals = {
  /** Everything the project cost: the lot plus the build. */
  cost: number;
  /** The lot on its own. */
  landCost: number;
  /** The house on its own: materials, labour, permits. cost - landCost. */
  buildCost: number;
  /** Of that cost, what the builder paid for out of his advances. */
  builderPaidCost: number;
  /** Of that cost, what the owner bought directly. */
  ownerPaidCost: number;
  /** Advances and draws handed to the builder. */
  paidToBuilder: number;
  /**
   * Advances minus what the builder spent. Positive means he still holds
   * money; negative means he has spent beyond what he was given.
   *
   * The owner's own purchases are deliberately left out: they were never
   * funded by an advance, so counting them here would understate what the
   * builder is owed.
   */
  balance: number;
};

export function splitTotals(rows: any[]): BuildTotals {
  let builderPaidCost = 0;
  let ownerPaidCost = 0;
  let paidToBuilder = 0;
  let landCost = 0;
  for (const r of rows || []) {
    const amount = Number(r.amount) || 0;
    if (isBuilderPayment(r)) {
      paidToBuilder += amount;
      continue;
    }
    // The lot still counts toward what the project cost and toward who paid
    // for it; it is only held apart from the build.
    if (isLandCost(r)) landCost += amount;
    if (paidByOf(r) === "builder") builderPaidCost += amount;
    else ownerPaidCost += amount;
  }
  const cost = builderPaidCost + ownerPaidCost;
  return {
    cost: round2(cost),
    landCost: round2(landCost),
    buildCost: round2(cost - landCost),
    builderPaidCost: round2(builderPaidCost),
    ownerPaidCost: round2(ownerPaidCost),
    paidToBuilder: round2(paidToBuilder),
    balance: round2(paidToBuilder - builderPaidCost),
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
  // The lot. Not a trade, however it was spelled.
  land: "Land",
  lot: "Land",
  "lot cost": "Land",
  "land cost": "Land",
  "lot purchase": "Land",
};

/**
 * The lot is not a trade. Buying the ground is a one-off purchase that happens
 * before a hammer is lifted, and leaving it inside the build cost makes a
 * $30,851 lot read as $30,851 of materials -- it distorts the per-trade
 * breakdown and any comparison of what two houses cost to build.
 */
export function isLandCost(row: any): boolean {
  return !isBuilderPayment(row) && normalizeCategory(row?.category) === "Land";
}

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
