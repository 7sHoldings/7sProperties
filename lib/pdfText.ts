// PDF → plain text, laid out in rows.
//
// pdf.js gives back positioned text fragments, not lines. An invoice's meaning
// lives in its rows ("2x4 Stud … 240 … 3.85 … 924.00"), so fragments are
// grouped back into rows by their vertical position before anything is parsed.
// Runs server-side only (Node), so the viewer never loads a PDF engine.

export type PdfTextResult = {
  text: string;
  pages: number;
  /** True when the file has pages but almost no text — i.e. it is a scan. */
  likelyScanned: boolean;
};

type Fragment = { str: string; x: number; y: number; width: number };

/** Fragments within this many points of each other are on the same row. */
const ROW_TOLERANCE = 3;

export async function extractPdfText(data: Uint8Array): Promise<PdfTextResult> {
  // The legacy build runs in Node on a built-in fake worker; setting
  // workerSrc here would be rejected, so it is deliberately left alone.
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs");

  const loadingTask = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: false,
    // A malformed or hostile PDF must not reach out to the network.
    disableFontFace: true,
  });
  const doc = await loadingTask.promise;

  const pageTexts: string[] = [];
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    const fragments: Fragment[] = (content.items || [])
      .filter((i: any) => typeof i.str === "string" && i.str.trim().length > 0)
      .map((i: any) => ({
        str: i.str,
        x: i.transform?.[4] ?? 0,
        y: i.transform?.[5] ?? 0,
        width: i.width ?? 0,
      }));
    pageTexts.push(fragmentsToRows(fragments));
    page.cleanup();
  }

  await loadingTask.destroy();
  const text = pageTexts.join("\n");
  const letters = text.replace(/[^A-Za-z0-9]/g, "").length;

  return {
    text,
    pages: doc.numPages,
    // A text-bearing invoice has far more than this; a scan has close to none.
    likelyScanned: doc.numPages > 0 && letters < 40 * doc.numPages,
  };
}

/** Group fragments into visual rows, left to right. */
export function fragmentsToRows(fragments: Fragment[]): string {
  if (fragments.length === 0) return "";
  const sorted = [...fragments].sort((a, b) => b.y - a.y || a.x - b.x);

  const rows: Fragment[][] = [];
  let current: Fragment[] = [sorted[0]];
  let rowY = sorted[0].y;

  for (const frag of sorted.slice(1)) {
    if (Math.abs(frag.y - rowY) <= ROW_TOLERANCE) {
      current.push(frag);
    } else {
      rows.push(current);
      current = [frag];
      rowY = frag.y;
    }
  }
  rows.push(current);

  return rows
    .map((row) =>
      row
        .sort((a, b) => a.x - b.x)
        .map((f) => f.str)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    )
    .filter((line) => line.length > 0)
    .join("\n");
}
