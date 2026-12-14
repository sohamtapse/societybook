import pdfmake from "pdfmake";
import * as XLSX from "xlsx";
import { CSV_BOM, csvCell, csvText } from "@/lib/csv";

/**
 * One tabular model for every exported report, rendered to CSV, Excel (XLSX) or PDF. Each format
 * carries the society identity, report title, period, filters and the generation time (IST).
 */

export type CellType = "text" | "money" | "date" | "number";

export interface ReportColumn {
  key: string;
  label: string;
  type?: CellType;
  /** Relative width hint (spreadsheet column width); PDF text columns share the free width. */
  width?: number;
}

export interface ReportRow {
  cells: Record<string, string | number | null | undefined>;
  /** heading: a group title; total: a subtotal/total line; muted: informational. */
  style?: "heading" | "total" | "muted";
  /** Indentation level of the first column (chart hierarchy). */
  indent?: number;
}

export interface ReportSection {
  title?: string;
  columns: ReportColumn[];
  rows: ReportRow[];
}

export interface ReportDocument {
  title: string;
  society: { name: string; code: string; registrationNumber: string | null; address: string | null };
  period: string;
  filters: Array<{ label: string; value: string }>;
  generatedAt: Date;
  generatedBy?: string | null;
  sections: ReportSection[];
  notes?: string[];
  /** File name without extension. */
  fileName: string;
}

export type ExportFormat = "csv" | "xlsx" | "pdf";

export const EXPORT_MIME: Record<ExportFormat, string> = {
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
};

export function istTimestamp(d: Date) {
  return (
    new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d) + " IST"
  );
}

/** "1234567.5" -> "12,34,567.50" (Indian grouping), from the decimal string, no float maths. */
export function formatInr(v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === "") return "";
  const s = String(v).trim();
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return s;
  const [, sign, int, frac = ""] = m;
  const last3 = int.slice(-3);
  const rest = int.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}` : last3;
  return `${sign}${grouped}.${(frac + "00").slice(0, 2)}`;
}

/** "2026-04-01" -> "01/04/2026". */
export function formatDate(v: string | null | undefined) {
  if (!v) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v);
}

function metaLines(doc: ReportDocument): Array<[string, string]> {
  const lines: Array<[string, string]> = [
    ["Society", `${doc.society.name} (${doc.society.code})`],
  ];
  if (doc.society.registrationNumber) lines.push(["Registration No.", doc.society.registrationNumber]);
  if (doc.society.address) lines.push(["Address", doc.society.address]);
  lines.push(["Report", doc.title], ["Period", doc.period]);
  for (const f of doc.filters) lines.push([f.label, f.value]);
  lines.push(["Generated", istTimestamp(doc.generatedAt) + (doc.generatedBy ? ` by ${doc.generatedBy}` : "")]);
  return lines;
}

// ------------------------------------------------------------------ CSV

/** Spreadsheet formula injection guard: text that a spreadsheet would evaluate is prefixed with '. */
export function csvSafeText(s: string) {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

function plainValue(col: ReportColumn, v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (col.type === "money" || col.type === "number") return /^-?\d+(\.\d+)?$/.test(s) ? s : csvSafeText(s);
  // Text columns: long references stay text in Excel (no 3.14E+14), formulas are neutralised.
  return csvText(s);
}

export function renderCsv(doc: ReportDocument): Uint8Array {
  const out: string[] = [];
  for (const [k, v] of metaLines(doc)) out.push([k, csvSafeText(v)].map(csvCell).join(","));
  for (const sec of doc.sections) {
    out.push("");
    if (sec.title) out.push(csvCell(csvSafeText(sec.title)));
    out.push(sec.columns.map((c) => csvCell(c.label)).join(","));
    for (const r of sec.rows) {
      out.push(
        sec.columns
          .map((c, i) => {
            let v = plainValue(c, r.cells[c.key]);
            if (i === 0 && r.indent) v = "  ".repeat(r.indent) + v;
            return csvCell(v);
          })
          .join(",")
      );
    }
  }
  if (doc.notes?.length) {
    out.push("");
    for (const n of doc.notes) out.push(csvCell(csvSafeText(n)));
  }
  // BOM so Excel opens UTF-8 (₹, Marathi names) correctly.
  return new TextEncoder().encode(CSV_BOM + out.join("\r\n") + "\r\n");
}

// ------------------------------------------------------------------ XLSX

export function renderXlsx(doc: ReportDocument): Uint8Array {
  const aoa: Array<Array<string | number | null>> = [];
  const moneyCells: Array<[number, number]> = [];
  const boldRows: number[] = [];
  for (const [k, v] of metaLines(doc)) aoa.push([k, v]);
  let widthCols = 2;
  for (const sec of doc.sections) {
    widthCols = Math.max(widthCols, sec.columns.length);
    aoa.push([]);
    if (sec.title) {
      boldRows.push(aoa.length);
      aoa.push([sec.title]);
    }
    boldRows.push(aoa.length);
    aoa.push(sec.columns.map((c) => c.label));
    for (const r of sec.rows) {
      const rowIdx = aoa.length;
      if (r.style === "total" || r.style === "heading") boldRows.push(rowIdx);
      aoa.push(
        sec.columns.map((c, ci) => {
          const v = r.cells[c.key];
          if (v === null || v === undefined || v === "") return null;
          if ((c.type === "money" || c.type === "number") && /^-?\d+(\.\d+)?$/.test(String(v))) {
            if (c.type === "money") moneyCells.push([rowIdx, ci]);
            return Number(v); // display value; the decimal string is exact to 2 dp and < 1e12
          }
          const s = String(v);
          return ci === 0 && r.indent ? "  ".repeat(r.indent) + s : s;
        })
      );
    }
  }
  if (doc.notes?.length) {
    aoa.push([]);
    for (const n of doc.notes) aoa.push([n]);
  }
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (const [r, c] of moneyCells) {
    const cell = ws[XLSX.utils.encode_cell({ r, c })];
    if (cell) cell.z = "#,##0.00";
  }
  ws["!cols"] = Array.from({ length: widthCols }, (_, i) => ({ wch: i === 0 ? 34 : 16 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, doc.title.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Report");
  return new Uint8Array(XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true }));
}

// ------------------------------------------------------------------ PDF

const PDF_FONTS = ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"];
let pdfReady = false;
function pdf() {
  if (!pdfReady) {
    pdfmake.setFonts({
      Helvetica: { normal: "Helvetica", bold: "Helvetica-Bold", italics: "Helvetica-Oblique", bolditalics: "Helvetica-BoldOblique" },
    });
    // No network or file access from document content; only the built-in fonts.
    pdfmake.setUrlAccessPolicy(() => false);
    pdfmake.localAccessPolicy = (p: string) => PDF_FONTS.includes(p);
    pdfReady = true;
  }
  return pdfmake;
}

/** The standard PDF fonts are Latin-1 only: replace what they cannot draw. */
function pdfText(s: string) {
  return s
    .replace(/₹/g, "Rs.")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "?");
}

export async function renderPdf(doc: ReportDocument): Promise<Uint8Array> {
  const wide = doc.sections.some((s) => s.columns.length > 6);
  const content: unknown[] = [
    { text: pdfText(doc.society.name), style: "society" },
    ...(doc.society.address ? [{ text: pdfText(doc.society.address), style: "meta" }] : []),
    ...(doc.society.registrationNumber ? [{ text: pdfText(`Registration No.: ${doc.society.registrationNumber}`), style: "meta" }] : []),
    { text: pdfText(doc.title), style: "title" },
    { text: pdfText(`Period: ${doc.period}`), style: "meta" },
    ...doc.filters.map((f) => ({ text: pdfText(`${f.label}: ${f.value}`), style: "meta" })),
    {
      text: pdfText(`Generated: ${istTimestamp(doc.generatedAt)}${doc.generatedBy ? ` by ${doc.generatedBy}` : ""} · Amounts in Rs.`).replace("·", "-"),
      style: "meta",
      margin: [0, 0, 0, 8],
    },
  ];
  for (const sec of doc.sections) {
    if (sec.title) content.push({ text: pdfText(sec.title), style: "section" });
    const widths = sec.columns.map((c) => (c.type && c.type !== "text" ? "auto" : "*"));
    const head = sec.columns.map((c) => ({
      text: pdfText(c.label),
      style: "th",
      alignment: c.type === "money" || c.type === "number" ? "right" : "left",
    }));
    const body = sec.rows.map((r) =>
      sec.columns.map((c, ci) => {
        const v = r.cells[c.key];
        const num = c.type === "money" || c.type === "number";
        const text =
          c.type === "money" ? formatInr(v as string) : c.type === "date" ? formatDate(v as string) : v === null || v === undefined ? "" : String(v);
        return {
          text: pdfText(text),
          alignment: num ? "right" : "left",
          bold: r.style === "total" || r.style === "heading",
          color: r.style === "muted" ? "#666666" : undefined,
          margin: ci === 0 && r.indent ? [r.indent * 8, 0, 0, 0] : undefined,
          noWrap: num,
        };
      })
    );
    if (!body.length) {
      body.push([{ text: "No entries", colSpan: sec.columns.length, italics: true, color: "#666666" }, ...sec.columns.slice(1).map(() => ({}))] as never);
    }
    content.push({
      table: { headerRows: 1, widths, dontBreakRows: true, body: [head, ...body] },
      layout: "lightHorizontalLines",
      margin: [0, 0, 0, 10],
    });
  }
  for (const n of doc.notes ?? []) content.push({ text: pdfText(n), style: "note" });

  const definition = {
    pageSize: "A4",
    pageOrientation: wide ? "landscape" : "portrait",
    pageMargins: [28, 28, 28, 36],
    defaultStyle: { font: "Helvetica", fontSize: 8 },
    info: { title: pdfText(`${doc.title} - ${doc.society.name}`), creator: "SocietyBook" },
    content,
    footer: (page: number, pages: number) => ({
      columns: [
        { text: pdfText(`${doc.society.name} - ${doc.title} - ${doc.period}`), fontSize: 7, color: "#666666" },
        { text: `Page ${page} of ${pages}`, alignment: "right", fontSize: 7, color: "#666666" },
      ],
      margin: [28, 10, 28, 0],
    }),
    styles: {
      society: { fontSize: 13, bold: true },
      title: { fontSize: 11, bold: true, margin: [0, 6, 0, 2] },
      meta: { fontSize: 8, color: "#333333" },
      section: { fontSize: 9, bold: true, margin: [0, 6, 0, 3] },
      th: { bold: true, fillColor: "#EEEEEE" },
      note: { fontSize: 7, italics: true, color: "#444444", margin: [0, 2, 0, 0] },
    },
  };
  const buf = await pdf().createPdf(definition).getBuffer();
  return new Uint8Array(buf);
}

export async function renderReport(doc: ReportDocument, format: ExportFormat) {
  const body = format === "csv" ? renderCsv(doc) : format === "xlsx" ? renderXlsx(doc) : await renderPdf(doc);
  const name = `${doc.fileName.replace(/[^A-Za-z0-9._-]/g, "_")}.${format}`;
  return new Response(new Blob([body as BlobPart]), {
    headers: {
      "Content-Type": EXPORT_MIME[format],
      "Content-Disposition": `attachment; filename="${name}"`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
