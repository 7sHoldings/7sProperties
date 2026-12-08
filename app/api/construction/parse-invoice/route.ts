import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { extractPdfText } from "@/lib/pdfText";
import { parseInvoiceText } from "@/lib/invoiceParser";
import { buildLedger, parseCsvLedger } from "@/lib/ledgerImport";

// pdf.js and exceljs need Node APIs, not the edge runtime.
export const runtime = "nodejs";
// A long materials list can take a few seconds to read.
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB, same as document uploads

type Kind = "ledger" | "invoice";

/**
 * Read a supplier invoice or an accounting export and return the build costs
 * in it.
 *
 * CSV and Excel are read as a ledger: those files already carry the date,
 * category and tag, so nothing is guessed. A PDF has that structure baked into
 * ink, so it goes through the heuristic invoice parser instead.
 *
 * Either way this only reads — nothing is written to the database here. The
 * client shows the result for review and the user decides what is recorded,
 * because a misread build cost is worse than one typed in by hand.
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
  const isPdf = file.type === "application/pdf" || name.endsWith(".pdf");
  const isExcel =
    name.endsWith(".xlsx") ||
    name.endsWith(".xlsm") ||
    file.type.includes("spreadsheetml");
  const isText =
    name.endsWith(".csv") ||
    name.endsWith(".tsv") ||
    name.endsWith(".txt") ||
    file.type === "text/csv" ||
    file.type === "text/plain";

  if (!isPdf && !isExcel && !isText) {
    return NextResponse.json(
      { error: "Upload a CSV, Excel or PDF file" },
      { status: 415 }
    );
  }

  try {
    if (isText) {
      const text = await file.text();
      const ledger = parseCsvLedger(text);
      if (ledger.rows.length === 0) {
        return NextResponse.json(
          {
            error:
              "No transactions were found. The file needs a header row with an Amount column (Date, Description, Category and Tag are used when present).",
          },
          { status: 422 }
        );
      }
      return NextResponse.json({ kind: "ledger" as Kind, ...ledger, fileName: file.name });
    }

    if (isExcel) {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await file.arrayBuffer());
      const sheet = workbook.worksheets[0];
      if (!sheet) {
        return NextResponse.json({ error: "That workbook has no sheets" }, { status: 422 });
      }
      const grid: string[][] = [];
      sheet.eachRow({ includeEmpty: false }, (row) => {
        const cells: string[] = [];
        // row.values is 1-based with a leading hole.
        const values = Array.isArray(row.values) ? row.values.slice(1) : [];
        for (const v of values as any[]) {
          cells.push(cellToString(v));
        }
        grid.push(cells);
      });
      const ledger = buildLedger(grid);
      if (ledger.rows.length === 0) {
        return NextResponse.json(
          {
            error:
              "No transactions were found on the first sheet. It needs a header row with an Amount column.",
          },
          { status: 422 }
        );
      }
      return NextResponse.json({ kind: "ledger" as Kind, ...ledger, fileName: file.name });
    }

    // PDF
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { text, pages, likelyScanned } = await extractPdfText(bytes);
    if (likelyScanned) {
      return NextResponse.json(
        {
          error:
            "This PDF is a scan — there is no text in it to read. Export the same report as CSV or Excel and upload that instead; the figures will be exact.",
        },
        { status: 422 }
      );
    }
    const invoice = parseInvoiceText(text);
    return NextResponse.json({ kind: "invoice" as Kind, ...invoice, pages, fileName: file.name });
  } catch (err: any) {
    console.error("[parse-invoice] failed", err);
    return NextResponse.json(
      { error: "That file could not be read. It may be password-protected or damaged." },
      { status: 422 }
    );
  }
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
