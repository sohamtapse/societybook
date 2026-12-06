"use client";

import { useEffect, useMemo, useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { AlertTriangle, CheckCircle2, Download, Wallet } from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import { downloadCsv } from "./TrialBalancePanel";
import {
  api,
  errMsg,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  inputCls,
  Loading,
  inr,
  numCls,
  paiseToString,
  TableWrap,
  tdCls,
  thCls,
  toPaise,
  todayIso,
  Button,
} from "./ui";

type Dim = "flat" | "vendor" | "fund";

interface BalanceRow {
  id: string;
  code: string;
  name: string;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  balance: string;
  balanceSide: "Dr" | "Cr";
}

interface ReconRow {
  accountId: string;
  code: string;
  name: string;
  dimension: Dim;
  glBalance: string;
  subledgerTotal: string;
  difference: string;
  ok: boolean;
}

const DIMS: Array<{ id: Dim; label: string; hint: string }> = [
  { id: "flat", label: "Flat-wise", hint: "Dr = flat owes the society · Cr = advance / credit with the society" },
  { id: "vendor", label: "Vendor-wise", hint: "Cr = society owes the vendor" },
  { id: "fund", label: "Fund-wise", hint: "Cr = balance held in the fund" },
];

export function BalancesPanel({ data, goTo }: PanelProps) {
  const toast = useToast();
  const current = data.financialYears.find((f) => f.isCurrent);
  const [dim, setDim] = useState<Dim>("flat");
  const [asOf, setAsOf] = useState(() => {
    const t = todayIso();
    return current && t > current.endDate ? current.endDate : t;
  });
  const [rows, setRows] = useState<BalanceRow[] | null>(null);
  const [recon, setRecon] = useState<{ rows: ReconRow[]; allReconciled: boolean; integrityOk: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [b, r] = await Promise.all([
          api<{ rows: BalanceRow[] }>(`/api/admin/accounting/balances?dimension=${dim}&asOf=${asOf}`),
          api<{ control: { rows: ReconRow[]; allReconciled: boolean }; integrity: { ok: boolean } }>(
            `/api/admin/accounting/reconciliation?asOf=${asOf}`
          ),
        ]);
        if (!cancelled) {
          setRows(b.rows);
          setRecon({ rows: r.control.rows, allReconciled: r.control.allReconciled, integrityOk: r.integrity.ok });
          setError(null);
        }
      } catch (e) {
        if (!cancelled) {
          toastError(toast, e);
          setError(errMsg(e));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dim, asOf, toast]);

  // Net per party across its control accounts (e.g. dues minus advances for a flat)
  const net = useMemo(() => {
    let dr = BigInt(0);
    let cr = BigInt(0);
    for (const r of rows ?? []) {
      const v = toPaise(r.balance) ?? BigInt(0);
      if (r.balanceSide === "Dr") dr += v;
      else cr += v;
    }
    return { dr: paiseToString(dr), cr: paiseToString(cr) };
  }, [rows]);

  const meta = DIMS.find((d) => d.id === dim)!;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="inline-flex rounded-lg bg-zinc-100 dark:bg-zinc-800 p-0.5" role="tablist">
            {DIMS.map((d) => (
              <button
                key={d.id}
                role="tab"
                aria-selected={dim === d.id}
                onClick={() => {
                  setRows(null);
                  setDim(d.id);
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                  dim === d.id ? "bg-white dark:bg-zinc-950 shadow-xs text-zinc-950 dark:text-white" : "text-zinc-500"
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
          <div className="w-40">
            <Field label="As of">
              <input type="date" className={inputCls} value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)} />
            </Field>
          </div>
        </div>
        <Button
          variant="secondary"
          disabled={!rows?.length}
          onClick={() =>
            downloadCsv(`${dim}-balances-${asOf}.csv`, [
              ["Code", "Name", "Account", "Debit", "Credit", "Balance", "Dr/Cr"],
              ...(rows ?? []).map((r) => [r.code, r.name, `${r.accountCode} ${r.accountName}`, r.debit, r.credit, r.balance, r.balanceSide]),
            ])
          }
        >
          <Download className="w-3.5 h-3.5" /> CSV
        </Button>
      </div>
      <p className="text-[11px] text-zinc-500 -mt-3">{meta.hint}</p>

      {rows === null ? (
        <Loading error={error} />
      ) : rows.length === 0 ? (
        <EmptyState icon={<Wallet className="w-10 h-10" />} title="No outstanding balances" hint={`Nothing ${meta.label.toLowerCase()} as of this date.`} />
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>{dim === "flat" ? "Flat" : dim === "vendor" ? "Vendor" : "Fund"}</th>
                <th className={thCls}>Account</th>
                <th className={`${thCls} text-right`}>Total Dr</th>
                <th className={`${thCls} text-right`}>Total Cr</th>
                <th className={`${thCls} text-right`}>Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr
                  key={`${r.id}:${r.accountId}`}
                  onClick={() => goTo("ledger", { kind: dim, id: r.id, accountId: r.accountId })}
                  className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60 cursor-pointer"
                  title="Open ledger"
                >
                  <td className={`${tdCls} font-semibold`}>{r.name}</td>
                  <td className={`${tdCls} text-zinc-500`}>
                    <span className="font-mono mr-1.5">{r.accountCode}</span>
                    {r.accountName}
                  </td>
                  <td className={`${tdCls} ${numCls} text-zinc-500`}>{inr(r.debit)}</td>
                  <td className={`${tdCls} ${numCls} text-zinc-500`}>{inr(r.credit)}</td>
                  <td className={`${tdCls} ${numCls} font-semibold ${r.balanceSide === "Dr" && dim === "flat" ? "text-red-600 dark:text-red-400" : ""}`}>
                    {inr(r.balance)} <span className="text-zinc-400 font-normal">{r.balanceSide}</span>
                  </td>
                </tr>
              ))}
              <tr className="bg-zinc-50 dark:bg-zinc-900 font-bold">
                <td className={tdCls} colSpan={4}>
                  Total
                </td>
                <td className={`${tdCls} ${numCls}`}>
                  {net.dr !== "0.00" && <div>{inr(net.dr)} Dr</div>}
                  {net.cr !== "0.00" && <div>{inr(net.cr)} Cr</div>}
                </td>
              </tr>
            </tbody>
          </TableWrap>
          <p className="text-[11px] text-zinc-400">Click a row to open that statement.</p>
        </>
      )}

      {/* reconciliation */}
      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-zinc-950 dark:text-white">Control account reconciliation</h3>
            <p className="text-[11px] text-zinc-500 mt-0.5">
              Each control account&apos;s ledger balance must equal the sum of its flat / vendor / fund balances.
            </p>
          </div>
          {recon &&
            (recon.allReconciled && recon.integrityOk ? (
              <span className="flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" /> All reconciled
              </span>
            ) : (
              <span className="flex items-center gap-1 text-xs font-semibold text-red-600">
                <AlertTriangle className="w-4 h-4" /> Needs attention
              </span>
            ))}
        </div>
        {recon && (
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Control account</th>
                <th className={thCls}>By</th>
                <th className={`${thCls} text-right`}>Ledger</th>
                <th className={`${thCls} text-right`}>Sum of parties</th>
                <th className={`${thCls} text-right`}>Difference</th>
              </tr>
            </thead>
            <tbody>
              {recon.rows.map((r) => (
                <tr key={`${r.accountId}:${r.dimension}`}>
                  <td className={tdCls}>
                    <span className="font-mono text-zinc-400 mr-1.5">{r.code}</span>
                    {r.name}
                  </td>
                  <td className={`${tdCls} text-zinc-500`}>{r.dimension}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(r.glBalance)}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(r.subledgerTotal)}</td>
                  <td className={`${tdCls} ${numCls} ${r.ok ? "text-emerald-600" : "text-red-600 font-bold"}`}>
                    {r.ok ? "✓" : inr(r.difference)}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
        {recon && !recon.integrityOk && (
          <ErrorBanner message="Ledger integrity check failed: an entry is unbalanced or has no lines. Contact support." />
        )}
      </Card>
    </div>
  );
}
