"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { flashToast } from "@/components/ui/toast";
import { Badge, errMsg } from "@/components/admin/accounting/ui";

export { inr, fmtDate, toPaise, paiseToString, errMsg } from "@/components/admin/accounting/ui";

// ------------------------------------------------------------------ types (mirror the API JSON)
export type PayState = "unpaid" | "partially_paid" | "paid" | "cancelled";
export type PaymentStatus = "initiated" | "pending_verification" | "approved" | "rejected" | "failed" | "reversed";
export type PaymentMode = "razorpay" | "upi" | "bank_transfer" | "cash" | "cheque";

export interface Demand {
  id: string;
  flatId: string;
  flatLabel: string;
  demandNumber: string;
  billingMonth: number;
  billingYear: number;
  /** Months the bill covers. */
  periodMonths: number;
  periodLabel: string;
  billDate: string;
  dueDate: string;
  principalAmount: string;
  /** Interest charged on the bill itself (late penalties are separate). */
  interestAmount: string;
  /** Late penalties added to this bill since, removed ones left out. */
  penaltyAmount: string;
  totalAmount: string;
  paidAmount: string;
  balance: string;
  status: "posted" | "cancelled";
  payState: PayState;
  overdue: boolean;
  billingRunId: string | null;
  journalEntryId: string | null;
  cancelReason: string | null;
  /** regular = the month's bill; supplementary = an extra bill (with its reason). */
  billType: "regular" | "supplementary";
  extraReason: string | null;
}

/** One late month's penalty on a bill. */
export interface BillPenalty {
  id: string;
  monthLabel: string;
  chargedOn: string;
  type: "fixed" | "percent";
  value: string;
  unpaid: string;
  amount: string;
  waivedAt: string | null;
  waiveReason: string | null;
}

export interface PaymentRow {
  id: string;
  flatId: string;
  flatLabel?: string;
  paymentMode: PaymentMode;
  paymentMethodId: string | null;
  amount: string;
  paymentDate: string;
  utrReference: string | null;
  chequeNumber: string | null;
  remarks: string | null;
  submittedByType: "resident" | "staff";
  status: PaymentStatus;
  failureReason: string | null;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  journalEntryId: string | null;
  verifiedAt: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
  receiptId?: string | null;
  receiptNumber?: string | null;
  receiptStatus?: string | null;
}

export interface BankAccountView {
  id: string;
  bankName: string;
  branchName: string | null;
  accountName: string;
  accountNumber: string;
  accountType: string;
  ifscCode: string;
}

export interface MethodView {
  id: string;
  methodType: "upi_qr" | "bank_transfer";
  label: string;
  upiId: string | null;
  payeeName: string | null;
  hasQr: boolean;
  qrVersion: number;
  instructions: string | null;
  displayOrder?: number;
  isActive?: boolean;
  bankAccount: BankAccountView | null;
}

// ------------------------------------------------------------------ labels & badges
export const MODE_LABEL: Record<PaymentMode, string> = {
  razorpay: "Online (Razorpay)",
  upi: "UPI",
  bank_transfer: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
};

export const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const PAY_STATE: Record<PayState, { label: string; tone: "zinc" | "emerald" | "amber" | "red" | "blue" | "violet" }> = {
  unpaid: { label: "Unpaid", tone: "red" },
  partially_paid: { label: "Part paid", tone: "amber" },
  paid: { label: "Paid", tone: "emerald" },
  cancelled: { label: "Cancelled", tone: "zinc" },
};

export function PayStateBadge({ state, overdue }: { state: PayState; overdue?: boolean }) {
  const s = PAY_STATE[state];
  return (
    <span className="inline-flex items-center gap-1">
      <Badge tone={s.tone}>{s.label}</Badge>
      {overdue && <Badge tone="red">Overdue</Badge>}
    </span>
  );
}

const STATUS: Record<PaymentStatus, { label: string; tone: "zinc" | "emerald" | "amber" | "red" | "blue" | "violet" }> = {
  initiated: { label: "Checkout started", tone: "zinc" },
  pending_verification: { label: "Awaiting verification", tone: "amber" },
  approved: { label: "Approved", tone: "emerald" },
  rejected: { label: "Rejected", tone: "red" },
  failed: { label: "Failed", tone: "red" },
  reversed: { label: "Reversed", tone: "violet" },
};

export function PaymentStatusBadge({ status }: { status: PaymentStatus }) {
  const s = STATUS[status] ?? { label: status, tone: "zinc" as const };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

// ------------------------------------------------------------------ fetch helper
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

/**
 * JSON / multipart fetch for the collections screens. On 401 it does a hard navigation to the right
 * login page (staff vs resident) so no state from an expired session survives.
 */
export async function call<T = Record<string, unknown>>(
  path: string,
  init: { method?: string; body?: unknown; form?: FormData; headers?: Record<string, string>; loginPath?: string } = {}
): Promise<T> {
  const send = () =>
    fetch(path, {
      method: init.method ?? (init.body !== undefined || init.form ? "POST" : "GET"),
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...init.headers,
      },
      body: init.form ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
    });
  let res = await send();
  if (res.status === 401) {
    // The short-lived access token may simply have expired: renew it once and retry the same request
    // (same body, same Idempotency-Key, so a retried POST can never be applied twice).
    const renewed = await fetch("/api/auth/refresh", { method: "POST" }).then((r) => r.ok, () => false);
    if (renewed) res = await send();
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    flashToast("warning", "Your session has expired. Please sign in again.");
    window.location.href = init.loginPath ?? "/login";
    throw new ApiError("Your session has expired", 401);
  }
  if (!res.ok) {
    let msg = (data as { error?: string }).error || `Request failed (${res.status})`;
    const details = (data as { details?: Record<string, unknown> }).details;
    if (msg === "Validation failed" && details) {
      const first = Object.entries(details).find(([k]) => k !== "_errors");
      if (first) msg = `Please check the ${first[0].replace(/([A-Z])/g, " $1").toLowerCase()} field`;
    }
    throw new ApiError(msg, res.status, (data as { code?: string }).code);
  }
  return data as T;
}

/**
 * GET `url` (null = don't load) and keep the last good data while reloading.
 * `loading` is true until the response for the CURRENT url/reload arrives. `reload()` refetches.
 */
export function useLoad<T>(url: string | null, loginPath?: string) {
  const [state, setState] = useState<{ url: string | null; key: string; data?: T; error?: string | null }>({
    url: null,
    key: "",
  });
  const [nonce, setNonce] = useState(0);
  const key = `${url}#${nonce}`;
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    call<T>(url, { loginPath }).then(
      (data) => !cancelled && setState({ url, key, data, error: null }),
      (e) => !cancelled && setState((s) => ({ url, key, data: s.url === url ? s.data : undefined, error: errMsg(e) }))
    );
    return () => {
      cancelled = true;
    };
  }, [url, key, loginPath]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  // Data is kept while RE-loading the same URL, but never shown for a different URL
  // (e.g. flat 102's dues must not appear while flat 101's are loading).
  const sameUrl = !!url && state.url === url;
  return {
    data: sameUrl ? state.data : undefined,
    error: sameUrl ? state.error ?? null : null,
    loading: !!url && state.key !== key,
    reload,
  };
}

/** A fresh key per user action: retries of the SAME action reuse it, so nothing is posted twice. */
export function newIdempotencyKey(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** Validates a rupee amount typed by a user: up to 2 decimals, > 0. Returns a normalised "1234.50" or null. */
export function cleanAmount(v: string): string | null {
  const s = v.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  const norm = `${BigInt(i)}.${(f + "00").slice(0, 2)}`;
  return norm === "0.00" ? null : norm;
}

/** Today's date in India (YYYY-MM-DD) regardless of the browser's timezone. */
export function todayIndia(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

// ------------------------------------------------------------------ small UI bits
export function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* clipboard blocked: the value is visible anyway */
        }
      }}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 cursor-pointer"
      aria-label={`${label} ${value}`}
    >
      {done ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
      {done ? "Copied" : label}
    </button>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = "zinc",
  icon,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: "zinc" | "emerald" | "amber" | "red";
  icon?: ReactNode;
}) {
  const t = {
    zinc: "text-zinc-950 dark:text-white",
    emerald: "text-emerald-700 dark:text-emerald-400",
    amber: "text-amber-700 dark:text-amber-400",
    red: "text-red-600 dark:text-red-400",
  }[tone];
  return (
    <div className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 p-4 shadow-xs">
      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-zinc-500">
        {label}
        {icon}
      </div>
      <div className={`mt-1.5 text-lg sm:text-xl font-bold font-mono tabular-nums ${t}`}>{value}</div>
      {hint && <div className="text-[11px] text-zinc-500 mt-0.5">{hint}</div>}
    </div>
  );
}

export function KeyValue({ k, v, mono }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-zinc-100 dark:border-zinc-800/70 last:border-0">
      <span className="text-[11px] text-zinc-500 shrink-0">{k}</span>
      <span className={`text-xs text-right text-zinc-900 dark:text-zinc-100 break-all ${mono ? "font-mono" : ""}`}>{v}</span>
    </div>
  );
}
