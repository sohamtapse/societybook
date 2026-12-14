/**
 * CSV helpers shared by browser downloads and server exports, written for Excel:
 *  - a UTF-8 byte-order mark, so ₹, "·" and Marathi names are not garbled;
 *  - spreadsheet formula injection guard (text starting with = + - @ is prefixed with ');
 *  - long digit-only references (UTR, cheque, account numbers) and numbers with a leading zero are
 *    written as ="…" so Excel keeps them as text instead of 3.14E+14 (Excel keeps only 15 digits).
 */

export const CSV_BOM = "﻿";

/** Text that must stay text in Excel. Amounts and counts should NOT go through this. */
export function csvText(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/^\d{12,}$/.test(s) || /^0\d+$/.test(s)) return `="${s}"`;
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Quotes a cell when needed (comma, quote, line break). */
export function csvCell(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/**
 * Builds a CSV document. Cells that are numbers are written as numbers; strings go through csvText,
 * except strings that are plain decimal amounts (e.g. "2500.00"), which stay numbers.
 */
export function buildCsv(rows: Array<Array<string | number | null | undefined>>): string {
  return (
    CSV_BOM +
    rows
      .map((r) =>
        r
          .map((c) => {
            if (typeof c === "number") return String(c);
            const s = c ?? "";
            return csvCell(/^-?\d{1,11}(\.\d{1,2})?$/.test(s) && !/^0\d/.test(s) ? s : csvText(s));
          })
          .join(",")
      )
      .join("\r\n") +
    "\r\n"
  );
}

/** Browser only: downloads rows as a CSV file. */
export function downloadCsv(filename: string, rows: Array<Array<string | number | null | undefined>>) {
  const url = URL.createObjectURL(new Blob([buildCsv(rows)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
