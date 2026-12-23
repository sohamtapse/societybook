"use client";

import { fmtDate, inr } from "./shared";

/** Mirrors PayAheadView (lib/services/collections/pay-ahead.ts). */
export interface PayAhead {
  paidUpTo: string | null;
  monthly: string | null;
  problem: string | null;
  duesIncluded: string;
  options: Array<{ months: number; amount: string; paidUpTo: string }>;
  yearOffer: null | {
    yearLabel: string;
    lastPaymentDate: string;
    discount: string;
    fullAmount: string;
    amount: string;
    startsLater: boolean;
  };
  discounts: Array<{ yearLabel: string; amount: string }>;
}

/** Buttons that fill in the amount for paying 3 / 6 / 12 months ahead, or the full year with its discount. */
export function PayAheadChoices({
  payAhead,
  amount,
  onPick,
}: {
  payAhead: PayAhead;
  /** The amount now in the form, to mark the matching choice. */
  amount: string | null;
  onPick: (amount: string) => void;
}) {
  const { options, yearOffer } = payAhead;
  if (!options.length && !yearOffer) return null;
  const hasDues = payAhead.duesIncluded !== "0.00";
  const cls = (on: boolean) =>
    `w-full text-left px-3 py-2 rounded-xl border transition-colors cursor-pointer ${
      on
        ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40"
        : "border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-900"
    }`;
  return (
    <div className="space-y-2">
      <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Pay ahead</div>
      {yearOffer && (
        <button type="button" onClick={() => onPick(yearOffer.amount)} aria-pressed={amount === yearOffer.amount} className={cls(amount === yearOffer.amount)}>
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-xs font-semibold">Full year {yearOffer.yearLabel}</span>
            <span className="text-sm font-mono font-semibold">{inr(yearOffer.amount)}</span>
          </span>
          <span className="block text-[11px] text-emerald-700 dark:text-emerald-400">
            {inr(yearOffer.discount)} discount on {inr(yearOffer.fullAmount)} if paid by {fmtDate(yearOffer.lastPaymentDate)}
          </span>
          {yearOffer.startsLater && <span className="block text-[11px] text-zinc-500">The discount is added with the year&apos;s first bill.</span>}
        </button>
      )}
      {options.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {options.map((o) => (
            <button key={o.months} type="button" onClick={() => onPick(o.amount)} aria-pressed={amount === o.amount} className={cls(amount === o.amount)}>
              <span className="block text-xs font-semibold">{o.months} months</span>
              <span className="block text-sm font-mono">{inr(o.amount)}</span>
              <span className="block text-[11px] text-zinc-500">Paid up to {o.paidUpTo}</span>
            </button>
          ))}
        </div>
      )}
      <p className="text-[11px] text-zinc-500">
        {hasDues ? `Includes present dues of ${inr(payAhead.duesIncluded)}. ` : ""}
        At today&apos;s charges; if they change, the difference is billed or stays as an advance.
      </p>
    </div>
  );
}
