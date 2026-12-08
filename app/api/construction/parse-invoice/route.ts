import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { extractPdfText } from "@/lib/pdfText";
import { parseInvoiceText } from "@/lib/invoiceParser";

// pdf.js needs Node APIs, not the edge runtime.
export const runtime = "nodejs";
// Parsing a long materials list can take a few seconds.
export const maxDuration = 60;

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB, same as document uploads

/**
 * Read a supplier PDF and return the build-cost lines it contains.
 *
 * This only reads — nothing is written to the database here. The client shows
 * the result for review and the user decides what gets recorded, because a
 * parser can misread any invoice and a wrong build cost is worse than a
 * missing one.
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
      { error: `That PDF is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 10 MB.` },
      { status: 413 }
    );
  }
  const name = file.name || "";
  if (file.type !== "application/pdf" && !name.toLowerCase().endsWith(".pdf")) {
    return NextResponse.json({ error: "Only PDF files can be read" }, { status: 415 });
  }

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { text, pages, likelyScanned } = await extractPdfText(bytes);

    if (likelyScanned) {
      return NextResponse.json(
        {
          error:
            "This PDF has no text in it — it looks like a scan or a photo. Text-based PDFs only; a scanned invoice has to be entered by hand.",
        },
        { status: 422 }
      );
    }

    const invoice = parseInvoiceText(text);
    return NextResponse.json({ ...invoice, pages, fileName: name });
  } catch (err: any) {
    console.error("[parse-invoice] failed", err);
    return NextResponse.json(
      { error: "That PDF could not be read. It may be password-protected or damaged." },
      { status: 422 }
    );
  }
}
