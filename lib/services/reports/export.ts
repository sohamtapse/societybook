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

/** One side of a two-sided ("T", Tally horizontal) statement: its own columns, rows and total. */
export interface ReportSide {
  columns: ReportColumn[];
  rows: ReportRow[];
  /** The side's grand total, drawn on the same line as the other side's. */
  total: ReportRow;
}

export interface ReportSection {
  title?: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  /**
   * Two-sided layout (liabilities | assets, expenditure | income, receipts | payments). When set,
   * `columns`/`rows` are empty: screen, PDF and Excel draw the sides next to each other with the
   * totals on one line; CSV lists the left side, then the right.
   */
  sides?: [ReportSide, ReportSide];
}

/** Rows of a two-sided section paired line by line; the shorter side is padded with blank lines. */
export function pairSides(sides: [ReportSide, ReportSide]): Array<[ReportRow | null, ReportRow | null]> {
  const n = Math.max(sides[0].rows.length, sides[1].rows.length);
  return Array.from({ length: n }, (_, i) => [sides[0].rows[i] ?? null, sides[1].rows[i] ?? null]);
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
    const parts = sec.sides
      ? sec.sides.map((sd, i) => ({ columns: sd.columns, rows: [...sd.rows, sd.total], gap: i > 0 }))
      : [{ columns: sec.columns, rows: sec.rows, gap: false }];
    for (const part of parts) {
      if (part.gap) out.push("");
      out.push(part.columns.map((c) => csvCell(c.label)).join(","));
      for (const r of part.rows) {
        out.push(
          part.columns
            .map((c, i) => {
              let v = plainValue(c, r.cells[c.key]);
              if (i === 0 && r.indent) v = "  ".repeat(r.indent) + v;
              return csvCell(v);
            })
            .join(",")
        );
      }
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
  // Spreadsheet column widths: wide for the particulars column of each table, narrow for figures.
  const colW: number[] = [];
  const noteWidths = (columns: ReportColumn[], offset: number) =>
    columns.forEach((c, i) => {
      const w = c.type && c.type !== "text" ? 16 : i === 0 || (c.width ?? 1) >= 3 ? 36 : 14;
      colW[offset + i] = Math.max(colW[offset + i] ?? 4, w);
    });
  /** Cells of one row of one table (or one side), starting at spreadsheet column `offset`. */
  const cellsOf = (columns: ReportColumn[], r: ReportRow | null, rowIdx: number, offset: number) =>
    columns.map((c, ci) => {
      if (!r) return null;
      const v = r.cells[c.key];
      if (v === null || v === undefined || v === "") return null;
      if ((c.type === "money" || c.type === "number") && /^-?\d+(\.\d+)?$/.test(String(v))) {
        if (c.type === "money") moneyCells.push([rowIdx, offset + ci]);
        return Number(v); // display value; the decimal string is exact to 2 dp and < 1e12
      }
      const s = String(v);
      return ci === 0 && r.indent ? "  ".repeat(r.indent) + s : s;
    });
  for (const sec of doc.sections) {
    aoa.push([]);
    if (sec.title) {
      boldRows.push(aoa.length);
      aoa.push([sec.title]);
    }
    if (sec.sides) {
      // Tally horizontal layout: left side, one blank column, right side; totals on one line.
      const [l, r] = sec.sides;
      const off = l.columns.length + 1;
      noteWidths(l.columns, 0);
      noteWidths(r.columns, off);
      boldRows.push(aoa.length);
      aoa.push([...l.columns.map((c) => c.label), null, ...r.columns.map((c) => c.label)]);
      for (const [a, b] of pairSides(sec.sides)) {
        const rowIdx = aoa.length;
        aoa.push([...cellsOf(l.columns, a, rowIdx, 0), null, ...cellsOf(r.columns, b, rowIdx, off)]);
      }
      const rowIdx = aoa.length;
      boldRows.push(rowIdx);
      aoa.push([...cellsOf(l.columns, l.total, rowIdx, 0), null, ...cellsOf(r.columns, r.total, rowIdx, off)]);
      continue;
    }
    noteWidths(sec.columns, 0);
    boldRows.push(aoa.length);
    aoa.push(sec.columns.map((c) => c.label));
    for (const r of sec.rows) {
      const rowIdx = aoa.length;
      if (r.style === "total" || r.style === "heading") boldRows.push(rowIdx);
      aoa.push(cellsOf(sec.columns, r, rowIdx, 0));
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
  ws["!cols"] = Array.from({ length: Math.max(2, colW.length) }, (_, i) => ({ wch: colW[i] ?? 4 }));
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
  const wide = doc.sections.some((s) => (s.sides ? s.sides[0].columns.length + s.sides[1].columns.length : s.columns.length) > 6);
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
  const isNum = (c: ReportColumn) => c.type === "money" || c.type === "number";
  const headCells = (columns: ReportColumn[]) =>
    columns.map((c) => ({ text: pdfText(c.label), style: "th", alignment: isNum(c) ? "right" : "left" }));
  /** PDF cells of one row (or one side of a row); a null row is a blank line on the shorter side. */
  const rowCells = (columns: ReportColumn[], r: ReportRow | null, grand = false) =>
    columns.map((c, ci) => {
      if (!r) return { text: "" };
      const v = r.cells[c.key];
      const text =
        c.type === "money" ? formatInr(v as string) : c.type === "date" ? formatDate(v as string) : v === null || v === undefined ? "" : String(v);
      const strong = grand || r.style === "total" || r.style === "heading";
      return {
        text: pdfText(text),
        alignment: isNum(c) ? "right" : "left",
        bold: strong,
        color: r.style === "muted" ? "#71717A" : undefined,
        italics: r.style === "muted" || undefined,
        fillColor: grand ? "#E4E4E7" : r.style === "total" ? "#F4F4F5" : undefined,
        margin: ci === 0 && r.indent ? [r.indent * 8, 0, 0, 0] : undefined,
        noWrap: isNum(c),
      };
    });
  const widthsOf = (columns: ReportColumn[]) => columns.map((c) => (c.type && c.type !== "text" ? "auto" : "*"));
  /** Tally look: a rule under the header and above/below totals, light lines elsewhere. */
  const tallyLayout = (strongRows: Set<number>, gapCol?: number) => ({
    hLineWidth: (i: number, node: { table: { body: unknown[] } }) =>
      i === 0 || i === 1 || i === node.table.body.length || strongRows.has(i) || strongRows.has(i - 1) ? 0.8 : 0.25,
    hLineColor: (i: number) => (i <= 1 ? "#18181B" : "#A1A1AA"),
    vLineWidth: (i: number) => (gapCol !== undefined && (i === gapCol || i === gapCol + 1) ? 0.8 : 0),
    vLineColor: () => "#18181B",
    paddingTop: () => 2,
    paddingBottom: () => 2,
  });
  for (const sec of doc.sections) {
    if (sec.title) content.push({ text: pdfText(sec.title), style: "section" });
    if (sec.sides) {
      const [l, r] = sec.sides;
      const gap = l.columns.length;
      const pairs = pairSides(sec.sides);
      const body = [
        [...headCells(l.columns), { text: "" }, ...headCells(r.columns)],
        ...pairs.map(([a, b]) => [...rowCells(l.columns, a), { text: "" }, ...rowCells(r.columns, b)]),
        [...rowCells(l.columns, l.total, true), { text: "" }, ...rowCells(r.columns, r.total, true)],
      ];
      content.push({
        table: { headerRows: 1, widths: [...widthsOf(l.columns), 4, ...widthsOf(r.columns)], dontBreakRows: true, body },
        layout: tallyLayout(new Set([body.length - 1]), gap),
        margin: [0, 0, 0, 10],
      });
      continue;
    }
    const body = sec.rows.map((r) => rowCells(sec.columns, r));
    if (!body.length) {
      body.push([{ text: "No entries", colSpan: sec.columns.length, italics: true, color: "#71717A" }, ...sec.columns.slice(1).map(() => ({}))] as never);
    }
    const strong = new Set(sec.rows.flatMap((r, i) => (r.style === "total" ? [i + 1] : [])));
    content.push({
      table: { headerRows: 1, widths: widthsOf(sec.columns), dontBreakRows: true, body: [headCells(sec.columns), ...body] },
      layout: tallyLayout(strong),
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
      th: { bold: true, fillColor: "#F4F4F5" },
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
