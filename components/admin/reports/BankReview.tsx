"use client";

import { useMemo, useState } from "react";
import {
  Ban,
  BookPlus,
  CheckCheck,
  Check,
  Flag,
  Link2,
  Lock,
  RefreshCw,
  Search,
  Undo2,
  Unlink,
  X,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Loading,
  Modal,
  Spinner,
  inputCls,
  toPaise,
  paiseToString,
} from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast, toastError } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { ReasonModal } from "@/components/admin/expenses/dialogs";
import { addDays, fmtDmy, fmtMoney } from "./shared";
import type { BankCtx } from "./BankPanel";
import type { BookLine, MatchLine, RowStatus, StatementImport, StatementRow } from "./bank-types";

type Filter = "review" | "unmatched" | "matched" | "ignored" | "all";
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: "review", label: "Suggested" },
  { id: "unmatched", label: "Unmatched" },
  { id: "matched", label: "Matched" },
  { id: "ignored", label: "Excluded" },
  { id: "all", label: "All" },
];
const inFilter = (f: Filter, s: RowStatus) =>
  f === "all" || (f === "review" ? s === "suggested" || s === "ambiguous" : s === f);

const PAGE = 100;
const BASE = "/api/admin/bank-reconciliation";

export function BankReview(ctx: BankCtx & { importId: string | null; onImportChange: (id: string) => void }) {
  const { ledger, perms, importId, onImportChange, refreshLedgers, goTo } = ctx;
  const toast = useToast();
  const imports = useLoad<{ imports: StatementImport[] }>(`${BASE}/imports?accountId=${ledger.id}`);
  const list = imports.data?.imports;
  const active = list?.filter((i) => i.status === "active") ?? [];
  const current = list?.find((i) => i.id === importId) ?? active[0] ?? list?.[0] ?? null;

  const detail = useLoad<{ import: StatementImport; rows: StatementRow[] }>(current ? `${BASE}/imports/${current.id}` : null);
  const [filter, setFilter] = useState<Filter | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const editable = perms.canReconcile && ledger.isActive && current?.status === "active";
  const rows = detail.data?.rows;
  const counts = useMemo(() => {
    const c = { review: 0, unmatched: 0, matched: 0, ignored: 0, all: 0, suggested: 0 };
    for (const r of rows ?? []) {
      c.all++;
      if (r.status === "suggested" || r.status === "ambiguous") c.review++;
      if (r.status === "suggested" && !r.locked) c.suggested++;
      if (r.status === "unmatched") c.unmatched++;
      if (r.status === "matched") c.matched++;
      if (r.status === "ignored") c.ignored++;
    }
    return c;
  }, [rows]);
  // Default view: what needs attention first.
  const f: Filter = filter ?? (counts.review ? "review" : counts.unmatched ? "unmatched" : "all");
  const term = q.trim().toLowerCase();
  const visible = (rows ?? []).filter(
    (r) =>
      inFilter(f, r.status) &&
      (!term ||
        `${r.description} ${r.reference ?? ""} ${r.withdrawal} ${r.deposit} ${r.matches.map((m) => m.voucherNumber).join(" ")}`
          .toLowerCase()
          .includes(term))
  );

  const refreshAll = () => {
    detail.reload();
    imports.reload();
    refreshLedgers();
  };

  const confirmAsk = useConfirm();
  async function acceptAll() {
    if (!rows || !counts.suggested) return;
    const ids = rows.filter((r) => r.status === "suggested" && !r.locked).map((r) => r.id);
    const ok = await confirmAsk({
      title: `Accept ${ids.length} suggested match${ids.length === 1 ? "" : "es"}?`,
      message:
        "Each of these rows has exactly one book entry with the same amount close to its date. Accepting marks them as cleared by the bank. Rows with several candidates are not touched. You can unmatch any of them later until the reconciliation is approved.",
      confirmLabel: "Accept all",
    });
    if (!ok) return;
    setBusy("accept");
    try {
      const res = await call<{ confirmed: number; skipped: string[] }>(`${BASE}/confirm-suggestions`, {
        body: { accountId: ledger.id, statementTransactionIds: ids },
      });
      toast.success(
        `${res.confirmed} match${res.confirmed === 1 ? "" : "es"} accepted` +
          (res.skipped.length ? ` · ${res.skipped.length} skipped (the entry was already used)` : "")
      );
      refreshAll();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  async function rerun() {
    if (!current) return;
    setBusy("rerun");
    try {
      const res = await call<{ suggested: number; ambiguous: number; unmatched: number }>(`${BASE}/auto-match`, {
        body: { accountId: ledger.id, importId: current.id },
      });
      toast.success(`Matching re-run: ${res.suggested} suggested, ${res.ambiguous} with several candidates, ${res.unmatched} unmatched`);
      refreshAll();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  if (!list) return <Loading error={imports.error} />;
  if (!list.length || !current) {
    return (
      <EmptyState
        icon={<Link2 className="w-8 h-8" />}
        title="No bank statement imported for this ledger"
        hint={perms.canReconcile ? "Go to Bank statements and import one; its rows appear here for matching." : undefined}
      />
    );
  }

  return (
    <div className="space-y-4">
      {perms.canReconcile && ledger.isActive && !ledger.reconciledTo && !ledger.startingPointSet && active.length > 0 && (
        <StartingPoint ctx={ctx} firstFrom={active.reduce((d, i) => (i.fromDate < d ? i.fromDate : d), active[0].fromDate)} onDone={refreshAll} />
      )}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Statement">
          <select
            className={`${inputCls} min-w-64`}
            value={current.id}
            onChange={(e) => {
              onImportChange(e.target.value);
              setFilter(null);
              setShown(PAGE);
            }}
          >
            {list.map((i) => (
              <option key={i.id} value={i.id}>
                {fmtDmy(i.fromDate)} – {fmtDmy(i.toDate)} · {i.fileName}
                {i.status !== "active" ? " (discarded)" : ""}
              </option>
            ))}
          </select>
        </Field>
        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={rerun} loading={busy === "rerun"} disabled={!!busy}>
              <RefreshCw className="w-3.5 h-3.5" /> Find matches again
            </Button>
            <Button onClick={acceptAll} loading={busy === "accept"} disabled={!!busy || !counts.suggested}>
              <CheckCheck className="w-3.5 h-3.5" /> Accept clear suggestions ({counts.suggested})
            </Button>
          </div>
        )}
      </div>

      {current.status !== "active" && (
        <div className="p-3 rounded-lg text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900">
          This import was discarded{current.discardReason ? `: ${current.discardReason}` : ""}. Its rows are kept for the record
          only.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-1 flex-wrap" role="tablist" aria-label="Row filter">
          {FILTERS.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={x.id === f}
              onClick={() => {
                setFilter(x.id);
                setShown(PAGE);
              }}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer ${
                x.id === f
                  ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900"
                  : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300"
              }`}
            >
              {x.label} <span className="opacity-60">{counts[x.id]}</span>
            </button>
          ))}
        </div>
        <div className="relative ml-auto w-full sm:w-64">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input
            className={`${inputCls} pl-8`}
            placeholder="Search description, ref, amount"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setShown(PAGE);
            }}
          />
        </div>
      </div>

      {!rows ? (
        <Loading error={detail.error} />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={<Check className="w-8 h-8" />}
          title={term ? "No rows match your search" : f === "review" ? "Nothing waiting for review" : "No rows here"}
          hint={
            f === "review" && counts.unmatched
              ? `${counts.unmatched} row${counts.unmatched === 1 ? " is" : "s are"} unmatched — see the Unmatched filter.`
              : undefined
          }
        />
      ) : (
        <div className="space-y-2">
          {visible.slice(0, shown).map((r) => (
            <RowCard key={r.id} row={r} ctx={ctx} editable={!!editable} onChanged={refreshAll} />
          ))}
          {visible.length > shown && (
            <div className="text-center">
              <Button variant="secondary" onClick={() => setShown((n) => n + PAGE)}>
                Show more ({visible.length - shown} left)
              </Button>
            </div>
          )}
        </div>
      )}

      {rows && counts.all > 0 && counts.review === 0 && counts.unmatched === 0 && (
        <div className="text-xs text-zinc-500 text-center">
          Every row of this statement is matched or excluded.{" "}
          <button type="button" className="text-emerald-700 dark:text-emerald-400 font-semibold underline cursor-pointer" onClick={() => goTo("reconcile")}>
            Prepare the reconciliation statement
          </button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ one statement row

const STATUS: Record<RowStatus, { label: string; tone: "emerald" | "amber" | "red" | "zinc" | "blue" }> = {
  suggested: { label: "suggested", tone: "blue" },
  ambiguous: { label: "several candidates", tone: "amber" },
  unmatched: { label: "unmatched", tone: "red" },
  matched: { label: "matched", tone: "emerald" },
  ignored: { label: "excluded", tone: "zinc" },
};

function daysApart(a: string, b: string) {
  return Math.round(Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

function RowCard({ row, ctx, editable, onChanged }: { row: StatementRow; ctx: BankCtx; editable: boolean; onChanged: () => void }) {
  const { perms, today } = ctx;
  const toast = useToast();
  const confirmAsk = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [modal, setModal] = useState<"match" | "ignore" | "book" | null>(null);
  const deposit = row.deposit !== "0.00";
  const amount = deposit ? row.deposit : row.withdrawal;
  const canAct = editable && !row.locked;

  async function act(action: string, body?: unknown, done?: string) {
    setBusy(action + (body ? JSON.stringify(body) : ""));
    try {
      await call(`${BASE}/rows/${row.id}/${action}`, { method: "POST", body: body ?? {} });
      if (done) toast.success(done);
      onChanged();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  const candidate = (s: MatchLine, single: boolean) => (
    <div
      key={s.matchId}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 dark:bg-zinc-900 px-3 py-2"
    >
      <div className="min-w-0 text-[11px]">
        <div className="font-semibold text-zinc-800 dark:text-zinc-200">
          <span className="font-mono">{s.voucherNumber}</span> · {fmtDmy(s.entryDate)} · ₹{fmtMoney(s.amount)}
        </div>
        <div className="text-zinc-500 truncate">{s.narration || s.description}</div>
        <div className="text-zinc-400">
          {s.score !== null && s.score >= 90 ? "Reference matches · " : ""}
          {daysApart(s.entryDate, row.date) === 0 ? "same date" : `${daysApart(s.entryDate, row.date)} day(s) apart`}
        </div>
      </div>
      {canAct && (
        <Button
          variant={single ? "primary" : "secondary"}
          loading={busy === "match" + JSON.stringify({ journalLineIds: [s.journalLineId] })}
          disabled={!!busy}
          onClick={() => act("match", { journalLineIds: [s.journalLineId] }, `Matched with ${s.voucherNumber}`)}
        >
          <Check className="w-3.5 h-3.5" /> {single ? "Confirm" : "Choose this"}
        </Button>
      )}
    </div>
  );

  return (
    <Card className="p-3 sm:p-4 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">
            <span className="font-semibold text-zinc-700 dark:text-zinc-300">{fmtDmy(row.date)}</span>
            {row.reference && <span className="font-mono">Ref {row.reference}</span>}
            <span>· row {row.rowNumber}</span>
          </div>
          <div className="text-xs text-zinc-900 dark:text-zinc-100 break-words">{row.description}</div>
        </div>
        <div className="text-right">
          <div
            className={`text-sm font-bold font-mono tabular-nums ${deposit ? "text-emerald-700 dark:text-emerald-400" : "text-zinc-900 dark:text-zinc-100"}`}
          >
            {deposit ? "+" : "−"}₹{fmtMoney(amount)}
          </div>
          <div className="text-[10px] text-zinc-500">{deposit ? "deposit" : "withdrawal"}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={STATUS[row.status].tone}>{STATUS[row.status].label}</Badge>
        {row.locked && (
          <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500">
            <Lock className="w-3 h-3" /> in an approved reconciliation
          </span>
        )}
      </div>

      {row.status === "matched" && (
        <div className="space-y-1">
          {row.matches.map((m) => (
            <div key={m.matchId} className="text-[11px] text-zinc-600 dark:text-zinc-400">
              <span className="font-mono font-semibold">{m.voucherNumber}</span> · {fmtDmy(m.entryDate)} · ₹{fmtMoney(m.amount)} ·{" "}
              {m.narration || m.description}
              <span className="text-zinc-400"> ({m.method === "adjustment" ? "booked from statement" : m.method})</span>
            </div>
          ))}
        </div>
      )}
      {row.status === "ignored" && row.ignoreReason && (
        <div className="text-[11px] text-zinc-600 dark:text-zinc-400">Excluded: {row.ignoreReason}</div>
      )}
      {(row.status === "suggested" || row.status === "ambiguous") && (
        <div className="space-y-1.5">
          <div className="text-[11px] text-zinc-500">
            {row.status === "suggested" ? "Suggested book entry:" : "Several book entries could be this one — choose the right one:"}
          </div>
          {row.suggestions.map((s) => candidate(s, row.status === "suggested"))}
        </div>
      )}

      {canAct && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {(row.status === "suggested" || row.status === "ambiguous") && (
            <Button variant="ghost" loading={busy === "dismiss"} disabled={!!busy} onClick={() => act("dismiss", undefined, "Suggestion dismissed")}>
              <X className="w-3.5 h-3.5" /> {row.status === "suggested" ? "Not this one" : "None of these"}
            </Button>
          )}
          {row.status !== "matched" && row.status !== "ignored" && (
            <>
              <Button variant="ghost" onClick={() => setModal("match")} disabled={!!busy}>
                <Link2 className="w-3.5 h-3.5" /> Match manually
              </Button>
              {perms.canCreateEntry && (
                <Button variant="ghost" onClick={() => setModal("book")} disabled={!!busy}>
                  <BookPlus className="w-3.5 h-3.5" /> Book bank entry
                </Button>
              )}
              <Button variant="ghost" onClick={() => setModal("ignore")} disabled={!!busy}>
                <Ban className="w-3.5 h-3.5" /> Exclude
              </Button>
            </>
          )}
          {row.status === "matched" && (
            <Button
              variant="ghost"
              loading={busy === "unmatch"}
              disabled={!!busy}
              onClick={async () => {
                const ok = await confirmAsk({
                  title: "Unmatch this row?",
                  message:
                    "The statement row and its book entr" +
                    (row.matches.length === 1 ? "y become" : "ies become") +
                    " open again. Nothing in the accounts changes — a bank entry booked from this row stays booked.",
                  confirmLabel: "Unmatch",
                  tone: "danger",
                });
                if (ok) await act("unmatch", undefined, "Row unmatched");
              }}
            >
              <Unlink className="w-3.5 h-3.5" /> Unmatch
            </Button>
          )}
          {row.status === "ignored" && (
            <Button variant="ghost" loading={busy === "unignore"} disabled={!!busy} onClick={() => act("unignore", undefined, "Row included again")}>
              <Undo2 className="w-3.5 h-3.5" /> Include again
            </Button>
          )}
        </div>
      )}

      {modal === "match" && <ManualMatchModal row={row} ctx={ctx} onClose={() => setModal(null)} onDone={() => { setModal(null); onChanged(); }} />}
      {modal === "book" && <BookEntryModal row={row} ctx={ctx} onClose={() => setModal(null)} onDone={() => { setModal(null); onChanged(); }} />}
      {modal === "ignore" && (
        <ReasonModal
          title="Exclude statement row"
          icon={<Flag className="w-5 h-5 text-zinc-500" />}
          intro={
            <>
              Exclude <strong>{deposit ? "deposit" : "withdrawal"} of ₹{fmtMoney(amount)}</strong> on {fmtDmy(row.date)} from
              matching — for example a bounced cheque and its reversal, or an entry the bank itself reversed. It stays in
              the bank balance and is listed with your reason on the reconciliation statement.
            </>
          }
          confirmLabel="Exclude row"
          today={today}
          onClose={() => setModal(null)}
          onSubmit={async (reason) => {
            await call(`${BASE}/rows/${row.id}/ignore`, { body: { reason } });
            toast.success("Row excluded");
            setModal(null);
            onChanged();
          }}
        />
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ manual match

function ManualMatchModal({ row, ctx, onClose, onDone }: { row: StatementRow; ctx: BankCtx; onClose: () => void; onDone: () => void }) {
  const { ledger } = ctx;
  const toast = useToast();
  const deposit = row.deposit !== "0.00";
  const target = toPaise(deposit ? row.deposit : row.withdrawal) ?? BigInt(0);
  const [from, setFrom] = useState(addDays(row.date, -45));
  const [to, setTo] = useState(addDays(row.date, 15));
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Map<string, bigint>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = from && to && from <= to ? `${BASE}/book-lines?accountId=${ledger.id}&from=${from}&to=${to}` : null;
  const { data, error: loadError } = useLoad<{ lines: BookLine[] }>(url);

  const side = (l: BookLine) => (deposit ? l.receipt : l.payment);
  const term = q.trim().toLowerCase();
  const lines = (data?.lines ?? []).filter(
    (l) =>
      side(l) !== "0.00" &&
      (!term || `${l.description} ${l.reference ?? ""} ${side(l)}`.toLowerCase().includes(term))
  );
  let total = BigInt(0);
  for (const v of picked.values()) total += v;
  const diff = target - total;

  async function submit() {
    if (diff !== BigInt(0) || picked.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      await call(`${BASE}/rows/${row.id}/match`, { body: { journalLineIds: [...picked.keys()] } });
      toast.success(`Matched with ${picked.size} book entr${picked.size === 1 ? "y" : "ies"}`);
      onDone();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title="Match with book entries" icon={<Link2 className="w-5 h-5" />} onClose={busy ? () => {} : onClose} wide>
      <div className="space-y-3">
        <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 px-3 py-2 text-xs">
          <div className="font-semibold">
            {deposit ? "Deposit" : "Withdrawal"} of ₹{fmtMoney(paiseToString(target))} on {fmtDmy(row.date)}
          </div>
          <div className="text-zinc-500 break-words">{row.description}</div>
        </div>
        <p className="text-[11px] text-zinc-500">
          Tick the {deposit ? "receipt" : "payment"} entries in the books that make up this {deposit ? "deposit" : "withdrawal"}{" "}
          — one entry, or several (e.g. many cheques deposited together). Their total must equal the statement amount.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <Field label="Book entries from">
            <input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label="To">
            <input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
          <Field label="Search">
            <input className={inputCls} placeholder="Name, voucher, ref, amount" value={q} onChange={(e) => setQ(e.target.value)} />
          </Field>
        </div>
        {!url ? (
          <div className="text-[11px] text-amber-700">Choose a valid date range.</div>
        ) : !data ? (
          loadError ? <ErrorBanner message={loadError} /> : <Spinner />
        ) : lines.length === 0 ? (
          <div className="text-xs text-zinc-500 text-center py-6">
            No open {deposit ? "receipts" : "payments"} in this period. Widen the dates, or use “Book bank entry” if the
            books do not have it yet.
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
            {lines.map((l) => {
              const on = picked.has(l.journalLineId);
              const amt = toPaise(side(l)) ?? BigInt(0);
              const exact = amt === target;
              return (
                <label
                  key={l.journalLineId}
                  className={`flex items-start gap-3 px-3 py-2 text-xs cursor-pointer ${on ? "bg-emerald-50 dark:bg-emerald-950/30" : "hover:bg-zinc-50 dark:hover:bg-zinc-900"}`}
                >
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={on}
                    onChange={() => {
                      setPicked((p) => {
                        const n = new Map(p);
                        if (n.has(l.journalLineId)) n.delete(l.journalLineId);
                        else n.set(l.journalLineId, amt);
                        return n;
                      });
                    }}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-zinc-900 dark:text-zinc-100 break-words">{l.description}</div>
                    <div className="text-[11px] text-zinc-500">
                      {fmtDmy(l.date)}
                      {l.reference ? ` · Ref ${l.reference}` : ""}
                      {daysApart(l.date, row.date) > 0 ? ` · ${daysApart(l.date, row.date)} day(s) from the bank date` : " · same date"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono tabular-nums font-semibold">₹{fmtMoney(side(l))}</div>
                    {exact && <Badge tone="emerald">exact amount</Badge>}
                    {l.suggested && (
                      <div>
                        <Badge tone="blue">suggested for a bank row</Badge>
                      </div>
                    )}
                  </div>
                </label>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            Selected <strong className="font-mono">₹{fmtMoney(paiseToString(total))}</strong> of{" "}
            <span className="font-mono">₹{fmtMoney(paiseToString(target))}</span>
            {picked.size > 0 && diff !== BigInt(0) && (
              <span className="text-amber-700 dark:text-amber-400 ml-2">
                {diff > BigInt(0) ? `₹${fmtMoney(paiseToString(diff))} short` : `₹${fmtMoney(paiseToString(-diff))} too much`}
              </span>
            )}
          </div>
        </div>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={submit} loading={busy} disabled={picked.size === 0 || diff !== BigInt(0)}>
            Match {picked.size || ""} entr{picked.size === 1 ? "y" : "ies"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ book a bank-only item

function BookEntryModal({ row, ctx, onClose, onDone }: { row: StatementRow; ctx: BankCtx; onClose: () => void; onDone: () => void }) {
  const { ledger, counterAccounts } = ctx;
  const toast = useToast();
  const deposit = row.deposit !== "0.00";
  const amount = deposit ? row.deposit : row.withdrawal;
  const options = counterAccounts.filter((a) => a.id !== ledger.id);
  // Sensible first choice: an expense ledger for withdrawals (bank charges), income for deposits (interest).
  const preferred = options.find((a) => a.accountType === (deposit ? "income" : "expense"));
  const [counter, setCounter] = useState(preferred?.id ?? "");
  const [narration, setNarration] = useState(row.description.slice(0, 500));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = options.find((a) => a.id === counter);

  return (
    <Modal title="Book bank entry" icon={<BookPlus className="w-5 h-5" />} onClose={busy ? () => {} : onClose}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!counter || busy) return;
          setBusy(true);
          setError(null);
          try {
            const res = await call<{ voucherNumber: string }>(`${BASE}/rows/${row.id}/adjustment`, {
              body: { counterAccountId: counter, narration: narration.trim() || null },
            });
            toast.success(`Booked as ${res.voucherNumber} and matched`);
            onDone();
          } catch (err) {
            setError(errMsg(err));
            setBusy(false);
          }
        }}
      >
        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
          For items only the bank knows about — bank charges, interest credited, a direct debit. A journal entry is posted on{" "}
          <strong>{fmtDmy(row.date)}</strong> for <strong>₹{fmtMoney(amount)}</strong> and matched to this row.
        </p>
        <Field label={deposit ? "Credit to (income / other ledger)" : "Debit to (expense / other ledger)"}>
          <select className={inputCls} value={counter} onChange={(e) => setCounter(e.target.value)} required>
            <option value="">Choose a ledger…</option>
            {options.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Narration">
          <input className={inputCls} maxLength={500} value={narration} onChange={(e) => setNarration(e.target.value)} />
        </Field>
        {chosen && (
          <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 p-3 text-[11px] font-mono space-y-0.5">
            <div>
              Dr {deposit ? ledger.name : chosen.name} <span className="float-right">{fmtMoney(amount)}</span>
            </div>
            <div className="pl-4">
              Cr {deposit ? chosen.name : ledger.name} <span className="float-right">{fmtMoney(amount)}</span>
            </div>
          </div>
        )}
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" loading={busy} disabled={!counter}>
            Post entry and match
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ------------------------------------------------------------------ starting point (first reconciliation)

function StartingPoint({ ctx, firstFrom, onDone }: { ctx: BankCtx; firstFrom: string; onDone: () => void }) {
  const { ledger } = ctx;
  const before = addDays(firstFrom, -1);
  const { data, reload } = useLoad<{ lines: BookLine[] }>(`${BASE}/book-lines?accountId=${ledger.id}&to=${before}`);
  const [open, setOpen] = useState(false);
  // Entries already suggested for a statement row are evidently in a statement: they stay open.
  const lines = data?.lines.filter((l) => !l.suggested) ?? [];
  if (!data || lines.length === 0) return null;
  return (
    <div className="p-4 rounded-2xl border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-3">
      <div className="max-w-2xl">
        <div className="font-semibold">Set the starting point</div>
        <div className="mt-0.5 leading-relaxed">
          {lines.length} book entr{lines.length === 1 ? "y is" : "ies are"} dated before your first statement (which
          starts {fmtDmy(firstFrom)}). Entries already reflected in that statement&apos;s opening balance should be marked as
          cleared — except ones still outstanding then, such as cheques not yet presented.
        </div>
      </div>
      <Button onClick={() => setOpen(true)}>Review entries</Button>
      {open && (
        <StartingPointModal
          ctx={ctx}
          lines={lines}
          suggestedCount={data.lines.length - lines.length}
          firstFrom={firstFrom}
          onClose={() => setOpen(false)}
          onDone={() => {
            setOpen(false);
            reload();
            onDone();
          }}
        />
      )}
    </div>
  );
}

function StartingPointModal({
  ctx,
  lines,
  suggestedCount,
  firstFrom,
  onClose,
  onDone,
}: {
  ctx: BankCtx;
  lines: BookLine[];
  suggestedCount: number;
  firstFrom: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { ledger } = ctx;
  const toast = useToast();
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("Already in the opening balance of the first bank statement");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = note.trim().length >= 3;

  return (
    <Modal title="Starting point" icon={<Flag className="w-5 h-5" />} onClose={busy ? () => {} : onClose} wide>
      <div className="space-y-3 text-zinc-900 dark:text-zinc-100">
        <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
          These book entries are dated before {fmtDmy(firstFrom)}. Leave them unticked to mark them as already cleared by
          the bank. <strong>Tick the ones that were still outstanding</strong> on that date (e.g. a cheque issued but not yet
          presented) so they stay open and are matched when they appear on a statement.
        </p>
        {suggestedCount > 0 && (
          <p className="text-[11px] text-zinc-500">
            {suggestedCount} other entr{suggestedCount === 1 ? "y is" : "ies are"} not listed: already suggested for a row of the
            statement, so {suggestedCount === 1 ? "it stays" : "they stay"} open to be matched there.
          </p>
        )}
        <div className="max-h-80 overflow-y-auto rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
          {lines.map((l) => {
            const on = keep.has(l.journalLineId);
            return (
              <label key={l.journalLineId} className={`flex items-start gap-3 px-3 py-2 text-xs cursor-pointer ${on ? "bg-amber-50 dark:bg-amber-950/30" : ""}`}>
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={on}
                  onChange={() =>
                    setKeep((s) => {
                      const n = new Set(s);
                      if (n.has(l.journalLineId)) n.delete(l.journalLineId);
                      else n.add(l.journalLineId);
                      return n;
                    })
                  }
                />
                <div className="flex-1 min-w-0">
                  <div className="break-words">{l.description}</div>
                  <div className="text-[11px] text-zinc-500">
                    {fmtDmy(l.date)}
                    {l.reference ? ` · Ref ${l.reference}` : ""}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums whitespace-nowrap">
                  {l.receipt !== "0.00" ? `+₹${fmtMoney(l.receipt)}` : `−₹${fmtMoney(l.payment)}`}
                  {on && <div className="text-[10px] text-amber-700 dark:text-amber-400 font-sans">stays open</div>}
                </div>
              </label>
            );
          })}
        </div>
        <Field label="Note for the audit trail">
          <input className={inputCls} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <ErrorBanner message={error} />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            loading={busy}
            disabled={!ok}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const res = await call<{ cleared: number; keptOpen: number }>(`${BASE}/opening-clearance`, {
                  body: { accountId: ledger.id, keepOpenLineIds: [...keep], note: note.trim() },
                });
                toast.success(`${res.cleared} entr${res.cleared === 1 ? "y" : "ies"} marked as cleared, ${res.keptOpen} kept open`);
                onDone();
              } catch (e) {
                setError(errMsg(e));
                setBusy(false);
              }
            }}
          >
            Mark {lines.length - keep.size} as cleared
          </Button>
        </div>
      </div>
    </Modal>
  );
}
