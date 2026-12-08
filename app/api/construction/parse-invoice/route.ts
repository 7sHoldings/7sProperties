import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import {
  buildLedger,
  detectColumns,
  parseDelimited,
  validateTemplate,
  TEMPLATE_HEADERS,
} from "@/lib/ledgerImport";

// exceljs needs Node APIs, not the edge runtime.
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB, same as document uploads

/**
 * Read a filled build-cost template and return the costs in it.
 *
 * Only the app's own template is accepted. Any other file — a supplier PDF, a
 * raw accounting export, somebody else's spreadsheet — is refused, because
 * reading an unknown layout means inferring which column is which, and an
 * inference that goes wrong is a wrong build cost. The structure is settled
 * before the file arrives, so there is nothing left to guess.
 *
 * This endpoint only reads. The client shows the result for review and the
 * user decides what is recorded.
 */
export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  let file: File | null = null;
  try {
    const form = await req.formData();
    const value = form.get("file");
    if (value instanceof File) file = value;
  } catch {
    return NextResponse.json({ error: "Could not read the upload" }, { status: 400 });
  }

  if (!file) {
    return NextResponse.json({ error: "No file was uploaded" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json(
      { error: `That file is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 10 MB.` },
      { status: 413 }
    );
  }

  const name = (file.name || "").toLowerCase();
  const isExcel =
    name.endsWith(".xlsx") || name.endsWith(".xlsm") || file.type.includes("spreadsheetml");
  const isText =
    name.endsWith(".csv") ||
    name.endsWith(".tsv") ||
    name.endsWith(".txt") ||
    file.type === "text/csv" ||
    file.type === "text/plain";

  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    return NextResponse.json(
      {
        error:
          "PDFs aren't uploaded here. Give the PDF to Claude together with the blank template, ask it to fill the template in, then upload the filled CSV.",
      },
      { status: 415 }
    );
  }
  if (!isExcel && !isText) {
    return NextResponse.json(
      { error: "Upload the filled build-cost template — a CSV or Excel file." },
      { status: 415 }
    );
  }

  try {
    const grid = isExcel ? await excelToGrid(file) : parseDelimited(await file.text());
    if (grid === null) {
      return NextResponse.json({ error: "That workbook has no sheets" }, { status: 422 });
    }

    // The file must be this app's template, not merely spreadsheet-shaped.
    const { headers, headerIndex } = detectColumns(grid);
    if (headerIndex === -1) {
      return NextResponse.json(
        {
          error: `No header row was found. Use the blank template — its columns are ${TEMPLATE_HEADERS.join(", ")}.`,
        },
        { status: 422 }
      );
    }

    const check = validateTemplate(headers);
    if (!check.ok) {
      const problems: string[] = [];
      if (check.missing.length) problems.push(`missing ${check.missing.join(", ")}`);
      if (check.unexpected.length) problems.push(`unexpected ${check.unexpected.join(", ")}`);
      return NextResponse.json(
        {
          error: `This isn't the build-cost template (${problems.join("; ")}). Download the blank template and fill that in — the columns must be exactly ${TEMPLATE_HEADERS.join(", ")}.`,
        },
        { status: 422 }
      );
    }

    const ledger = buildLedger(grid);
    if (ledger.rows.length === 0) {
      return NextResponse.json(
        { error: "The template has the right columns but no transactions in it." },
        { status: 422 }
      );
    }

    return NextResponse.json({ kind: "ledger", ...ledger, fileName: file.name });
  } catch (err: any) {
    console.error("[import-template] failed", err);
    return NextResponse.json(
      { error: "That file could not be read. It may be password-protected or damaged." },
      { status: 422 }
    );
  }
}

async function excelToGrid(file: File): Promise<string[][] | null> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await file.arrayBuffer());
  const sheet = workbook.worksheets[0];
  if (!sheet) return null;

  const grid: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    // row.values is 1-based with a leading hole.
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    grid.push((values as any[]).map(cellToString));
  });
  return grid;
}

/** Excel cells can be text, numbers, dates, formulas or rich text. */
function cellToString(value: any): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    const y = value.getUTCFullYear();
    const m = String(value.getUTCMonth() + 1).padStart(2, "0");
    const d = String(value.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  if (typeof value === "object") {
    if ("result" in value) return cellToString((value as any).result); // formula
    if ("text" in value) return String((value as any).text); // hyperlink
    if ("richText" in value) {
      return (value as any).richText.map((r: any) => r.text).join("");
    }
    return "";
  }
  return String(value);
}
