"use client";

import { useEffect, useMemo, useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { BookOpen, Download, Search } from "lucide-react";
import type { LedgerJump, PanelProps } from "./AccountingClient";
import { AccountSelect } from "./JournalsPanel";
import { downloadCsv } from "./TrialBalancePanel";
import {
  api,
  errMsg,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  fmtDate,
  inputCls,
  Loading,
  inr,
  numCls,
  TableWrap,
  tdCls,
  thCls,
  todayIso,
} from "./ui";

type Kind = LedgerJump["kind"];

interface Statement {
  opening: { amount: string; side: "Dr" | "Cr" };
  closing: { amount: string; side: "Dr" | "Cr" };
  totalDebit: string;
  totalCredit: string;
  truncated: boolean;
  lines: Array<{
    lineId: string;
    voucherNumber: string;
    entryDate: string;
    description: string;
    narration: string | null;
    sourceType: string;
    accountCode: string;
    accountName: string;
    debit: string;
    credit: string;
    balance: string;
    balanceSide: "Dr" | "Cr";
  }>;
}

const KINDS: Array<{ id: Kind; label: string }> = [
  { id: "account", label: "General ledger" },
  { id: "flat", label: "Flat ledger" },
  { id: "vendor", label: "Vendor ledger" },
  { id: "fund", label: "Fund ledger" },
];

export function LedgerPanel({ data, flats, jump }: PanelProps & { jump: LedgerJump | null }) {
  const toast = useToast();
  const current = data.financialYears.find((f) => f.isCurrent);
  const [kind, setKind] = useState<Kind>(jump?.kind ?? "account");
  const [entityId, setEntityId] = useState(jump?.id ?? "");
  const [accountFilter, setAccountFilter] = useState(jump?.accountId ?? "");
  const [from, setFrom] = useState(current?.startDate ?? "");
  const [to, setTo] = useState(() => {
    const t = todayIso();
    return current && t > current.endDate ? current.endDate : t;
  });
  const [query, setQuery] = useState<null | { kind: Kind; id: string; accountId: string; from: string; to: string }>(
    jump ? { kind: jump.kind, id: jump.id, accountId: jump.accountId ?? "", from: current?.startDate ?? "", to } : null
  );
  const [stmt, setStmt] = useState<Statement | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!query) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const qs = new URLSearchParams({ to: query.to });
        if (query.from) qs.set("from", query.from);
        if (query.kind === "account") qs.set("accountId", query.id);
        else {
          qs.set(`${query.kind}Id`, query.id);
          if (query.accountId) qs.set("accountId", query.accountId);
        }
        const r = await api<Statement>(`/api/admin/accounting/ledger?${qs}`);
        if (!cancelled) {
          setStmt(r);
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
  }, [query, toast]);

  const entityName = useMemo(() => {
    if (!query) return "";
    if (query.kind === "account") {
      const a = data.accounts.find((x) => x.id === query.id);
      return a ? `${a.code} · ${a.name}` : "";
    }
    if (query.kind === "flat") return `Flat ${flats.find((f) => f.id === query.id)?.flatNumber ?? ""}`;
    if (query.kind === "vendor") return data.vendors.find((v) => v.id === query.id)?.name ?? "";
    return data.funds.find((f) => f.id === query.id)?.name ?? "";
  }, [query, data, flats]);

  // control accounts relevant to the selected dimension, for the optional account filter
  const controlAccounts = data.accounts.filter(
    (a) =>
      !a.isGroup &&
      ((kind === "flat" && a.requiresFlat) || (kind === "vendor" && a.requiresVendor) || (kind === "fund" && a.requiresFund))
  );

  function run(e: React.FormEvent) {
    e.preventDefault();
    if (!entityId) return;
    setQuery({ kind, id: entityId, accountId: kind === "account" ? "" : accountFilter, from, to });
  }

  function exportCsv() {
    if (!stmt) return;
    downloadCsv(`ledger-${entityName.replace(/[^\w-]+/g, "_")}-${query?.to}.csv`, [
      ["Date", "Voucher", "Description", "Account", "Debit", "Credit", "Balance", "Dr/Cr"],
      ["", "", "Opening balance", "", "", "", stmt.opening.amount, stmt.opening.side],
      ...stmt.lines.map((l) => [l.entryDate, l.voucherNumber, l.narration ?? l.description, `${l.accountCode} ${l.accountName}`, l.debit, l.credit, l.balance, l.balanceSide]),
      ["", "", "Closing balance", "", stmt.totalDebit, stmt.totalCredit, stmt.closing.amount, stmt.closing.side],
    ]);
  }

  return (
    <div className="space-y-4">
      <form onSubmit={run} className="grid grid-cols-2 lg:grid-cols-[170px_1fr_1fr_150px_150px_auto] gap-2 items-end">
        <Field label="Ledger">
          <select
            className={inputCls}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as Kind);
              setEntityId("");
              setAccountFilter("");
            }}
          >
            {KINDS.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label={kind === "account" ? "Account" : kind === "flat" ? "Flat" : kind === "vendor" ? "Vendor" : "Fund"}>
          {kind === "account" ? (
            <AccountSelect accounts={data.accounts} value={entityId} onChange={setEntityId} />
          ) : (
            <select className={inputCls} value={entityId} onChange={(e) => setEntityId(e.target.value)}>
              <option value="">Select…</option>
              {kind === "flat" && flats.map((f) => <option key={f.id} value={f.id}>{f.flatNumber}</option>)}
              {kind === "vendor" && data.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              {kind === "fund" && data.funds.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          )}
        </Field>
        {kind !== "account" ? (
          <Field label="Account (optional)">
            <select className={inputCls} value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
              <option value="">All accounts</option>
              {controlAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <div className="hidden lg:block" />
        )}
        <Field label="From">
          <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <input type="date" required className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button type="submit" disabled={!entityId || !to}>
          <Search className="w-3.5 h-3.5" /> Show
        </Button>
      </form>

      {!query ? (
        <EmptyState
          icon={<BookOpen className="w-10 h-10" />}
          title="Choose a ledger"
          hint="General ledger by account, or a flat-, vendor- or fund-wise statement."
        />
      ) : !stmt ? (
        <Loading error={error} />
      ) : (
        <div className={`space-y-3 ${loading ? "opacity-60" : ""}`}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-zinc-950 dark:text-white">{entityName}</h2>
            <Button variant="secondary" onClick={exportCsv}>
              <Download className="w-3.5 h-3.5" /> CSV
            </Button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <Summary label="Opening" value={`${inr(stmt.opening.amount)} ${stmt.opening.side}`} />
            <Summary label="Debits" value={inr(stmt.totalDebit)} />
            <Summary label="Credits" value={inr(stmt.totalCredit)} />
            <Summary label="Closing" value={`${inr(stmt.closing.amount)} ${stmt.closing.side}`} strong />
          </div>
          {stmt.lines.length === 0 ? (
            <EmptyState icon={<BookOpen className="w-8 h-8" />} title="No transactions in this range" />
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th className={thCls}>Date</th>
                  <th className={thCls}>Voucher</th>
                  <th className={thCls}>Particulars</th>
                  {query.kind !== "account" && <th className={thCls}>Account</th>}
                  <th className={`${thCls} text-right`}>Debit</th>
                  <th className={`${thCls} text-right`}>Credit</th>
                  <th className={`${thCls} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {stmt.lines.map((l) => (
                  <tr key={l.lineId} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                    <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(l.entryDate)}</td>
                    <td className={`${tdCls} font-mono whitespace-nowrap`}>{l.voucherNumber}</td>
                    <td className={`${tdCls} max-w-xs`}>
                      <div className="truncate" title={l.description}>
                        {l.narration && l.narration !== "Opening balance" ? l.narration : l.description}
                      </div>
                      {l.sourceType === "reversal" && <Badge tone="amber">reversal</Badge>}
                    </td>
                    {query.kind !== "account" && (
                      <td className={`${tdCls} whitespace-nowrap text-zinc-500`}>{l.accountName}</td>
                    )}
                    <td className={`${tdCls} ${numCls}`}>{l.debit !== "0.00" ? inr(l.debit) : ""}</td>
                    <td className={`${tdCls} ${numCls}`}>{l.credit !== "0.00" ? inr(l.credit) : ""}</td>
                    <td className={`${tdCls} ${numCls} font-semibold`}>
                      {inr(l.balance)} <span className="text-zinc-400 font-normal">{l.balanceSide}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          {stmt.truncated && (
            <p className="text-[11px] text-amber-600">Showing the first 1,000 lines. Narrow the date range to see the rest.</p>
          )}
        </div>
      )}
    </div>
  );
}

function Summary({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Card className="p-3">
      <div className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">{label}</div>
      <div className={`mt-0.5 font-mono tabular-nums text-sm ${strong ? "font-bold text-zinc-950 dark:text-white" : "text-zinc-700 dark:text-zinc-300"}`}>
        {value}
      </div>
    </Card>
  );
}
