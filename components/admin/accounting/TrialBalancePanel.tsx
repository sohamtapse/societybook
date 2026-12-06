"use client";

import { useEffect, useMemo, useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { AlertTriangle, CheckCircle2, Download, Scale } from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import {
  api,
  errMsg,
  Badge,
  Button,
  EmptyState,
  Field,
  inputCls,
  Loading,
  inr,
  numCls,
  TableWrap,
  tdCls,
  thCls,
  todayIso,
  TYPE_TONE,
  type Account,
} from "./ui";

interface TbRow {
  accountId: string;
  code: string;
  name: string;
  accountType: Account["accountType"];
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
}
interface Tb {
  rows: TbRow[];
  totals: Omit<TbRow, "accountId" | "code" | "name" | "accountType">;
  isBalanced: boolean;
}

const TYPE_ORDER: Account["accountType"][] = ["asset", "liability", "equity", "income", "expense"];

export function downloadCsv(filename: string, rows: Array<Array<string | number>>) {
  const csv = rows
    .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
    .join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function TrialBalancePanel({ data, goTo }: PanelProps) {
  const toast = useToast();
  const current = data.financialYears.find((f) => f.isCurrent);
  const [asOf, setAsOf] = useState(() => {
    const t = todayIso();
    return current && t > current.endDate ? current.endDate : t;
  });
  const [withMovement, setWithMovement] = useState(false);
  const [from, setFrom] = useState(current?.startDate ?? "");
  const [tb, setTb] = useState<Tb | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ asOf });
        if (withMovement && from) qs.set("from", from);
        const r = await api<Tb>(`/api/admin/accounting/trial-balance?${qs}`);
        if (!cancelled) {
          setTb(r);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) {
          toastError(toast, e);
          setError(errMsg(e));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [asOf, from, withMovement, toast]);

  const grouped = useMemo(
    () => TYPE_ORDER.map((t) => ({ type: t, rows: tb?.rows.filter((r) => r.accountType === t) ?? [] })).filter((g) => g.rows.length),
    [tb]
  );

  const cols = withMovement ? 7 : 3;

  function exportCsv() {
    if (!tb) return;
    const head = withMovement
      ? ["Code", "Account", "Type", "Opening Dr", "Opening Cr", "Period Dr", "Period Cr", "Closing Dr", "Closing Cr"]
      : ["Code", "Account", "Type", "Debit", "Credit"];
    const body = tb.rows.map((r) =>
      withMovement
        ? [r.code, r.name, r.accountType, r.openingDebit, r.openingCredit, r.periodDebit, r.periodCredit, r.closingDebit, r.closingCredit]
        : [r.code, r.name, r.accountType, r.closingDebit, r.closingCredit]
    );
    const t = tb.totals;
    const foot = withMovement
      ? ["", "TOTAL", "", t.openingDebit, t.openingCredit, t.periodDebit, t.periodCredit, t.closingDebit, t.closingCredit]
      : ["", "TOTAL", "", t.closingDebit, t.closingCredit];
    downloadCsv(`trial-balance-${asOf}.csv`, [head, ...body, foot]);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-end gap-3 justify-between">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-40">
            <Field label="As of">
              <input type="date" className={inputCls} value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 pb-2">
            <input type="checkbox" checked={withMovement} onChange={(e) => setWithMovement(e.target.checked)} />
            Show opening &amp; period movement
          </label>
          {withMovement && (
            <div className="w-40">
              <Field label="Period from">
                <input type="date" className={inputCls} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
              </Field>
            </div>
          )}
        </div>
        <div className="flex items-center gap-3">
          {tb &&
            (tb.isBalanced ? (
              <span className="flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" /> Debits equal credits
              </span>
            ) : (
              <span className="flex items-center gap-1 text-xs font-semibold text-red-600">
                <AlertTriangle className="w-4 h-4" /> Out of balance
              </span>
            ))}
          <Button variant="secondary" onClick={exportCsv} disabled={!tb?.rows.length}>
            <Download className="w-3.5 h-3.5" /> CSV
          </Button>
        </div>
      </div>

      {!tb ? (
        <Loading error={error} />
      ) : tb.rows.length === 0 ? (
        <EmptyState icon={<Scale className="w-10 h-10" />} title="Nothing posted yet" hint="Balances appear once journal entries are posted." />
      ) : (
        <div className={loading ? "opacity-60 transition-opacity" : ""}>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Account</th>
                {withMovement && (
                  <>
                    <th className={`${thCls} text-right`}>Opening Dr</th>
                    <th className={`${thCls} text-right`}>Opening Cr</th>
                    <th className={`${thCls} text-right`}>Period Dr</th>
                    <th className={`${thCls} text-right`}>Period Cr</th>
                  </>
                )}
                <th className={`${thCls} text-right`}>{withMovement ? "Closing Dr" : "Debit"}</th>
                <th className={`${thCls} text-right`}>{withMovement ? "Closing Cr" : "Credit"}</th>
              </tr>
            </thead>
            <tbody>
              {grouped.map((g) => (
                <GroupRows key={g.type} type={g.type} cols={cols}>
                  {g.rows.map((r) => (
                    <tr
                      key={r.accountId}
                      onClick={() => goTo("ledger", { kind: "account", id: r.accountId })}
                      className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60 cursor-pointer"
                      title="Open ledger"
                    >
                      <td className={tdCls}>
                        <span className="font-mono text-zinc-400 mr-2">{r.code}</span>
                        {r.name}
                      </td>
                      {withMovement && (
                        <>
                          <Amt v={r.openingDebit} />
                          <Amt v={r.openingCredit} />
                          <Amt v={r.periodDebit} />
                          <Amt v={r.periodCredit} />
                        </>
                      )}
                      <Amt v={r.closingDebit} bold />
                      <Amt v={r.closingCredit} bold />
                    </tr>
                  ))}
                </GroupRows>
              ))}
              <tr className="bg-zinc-50 dark:bg-zinc-900 font-bold">
                <td className={tdCls}>Total</td>
                {withMovement && (
                  <>
                    <Amt v={tb.totals.openingDebit} bold />
                    <Amt v={tb.totals.openingCredit} bold />
                    <Amt v={tb.totals.periodDebit} bold />
                    <Amt v={tb.totals.periodCredit} bold />
                  </>
                )}
                <Amt v={tb.totals.closingDebit} bold />
                <Amt v={tb.totals.closingCredit} bold />
              </tr>
            </tbody>
          </TableWrap>
          <p className="text-[11px] text-zinc-400 mt-2">Click an account to open its ledger.</p>
        </div>
      )}
    </div>
  );
}

function GroupRows({ type, cols, children }: { type: Account["accountType"]; cols: number; children: React.ReactNode }) {
  return (
    <>
      <tr>
        <td colSpan={cols} className="px-3 pt-3 pb-1">
          <Badge tone={TYPE_TONE[type]}>{type}</Badge>
        </td>
      </tr>
      {children}
    </>
  );
}

function Amt({ v, bold }: { v: string; bold?: boolean }) {
  return (
    <td className={`${tdCls} ${numCls} ${bold ? "font-semibold" : "text-zinc-500"}`}>
      {v === "0.00" ? <span className="text-zinc-300 dark:text-zinc-700">—</span> : inr(v)}
    </td>
  );
}
