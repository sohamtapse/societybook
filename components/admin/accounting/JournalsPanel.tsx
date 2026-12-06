"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  ScrollText,
  Search,
  Trash2,
  CheckCircle2,
  AlertTriangle,
} from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import {
  api,
  Badge,
  Button,
  Card,
  dimensionOf,
  EmptyState,
  ErrorBanner,
  errMsg,
  Field,
  fmtDate,
  inputCls,
  inr,
  Modal,
  numCls,
  paiseToString,
  postable,
  Spinner,
  SuccessBanner,
  TableWrap,
  tdCls,
  thCls,
  toPaise,
  todayIso,
  type Account,
} from "./ui";

interface RegisterLine {
  lineNumber: number;
  accountId: string;
  accountCode: string;
  accountName: string;
  debit: string;
  credit: string;
  narration: string | null;
  flatId: string | null;
  vendorId: string | null;
  fundId: string | null;
}

interface RegisterEntry {
  id: string;
  voucherNumber: string;
  entryDate: string;
  description: string;
  sourceType: string;
  status: string;
  reversedEntryId: string | null;
  total: string;
  lines?: RegisterLine[];
}

const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual",
  opening_balance: "Opening",
  maintenance_demand: "Demand",
  payment_receipt: "Receipt",
  bill: "Bill",
  vendor_payment: "Vendor pay",
  fund_transaction: "Fund",
  year_closing: "Year close",
  reversal: "Reversal",
};

const PAGE = 25;

export function JournalsPanel({ data, flats, perms }: PanelProps) {
  const [filters, setFilters] = useState({ from: "", to: "", sourceType: "", status: "" });
  const [applied, setApplied] = useState(filters);
  const [offset, setOffset] = useState(0);
  const [rows, setRows] = useState<RegisterEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [newOpen, setNewOpen] = useState(false);
  const [reversing, setReversing] = useState<RegisterEntry | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const names = useMemo(
    () => ({
      flat: new Map(flats.map((f) => [f.id, f.flatNumber])),
      vendor: new Map(data.vendors.map((v) => [v.id, v.name])),
      fund: new Map(data.funds.map((f) => [f.id, f.name])),
    }),
    [flats, data.vendors, data.funds]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const qs = new URLSearchParams({ withLines: "true", limit: String(PAGE), offset: String(offset) });
      Object.entries(applied).forEach(([k, v]) => v && qs.set(k, v));
      try {
        const r = await api<{ entries: RegisterEntry[]; total: number }>(`/api/admin/accounting/journals?${qs}`);
        if (!cancelled) {
          setRows(r.entries);
          setTotal(r.total);
          setError(null);
        }
      } catch (e) {
        if (!cancelled) setError(errMsg(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applied, offset, reloadKey]);

  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const dimLabel = (l: RegisterLine) =>
    l.flatId
      ? `Flat ${names.flat.get(l.flatId) ?? "?"}`
      : l.vendorId
        ? names.vendor.get(l.vendorId) ?? "Vendor"
        : l.fundId
          ? names.fund.get(l.fundId) ?? "Fund"
          : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-end gap-3 justify-between">
        <form
          className="grid grid-cols-2 sm:grid-cols-4 gap-2 flex-1 lg:max-w-3xl"
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setApplied(filters);
          }}
        >
          <Field label="From">
            <input type="date" className={inputCls} value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={inputCls} value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />
          </Field>
          <Field label="Source">
            <select className={inputCls} value={filters.sourceType} onChange={(e) => setFilters({ ...filters, sourceType: e.target.value })}>
              <option value="">All</option>
              {Object.entries(SOURCE_LABEL).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <Field label="Status">
                <select className={inputCls} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
                  <option value="">All</option>
                  <option value="posted">Posted</option>
                  <option value="reversed">Reversed</option>
                </select>
              </Field>
            </div>
            <Button type="submit" variant="secondary" aria-label="Apply filters">
              <Search className="w-3.5 h-3.5" />
            </Button>
          </div>
        </form>
        {perms.canCreateEntry && (
          <Button onClick={() => setNewOpen(true)}>
            <Plus className="w-4 h-4" /> New journal entry
          </Button>
        )}
      </div>

      <SuccessBanner message={flash} />
      <ErrorBanner message={error} />

      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<ScrollText className="w-10 h-10" />}
          title="No journal entries"
          hint={perms.canCreateEntry ? "Post your first entry, or adjust the filters." : "Adjust the filters."}
        />
      ) : (
        <>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls} aria-label="Expand" />
                <th className={thCls}>Date</th>
                <th className={thCls}>Voucher</th>
                <th className={thCls}>Description</th>
                <th className={thCls}>Source</th>
                <th className={`${thCls} text-right`}>Amount</th>
                <th className={thCls}>Status</th>
                <th className={thCls} aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => {
                const open = expanded.has(e.id);
                const canReverse = perms.canApprove && e.status === "posted" && e.sourceType !== "reversal";
                return (
                  <Fragment key={e.id}>
                    <tr className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                      <td className={`${tdCls} w-8`}>
                        <button
                          onClick={() => toggle(e.id)}
                          aria-expanded={open}
                          aria-label={open ? "Hide lines" : "Show lines"}
                          className="p-0.5 rounded text-zinc-400 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
                        >
                          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </button>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{fmtDate(e.entryDate)}</td>
                      <td className={`${tdCls} font-mono whitespace-nowrap`}>{e.voucherNumber}</td>
                      <td className={`${tdCls} max-w-xs truncate`} title={e.description}>
                        {e.description}
                      </td>
                      <td className={tdCls}>
                        <Badge tone={e.sourceType === "reversal" ? "amber" : "zinc"}>
                          {SOURCE_LABEL[e.sourceType] ?? e.sourceType}
                        </Badge>
                      </td>
                      <td className={`${tdCls} ${numCls}`}>{inr(e.total)}</td>
                      <td className={tdCls}>
                        <Badge tone={e.status === "posted" ? "emerald" : "amber"}>{e.status}</Badge>
                      </td>
                      <td className={`${tdCls} text-right`}>
                        {canReverse && (
                          <button
                            onClick={() => setReversing(e)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-500 hover:text-red-600 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" /> Reverse
                          </button>
                        )}
                      </td>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={8} className="bg-zinc-50/70 dark:bg-zinc-900/40 px-3 sm:px-10 py-3 border-b border-zinc-100 dark:border-zinc-800">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="text-[10px] font-mono uppercase text-zinc-400">
                                <th className="text-left py-1">Account</th>
                                <th className="text-left py-1">Party / fund</th>
                                <th className="text-left py-1 hidden sm:table-cell">Narration</th>
                                <th className="text-right py-1">Debit</th>
                                <th className="text-right py-1">Credit</th>
                              </tr>
                            </thead>
                            <tbody>
                              {e.lines?.map((l) => (
                                <tr key={l.lineNumber}>
                                  <td className="py-1 pr-3">
                                    <span className="font-mono text-zinc-400 mr-1.5">{l.accountCode}</span>
                                    {l.accountName}
                                  </td>
                                  <td className="py-1 pr-3 text-zinc-500">{dimLabel(l) ?? "—"}</td>
                                  <td className="py-1 pr-3 text-zinc-500 hidden sm:table-cell">{l.narration ?? ""}</td>
                                  <td className={`py-1 ${numCls}`}>{l.debit !== "0.00" ? inr(l.debit) : ""}</td>
                                  <td className={`py-1 ${numCls}`}>{l.credit !== "0.00" ? inr(l.credit) : ""}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </TableWrap>
          <div className="flex items-center justify-between text-xs text-zinc-500">
            <span>
              {offset + 1}–{Math.min(offset + PAGE, total)} of {total}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                Previous
              </Button>
              <Button variant="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>
                Next
              </Button>
            </div>
          </div>
        </>
      )}

      {newOpen && (
        <NewJournalModal
          accounts={data.accounts}
          flats={flats}
          vendors={data.vendors}
          funds={data.funds}
          onClose={() => setNewOpen(false)}
          onPosted={(voucher) => {
            setNewOpen(false);
            setFlash(`Posted ${voucher}`);
            setOffset(0);
            reload();
          }}
        />
      )}
      {reversing && (
        <ReverseModal
          entry={reversing}
          onClose={() => setReversing(null)}
          onDone={(voucher) => {
            setReversing(null);
            setFlash(`Reversed ${reversing.voucherNumber} with ${voucher}`);
            reload();
          }}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ new journal
interface DraftLine {
  key: number;
  accountId: string;
  dimId: string;
  debit: string;
  credit: string;
  narration: string;
}

let lineKey = 0;
const blank = (): DraftLine => ({ key: ++lineKey, accountId: "", dimId: "", debit: "", credit: "", narration: "" });

const TYPE_ORDER: Account["accountType"][] = ["asset", "liability", "equity", "income", "expense"];

export function AccountSelect({
  accounts,
  value,
  onChange,
  includeGroups,
  placeholder = "Select account…",
  id,
}: {
  accounts: Account[];
  value: string;
  onChange: (id: string) => void;
  includeGroups?: boolean;
  placeholder?: string;
  id?: string;
}) {
  const list = includeGroups ? accounts.filter((a) => a.isActive) : postable(accounts);
  return (
    <select id={id} className={inputCls} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {TYPE_ORDER.map((t) => {
        const items = list.filter((a) => a.accountType === t);
        if (!items.length) return null;
        return (
          <optgroup key={t} label={t[0].toUpperCase() + t.slice(1)}>
            {items.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

function NewJournalModal({
  accounts,
  flats,
  vendors,
  funds,
  onClose,
  onPosted,
}: {
  accounts: Account[];
  flats: PanelProps["flats"];
  vendors: PanelProps["data"]["vendors"];
  funds: PanelProps["data"]["funds"];
  onClose: () => void;
  onPosted: (voucher: string) => void;
}) {
  const [entryDate, setEntryDate] = useState(todayIso());
  const [description, setDescription] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([blank(), blank()]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per form: a double-click or network retry can never post twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const accMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const update = (key: number, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const totals = useMemo(() => {
    let dr = BigInt(0);
    let cr = BigInt(0);
    let invalid = false;
    for (const l of lines) {
      const d = toPaise(l.debit);
      const c = toPaise(l.credit);
      if (d === null || c === null) invalid = true;
      else {
        dr += d;
        cr += c;
      }
    }
    return { dr, cr, diff: dr - cr, invalid };
  }, [lines]);

  const problems = useMemo(() => {
    const p: string[] = [];
    if (totals.invalid) p.push("Amounts must be numbers with up to 2 decimals");
    lines.forEach((l, i) => {
      const hasAmt = (toPaise(l.debit) ?? BigInt(0)) > BigInt(0) || (toPaise(l.credit) ?? BigInt(0)) > BigInt(0);
      if (!l.accountId && hasAmt) p.push(`Line ${i + 1}: choose an account`);
      if (l.accountId && !hasAmt) p.push(`Line ${i + 1}: enter a debit or credit`);
      const dim = dimensionOf(accMap.get(l.accountId));
      if (dim && !l.dimId) p.push(`Line ${i + 1}: choose a ${dim}`);
    });
    return p;
  }, [lines, totals.invalid, accMap]);

  const filled = lines.filter((l) => l.accountId);
  const balanced = totals.diff === BigInt(0) && totals.dr > BigInt(0);
  const canSubmit = balanced && !totals.invalid && problems.length === 0 && filled.length >= 2 && description.trim();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ entry: { voucherNumber: string } }>("/api/admin/accounting/journals", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: {
          entryDate,
          description: description.trim(),
          lines: filled.map((l) => {
            const dim = dimensionOf(accMap.get(l.accountId));
            return {
              accountId: l.accountId,
              debit: l.debit.trim() || "0",
              credit: l.credit.trim() || "0",
              narration: l.narration.trim() || undefined,
              flatId: dim === "flat" ? l.dimId : undefined,
              vendorId: dim === "vendor" ? l.dimId : undefined,
              fundId: dim === "fund" ? l.dimId : undefined,
            };
          }),
        },
      });
      onPosted(r.entry.voucherNumber);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  }

  // Fill the other side's difference into a line: handy for the last line.
  const balanceInto = (l: DraftLine) => {
    const d = toPaise(l.debit) ?? BigInt(0);
    const c = toPaise(l.credit) ?? BigInt(0);
    const otherDiff = totals.diff - (d - c);
    if (otherDiff > BigInt(0)) update(l.key, { credit: paiseToString(otherDiff), debit: "" });
    else if (otherDiff < BigInt(0)) update(l.key, { debit: paiseToString(-otherDiff), credit: "" });
  };

  return (
    <Modal title="New journal entry" icon={<ScrollText className="w-5 h-5 text-emerald-600" />} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <ErrorBanner message={error} />
        <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-3">
          <Field label="Date *">
            <input type="date" required className={inputCls} value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
          </Field>
          <Field label="Description *">
            <input
              required
              maxLength={2000}
              placeholder="e.g. Paid lift AMC for November"
              className={inputCls}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </Field>
        </div>

        <div className="space-y-2">
          <div className="hidden md:grid grid-cols-[1.6fr_1.1fr_0.8fr_0.8fr_32px] gap-2 text-[10px] font-mono uppercase text-zinc-400 px-1">
            <span>Account</span>
            <span>Flat / vendor / fund</span>
            <span className="text-right">Debit</span>
            <span className="text-right">Credit</span>
            <span />
          </div>
          {lines.map((l, i) => {
            const acc = accMap.get(l.accountId);
            const dim = dimensionOf(acc);
            return (
              <div
                key={l.key}
                className="grid grid-cols-2 md:grid-cols-[1.6fr_1.1fr_0.8fr_0.8fr_32px] gap-2 p-2 md:p-0 rounded-lg border md:border-0 border-zinc-200 dark:border-zinc-800"
              >
                <div className="col-span-2 md:col-span-1">
                  <AccountSelect
                    accounts={accounts}
                    value={l.accountId}
                    onChange={(id) => update(l.key, { accountId: id, dimId: "" })}
                  />
                </div>
                <div className="col-span-2 md:col-span-1">
                  {dim ? (
                    <select
                      className={`${inputCls} ${!l.dimId ? "border-amber-400 dark:border-amber-700" : ""}`}
                      value={l.dimId}
                      onChange={(e) => update(l.key, { dimId: e.target.value })}
                      aria-label={`Line ${i + 1} ${dim}`}
                    >
                      <option value="">Select {dim}…</option>
                      {dim === "flat" && flats.map((f) => <option key={f.id} value={f.id}>{f.flatNumber}</option>)}
                      {dim === "vendor" &&
                        vendors.filter((v) => v.isActive).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                      {dim === "fund" &&
                        funds.filter((f) => f.isActive).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  ) : (
                    <input
                      className={inputCls}
                      placeholder="Narration (optional)"
                      value={l.narration}
                      onChange={(e) => update(l.key, { narration: e.target.value })}
                    />
                  )}
                </div>
                <input
                  inputMode="decimal"
                  placeholder="Debit"
                  aria-label={`Line ${i + 1} debit`}
                  className={`${inputCls} text-right font-mono`}
                  value={l.debit}
                  onChange={(e) => update(l.key, { debit: e.target.value, credit: e.target.value ? "" : l.credit })}
                  onDoubleClick={() => balanceInto(l)}
                />
                <input
                  inputMode="decimal"
                  placeholder="Credit"
                  aria-label={`Line ${i + 1} credit`}
                  className={`${inputCls} text-right font-mono`}
                  value={l.credit}
                  onChange={(e) => update(l.key, { credit: e.target.value, debit: e.target.value ? "" : l.debit })}
                  onDoubleClick={() => balanceInto(l)}
                />
                <button
                  type="button"
                  onClick={() => setLines((ls) => (ls.length > 2 ? ls.filter((x) => x.key !== l.key) : ls))}
                  disabled={lines.length <= 2}
                  aria-label={`Remove line ${i + 1}`}
                  className="col-span-2 md:col-span-1 justify-self-end p-2 text-zinc-400 hover:text-red-600 disabled:opacity-20 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            );
          })}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button type="button" variant="ghost" onClick={() => setLines((ls) => [...ls, blank()])}>
              <Plus className="w-3.5 h-3.5" /> Add line
            </Button>
            <span className="text-[11px] text-zinc-400">Tip: double-click an amount box to fill in the remaining difference.</span>
          </div>
        </div>

        <div
          className={`rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs border ${
            balanced
              ? "border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30"
              : "border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900"
          }`}
        >
          <div className="flex gap-5 font-mono tabular-nums">
            <span>Dr {inr(paiseToString(totals.dr))}</span>
            <span>Cr {inr(paiseToString(totals.cr))}</span>
          </div>
          {balanced ? (
            <span className="flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-4 h-4" /> Balanced
            </span>
          ) : (
            <span className="flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-4 h-4" />
              {totals.dr === BigInt(0) && totals.cr === BigInt(0)
                ? "Enter amounts"
                : `Difference ${inr(paiseToString(totals.diff < BigInt(0) ? -totals.diff : totals.diff))}`}
            </span>
          )}
        </div>
        {problems.length > 0 && filled.length > 0 && (
          <ul className="text-[11px] text-amber-700 dark:text-amber-400 list-disc pl-5 space-y-0.5">
            {problems.slice(0, 4).map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading} disabled={!canSubmit}>
            Post entry
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ reverse
function ReverseModal({
  entry,
  onClose,
  onDone,
}: {
  entry: RegisterEntry;
  onClose: () => void;
  onDone: (voucher: string) => void;
}) {
  const today = todayIso();
  const [reason, setReason] = useState("");
  const [reversalDate, setReversalDate] = useState(today >= entry.entryDate ? today : entry.entryDate);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const r = await api<{ reversal: { voucherNumber: string } }>(
        `/api/admin/accounting/journals/${entry.id}/reverse`,
        { method: "POST", body: { reason: reason.trim(), reversalDate } }
      );
      onDone(r.reversal.voucherNumber);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title={`Reverse ${entry.voucherNumber}`} icon={<RotateCcw className="w-5 h-5 text-red-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
          Posted entries are never edited or deleted. Reversing posts a mirror entry (debits and credits swapped, same
          flats/vendors/funds) so the original nets to zero. To correct a mistake, reverse it and post the right entry.
        </p>
        <Card className="p-3 text-xs">
          <div className="font-semibold">{entry.description}</div>
          <div className="text-zinc-500 mt-0.5">
            {fmtDate(entry.entryDate)} · {inr(entry.total)}
          </div>
        </Card>
        <ErrorBanner message={error} />
        <Field label="Reason *">
          <input
            required
            minLength={3}
            maxLength={500}
            className={inputCls}
            placeholder="e.g. Posted to the wrong flat"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
        <Field label="Reversal date" hint="On or after the original date, in an unlocked period.">
          <input
            type="date"
            min={entry.entryDate}
            className={inputCls}
            value={reversalDate}
            onChange={(e) => setReversalDate(e.target.value)}
          />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" loading={loading} disabled={reason.trim().length < 3}>
            Reverse entry
          </Button>
        </div>
      </form>
    </Modal>
  );
}
