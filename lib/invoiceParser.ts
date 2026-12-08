// Supplier invoice / materials list parsing.
//
// Turns the text of a supplier PDF into build-cost line items that can be
// grouped into construction expenses. Every supplier lays an invoice out
// differently, so this is deliberately forgiving: it recognises a line by the
// money on it rather than by column positions, and anything it is unsure about
// is surfaced for the user to confirm. Nothing here writes to the database —
// the review screen does that only after a person has approved it.

import { CONSTRUCTION_CATEGORIES } from "@/components/forms/ConstructionExpenseForm";

export type ParsedLine = {
  /** Row text as it appeared, for the review screen. */
  raw: string;
  description: string;
  quantity: number | null;
  unitPrice: number | null;
  amount: number;
  category: string;
  /** Set when the line looks like stock rather than this house's order. */
  skipped: boolean;
  skipReason: string | null;
};

export type ParsedInvoice = {
  vendor: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null; // yyyy-MM-dd
  lines: ParsedLine[];
  /** Invoice total as printed, when found — used to check our sum. */
  statedTotal: number | null;
};

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/**
 * A money figure, US format. It must look like money — carry cents, comma
 * grouping, or a dollar sign — because a bare run of digits on an invoice is
 * far more often a ZIP code, an order number or a date than it is a price.
 * Reading "75090" in a street address as $90 silently inflates a build cost,
 * so the rule is deliberately strict.
 */
const MONEY =
  /\(?-?\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?\)?|\(?-?\$\s?\d+(?:\.\d{1,2})?\)?|\(?-?\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?\)?|\(?-?\d+\.\d{2}\)?/g;

export function parseMoney(token: string): number | null {
  if (!token) return null;
  const negative = /^\(.*\)$/.test(token.trim()) || token.trim().startsWith("-");
  const cleaned = token.replace(/[()$,\s-]/g, "");
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

/** Money values on a row, in order. */
export function moneyTokens(line: string): number[] {
  const matches = line.match(MONEY) || [];
  return matches
    .map(parseMoney)
    .filter((n): n is number => n !== null);
}

// ---------------------------------------------------------------------------
// Lines we must never treat as a build cost
// ---------------------------------------------------------------------------

/**
 * Totals, taxes and delivery are not materials. Including a subtotal line
 * would double-count the whole invoice, which is the worst failure here.
 */
const NOT_A_LINE_ITEM = [
  /\bsub\s*-?\s*total\b/i,
  /\bgrand\s+total\b/i,
  /\btotal\s+due\b/i,
  /\bamount\s+due\b/i,
  /\bbalance\s+due\b/i,
  /\bbalance\b/i,
  /^\s*total\b/i,
  /\btotal\s*:?\s*$/i,
  /\bsales\s+tax\b/i,
  /\btax\b.*\d+(\.\d+)?\s*%/i,
  /^\s*tax\b/i,
  /\bvat\b/i,
  /\bshipping\b/i,
  /\bfreight\b/i,
  /\bdelivery\s+(fee|charge)\b/i,
  /\bhandling\b/i,
  /\bfuel\s+surcharge\b/i,
  /\bdiscount\b/i,
  /\bdeposit\s+(paid|applied)\b/i,
  /\bpayment\s+(received|applied)\b/i,
  /\bprevious\s+balance\b/i,
  /\bremit\s+to\b/i,
  /\bterms\b/i,
  /\bpage\s+\d+\s+of\s+\d+/i,
  /\binvoice\s*#?\s*:/i,
  /\bpurchase\s+order\b/i,
  /\bphone\b|\bfax\b|\bemail\b/i,
];

/**
 * Stock that was not ordered for this house. The user's supplier marks these
 * and they must not land in a house's build cost.
 */
const SAFETY_STOCK = [
  /\bsafety\s+stock\b/i,
  /\bnot\s+(an\s+)?order(ed)?\b/i,
  /\bnot\s+for\s+(this\s+)?(build|house|job)\b/i,
  /\bstock\s+(item|only|transfer)\b/i,
  /\binventory\s+(only|transfer)\b/i,
  /\bdo\s+not\s+(bill|charge)\b/i,
  /\bno\s+charge\b/i,
  /\bbackorder(ed)?\b/i,
  /\bcancell?ed\b/i,
  /\bquote\s+only\b/i,
];

export function isNotALineItem(line: string): boolean {
  return NOT_A_LINE_ITEM.some((re) => re.test(line));
}

export function safetyStockReason(line: string): string | null {
  const hit = SAFETY_STOCK.find((re) => re.test(line));
  if (!hit) return null;
  const match = line.match(hit);
  return match ? match[0].trim() : "not ordered for this build";
}

// ---------------------------------------------------------------------------
// Category guessing
// ---------------------------------------------------------------------------

/**
 * Keyword → one of the project's existing categories. Order matters: the first
 * match wins, so put the specific words before the generic ones.
 */
const CATEGORY_KEYWORDS: Array<[string, RegExp]> = [
  ["permits", /\bpermit|\bimpact fee|\bplan review|\bzoning\b/i],
  // "architect" must stand alone — "Architectural Shingles" is roofing.
  ["design", /\barchitect\b|\barchitect's\b|\bblueprint|\bdesign fee|\bengineer(ing)?\b|\bsurvey\b/i],
  ["land", /\blot purchase\b|\bland\b|\bacreage\b/i],
  // "slab" only counts as foundation in a concrete context — an interior
  // "door slab" is a door.
  ["foundation", /\bconcrete|\bfooting|\brebar|\bconcrete slab\b|\bslab on grade\b|\bfoundation|\bpier\b|\bcement\b/i],
  ["framing", /\bframing|\blumber|\bstud\b|\bstuds\b|\bjoist|\btruss|\bosb\b|\bplywood|\bsheathing|\b2x\d/i],
  ["roofing", /\broof|\bshingle|\bunderlayment|\bridge vent|\bfascia|\bsoffit|\bflashing\b/i],
  ["electrical", /\belectric|\bwire\b|\bwiring|\bromex|\bbreaker|\bpanel box|\boutlet|\bswitch plate|\bconduit|\blight fixture|\bled\b/i],
  ["plumbing", /\bplumb|\bpvc\b|\bpex\b|\bcopper pipe|\bfitting|\bvalve|\bwater heater|\bsink|\btoilet|\bfaucet|\bshower|\btub\b/i],
  ["hvac", /\bhvac|\bfurnace|\bcondenser|\bduct|\bthermostat|\bair handler|\bmini\s*split|\bac unit\b/i],
  ["insulation", /\binsulation|\bbatt\b|\bblown[- ]in|\bspray foam|\bhouse ?wrap|\bvapor barrier\b/i],
  ["drywall", /\bdrywall|\bsheetrock|\bjoint compound|\bmud\b|\btape\b|\bgypsum\b/i],
  ["flooring", /\bfloor|\btile\b|\bvinyl|\blvp\b|\blaminate|\bcarpet|\bhardwood|\bgrout|\bbaseboard\b/i],
  ["cabinets", /\bcabinet|\bcountertop|\bvanity|\bgranite|\bquartz\b/i],
  ["appliances", /\bappliance|\brefrigerator|\bdishwasher|\brange\b|\boven\b|\bmicrowave|\bwasher|\bdryer\b/i],
  ["paint", /\bpaint|\bprimer|\bcaulk|\bstain\b|\bsealer\b/i],
  ["windows_doors", /\bwindow|\bdoor\b|\bdoors\b|\bthreshold|\btrim\b|\bmolding|\bmoulding|\bhardware set\b/i],
  ["landscaping", /\blandscap|\bsod\b|\bgrass|\bmulch|\bsprinkler|\birrigation|\bfence|\bdriveway|\bgravel\b/i],
  ["labor", /\blabor|\blabour|\binstall(ation)?\b|\bcrew\b|\bsubcontract|\bcontractor\b/i],
  ["inspection", /\binspect/i],
];

export function guessCategory(description: string): string {
  for (const [category, re] of CATEGORY_KEYWORDS) {
    if (re.test(description)) return category;
  }
  // Everything on a materials invoice is materials until proven otherwise.
  return "materials";
}

// ---------------------------------------------------------------------------
// Vendor / invoice metadata
// ---------------------------------------------------------------------------

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";

/** Returns yyyy-MM-dd, or null. Only dates a person would read as a date. */
export function parseDate(text: string): string | null {
  // 2026-03-14
  const iso = text.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) return `${iso[1]}-${pad(iso[2])}-${pad(iso[3])}`;

  // 03/14/2026 or 3/14/26  (US order)
  const slash = text.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
  if (slash) {
    const year = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
    const m = Number(slash[1]);
    const d = Number(slash[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return `${year}-${pad(m)}-${pad(d)}`;
  }

  // March 14, 2026 / 14 Mar 2026
  const named = text.match(
    new RegExp(`\\b(${MONTHS})[a-z]*\\.?\\s+(\\d{1,2}),?\\s+(20\\d{2})\\b`, "i")
  );
  if (named) {
    const monthIndex =
      MONTHS.split("|").indexOf(named[1].slice(0, 3).toLowerCase()) + 1;
    if (monthIndex > 0) return `${named[3]}-${pad(monthIndex)}-${pad(named[2])}`;
  }
  return null;
}

function pad(v: string | number): string {
  return String(v).padStart(2, "0");
}

export function findInvoiceDate(lines: string[]): string | null {
  // Prefer a line that calls itself the invoice/order date.
  for (const line of lines) {
    if (/\b(invoice|order|ticket|statement)\s*date\b/i.test(line)) {
      const d = parseDate(line);
      if (d) return d;
    }
  }
  for (const line of lines.slice(0, 25)) {
    const d = parseDate(line);
    if (d) return d;
  }
  return null;
}

export function findInvoiceNumber(lines: string[]): string | null {
  for (const line of lines) {
    const m = line.match(/\b(?:invoice|inv|order|ticket)\s*#?\s*[:.]?\s*([A-Z0-9][A-Z0-9-]{2,})\b/i);
    if (m) return m[1];
  }
  return null;
}

/**
 * The supplier's name: the first substantial line of the document that isn't
 * an address, a date or a money figure. Invoices lead with their letterhead.
 */
export function findVendor(lines: string[]): string | null {
  for (const line of lines.slice(0, 8)) {
    const t = line.trim();
    if (t.length < 3 || t.length > 60) continue;
    if (moneyTokens(t).length > 0) continue;
    if (parseDate(t)) continue;
    if (/invoice|statement|receipt|bill\s*to|ship\s*to|page\s*\d/i.test(t)) continue;
    if (/^\d/.test(t)) continue; // street address
    // An address line carries a number as well as a street word; a company
    // name like "Pella Windows of North Texas" carries no number.
    if (/\d/.test(t) && /\b(street|st|ave|avenue|road|rd|suite|ste|hwy|highway|blvd)\b\.?/i.test(t)) {
      continue;
    }
    return t;
  }
  return null;
}

export function findStatedTotal(lines: string[]): number | null {
  // Walk backwards: the real total is near the end.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/\b(grand\s+total|total\s+due|amount\s+due|invoice\s+total)\b/i.test(line)) {
      const money = moneyTokens(line);
      if (money.length) return money[money.length - 1];
    }
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\s*total\b/i.test(lines[i])) {
      const money = moneyTokens(lines[i]);
      if (money.length) return money[money.length - 1];
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Line items
// ---------------------------------------------------------------------------

/**
 * Strip the trailing numeric columns from a row so the description is left.
 * A row usually ends "... 12 EA 4.50 54.00"; the words are what we want.
 */
const UNIT_WORD =
  /^(ea|each|lf|sf|sq|bf|cs|box|bx|bag|bags|pc|pcs|pr|roll|rolls|gal|lb|lbs|ct|bdl|sht|sheets?|units?)$/i;
const NUMERIC_TOKEN = /^\(?-?\$?\d[\d,]*(\.\d+)?\)?$/;
/** Separators suppliers put between quantity, price and total. */
const SEPARATOR_TOKEN = /^[x×=@]$/i;

export function extractDescription(line: string): string {
  const text = line
    // drop leading item codes: "10-2345  " or "#4412 "
    .replace(/^\s*#?\d[\d-]{2,}\s+/, "")
    .trim();

  // Strip the trailing numeric columns, so a size in the middle ("2x4 - 8ft")
  // survives. A unit word is only part of the figures when a number sits
  // directly before it — otherwise it belongs to the description, as in
  // "200A Panel Box" or "Underlayment roll".
  const parts = text.split(/\s+/);
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    const prev = parts[parts.length - 2];
    const isPct = /^\d+(\.\d+)?%$/.test(last);

    if (NUMERIC_TOKEN.test(last) || isPct) {
      parts.pop();
      continue;
    }
    if (UNIT_WORD.test(last) && prev !== undefined && NUMERIC_TOKEN.test(prev)) {
      parts.pop();
      continue;
    }
    if (SEPARATOR_TOKEN.test(last)) {
      parts.pop();
      continue;
    }
    break;
  }
  return parts.join(" ").replace(/[\s:;,=-]+$/, "").trim();
}

/**
 * Does this row look like a purchased item? It needs words and at least one
 * money figure, and must not be a total, a tax or a header.
 */
export function looksLikeLineItem(line: string): boolean {
  const t = line.trim();
  if (t.length < 4) return false;
  if (isNotALineItem(t)) return false;
  const money = moneyTokens(t);
  if (money.length === 0) return false;
  // Needs at least two letter-words, so "1234 5678 9.00" isn't an item.
  const words = (t.match(/[A-Za-z]{2,}/g) || []).length;
  if (words < 1) return false;
  const description = extractDescription(t);
  if (description.replace(/[^A-Za-z]/g, "").length < 3) return false;
  // Every figure zero means nothing was actually charged.
  if (money.every((m) => m === 0)) return false;
  return true;
}

/**
 * Pick the line's amount, quantity and unit price from its numbers.
 *
 * The amount is the LAST money figure on the row — the extended total — which
 * holds across almost every invoice layout. When qty × unit matches that
 * figure we report all three; otherwise only the amount is trusted.
 */
export function readAmounts(line: string): {
  amount: number;
  quantity: number | null;
  unitPrice: number | null;
} | null {
  const money = moneyTokens(line);
  if (money.length === 0) return null;
  const amount = money[money.length - 1];
  if (!Number.isFinite(amount) || amount === 0) return null;

  if (money.length >= 3) {
    const [maybeQty, maybeUnit] = [money[money.length - 3], money[money.length - 2]];
    if (maybeQty > 0 && maybeUnit > 0) {
      const product = maybeQty * maybeUnit;
      // Allow a cent of rounding either way.
      if (Math.abs(product - amount) <= 0.02) {
        return { amount, quantity: maybeQty, unitPrice: maybeUnit };
      }
    }
  }
  if (money.length === 2) {
    const maybeUnit = money[0];
    if (maybeUnit > 0 && maybeUnit <= amount) {
      const qty = amount / maybeUnit;
      // A clean whole-number quantity is good evidence.
      if (Math.abs(qty - Math.round(qty)) < 0.001 && Math.round(qty) > 0) {
        return { amount, quantity: Math.round(qty), unitPrice: maybeUnit };
      }
    }
  }
  return { amount, quantity: null, unitPrice: null };
}

export function parseLine(line: string): ParsedLine | null {
  if (!looksLikeLineItem(line)) return null;
  const amounts = readAmounts(line);
  if (!amounts) return null;
  const description = extractDescription(line) || line.trim();
  const skipReason = safetyStockReason(line);
  return {
    raw: line.trim(),
    description,
    quantity: amounts.quantity,
    unitPrice: amounts.unitPrice,
    amount: amounts.amount,
    category: guessCategory(description),
    skipped: skipReason !== null,
    skipReason,
  };
}

export function parseInvoiceText(text: string): ParsedInvoice {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0);

  const parsed: ParsedLine[] = [];
  for (const line of lines) {
    const item = parseLine(line);
    if (item) parsed.push(item);
  }

  return {
    vendor: findVendor(lines),
    invoiceNumber: findInvoiceNumber(lines),
    invoiceDate: findInvoiceDate(lines),
    lines: parsed,
    statedTotal: findStatedTotal(lines),
  };
}

// ---------------------------------------------------------------------------
// Grouping into expenses
// ---------------------------------------------------------------------------

export type GroupedExpense = {
  category: string;
  amount: number;
  /** The lines that make up this total, for the expense's notes. */
  items: ParsedLine[];
};

/**
 * One construction expense per category, as chosen in setup. Skipped lines are
 * never included — they are not this house's cost.
 */
export function groupByCategory(lines: ParsedLine[]): GroupedExpense[] {
  const included = lines.filter((l) => !l.skipped);
  const byCategory = new Map<string, ParsedLine[]>();
  for (const line of included) {
    const key = CONSTRUCTION_CATEGORIES.includes(line.category) ? line.category : "materials";
    const list = byCategory.get(key) || [];
    list.push(line);
    byCategory.set(key, list);
  }
  return Array.from(byCategory.entries())
    .map(([category, items]) => ({
      category,
      amount: round2(items.reduce((s, i) => s + i.amount, 0)),
      items,
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** The itemised detail kept on the expense so nothing is lost by grouping. */
export function buildNotes(group: GroupedExpense, invoiceNumber: string | null): string {
  const header = invoiceNumber ? `Invoice ${invoiceNumber}` : "Imported from supplier PDF";
  const body = group.items
    .map((i) => {
      const qty =
        i.quantity !== null && i.unitPrice !== null
          ? `${i.quantity} × $${i.unitPrice.toFixed(2)} = `
          : "";
      return `• ${i.description} — ${qty}$${i.amount.toFixed(2)}`;
    })
    .join("\n");
  return `${header}\n${body}`;
}
