import { read, SSF, utils } from "xlsx";
import { fmt, money, ZERO } from "@/lib/accounting/money";
import type Decimal from "decimal.js";

/**
 * Bank statement parser (CSV / XLSX / XLS). Bank formats vary, so the column layout is detected
 * from the header row (or given explicitly) and every row is validated. Nothing is saved here.
 *
 * Amounts are exact decimals (never floats). Dates default to Indian day-first format.
 */

export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024;
export const MAX_STATEMENT_ROWS = 5000;

export type FileKind = "csv" | "xlsx" | "xls";
export type DateOrder = "dmy" | "mdy" | "ymd";

export interface ColumnMapping {
  /** 0-based index of the header row in the sheet. */
  headerRow: number;
  date: number;
  description: number;
  reference?: number | null;
  /** Separate withdrawal / deposit columns ... */
  debit?: number | null;
  credit?: number | null;
  /** ... or one signed amount column, optionally with a Dr/Cr indicator column. */
  amount?: number | null;
  drCr?: number | null;
  balance?: number | null;
  dateOrder?: DateOrder;
}

export interface ParsedRow {
  rowNumber: number; // 1-based sheet row, for messages
  date: string;
  description: string;
  reference: string | null;
  debit: string; // withdrawal
  credit: string; // deposit
  balance: string | null;
}

export interface ParseResult {
  kind: FileKind;
  headers: string[];
  mapping: ColumnMapping | null;
  rows: ParsedRow[];
  errors: Array<{ row: number | null; message: string }>;
  warnings: string[];
  fromDate: string | null;
  toDate: string | null;
  openingBalance: string | null;
  closingBalance: string | null;
  totalDebit: string;
  totalCredit: string;
}

// ------------------------------------------------------------------ file → grid

export function sniffStatement(bytes: Uint8Array): FileKind | null {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return "xlsx";
  if (bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "xls";
  // Text: must decode as UTF-8 and contain no NUL bytes.
  if (bytes.includes(0)) return null;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "csv";
  } catch {
    return null;
  }
}

/** RFC 4180 CSV with delimiter detection (, ; tab |). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLines = src.split(/\r?\n/).slice(0, 20).join("\n");
  const delims = [",", ";", "\t", "|"];
  const delim = delims
    .map((d) => ({ d, n: firstLines.split(d).length }))
    .sort((a, b) => b.n - a.n)[0].d;
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === "") quoted = true;
    else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out;
}

type Cell = string | number | boolean | null;

function gridOf(bytes: Uint8Array, kind: FileKind): Cell[][] {
  if (kind === "csv") return parseCsv(new TextDecoder("utf-8").decode(bytes));
  const wb = read(bytes, {
    type: "array",
    dense: true,
    cellFormula: false,
    cellHTML: false,
    cellStyles: false,
    cellDates: false,
    sheetRows: MAX_STATEMENT_ROWS + 100,
  });
  const name = wb.SheetNames[0];
  if (!name) return [];
  return utils.sheet_to_json<Cell[]>(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true });
}

// ------------------------------------------------------------------ values

const norm = (v: Cell) => (v === null || v === undefined ? "" : String(v)).replace(/\s+/g, " ").trim();

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function validYmd(y: number, mo: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2200 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Parses a statement date. Excel serial numbers are accepted for spreadsheet cells. */
export function parseStatementDate(v: Cell, order: DateOrder = "dmy"): string | null {
  if (typeof v === "number") {
    if (!(v > 20000 && v < 120000)) return null; // 1954..2228 as Excel serials
    const p = SSF.parse_date_code(v);
    return p ? validYmd(p.y, p.m, p.d) : null;
  }
  const s = norm(v).replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[AP]M)?$/i, ""); // drop a time part
  if (!s) return null;
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return validYmd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9})[-/. ,]*(\d{2}|\d{4})$/);
  if (m) {
    const mo = MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith("sept") ? 4 : 3)];
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return mo ? validYmd(y, mo, +m[1]) : null;
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    if (order === "mdy") return validYmd(y, +m[1], +m[2]);
    if (order === "ymd") return null;
    return validYmd(y, +m[2], +m[1]);
  }
  return null;
}

/**
 * Parses an amount cell exactly: "1,23,456.50", "₹ 500", "(250.00)", "500.00 Cr", "-12". Returns
 * null for blank / dash, throws for anything unreadable. Never goes through floating point for text.
 */
export function parseStatementAmount(v: Cell): { value: Decimal; side: "dr" | "cr" | null } | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("not a number");
    // Spreadsheet numbers: round to paise via their shortest decimal representation.
    return { value: money(String(Math.round(v * 100) / 100)), side: null };
  }
  let s = norm(v);
  if (s === "" || s === "-" || s === "--") return null;
  let side: "dr" | "cr" | null = null;
  const sfx = s.match(/(?<=[\d\s)])(cr|dr)\.?$/i);
  if (sfx) {
    side = sfx[1].toLowerCase() as "dr" | "cr";
    s = s.slice(0, sfx.index).trim();
  }
  s = s.replace(/^(₹|rs\.?|inr)\s*/i, "").replace(/[,\s]/g, "");
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d+(\.\d{1,2})?$/.test(s)) throw new Error(`"${norm(v)}" is not an amount`);
  const d = money(s);
  return { value: neg ? d.neg() : d, side };
}

// ------------------------------------------------------------------ header detection

const KEYS = {
  date: [/^(txn|tran|transaction|posting|post|value|book)?\s*date$/, /^date$/, /^(txn|tran|transaction) dt$/],
  valueDate: [/^value\s*(date|dt)$/],
  description: [/^(narration|description|particulars|remarks|details|transaction (details|remarks|description)|txn description)$/],
  reference: [/^(chq|cheque|ref|reference|utr|instrument)[\s./]*(no|number|id)?[\s./]*((chq|cheque|ref)[\s./]*(no|number)?)?$/, /^(chq|cheque|ref|reference)[\s./]*(no)?[\s./]*(\/)?\s*(ref|cheque|chq)?[\s./]*no\.?$/],
  debit: [/^(withdrawal|withdrawals|debit|debits|dr)\s*(amt|amount)?(\s*\(?(inr|rs|₹)\)?)?\.?$/],
  credit: [/^(deposit|deposits|credit|credits|cr)\s*(amt|amount)?(\s*\(?(inr|rs|₹)\)?)?\.?$/],
  amount: [/^(transaction\s*)?(amount|amt)(\s*\(?(inr|rs|₹)\)?)?$/],
  drCr: [/^(dr\s*\/\s*cr|cr\s*\/\s*dr|debit\s*\/\s*credit|type|txn type|transaction type)$/],
  balance: [/^(closing|running|available)?\s*(balance|bal)(\s*\(?(inr|rs|₹)\)?)?$/],
};

const headerKey = (v: Cell) => norm(v).toLowerCase().replace(/[:*]/g, "").replace(/\s+/g, " ").trim();

function findCol(headers: string[], pats: RegExp[], exclude: Set<number>): number | null {
  for (let i = 0; i < headers.length; i++) {
    if (exclude.has(i)) continue;
    if (pats.some((p) => p.test(headers[i]))) return i;
  }
  return null;
}

/** Looks through the first rows for a header row and maps its columns. */
export function detectMapping(grid: Cell[][]): ColumnMapping | null {
  for (let r = 0; r < Math.min(grid.length, 40); r++) {
    const headers = (grid[r] ?? []).map(headerKey);
    if (headers.filter(Boolean).length < 3) continue;
    const used = new Set<number>();
    const take = (pats: RegExp[]) => {
      const c = findCol(headers, pats, used);
      if (c !== null) used.add(c);
      return c;
    };
    // Prefer the transaction date over the value date.
    const valueDate = findCol(headers, KEYS.valueDate, used);
    if (valueDate !== null) used.add(valueDate);
    let date = take(KEYS.date);
    if (date === null && valueDate !== null) {
      used.delete(valueDate);
      date = valueDate;
    }
    const description = take(KEYS.description);
    const reference = take(KEYS.reference);
    const debit = take(KEYS.debit);
    const credit = take(KEYS.credit);
    const amount = debit === null && credit === null ? take(KEYS.amount) : null;
    const drCr = amount !== null ? take(KEYS.drCr) : null;
    const balance = take(KEYS.balance);
    if (date === null || description === null) continue;
    if (!((debit !== null && credit !== null) || amount !== null)) continue;
    return { headerRow: r, date, description, reference, debit, credit, amount, drCr, balance, dateOrder: "dmy" };
  }
  return null;
}

// ------------------------------------------------------------------ rows

const SKIP_TEXT = /^(opening|closing)\s+balance|^balance\s+(b\/f|c\/f|brought|carried)|^(total|grand total|sub ?total)\b|^\*+\s*end|^statement summary/i;

export function parseStatement(bytes: Uint8Array, opts: { mapping?: ColumnMapping | null } = {}): ParseResult {
  const errors: ParseResult["errors"] = [];
  const warnings: string[] = [];
  const empty = (kind: FileKind): ParseResult => ({
    kind,
    headers: [],
    mapping: null,
    rows: [],
    errors,
    warnings,
    fromDate: null,
    toDate: null,
    openingBalance: null,
    closingBalance: null,
    totalDebit: "0.00",
    totalCredit: "0.00",
  });
  if (bytes.length === 0) {
    errors.push({ row: null, message: "The file is empty" });
    return empty("csv");
  }
  if (bytes.length > MAX_STATEMENT_BYTES) {
    errors.push({ row: null, message: "The file is larger than 5 MB" });
    return empty("csv");
  }
  const kind = sniffStatement(bytes);
  if (!kind) {
    errors.push({ row: null, message: "Upload the statement as CSV or Excel (.xlsx / .xls)" });
    return empty("csv");
  }
  let grid: Cell[][];
  try {
    grid = gridOf(bytes, kind);
  } catch {
    errors.push({ row: null, message: "The file could not be read as a spreadsheet" });
    return empty(kind);
  }
  const mapping = opts.mapping ?? detectMapping(grid);
  if (!mapping) {
    errors.push({
      row: null,
      message:
        "Could not find the header row. It needs a date column, a description/narration column and either withdrawal + deposit columns or an amount column. Choose the columns manually.",
    });
    return { ...empty(kind), headers: (grid[0] ?? []).map(norm) };
  }
  const headers = (grid[mapping.headerRow] ?? []).map(norm);
  const width = headers.length;
  for (const [k, v] of Object.entries(mapping)) {
    if (["headerRow", "dateOrder"].includes(k) || v === null || v === undefined) continue;
    if (typeof v !== "number" || v < 0 || v >= Math.max(width, 1)) {
      errors.push({ row: null, message: `Column for ${k} is outside the header row` });
    }
  }
  if (!((mapping.debit != null && mapping.credit != null) || mapping.amount != null)) {
    errors.push({ row: null, message: "Map either both withdrawal and deposit columns, or an amount column" });
  }
  if (errors.length) return { ...empty(kind), headers, mapping };

  const order = mapping.dateOrder ?? "dmy";
  const rows: ParsedRow[] = [];
  let statedOpening: Decimal | null = null;
  const body = grid.slice(mapping.headerRow + 1);
  if (body.length > MAX_STATEMENT_ROWS) {
    errors.push({ row: null, message: `A statement can have at most ${MAX_STATEMENT_ROWS} rows; split the file` });
    return { ...empty(kind), headers, mapping };
  }
  body.forEach((cells, i) => {
    const rowNumber = mapping.headerRow + i + 2;
    const get = (c: number | null | undefined) => (c === null || c === undefined ? null : cells[c] ?? null);
    const rawDate = get(mapping.date);
    const description = norm(get(mapping.description));
    const allBlank = cells.every((c) => norm(c) === "");
    if (allBlank) return;
    const date = parseStatementDate(rawDate, order);
    if (!date) {
      // Summary / footer lines (opening balance, totals ...) are not transactions.
      const text = cells.map(norm).filter(Boolean).join(" ");
      if (/opening balance|balance b\/f|brought forward/i.test(text) && mapping.balance != null) {
        try {
          const b = parseStatementAmount(get(mapping.balance));
          if (b) statedOpening = b.side === "dr" ? b.value.abs().neg() : b.value;
        } catch {
          /* ignore */
        }
      }
      if (norm(rawDate) === "" || SKIP_TEXT.test(norm(rawDate)) || SKIP_TEXT.test(description)) return;
      errors.push({ row: rowNumber, message: `Unreadable date "${norm(rawDate)}"` });
      return;
    }
    if (SKIP_TEXT.test(description) && mapping.amount == null && norm(get(mapping.debit)) === "" && norm(get(mapping.credit)) === "") {
      return; // e.g. a dated "Opening Balance" line without amounts
    }
    let debit = ZERO;
    let credit = ZERO;
    try {
      if (mapping.amount != null) {
        const a = parseStatementAmount(get(mapping.amount));
        if (!a || a.value.isZero()) {
          errors.push({ row: rowNumber, message: "Amount is missing" });
          return;
        }
        let side = a.side;
        if (mapping.drCr != null) {
          const t = norm(get(mapping.drCr)).toLowerCase();
          if (/^(dr|d|debit|withdrawal)\.?$/.test(t)) side = "dr";
          else if (/^(cr|c|credit|deposit)\.?$/.test(t)) side = "cr";
          else {
            errors.push({ row: rowNumber, message: `Unknown Dr/Cr value "${norm(get(mapping.drCr))}"` });
            return;
          }
        }
        if (side === "dr") debit = a.value.abs();
        else if (side === "cr") credit = a.value.abs();
        else if (a.value.isNegative()) debit = a.value.abs();
        else credit = a.value;
      } else {
        const d = parseStatementAmount(get(mapping.debit));
        const c = parseStatementAmount(get(mapping.credit));
        debit = d ? d.value.abs() : ZERO;
        credit = c ? c.value.abs() : ZERO;
        if (d?.value.isNegative() || c?.value.isNegative()) {
          errors.push({ row: rowNumber, message: "Withdrawal and deposit amounts cannot be negative" });
          return;
        }
      }
    } catch (e) {
      errors.push({ row: rowNumber, message: e instanceof Error ? e.message : "Unreadable amount" });
      return;
    }
    if (debit.gt(0) && credit.gt(0)) {
      errors.push({ row: rowNumber, message: "A row cannot have both a withdrawal and a deposit" });
      return;
    }
    if (debit.isZero() && credit.isZero()) {
      warnings.push(`Row ${rowNumber} has no amount and was skipped`);
      return;
    }
    if (debit.gt("99999999999.99") || credit.gt("99999999999.99")) {
      errors.push({ row: rowNumber, message: "Amount is too large" });
      return;
    }
    let balance: string | null = null;
    if (mapping.balance != null) {
      try {
        const b = parseStatementAmount(get(mapping.balance));
        if (b) balance = fmt(b.side === "dr" ? b.value.abs().neg() : b.value);
      } catch (e) {
        errors.push({ row: rowNumber, message: e instanceof Error ? `Balance: ${e.message}` : "Unreadable balance" });
        return;
      }
    }
    if (!description) {
      errors.push({ row: rowNumber, message: "Description is empty" });
      return;
    }
    const reference = mapping.reference != null ? norm(get(mapping.reference)).slice(0, 128) || null : null;
    rows.push({
      rowNumber,
      date,
      description: description.slice(0, 1000),
      reference,
      debit: fmt(debit),
      credit: fmt(credit),
      balance,
    });
  });

  if (rows.length === 0 && errors.length === 0) errors.push({ row: null, message: "No transactions found in the file" });

  // Banks list newest-first or oldest-first: store oldest-first.
  if (rows.length > 1 && rows[0].date > rows[rows.length - 1].date) {
    rows.reverse();
    warnings.push("Rows were listed newest first; they were put in date order");
  }
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].date < rows[i - 1].date) {
      errors.push({ row: rows[i].rowNumber, message: "Rows are not in date order" });
      break;
    }
  }

  // Running-balance check: each balance = previous balance + deposit - withdrawal. A mismatch
  // almost always means a wrongly mapped column or a missing row.
  let opening: Decimal | null = null;
  let closing: Decimal | null = null;
  const withBal = rows.filter((r) => r.balance !== null);
  if (mapping.balance != null && rows.length && withBal.length === rows.length) {
    const first = rows[0];
    opening = money(first.balance!).minus(money(first.credit)).plus(money(first.debit));
    let run = opening;
    for (const r of rows) {
      run = run.plus(money(r.credit)).minus(money(r.debit));
      if (!run.equals(money(r.balance!))) {
        errors.push({
          row: r.rowNumber,
          message: `Running balance does not agree: expected ${fmt(run)}, statement shows ${r.balance}. Check the column mapping or missing rows.`,
        });
        break;
      }
    }
    closing = money(rows[rows.length - 1].balance!);
    if (statedOpening && !(statedOpening as Decimal).equals(opening)) {
      errors.push({
        row: null,
        message: `The statement's opening balance (${fmt(statedOpening)}) does not agree with its first row (${fmt(opening)})`,
      });
    }
  } else if (mapping.balance != null && withBal.length > 0) {
    warnings.push("Some rows have no balance, so the running balance could not be checked");
  }
  if (!opening && statedOpening) opening = statedOpening;
  if (opening && !closing) {
    closing = rows.reduce((b, r) => b.plus(money(r.credit)).minus(money(r.debit)), opening as Decimal);
  }

  const totalDebit = rows.reduce((s, r) => s.plus(money(r.debit)), ZERO);
  const totalCredit = rows.reduce((s, r) => s.plus(money(r.credit)), ZERO);
  return {
    kind,
    headers,
    mapping,
    rows,
    errors,
    warnings,
    fromDate: rows[0]?.date ?? null,
    toDate: rows[rows.length - 1]?.date ?? null,
    openingBalance: opening ? fmt(opening) : null,
    closingBalance: closing ? fmt(closing) : null,
    totalDebit: fmt(totalDebit),
    totalCredit: fmt(totalCredit),
  };
}
