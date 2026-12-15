"use client";

import { useState } from "react";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { flashToast } from "@/components/ui/toast";

// ------------------------------------------------------------------ props from the server page

export interface ReportPerms {
  /** accounting.view: cash/bank book, ledger, trial balance, receivables, payables */
  canView: boolean;
  /** accounting.view_balance_sheet: balance sheet, income & expenditure */
  canViewBS: boolean;
  /** reports.export: CSV / Excel / PDF downloads */
  canExport: boolean;
  /** bank.reconcile: import statements, match, exclude */
  canReconcile: boolean;
  /** bank.reconcile_approve: approve / reopen reconciliations */
  canApprove: boolean;
  /** accounting.create_entry: book bank-only items (charges, interest) */
  canCreateEntry: boolean;
}

export interface LedgerOpt {
  id: string;
  code: string;
  name: string;
  accountType: string;
  cashBankType: "cash" | "bank" | null;
}

export interface ReportsContext {
  today: string;
  fyStart: string | null;
  perms: ReportPerms;
  /** Active postable ledgers (general ledger filter). Empty without accounting.view. */
  ledgers: LedgerOpt[];
  /** Ledgers a bank-only item can be booked to. Empty without bank.reconcile + accounting.create_entry. */
  counterAccounts: LedgerOpt[];
}

// ------------------------------------------------------------------ report document (same model as the exports)

export type CellType = "text" | "money" | "date" | "number";
export interface DocColumn {
  key: string;
  label: string;
  type?: CellType;
}
export interface DocRow {
  cells: Record<string, string | number | null | undefined>;
  style?: "heading" | "total" | "muted";
  indent?: number;
}
/** One side of a two-sided (Tally horizontal) statement. */
export interface DocSide {
  columns: DocColumn[];
  rows: DocRow[];
  total: DocRow;
}
export interface DocSection {
  title?: string;
  columns: DocColumn[];
  rows: DocRow[];
  /** Two-sided layout: left | right, totals on one line (columns/rows are then empty). */
  sides?: [DocSide, DocSide];
}
export interface ReportDoc {
  title: string;
  period: string;
  filters: Array<{ label: string; value: string }>;
  sections: DocSection[];
  notes: string[];
  fileName: string;
}

/** "1234567.5" -> "12,34,567.50" (Indian grouping) from the decimal string — no float maths. */
export function fmtMoney(v: string | number | null | undefined): string {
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

/** "2026-04-01" -> "01/04/2026" (as in the exported files). */
export function fmtDmy(v: string | null | undefined): string {
  if (!v) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(v);
}

export const isNegative = (v: string | null | undefined) => !!v && /^-/.test(String(v).trim()) && !/^-0(\.0+)?$/.test(String(v).trim());
export const isZero = (v: string | null | undefined) => !v || /^-?0(\.0+)?$/.test(String(v).trim());

/** "2026-04-01" + n days, in UTC so the timezone can never shift the date. */
export function addDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** First day of the month of `iso`. */
export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;

/** Indian financial year (Apr–Mar) start for a date, used when the society has no open year. */
export function fyStartOf(iso: string): string {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  return `${m >= 4 ? y : y - 1}-04-01`;
}

// ------------------------------------------------------------------ file downloads

/**
 * Downloads a generated file (report export / statement file). Fetching first (instead of a plain link)
 * lets a missing permission or a bad filter show as a message rather than a JSON page.
 */
export async function downloadFile(url: string) {
  let res = await fetch(url);
  if (res.status === 401) {
    const renewed = await fetch("/api/auth/refresh", { method: "POST" }).then((r) => r.ok, () => false);
    if (renewed) res = await fetch(url);
  }
  if (res.status === 401) {
    flashToast("warning", "Your session has expired. Please sign in again.");
    // Hard navigation on purpose: no state from the expired session may survive.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
    throw new Error("Your session has expired");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") ?? "";
  const name = /filename="?([^";]+)"?/i.exec(cd)?.[1] ?? "download";
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
  return name;
}

/** CSV / Excel / PDF buttons for one export URL (the format is appended). */
export function ExportButtons({
  url,
  disabled,
  onError,
  onDone,
}: {
  /** URL with its query string, without `format`. */
  url: string;
  disabled?: boolean;
  onError: (e: unknown) => void;
  onDone?: (fileName: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (format: "csv" | "xlsx" | "pdf") => {
    setBusy(format);
    try {
      const name = await downloadFile(`${url}${url.includes("?") ? "&" : "?"}format=${format}`);
      onDone?.(name);
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  };
  const btn =
    "inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-100 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer";
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Export">
      <button type="button" className={btn} disabled={disabled || !!busy} onClick={() => run("csv")}>
        <Download className="w-3.5 h-3.5" /> {busy === "csv" ? "Preparing…" : "CSV"}
      </button>
      <button type="button" className={btn} disabled={disabled || !!busy} onClick={() => run("xlsx")}>
        <FileSpreadsheet className="w-3.5 h-3.5" /> {busy === "xlsx" ? "Preparing…" : "Excel"}
      </button>
      <button type="button" className={btn} disabled={disabled || !!busy} onClick={() => run("pdf")}>
        <FileText className="w-3.5 h-3.5" /> {busy === "pdf" ? "Preparing…" : "PDF"}
      </button>
    </div>
  );
}
