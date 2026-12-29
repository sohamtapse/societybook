"use client";

import { useMemo } from "react";
import { ErrorBanner, Spinner, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { fmtDate, inr, paiseToString, toPaise, useLoad } from "@/components/collections/shared";
import type { PayAhead } from "@/components/collections/PayAheadChoices";

export interface DueItem {
  demandId: string | null;
  demandNumber: string | null;
  billDate: string | null;
  dueDate: string | null;
  principalDue: string;
  interestDue: string;
  totalDue: string;
}
export interface FlatDues {
  flat: { id: string; label: string };
  position: { maintenanceDue: string; interestDue: string; advance: string; net: string };
  items: DueItem[];
  payAhead: PayAhead;
}

export interface AllocationState {
  mode: "auto" | "manual";
  /** keyed by demandId, or "opening" for un-billed / opening dues */
  amounts: Record<string, string>;
}
export const AUTO_ALLOCATION: AllocationState = { mode: "auto", amounts: {} };

const keyOf = (i: DueItem) => i.demandId ?? "opening";
const ZERO = BigInt(0);

/**
 * Validates the manual split against the payment amount and the flat's dues.
 * Returns the API payload (undefined = automatic, oldest dues first) or an error message.
 */
export function buildAllocations(
  state: AllocationState,
  items: DueItem[] | null,
  amount: string | null
): { allocations?: Array<{ demandId: string | null; amount: string }>; error?: string } {
  if (state.mode === "auto") return {};
  if (!items) return { error: "Dues are still loading." };
  if (!amount) return { error: "Enter the payment amount first." };
  const budget = toPaise(amount) ?? ZERO;
  let sum = ZERO;
  const out: Array<{ demandId: string | null; amount: string }> = [];
  for (const it of items) {
    const raw = (state.amounts[keyOf(it)] ?? "").trim();
    if (!raw) continue;
    const p = toPaise(raw);
    if (p === null) return { error: `Amount for ${it.demandNumber ?? "previous dues"} is not a valid amount.` };
    if (p === ZERO) continue;
    if (p > (toPaise(it.totalDue) ?? ZERO)) {
      return { error: `${inr(paiseToString(p))} is more than the ${inr(it.totalDue)} due on ${it.demandNumber ?? "previous dues"}.` };
    }
    sum += p;
    out.push({ demandId: it.demandId, amount: paiseToString(p) });
  }
  if (sum > budget) return { error: `The split adds up to ${inr(paiseToString(sum))}, more than the payment of ${inr(amount)}.` };
  if (!out.length) return { error: "Enter an amount against at least one due, or switch to automatic." };
  return { allocations: out };
}

/** Oldest-first preview of what "automatic" will do (mirrors the server's rule at the item level). */
function autoPlan(items: DueItem[], amount: string | null) {
  let budget = amount ? toPaise(amount) ?? ZERO : ZERO;
  const map: Record<string, bigint> = {};
  for (const it of items) {
    if (budget <= ZERO) break;
    const due = toPaise(it.totalDue) ?? ZERO;
    const take = due < budget ? due : budget;
    if (take > ZERO) map[keyOf(it)] = take;
    budget -= take;
  }
  return { map, leftover: budget };
}

/** Loads one flat's open dues (null flatId = nothing to load). */
export function useFlatDues(flatId: string | null) {
  return useLoad<FlatDues>(flatId ? `/api/admin/maintenance/flats/${flatId}/dues` : null);
}

export function AllocationEditor({
  dues,
  amount,
  value,
  onChange,
}: {
  dues: { data?: FlatDues; error: string | null };
  /** normalised amount ("1234.50") or null when not yet valid */
  amount: string | null;
  value: AllocationState;
  onChange: (v: AllocationState) => void;
}) {
  const { data, error } = dues;
  const items = useMemo(() => data?.items ?? [], [data]);
  const auto = useMemo(() => autoPlan(items, amount), [items, amount]);

  const manualSum = useMemo(
    () => items.reduce((s, it) => s + (toPaise((value.amounts[keyOf(it)] ?? "").trim()) ?? ZERO), ZERO),
    [items, value.amounts]
  );
  const budget = amount ? toPaise(amount) ?? ZERO : ZERO;
  const leftover = value.mode === "auto" ? auto.leftover : budget - manualSum;

  if (!data) return error ? <ErrorBanner message={error} /> : <Spinner label="Loading the flat's dues…" />;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">Apply this payment to</div>
        <div className="inline-flex rounded-lg border border-zinc-200 dark:border-zinc-800 p-0.5 text-[11px] font-semibold">
          {(["auto", "manual"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onChange({ ...value, mode: m })}
              className={`px-2.5 py-1 rounded-md cursor-pointer ${
                value.mode === m ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900" : "text-zinc-500"
              }`}
            >
              {m === "auto" ? "Oldest dues first" : "Choose bills"}
            </button>
          ))}
        </div>
      </div>

      {items.length === 0 ? (
        <p className="text-[11px] text-zinc-500 p-3 rounded-lg bg-zinc-50 dark:bg-zinc-900">
          This flat has no unpaid dues
          {data.position.advance !== "0.00" ? ` (it already holds an advance of ${inr(data.position.advance)})` : ""}. The whole
          amount will be kept as an advance and used against future bills.
        </p>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Due</th>
              <th className={`${thCls} text-right`}>Outstanding</th>
              <th className={`${thCls} text-right`}>{value.mode === "auto" ? "Will settle" : "Apply"}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((it) => {
              const k = keyOf(it);
              return (
                <tr key={k}>
                  <td className={tdCls}>
                    {it.demandNumber ? (
                      <>
                        <span className="font-mono">{it.demandNumber}</span>
                        {it.dueDate && <span className="text-zinc-400 text-[10px] ml-1.5">due {fmtDate(it.dueDate)}</span>}
                      </>
                    ) : (
                      "Previous dues (opening balance)"
                    )}
                    {it.interestDue !== "0.00" && (
                      <span className="block text-[10px] text-zinc-400">incl. interest / penalty {inr(it.interestDue)} (settled first)</span>
                    )}
                  </td>
                  <td className={`${tdCls} ${numCls}`}>{inr(it.totalDue)}</td>
                  <td className={`${tdCls} ${numCls} w-36`}>
                    {value.mode === "auto" ? (
                      auto.map[k] ? inr(paiseToString(auto.map[k])) : "—"
                    ) : (
                      <div className="flex items-center gap-1 justify-end">
                        <input
                          value={value.amounts[k] ?? ""}
                          onChange={(e) => onChange({ ...value, amounts: { ...value.amounts, [k]: e.target.value } })}
                          inputMode="decimal"
                          placeholder="0.00"
                          aria-label={`Amount for ${it.demandNumber ?? "previous dues"}`}
                          className={`${inputCls} text-right font-mono w-24 py-1`}
                        />
                        <button
                          type="button"
                          className="text-[10px] text-emerald-700 dark:text-emerald-400 font-semibold cursor-pointer"
                          onClick={() => onChange({ ...value, amounts: { ...value.amounts, [k]: it.totalDue } })}
                          title="Fill the full amount due"
                        >
                          Full
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}

      {amount && (
        <p className={`text-[11px] ${leftover < ZERO ? "text-red-600" : "text-zinc-500"}`}>
          {leftover < ZERO
            ? `The split is ${inr(paiseToString(-leftover))} more than the payment.`
            : leftover > ZERO
              ? `${inr(paiseToString(leftover))} will be kept as an advance for this flat.`
              : "The full amount goes against dues."}
        </p>
      )}
    </div>
  );
}
