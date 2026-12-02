// Payment type helpers.
//
// `payments.payment_type` is added by supabase/v13-payment-type.sql. The app
// must keep working whether or not that migration has been run yet: a query
// that names a column the database doesn't have fails outright, and silently
// turning that failure into an empty list makes real payment history look
// deleted. Everything here exists so that never happens again.

export type PaymentType = "rent" | "deposit" | "prorated";

export const PAYMENT_TYPE_LABELS: Record<PaymentType, string> = {
  rent: "Rent",
  deposit: "Deposit",
  prorated: "Prorated",
};

/** Rows written before v13 have no payment_type — those are all rent. */
export function paymentTypeOf(row: any): PaymentType {
  const value = row?.payment_type;
  return value === "deposit" || value === "prorated" ? value : "rent";
}

export function paymentTypeLabel(row: any): string {
  return PAYMENT_TYPE_LABELS[paymentTypeOf(row)];
}

export function isDepositPayment(row: any): boolean {
  return paymentTypeOf(row) === "deposit";
}

/** A part-month payment. Still rent income — only the amount is short. */
export function isProratedPayment(row: any): boolean {
  return paymentTypeOf(row) === "prorated";
}

/**
 * Rent income — what counts toward rent collection, income, and cashflow.
 * Prorated rent belongs here: a short month is still earned rent. Only a
 * deposit is excluded, because that money is held for the tenant.
 */
export function rentOnly<T>(rows: T[]): T[] {
  return rows.filter((r) => !isDepositPayment(r));
}

export type Proration = {
  /** Days covered, inclusive of both ends. */
  days: number;
  daysInMonth: number;
  dailyRate: number;
  /** Rent owed for the short month, rounded to cents. */
  amount: number;
};

/** Parse yyyy-MM-dd as a local date — never `new Date(str)`, which is UTC. */
function localDate(value: string): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function daysInMonthOf(year: number, month1to12: number): number {
  return new Date(year, month1to12, 0).getDate();
}

/**
 * Rent for a part month: the month's daily rate times the days covered.
 *
 * The daily rate uses the real length of that month, so a day in February is
 * worth more than a day in March — the tenant still pays one month's rent for
 * a whole month either way. The period is clamped to the month it starts in.
 */
export function computeProration(
  monthlyRent: number,
  periodStart: string,
  periodEnd: string
): Proration | null {
  const start = localDate(periodStart);
  const end = localDate(periodEnd);
  if (!start || !end || !(monthlyRent > 0)) return null;
  if (end < start) return null;

  const year = start.getFullYear();
  const month = start.getMonth(); // 0-based
  const daysInMonth = daysInMonthOf(year, month + 1);
  const monthEnd = new Date(year, month, daysInMonth);
  const clampedEnd = end > monthEnd ? monthEnd : end;

  const MS_PER_DAY = 24 * 60 * 60 * 1000;
  // Both ends count: the 12th to the 30th is 19 days of occupancy.
  const days =
    Math.round((clampedEnd.getTime() - start.getTime()) / MS_PER_DAY) + 1;
  if (days < 1) return null;

  const dailyRate = monthlyRent / daysInMonth;
  // A whole month is the full rent, never the rounded daily rate times days.
  const raw = days >= daysInMonth ? monthlyRent : dailyRate * days;
  return {
    days,
    daysInMonth,
    dailyRate,
    amount: Math.round(raw * 100) / 100,
  };
}

/**
 * Rent owed for one lease-month. A prorated payment carries the agreed short
 * rent; anything else means the full monthly amount is owed.
 */
export function expectedRentForMonth(monthlyRent: number, rows: any[]): number {
  const stated = rows
    .filter((r) => isProratedPayment(r) && r?.prorated_rent != null)
    .map((r) => Number(r.prorated_rent))
    .filter((n) => Number.isFinite(n) && n > 0);
  // Several prorated rows for one month are instalments against the same
  // short rent, not separate rents — take the largest, never the sum.
  return stated.length > 0 ? Math.max(...stated) : Number(monthlyRent);
}

/**
 * True when a query failed *only* because payments.payment_type isn't there
 * yet — the migration hasn't been run, or PostgREST's schema cache is stale.
 * Any other error is a real error and is never swallowed.
 */
export function isMissingPaymentTypeColumn(error: any): boolean {
  return isMissingColumn(error, ["payment_type"]);
}

/**
 * True when a query failed only because one of the named columns isn't in the
 * database yet. Any other error is real and is never swallowed.
 */
export function isMissingColumn(error: any, columns: string[]): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const text = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`;
  if (!columns.some((c) => new RegExp(c, "i").test(text))) return false;
  // 42703 = undefined_column, PGRST204 = column missing from the schema cache
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /does not exist|schema cache/i.test(text)
  );
}

/**
 * Run the first query that the database can actually answer.
 *
 * Each attempt names more columns than the next, so a database missing a
 * recent migration quietly drops to the older shape instead of returning
 * nothing. Rows are always returned; a failure that isn't a missing column
 * stops the chain and is reported.
 */
export async function selectPaymentsWithFallback<T = any>(
  attempts: Array<() => PromiseLike<{ data: any; error: any }>>,
  columns: string[]
): Promise<{ rows: T[]; usedAttempt: number; error: any }> {
  for (let i = 0; i < attempts.length; i++) {
    const res = await attempts[i]();
    if (!res.error) return { rows: (res.data || []) as T[], usedAttempt: i, error: null };
    const isLast = i === attempts.length - 1;
    if (isLast || !isMissingColumn(res.error, columns)) {
      console.error("[payments] query failed", res.error);
      return { rows: [], usedAttempt: i, error: res.error };
    }
  }
  return { rows: [], usedAttempt: -1, error: null };
}

/**
 * True when a write was rejected because the database's payment_type CHECK
 * doesn't allow the value yet — v13 is applied but v14 (which adds
 * 'prorated') is not. The value is never quietly changed to one that would
 * pass; the caller reports this instead.
 */
export function isPaymentTypeNotAllowed(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const text = `${error.message || ""} ${error.details || ""} ${error.hint || ""}`;
  // 23514 = check_violation
  return code === "23514" && /payment_type/i.test(text);
}

// The Supabase client infers a row type from the literal select string, and a
// select that varies with `withType` defeats that inference. Rows come back as
// `any` here; callers read them through paymentTypeOf() and the page's own
// types, exactly as they did before.
type QueryResult = { data: any; error: any };

/**
 * Run a payments query that mentions payment_type, retrying without the column
 * if the database doesn't have it yet. Pre-v13 every payment is rent, so the
 * fallback rows are complete and correct — callers classify with
 * paymentTypeOf(), which reads a missing value as rent.
 *
 * Returns the rows plus `missingColumn` so a page can tell the user the
 * migration is outstanding instead of just showing less.
 */
export async function selectPaymentsWithStatus<T = any>(
  build: (withType: boolean) => PromiseLike<QueryResult>
): Promise<{ rows: T[]; missingColumn: boolean; error: any }> {
  const res = await build(true);
  if (!res.error) return { rows: res.data || [], missingColumn: false, error: null };

  if (isMissingPaymentTypeColumn(res.error)) {
    const fallback = await build(false);
    if (fallback.error) {
      console.error("[payments] query failed", fallback.error);
      return { rows: [], missingColumn: true, error: fallback.error };
    }
    return { rows: fallback.data || [], missingColumn: true, error: null };
  }

  // Never hide a real failure behind an empty list.
  console.error("[payments] query failed", res.error);
  return { rows: [], missingColumn: false, error: res.error };
}

/** selectPaymentsWithStatus, when the caller only needs the rows. */
export async function selectPayments<T = any>(
  build: (withType: boolean) => PromiseLike<QueryResult>
): Promise<T[]> {
  const { rows } = await selectPaymentsWithStatus<T>(build);
  return rows;
}

/**
 * Insert/update a payments row that carries payment_type, retrying without the
 * field if the column isn't there yet. Rent behaves exactly as it did before
 * the field existed. A deposit or a prorated payment is NOT silently
 * downgraded to rent — that would corrupt rent totals — so the caller gets a
 * flag and can say which migration is outstanding.
 */
export async function writePaymentRow<T = any>(
  build: (withType: boolean) => PromiseLike<{ data: any; error: any }>,
  paymentType: PaymentType
): Promise<{
  data: T | null;
  error: any;
  missingColumn: boolean;
  typeNotAllowed: boolean;
}> {
  const res = await build(true);
  if (!res.error) {
    return { ...res, missingColumn: false, typeNotAllowed: false };
  }

  // Column is there but this value isn't permitted yet (v14 pending).
  if (isPaymentTypeNotAllowed(res.error)) {
    return { data: null, error: res.error, missingColumn: false, typeNotAllowed: true };
  }

  if (!isMissingPaymentTypeColumn(res.error)) {
    return { ...res, missingColumn: false, typeNotAllowed: false };
  }

  // Without the column every row is rent by definition, so only a plain rent
  // payment can be written truthfully.
  if (paymentType !== "rent") {
    return { data: null, error: res.error, missingColumn: true, typeNotAllowed: false };
  }

  const fallback = await build(false);
  return { ...fallback, missingColumn: true, typeNotAllowed: false };
}

export const PAYMENT_TYPE_MIGRATION = "supabase/v13-payment-type.sql";
export const PRORATED_MIGRATION = "supabase/v14-payment-type-prorated.sql";
