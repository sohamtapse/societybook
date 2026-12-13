"use client";

import { AlertCircle, CheckCircle2, Loader2, X } from "lucide-react";
import { flashToast } from "@/components/ui/toast";
import type { ReactNode } from "react";

// ------------------------------------------------------------------ shared types
export interface Account {
  id: string;
  code: string;
  name: string;
  accountType: "asset" | "liability" | "equity" | "income" | "expense";
  parentAccountId: string | null;
  isGroup: boolean;
  requiresFlat: boolean;
  requiresVendor: boolean;
  requiresFund: boolean;
  isSystemAccount: boolean;
  systemKey: string | null;
  isActive: boolean;
  /** cash | bank: shown in the cash book / bank book; bank ledgers can be reconciled. */
  cashBankType?: "cash" | "bank" | null;
}

export interface Period {
  id: string;
  periodNumber: number;
  name: string;
  startDate: string;
  endDate: string;
  isLocked: boolean;
}

export interface FinancialYear {
  id: string;
  label: string;
  startDate: string;
  endDate: string;
  status: string;
  isCurrent: boolean;
  periods: Period[];
}

export interface Vendor {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  gstin: string | null;
  isActive: boolean;
}

export interface Fund {
  id: string;
  code: string;
  name: string;
  fundType: string;
  controlAccountId: string | null;
  isActive: boolean;
}

export interface FlatOption {
  id: string;
  flatNumber: string;
}

export interface Perms {
  canView: boolean;
  canCreateEntry: boolean;
  canApprove: boolean;
  canManageSetup: boolean;
}

// ------------------------------------------------------------------ api helper
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

export async function api<T = Record<string, unknown>>(
  path: string,
  init?: { method?: string; body?: unknown; headers?: Record<string, string> }
): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: {
      ...(init?.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // Hard navigation on purpose (see commit a933d0d): drops all client state so nothing
    // from an expired session can leak into the next login.
    flashToast("warning", "Your session has expired. Please sign in again.");
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/login";
  }
  if (!res.ok) {
    let msg = (data as { error?: string }).error || `Request failed (${res.status})`;
    const details = (data as { details?: Record<string, unknown> }).details;
    if (msg === "Validation failed" && details) {
      const first = Object.entries(details).find(([k]) => k !== "_errors");
      if (first) msg = `Invalid ${first[0]}`;
    }
    throw new ApiError(msg, res.status, (data as { code?: string }).code);
  }
  return data as T;
}

export function errMsg(e: unknown, fallback = "Something went wrong") {
  return e instanceof Error ? e.message : fallback;
}

// ------------------------------------------------------------------ money & dates
/** Exact paise from a decimal string; null when invalid. Never uses floats for arithmetic. */
export function toPaise(v: string): bigint | null {
  const s = v.trim();
  if (s === "") return BigInt(0);
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * BigInt(100) + BigInt((f + "00").slice(0, 2));
}

export function paiseToString(p: bigint): string {
  const neg = p < BigInt(0);
  const a = neg ? -p : p;
  const s = `${a / BigInt(100)}.${String(a % BigInt(100)).padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

/** Indian digit grouping for display only (e.g. 12,34,567.89). Input is a 2-dp string. */
export function inr(v: string | null | undefined): string {
  if (v === null || v === undefined || v === "") return "—";
  const neg = v.startsWith("-");
  const [i, f = "00"] = (neg ? v.slice(1) : v).split(".");
  const last3 = i.slice(-3);
  const rest = i.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3 : last3;
  return `${neg ? "-" : ""}₹${grouped}.${f.padEnd(2, "0").slice(0, 2)}`;
}

export function todayIso(): string {
  return new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD in local time
}

export function fmtDate(iso: string): string {
  const [y, m, d] = iso.slice(0, 10).split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${d} ${months[Number(m) - 1]} ${y}`;
}

// ------------------------------------------------------------------ primitives
export const inputCls =
  "w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-500/40";

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-zinc-400 mt-1">{hint}</span>}
    </label>
  );
}

export function Button({
  children,
  variant = "primary",
  loading,
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  loading?: boolean;
}) {
  const styles = {
    primary:
      "bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 shadow-xs",
    secondary:
      "bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-900 dark:text-zinc-100",
    ghost:
      "text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-zinc-800",
    danger: "bg-red-600 hover:bg-red-700 text-white",
  }[variant];
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${styles} ${className}`}
    >
      {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs ${className}`}
    >
      {children}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="alert"
      className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2"
    >
      <AlertCircle className="w-4 h-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function SuccessBanner({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div
      role="status"
      className="p-3 rounded-lg text-xs bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2"
    >
      <CheckCircle2 className="w-4 h-4 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

export function Modal({
  title,
  icon,
  onClose,
  children,
  wide,
}: {
  title: string;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-start sm:items-center justify-center p-4 bg-zinc-950/60 backdrop-blur-xs overflow-y-auto"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? "max-w-4xl" : "max-w-md"} my-8 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 sm:p-6 shadow-2xl space-y-4`}
      >
        <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-3">
          <h2 className="text-base font-bold text-zinc-950 dark:text-white flex items-center gap-2">
            {icon}
            <span>{title}</span>
          </h2>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 p-1 rounded-md cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Badge({
  children,
  tone = "zinc",
}: {
  children: ReactNode;
  tone?: "zinc" | "emerald" | "amber" | "red" | "blue" | "violet";
}) {
  const tones = {
    zinc: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
    emerald: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400",
    amber: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400",
    red: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-400",
    blue: "bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-400",
    violet: "bg-violet-50 text-violet-700 dark:bg-violet-950/50 dark:text-violet-400",
  }[tone];
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium ${tones}`}>
      {children}
    </span>
  );
}

export function EmptyState({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className="p-10 text-center rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900/40 text-zinc-500">
      <div className="mx-auto mb-2 opacity-40 w-fit">{icon}</div>
      <div className="text-sm font-semibold">{title}</div>
      {hint && <div className="text-xs text-zinc-400 mt-1">{hint}</div>}
    </div>
  );
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-zinc-500 p-6 justify-center">
      <Loader2 className="w-4 h-4 animate-spin" /> {label}
    </div>
  );
}

/** Spinner while loading; if the load failed (error set), say so instead of spinning forever. */
export function Loading({ error }: { error?: string | null }) {
  if (!error) return <Spinner />;
  return (
    <div className="flex flex-col items-center gap-3 p-8 text-center rounded-2xl border border-dashed border-red-200 dark:border-red-900/60 bg-red-50/40 dark:bg-red-950/20">
      <AlertCircle className="w-6 h-6 text-red-500" />
      <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Couldn&apos;t load this section</div>
      <div className="text-xs text-zinc-500 max-w-md">{error}</div>
      <Button variant="secondary" onClick={() => window.location.reload()}>
        Reload page
      </Button>
    </div>
  );
}

/** Table wrapper that scrolls horizontally on narrow screens. */
export function TableWrap({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-xs">{children}</table>
    </div>
  );
}

export const thCls =
  "px-3 py-2 text-left text-[10px] font-mono uppercase tracking-wider text-zinc-500 bg-zinc-50 dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 whitespace-nowrap";
export const tdCls = "px-3 py-2 border-b border-zinc-100 dark:border-zinc-800/70 text-zinc-800 dark:text-zinc-200";
export const numCls = "text-right font-mono tabular-nums whitespace-nowrap";

export const TYPE_TONE: Record<Account["accountType"], "blue" | "violet" | "amber" | "emerald" | "red"> = {
  asset: "blue",
  liability: "violet",
  equity: "amber",
  income: "emerald",
  expense: "red",
};

/** Accounts a journal line may post to: active, non-group. */
export function postable(accounts: Account[]) {
  return accounts.filter((a) => a.isActive && !a.isGroup);
}

export function dimensionOf(a: Account | undefined): "flat" | "vendor" | "fund" | null {
  if (!a) return null;
  if (a.requiresFlat) return "flat";
  if (a.requiresVendor) return "vendor";
  if (a.requiresFund) return "fund";
  return null;
}
