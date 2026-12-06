"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Landmark, Plus, Trash2 } from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import { AccountSelect } from "./JournalsPanel";
import {
  api,
  Button,
  Card,
  dimensionOf,
  ErrorBanner,
  errMsg,
  Field,
  fmtDate,
  inputCls,
  inr,
  paiseToString,
  Spinner,
  SuccessBanner,
  toPaise,
} from "./ui";

interface Row {
  key: number;
  partyId: string;
  amount: string;
}
interface GenericRow {
  key: number;
  accountId: string;
  dimId: string;
  side: "debit" | "credit";
  amount: string;
}

let k = 0;
const row = (): Row => ({ key: ++k, partyId: "", amount: "" });
const grow = (side: "debit" | "credit" = "debit"): GenericRow => ({ key: ++k, accountId: "", dimId: "", side, amount: "" });

export function OpeningBalancesPanel({ data, flats, perms, goTo }: PanelProps) {
  const years = [...data.financialYears].sort((a, b) => a.startDate.localeCompare(b.startDate));
  const [fyId, setFyId] = useState(years[0]?.id ?? "");
  const fy = years.find((y) => y.id === fyId);

  const [existing, setExisting] = useState<Array<{ id: string; voucherNumber: string; status: string }> | null>(null);
  const [general, setGeneral] = useState<GenericRow[]>([grow("debit")]);
  const [dues, setDues] = useState<Row[]>([]);
  const [advances, setAdvances] = useState<Row[]>([]);
  const [payables, setPayables] = useState<Row[]>([]);
  const [fundBal, setFundBal] = useState<Row[]>([]);
  const [autoBalance, setAutoBalance] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!fyId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await api<{ entries: Array<{ id: string; voucherNumber: string; status: string }> }>(
          `/api/admin/accounting/opening-balances?financialYearId=${fyId}`
        );
        if (!cancelled) setExisting(r.entries);
      } catch (e) {
        if (!cancelled) setError(errMsg(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fyId, reloadKey]);

  const active = existing?.find((e) => e.status === "posted");
  const accMap = useMemo(() => new Map(data.accounts.map((a) => [a.id, a])), [data.accounts]);

  const totals = useMemo(() => {
    let dr = BigInt(0);
    let cr = BigInt(0);
    let bad = false;
    const add = (v: string, side: "dr" | "cr") => {
      const p = toPaise(v);
      if (p === null) bad = true;
      else if (side === "dr") dr += p;
      else cr += p;
    };
    general.forEach((g) => g.accountId && add(g.amount, g.side === "debit" ? "dr" : "cr"));
    dues.forEach((r) => r.partyId && add(r.amount, "dr"));
    advances.forEach((r) => r.partyId && add(r.amount, "cr"));
    payables.forEach((r) => r.partyId && add(r.amount, "cr"));
    fundBal.forEach((r) => r.partyId && add(r.amount, "cr"));
    return { dr, cr, diff: dr - cr, bad };
  }, [general, dues, advances, payables, fundBal]);

  const hasLines = totals.dr + totals.cr > BigInt(0);
  const missingDim = general.some((g) => g.accountId && dimensionOf(accMap.get(g.accountId)) && !g.dimId);
  const balanced = totals.diff === BigInt(0);
  const canPost = perms.canManageSetup && !active && hasLines && !totals.bad && !missingDim && (balanced || autoBalance);

  async function submit() {
    setLoading(true);
    setError(null);
    try {
      const keep = (rs: Row[]) => rs.filter((r) => r.partyId && (toPaise(r.amount) ?? BigInt(0)) > BigInt(0));
      const r = await api<{ entry: { voucherNumber: string }; adjustment: string | null }>(
        "/api/admin/accounting/opening-balances",
        {
          method: "POST",
          body: {
            financialYearId: fyId,
            autoBalance,
            lines: general
              .filter((g) => g.accountId && (toPaise(g.amount) ?? BigInt(0)) > BigInt(0))
              .map((g) => {
                const dim = dimensionOf(accMap.get(g.accountId));
                return {
                  accountId: g.accountId,
                  [g.side]: g.amount.trim(),
                  ...(dim ? { [`${dim}Id`]: g.dimId } : {}),
                };
              }),
            flatDues: keep(dues).map((x) => ({ flatId: x.partyId, amount: x.amount.trim() })),
            flatAdvances: keep(advances).map((x) => ({ flatId: x.partyId, amount: x.amount.trim() })),
            vendorPayables: keep(payables).map((x) => ({ vendorId: x.partyId, amount: x.amount.trim() })),
            fundBalances: keep(fundBal).map((x) => ({ fundId: x.partyId, amount: x.amount.trim() })),
          },
        }
      );
      setDone(
        `Posted ${r.entry.voucherNumber}` + (r.adjustment ? `. Difference ${r.adjustment} went to Opening Balance Adjustment.` : ".")
      );
      setGeneral([grow("debit")]);
      setDues([]);
      setAdvances([]);
      setPayables([]);
      setFundBal([]);
      setReloadKey((x) => x + 1);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }

  if (!fy) return <Spinner />;

  return (
    <div className="space-y-5 max-w-4xl">
      <div className="flex flex-col sm:flex-row sm:items-end gap-3 justify-between">
        <div className="w-56">
          <Field label="Financial year">
            <select
              className={inputCls}
              value={fyId}
              onChange={(e) => {
                setExisting(null);
                setDone(null);
                setFyId(e.target.value);
              }}
            >
              {years.map((y) => (
                <option key={y.id} value={y.id}>
                  FY {y.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <p className="text-[11px] text-zinc-500 sm:text-right">
          Balances brought forward from your previous books, dated {fmtDate(fy.startDate)}.
        </p>
      </div>

      <SuccessBanner message={done} />
      <ErrorBanner message={error} />

      {existing === null ? (
        <Spinner />
      ) : active ? (
        <Card className="p-4 text-xs space-y-2">
          <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-4 h-4" /> Opening balances posted for FY {fy.label} ({active.voucherNumber})
          </div>
          <p className="text-zinc-500">
            To change them, reverse {active.voucherNumber} in Journals (filter source &quot;Opening&quot;), then post
            again here.
          </p>
          <Button variant="secondary" onClick={() => goTo("journals")}>
            Go to Journals
          </Button>
        </Card>
      ) : !perms.canManageSetup ? (
        <Card className="p-4 text-xs text-zinc-500">No opening balances posted for this year.</Card>
      ) : (
        <>
          <Section title="Cash, bank & other balances" hint="Assets on the debit side, liabilities/capital on the credit side.">
            {general.map((g) => {
              const dim = dimensionOf(accMap.get(g.accountId));
              return (
                <div key={g.key} className="grid grid-cols-2 sm:grid-cols-[1.6fr_1fr_100px_130px_32px] gap-2">
                  <div className="col-span-2 sm:col-span-1">
                    <AccountSelect
                      accounts={data.accounts}
                      value={g.accountId}
                      onChange={(id) => setGeneral((gs) => gs.map((x) => (x.key === g.key ? { ...x, accountId: id, dimId: "" } : x)))}
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-1">
                    {dim ? (
                      <PartySelect
                        kind={dim}
                        value={g.dimId}
                        data={data}
                        flats={flats}
                        onChange={(v) => setGeneral((gs) => gs.map((x) => (x.key === g.key ? { ...x, dimId: v } : x)))}
                      />
                    ) : (
                      <div className="hidden sm:block" />
                    )}
                  </div>
                  <select
                    className={inputCls}
                    aria-label="Side"
                    value={g.side}
                    onChange={(e) => setGeneral((gs) => gs.map((x) => (x.key === g.key ? { ...x, side: e.target.value as GenericRow["side"] } : x)))}
                  >
                    <option value="debit">Debit</option>
                    <option value="credit">Credit</option>
                  </select>
                  <AmountInput
                    value={g.amount}
                    onChange={(v) => setGeneral((gs) => gs.map((x) => (x.key === g.key ? { ...x, amount: v } : x)))}
                  />
                  <RemoveBtn onClick={() => setGeneral((gs) => gs.filter((x) => x.key !== g.key))} />
                </div>
              );
            })}
            <AddBtn onClick={() => setGeneral((gs) => [...gs, grow("debit")])} label="Add line" />
          </Section>

          <PartySection
            title="Flat-wise dues"
            hint="Amounts each flat owed on the opening date (debit Maintenance Receivable)."
            kind="flat"
            rows={dues}
            setRows={setDues}
            data={data}
            flats={flats}
          />
          <PartySection
            title="Flat-wise advances"
            hint="Amounts flats had paid in advance (credit Member Advances)."
            kind="flat"
            rows={advances}
            setRows={setAdvances}
            data={data}
            flats={flats}
          />
          <PartySection
            title="Vendor payables"
            hint="Unpaid bills on the opening date (credit Sundry Creditors)."
            kind="vendor"
            rows={payables}
            setRows={setPayables}
            data={data}
            flats={flats}
          />
          <PartySection
            title="Fund balances"
            hint="Balance in each fund (credit the fund's account)."
            kind="fund"
            rows={fundBal}
            setRows={setFundBal}
            data={data}
            flats={flats}
          />

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex gap-5 font-mono tabular-nums">
                <span>Dr {inr(paiseToString(totals.dr))}</span>
                <span>Cr {inr(paiseToString(totals.cr))}</span>
              </div>
              {!hasLines ? (
                <span className="text-zinc-400">Enter balances above</span>
              ) : balanced ? (
                <span className="flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" /> Balanced
                </span>
              ) : (
                <span className="flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400">
                  <AlertTriangle className="w-4 h-4" /> Difference{" "}
                  {inr(paiseToString(totals.diff < BigInt(0) ? -totals.diff : totals.diff))}
                </span>
              )}
            </div>
            {hasLines && !balanced && (
              <label className="flex items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300">
                <input type="checkbox" className="mt-0.5" checked={autoBalance} onChange={(e) => setAutoBalance(e.target.checked)} />
                <span>
                  Post the difference to <b>Opening Balance Adjustment</b> (review it with your accountant afterwards).
                </span>
              </label>
            )}
            {totals.bad && <p className="text-[11px] text-red-600">Amounts must be numbers with up to 2 decimals.</p>}
            {missingDim && <p className="text-[11px] text-amber-600">Choose the flat / vendor / fund for each tracked account.</p>}
            <div className="flex justify-end">
              <Button onClick={submit} loading={loading} disabled={!canPost}>
                <Landmark className="w-4 h-4" /> Post opening balances
              </Button>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint: string; children: React.ReactNode }) {
  return (
    <Card className="p-4 space-y-2">
      <div>
        <h3 className="text-sm font-bold text-zinc-950 dark:text-white">{title}</h3>
        <p className="text-[11px] text-zinc-500">{hint}</p>
      </div>
      {children}
    </Card>
  );
}

function PartySection({
  title,
  hint,
  kind,
  rows,
  setRows,
  data,
  flats,
}: {
  title: string;
  hint: string;
  kind: "flat" | "vendor" | "fund";
  rows: Row[];
  setRows: React.Dispatch<React.SetStateAction<Row[]>>;
  data: PanelProps["data"];
  flats: PanelProps["flats"];
}) {
  const used = new Set(rows.map((r) => r.partyId));
  return (
    <Section title={title} hint={hint}>
      {rows.map((r) => (
        <div key={r.key} className="grid grid-cols-[1fr_130px_32px] gap-2">
          <PartySelect
            kind={kind}
            value={r.partyId}
            data={data}
            flats={flats}
            exclude={used}
            onChange={(v) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, partyId: v } : x)))}
          />
          <AmountInput value={r.amount} onChange={(v) => setRows((rs) => rs.map((x) => (x.key === r.key ? { ...x, amount: v } : x)))} />
          <RemoveBtn onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />
        </div>
      ))}
      <AddBtn onClick={() => setRows((rs) => [...rs, row()])} label={`Add ${kind}`} />
    </Section>
  );
}

function PartySelect({
  kind,
  value,
  onChange,
  data,
  flats,
  exclude,
}: {
  kind: "flat" | "vendor" | "fund";
  value: string;
  onChange: (v: string) => void;
  data: PanelProps["data"];
  flats: PanelProps["flats"];
  exclude?: Set<string>;
}) {
  const opts =
    kind === "flat"
      ? flats.map((f) => ({ id: f.id, label: f.flatNumber }))
      : kind === "vendor"
        ? data.vendors.filter((v) => v.isActive).map((v) => ({ id: v.id, label: v.name }))
        : data.funds.filter((f) => f.isActive).map((f) => ({ id: f.id, label: f.name }));
  return (
    <select className={inputCls} value={value} onChange={(e) => onChange(e.target.value)} aria-label={`Select ${kind}`}>
      <option value="">Select {kind}…</option>
      {opts
        .filter((o) => o.id === value || !exclude?.has(o.id))
        .map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
    </select>
  );
}

function AmountInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const invalid = toPaise(value) === null;
  return (
    <input
      inputMode="decimal"
      placeholder="0.00"
      aria-label="Amount"
      aria-invalid={invalid}
      className={`${inputCls} text-right font-mono ${invalid ? "border-red-400" : ""}`}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function RemoveBtn({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label="Remove" className="p-2 text-zinc-400 hover:text-red-600 cursor-pointer">
      <Trash2 className="w-4 h-4" />
    </button>
  );
}

function AddBtn({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button type="button" variant="ghost" onClick={onClick} className="!px-2">
      <Plus className="w-3.5 h-3.5" /> {label}
    </Button>
  );
}
