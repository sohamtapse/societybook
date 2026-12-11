"use client";

import { useState } from "react";
import { AlertTriangle, ClipboardCheck, HandCoins, Landmark, PieChart, RefreshCw } from "lucide-react";
import { Button, Card, EmptyState, Field, Loading, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { StatCard, fmtDate, inr, useLoad } from "@/components/collections/shared";
import type { ExpensesContext } from "./ExpensesClient";

interface Summary {
  pendingApproval: { count: number; total: string };
  payables: string;
  vendorAdvances: string;
  overdue: string;
  bills: Record<string, { count: number; total: string }>;
  expense: { from: string | null; to: string; total: string; rows: Array<{ accountId: string; code: string; name: string; amount: string }> };
}

interface Aging {
  asOf: string;
  total: string;
  buckets: Array<{ key: string; label: string; amount: string }>;
  bills: Array<{
    billId: string;
    referenceNumber: string | null;
    billNumber: string | null;
    billDate: string;
    dueDate: string | null;
    vendorName: string;
    outstanding: string;
    daysOverdue: number;
    bucket: string;
  }>;
}

/** Share of the period's total, as a width percentage for the bar (display only). */
function pct(part: string, total: string) {
  const t = Number(total);
  if (!(t > 0)) return 0;
  return Math.max(0, Math.min(100, (Number(part) / t) * 100));
}

export function OverviewPanel({ today, fyStart, goTo }: ExpensesContext) {
  const [from, setFrom] = useState(fyStart ?? `${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const rangeOk = !!from && !!to && from <= to;
  const summary = useLoad<Summary>(rangeOk ? `/api/admin/expenses/summary?from=${from}&to=${to}` : null);
  const aging = useLoad<Aging>("/api/admin/expenses/aging");
  const s = summary.data;
  const a = aging.data;

  return (
    <div className="space-y-6">
      {!s ? (
        <Loading error={summary.error} />
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button onClick={() => goTo("bills", { status: "pending_approval" })} className="text-left cursor-pointer">
            <StatCard
              label="Awaiting approval"
              value={s.pendingApproval.count}
              hint={`${inr(s.pendingApproval.total)} · tap to review`}
              tone={s.pendingApproval.count ? "amber" : "zinc"}
              icon={<ClipboardCheck className="w-4 h-4" />}
            />
          </button>
          <StatCard label="Payable to vendors" value={inr(s.payables)} hint="Sundry creditors (ledger)" icon={<Landmark className="w-4 h-4" />} />
          <StatCard
            label="Overdue bills"
            value={inr(s.overdue)}
            hint="Past their due date"
            tone={Number(s.overdue) > 0 ? "red" : "zinc"}
            icon={<AlertTriangle className="w-4 h-4" />}
          />
          <StatCard
            label="Advances with vendors"
            value={inr(s.vendorAdvances)}
            hint="Paid but not yet billed"
            icon={<HandCoins className="w-4 h-4" />}
          />
        </div>
      )}

      <Card className="p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-zinc-950 dark:text-white flex items-center gap-2">
              <PieChart className="w-4 h-4 text-emerald-600" /> Expense by category
            </h2>
            <p className="text-[11px] text-zinc-500 mt-0.5">From the ledger: approved bills, paid expenses and journal entries. Cancelled bills net to zero.</p>
          </div>
          <div className="flex items-end gap-2">
            <div className="w-36">
              <Field label="From">
                <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
              </Field>
            </div>
            <div className="w-36">
              <Field label="To">
                <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={inputCls} />
              </Field>
            </div>
            <Button variant="ghost" onClick={summary.reload} loading={summary.loading} aria-label="Refresh">
              {!summary.loading && <RefreshCw className="w-3.5 h-3.5" />}
            </Button>
          </div>
        </div>
        {!rangeOk ? (
          <p className="text-xs text-red-600">The start date must be on or before the end date.</p>
        ) : !s ? null : s.expense.rows.length === 0 ? (
          <EmptyState icon={<PieChart className="w-8 h-8" />} title="No expenses in this period" />
        ) : (
          <div className="space-y-2">
            {s.expense.rows.map((r) => (
              <div key={r.accountId} className="space-y-1">
                <div className="flex justify-between gap-3 text-xs">
                  <span className="text-zinc-700 dark:text-zinc-300">
                    <span className="font-mono text-zinc-400 mr-1.5">{r.code}</span>
                    {r.name}
                  </span>
                  <span className="font-mono tabular-nums font-semibold">{inr(r.amount)}</span>
                </div>
                <div className="h-1.5 rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${Number(r.amount) < 0 ? "bg-zinc-400" : "bg-emerald-500"}`}
                    style={{ width: `${pct(r.amount, s.expense.total)}%` }}
                  />
                </div>
              </div>
            ))}
            <div className="flex justify-between pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs font-bold">
              <span>Total expense</span>
              <span className="font-mono tabular-nums">{inr(s.expense.total)}</span>
            </div>
          </div>
        )}
      </Card>

      <Card className="p-4 sm:p-5 space-y-4">
        <div>
          <h2 className="text-sm font-bold text-zinc-950 dark:text-white">Unpaid vendor bills by age</h2>
          <p className="text-[11px] text-zinc-500 mt-0.5">Days past the due date (or the bill date when there is no due date).</p>
        </div>
        {!a ? (
          <Loading error={aging.error} />
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {a.buckets.map((b) => (
                <div key={b.key} className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3">
                  <div className="text-[10px] uppercase tracking-wide text-zinc-500 font-semibold">{b.label}</div>
                  <div className={`mt-1 font-mono text-sm font-bold ${b.key !== "notDue" && Number(b.amount) > 0 ? "text-red-600 dark:text-red-400" : ""}`}>
                    {inr(b.amount)}
                  </div>
                </div>
              ))}
            </div>
            {a.bills.length === 0 ? (
              <p className="text-xs text-zinc-500">No unpaid vendor bills. 🎉</p>
            ) : (
              <TableWrap>
                <thead>
                  <tr>
                    <th className={thCls}>Vendor</th>
                    <th className={thCls}>Bill</th>
                    <th className={thCls}>Bill date</th>
                    <th className={thCls}>Due</th>
                    <th className={`${thCls} text-right`}>Overdue</th>
                    <th className={`${thCls} text-right`}>Unpaid</th>
                  </tr>
                </thead>
                <tbody>
                  {a.bills.slice(0, 25).map((b) => (
                    <tr key={b.billId}>
                      <td className={`${tdCls} font-semibold`}>{b.vendorName}</td>
                      <td className={`${tdCls} font-mono text-[11px]`}>
                        {b.referenceNumber}
                        {b.billNumber && <span className="text-zinc-400"> · {b.billNumber}</span>}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(b.billDate)}</td>
                      <td className={`${tdCls} whitespace-nowrap`}>{b.dueDate ? fmtDate(b.dueDate) : "—"}</td>
                      <td className={`${tdCls} ${numCls} ${b.daysOverdue > 0 ? "text-red-600 dark:text-red-400" : "text-zinc-400"}`}>
                        {b.daysOverdue > 0 ? `${b.daysOverdue} d` : "—"}
                      </td>
                      <td className={`${tdCls} ${numCls} font-semibold`}>{inr(b.outstanding)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
            {a.bills.length > 25 && (
              <Button variant="ghost" onClick={() => goTo("bills", { status: "approved" })}>
                See all {a.bills.length} unpaid bills
              </Button>
            )}
          </>
        )}
      </Card>
    </div>
  );
}
