// Accounting export → build costs.
//
// Uploads are the app's own build-cost template, so nothing has to be guessed:
// the file already carries the date, the category and the tag saying which
// house a cost belongs to. This module reads those columns as they are.
// Documents in any other shape are turned into the template before upload,
// which keeps structural guesswork out of the owner's build costs entirely.
//
// Two things here protect the figures:
//   • money coming IN (construction-loan draws, supplier refunds) is never
//     counted as a build cost;
//   • printed total and balance rows are never read as transactions, which
//     would double the whole report.

export type LedgerRow = {
  index: number;
  date: string | null; // yyyy-MM-dd
  description: string; // payee / vendor
  memo: string;
  category: string;
  tag: string;
  /** Positive = money spent on the build. */
  amount: number;
  /** Money in (a draw or a refund), so not a cost. */
  isInflow: boolean;
  /** Sign and wording disagree — worth a human glance on the review screen. */
  needsReview: boolean;
  /** 'cost' = what the house cost; 'builder_payment' = money handed over. */
  entryType: "cost" | "builder_payment";
  /** A printed subtotal/balance line rather than a transaction. */
  isTotalRow: boolean;
  raw: string[];
};

export type LedgerImport = {
  headers: string[];
  columns: Partial<Record<ColumnRole, number>>;
  rows: LedgerRow[];
  /** Totals printed in the file, for reconciliation. */
  statedOutflows: number | null;
  statedInflows: number | null;
  /** True when costs were written as negative numbers in the file. */
  costsAreNegative: boolean;
};

export type ColumnRole =
  | "date"
  | "num"
  | "description"
  | "memo"
  | "category"
  | "tag"
  | "amount"
  | "type";

/**
 * The one shape this app accepts for an upload.
 *
 * Only the template is allowed in, deliberately: a file whose columns are
 * known cannot be misread, whereas accepting arbitrary exports means guessing
 * at structure, and a guess that goes wrong lands in the owner's build costs.
 */
export const TEMPLATE_HEADERS = [
  "Date",
  "Num",
  "Description",
  "Memo",
  "Category",
  "Tag",
  "Amount",
] as const;

/**
 * Allowed as well, and only this.
 *
 * "Type" says whether a row is what the house cost or money handed to the
 * builder. Leave it out and every row is a cost, which is what most files are.
 */
export const OPTIONAL_TEMPLATE_HEADERS = ["Type"] as const;

export type TemplateCheck =
  | { ok: true }
  | { ok: false; missing: string[]; unexpected: string[]; found: string[] };

/**
 * Is this the build-cost template? Column order and letter case don't matter,
 * and trailing blank columns are ignored, but the seven names must all be
 * there and nothing else may be.
 */
export function validateTemplate(headers: string[]): TemplateCheck {
  const found = headers.map((h) => h.trim()).filter((h) => h.length > 0);
  const normalise = (s: string) => s.trim().toLowerCase();
  const allowed = [...TEMPLATE_HEADERS, ...OPTIONAL_TEMPLATE_HEADERS].map(normalise);
  const actual = found.map(normalise);

  const missing = TEMPLATE_HEADERS.filter((h) => !actual.includes(normalise(h)));
  const unexpected = found.filter((h) => !allowed.includes(normalise(h)));

  if (missing.length === 0 && unexpected.length === 0) return { ok: true };
  return { ok: false, missing, unexpected, found };
}

// ---------------------------------------------------------------------------
// Delimited text
// ---------------------------------------------------------------------------

/** CSV/TSV parser that honours quoted fields and embedded newlines. */
export function parseDelimited(text: string, delimiter?: string): string[][] {
  const body = text.replace(/^﻿/, ""); // strip BOM
  const delim = delimiter || sniffDelimiter(body);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim()));
}

export function sniffDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 20).join("\n");
  const counts: Array<[string, number]> = [
    [",", (sample.match(/,/g) || []).length],
    ["\t", (sample.match(/\t/g) || []).length],
    [";", (sample.match(/;/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

const ROLE_PATTERNS: Array<[ColumnRole, RegExp]> = [
  ["date", /^(date|txn date|transaction date|posting date)$/i],
  ["num", /^(num|no\.?|number|ref|reference|check ?#?)$/i],
  ["description", /^(description|payee|vendor|name|supplier|paid to)$/i],
  ["memo", /^(memo|note|notes|memo\/description|details)$/i],
  ["category", /^(category|account|expense account|type|class)$/i],
  ["tag", /^(tag|tags|job|property|customer|project|location)$/i],
  ["amount", /^(amount|total|value|debit|credit)$/i],
  ["type", /^(type|entry|entry type|kind)$/i],
];

/** Find the header row and what each column means. */
export function detectColumns(rows: string[][]): {
  headerIndex: number;
  columns: Partial<Record<ColumnRole, number>>;
  headers: string[];
} {
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const row = rows[i];
    const columns: Partial<Record<ColumnRole, number>> = {};
    row.forEach((cell, idx) => {
      const name = cell.trim();
      if (!name) return;
      for (const [role, re] of ROLE_PATTERNS) {
        if (columns[role] === undefined && re.test(name)) {
          columns[role] = idx;
          return;
        }
      }
    });
    // A real header row names an amount and at least one other known column.
    if (columns.amount !== undefined && Object.keys(columns).length >= 2) {
      return { headerIndex: i, columns, headers: row };
    }
  }
  return { headerIndex: -1, columns: {}, headers: [] };
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

/** Money is kept to whole cents everywhere it is summed or split. */
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function parseAmountCell(value: string): number | null {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  const negative = /^\(.*\)$/.test(text) || text.includes("-");
  const cleaned = text.replace(/[^0-9.]/g, "");
  if (!cleaned || !/^\d*\.?\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

export function parseDateCell(value: string): string | null {
  const text = String(value || "").trim();
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${p2(iso[2])}-${p2(iso[3])}`;
  const slash = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    const m = Number(slash[1]);
    const d = Number(slash[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${year}-${p2(m)}-${p2(d)}`;
  }
  return null;
}

function p2(v: string | number): string {
  return String(v).padStart(2, "0");
}

/**
 * Read the optional Type cell. Anything that isn't recognisably a payment to
 * the builder is a cost, because that is what nearly every row is and a
 * mislabelled cost is the safer mistake: it stays in the build total, where
 * it is visible, rather than vanishing into the builder account.
 */
export function parseEntryType(value: string): "cost" | "builder_payment" {
  const text = String(value || "").trim();
  if (!text) return "cost";
  if (/\b(builder|advance|draw|payment to|funding|transfer)\b/i.test(text)) {
    return "builder_payment";
  }
  return "cost";
}

/** Printed summary lines, which are not transactions. */
const TOTAL_ROW = /^(balance|total|net total|total inflows?|total outflows?|subtotal|beginning balance|ending balance)\b/i;

/**
 * Money coming in: borrowing and refunds, never a build cost.
 *
 * Both ends of each word are anchored on purpose — without the closing \b,
 * "draw" also matches "drawer pulls", and a cabinet cost would vanish from the
 * build. These words are only consulted when the file gives no sign to go on.
 */
const INFLOW_WORDS =
  /\b(draws?|loans?|advances?|funding|transfer in|refunds?|returns?|credit memos?|reimburse(ment)?s?)\b/i;

/**
 * Money in that cannot be anything else. A refund could plausibly be booked
 * either way, but a construction-loan draw is always money arriving, so only
 * these words are trusted to reveal the file's sign convention.
 */
const DRAW_WORDS = /\b(draws?|loans?|advances?|funding)\b/i;

export function looksLikeTotalRow(cells: string[]): boolean {
  const joined = cells.join(" ").trim();
  return cells.some((c) => TOTAL_ROW.test(c.trim())) || TOTAL_ROW.test(joined);
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

export function buildLedger(rows: string[][]): LedgerImport {
  const { headerIndex, columns, headers } = detectColumns(rows);
  if (headerIndex === -1 || columns.amount === undefined) {
    return {
      headers: [],
      columns: {},
      rows: [],
      statedOutflows: null,
      statedInflows: null,
      costsAreNegative: false,
    };
  }

  const get = (cells: string[], role: ColumnRole): string => {
    const idx = columns[role];
    return idx === undefined ? "" : (cells[idx] ?? "").trim();
  };

  const body = rows.slice(headerIndex + 1);
  const raw: Array<{ cells: string[]; amount: number; isTotalRow: boolean }> = [];
  let statedOutflows: number | null = null;
  let statedInflows: number | null = null;

  for (const cells of body) {
    if (cells.every((c) => !c)) continue;
    const amount = parseAmountCell(get(cells, "amount"));
    const isTotalRow = looksLikeTotalRow(cells);

    if (isTotalRow && amount !== null) {
      const label = cells.join(" ");
      if (/total\s+outflows?/i.test(label)) statedOutflows = Math.abs(amount);
      if (/total\s+inflows?/i.test(label)) statedInflows = Math.abs(amount);
    }
    if (amount === null) continue;
    raw.push({ cells, amount, isTotalRow });
  }

  // Which sign means "spent"? Exports differ, so work it out from the file.
  //
  // A construction-loan draw is unambiguous money in, so whichever sign the
  // draws carry, costs carry the other. That beats counting rows, which gets
  // the convention backwards on a short file where a single large draw sits
  // beside a single cost.
  const txns = raw.filter((r) => !r.isTotalRow);
  const negatives = txns.filter((r) => r.amount < 0).length;
  const drawRows = txns.filter((r) => DRAW_WORDS.test(r.cells.join(" ")));

  const positives = txns.filter((r) => r.amount > 0).length;
  const hasMixedSigns = negatives > 0 && positives > 0;

  let costsAreNegative: boolean;
  if (!hasMixedSigns) {
    // Every row has the same sign, so they are all costs — whichever sign
    // that is. A template is filled in this way, with money in left out.
    costsAreNegative = negatives > 0;
  } else if (drawRows.length > 0 && drawRows.every((r) => r.amount > 0)) {
    costsAreNegative = true;
  } else if (drawRows.length > 0 && drawRows.every((r) => r.amount < 0)) {
    costsAreNegative = false;
  } else {
    costsAreNegative = negatives > txns.length / 2;
  }

  // The sign decides, never the wording.
  //
  // Where every row is a cost, nothing is excluded: a supplier's progress
  // payment is often called a "draw" ("JDA Custom Cabinets — draw"), and
  // dropping it on that word alone silently loses a real cost. Wording only
  // raises a flag for the review screen, where a person can see it. A loan
  // draw that does slip in shows up as a reconciliation difference against the
  // file's own total, which is visible before anything is saved.
  const ledgerRows: LedgerRow[] = txns.map((r, index) => {
    const spent = costsAreNegative ? -r.amount : r.amount;
    const description = get(r.cells, "description");
    const memo = get(r.cells, "memo");
    const byWording = INFLOW_WORDS.test(`${description} ${memo}`);
    const isInflow = hasMixedSigns && spent < 0;
    return {
      index,
      date: parseDateCell(get(r.cells, "date")),
      description,
      memo,
      category: get(r.cells, "category"),
      tag: get(r.cells, "tag"),
      amount: Math.abs(spent),
      isInflow,
      // Counted as a cost, but its wording reads like money in.
      needsReview: byWording && !isInflow,
      entryType: parseEntryType(get(r.cells, "type")),
      isTotalRow: false,
      raw: r.cells,
    };
  });

  return {
    headers,
    columns,
    rows: ledgerRows,
    statedOutflows,
    statedInflows,
    costsAreNegative,
  };
}

export function parseCsvLedger(text: string): LedgerImport {
  return buildLedger(parseDelimited(text));
}

// ---------------------------------------------------------------------------
// Routing a cost to a house
// ---------------------------------------------------------------------------

export type ProjectRef = { id: string; name: string; propertyName?: string | null };

/**
 * Which build(s) a tag refers to. A tag naming two houses ("503 and 505 W
 * Spruce") returns both, so the cost can be split rather than guessed at.
 */
export function matchProjects(tag: string, projects: ProjectRef[]): ProjectRef[] {
  const text = (tag || "").toLowerCase();
  if (!text) return [];

  const hits = projects.filter((p) => {
    const name = p.name.toLowerCase();
    if (name && text.includes(name)) return true;
    const property = (p.propertyName || "").toLowerCase();
    if (property && text.includes(property)) return true;
    // Street numbers are the usual shorthand: "503 and 505 W Spruce".
    const number = (p.propertyName || "").match(/^\d{2,5}/)?.[0];
    if (number && new RegExp(`\\b${number}\\b`).test(text)) return true;
    return false;
  });
  return hits;
}
