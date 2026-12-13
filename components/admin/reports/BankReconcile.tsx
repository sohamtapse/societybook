"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Eye, History, RotateCcw, ShieldCheck, XCircle } from "lucide-react";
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
  TableWrap,
  inputCls,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { call, errMsg, useLoad } from "@/components/collections/shared";
import { useToast, toastError } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { ReasonModal } from "@/components/admin/expenses/dialogs";
import { ExportButtons, fmtDmy, fmtMoney, isZero } from "./shared";
import type { BankCtx } from "./BankPanel";
import type { ReconItem, ReconStatement, Reconciliation } from "./bank-types";

const BASE = "/api/admin/bank-reconciliation";

// ------------------------------------------------------------------ draft statement + approval

export function BankReconcile(ctx: BankCtx) {
  const { ledger, perms, today, goTo, refreshLedgers } = ctx;
  const toast = useToast();
  const confirmAsk = useConfirm();
  // Default date: the end of the latest statement (that is what can be proven), else today.
  const initial = ledger.statementTo && ledger.statementTo < today ? ledger.statementTo : today;
  const [asOf, setAsOf] = useState(initial);
  const [balanceInput, setBalanceInput] = useState("");
  const [applied, setApplied] = useState<{ asOf: string; balance: string }>({ asOf: initial, balance: "" });
  const [notes, setNotes] = useState("");
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  const balanceClean = balanceInput.trim().replace(/,/g, "");
  const balanceBad = balanceClean !== "" && !/^-?\d{1,12}(\.\d{1,2})?$/.test(balanceClean);
  const qs = new URLSearchParams({ accountId: ledger.id, asOf: applied.asOf });
  if (applied.balance) qs.set("statementBalance", applied.balance);
  const url = `${BASE}/statement?${qs}`;
  const { data, error, loading, reload } = useLoad<{ statement: ReconStatement }>(applied.asOf ? url : null);
  const st = data?.statement;
  const dirty = asOf !== applied.asOf || balanceClean !== applied.balance;

  const pending = st ? st.pendingReview.suggested + st.pendingReview.ambiguous : 0;
  const alreadyApproved = !!st?.lastApproved && st.lastApproved.asOf >= st.asOf;
  const blockers: string[] = [];
  if (st) {
    if (st.asOf > today) blockers.push("A future date cannot be reconciled.");
    if (alreadyApproved) blockers.push(`Already approved up to ${fmtDmy(st.lastApproved!.asOf)} — choose a later date, or reopen that one first.`);
    if (st.statementBalance === null) blockers.push("Enter the bank statement balance for this date.");
    if (pending > 0) blockers.push(`${pending} suggested match${pending === 1 ? "" : "es"} up to this date still need review.`);
    if (st.statementBalance !== null && !st.isReconciled) blockers.push(`The difference must be nil (it is ₹${fmtMoney(st.difference)}).`);
  }

  async function approve() {
    if (!st || blockers.length) return;
    const ok = await confirmAsk({
      title: `Approve reconciliation as on ${fmtDmy(st.asOf)}?`,
      message:
        "The statement is saved as approved and every matched or excluded bank row up to this date is locked. Only someone allowed to approve can reopen it later, with a reason.",
      confirmLabel: "Approve",
    });
    if (!ok) return;
    setApproving(true);
    setApproveError(null);
    try {
      await call(`${BASE}/reconciliations`, {
        body: { accountId: ledger.id, asOf: st.asOf, statementBalance: applied.balance || null, notes: notes.trim() || null },
      });
      toast.success(`Reconciliation as on ${fmtDmy(st.asOf)} approved`);
      setNotes("");
      reload();
      refreshLedgers();
    } catch (e) {
      setApproveError(errMsg(e));
    } finally {
      setApproving(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <form
          className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (!asOf || balanceBad) return;
            if (!dirty) reload();
            setApplied({ asOf, balance: balanceClean });
          }}
        >
          <Field label="Reconcile as on">
            <input type="date" className={inputCls} value={asOf} max={today} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
          <Field label="Balance as per bank statement" hint="Needed only when no imported statement covers this date.">
            <input
              className={inputCls}
              inputMode="decimal"
              placeholder="from the passbook / statement"
              value={balanceInput}
              onChange={(e) => setBalanceInput(e.target.value)}
            />
            {balanceBad && <span className="block text-[11px] text-red-600 mt-1">Enter an amount like 125000.50</span>}
          </Field>
          <Button type="submit" variant="secondary" loading={loading} disabled={!asOf || balanceBad}>
            {dirty ? "Prepare statement" : "Recalculate"}
          </Button>
        </form>
      </Card>

      {!st ? (
        loading || !error ? <Spinner /> : <ErrorBanner message={error} />
      ) : (
        <div className={`space-y-4 ${dirty ? "opacity-60" : ""}`}>
          {error && <ErrorBanner message={error} />}
          <ReconStatementView
            st={st}
            actions={
              perms.canExport ? (
                <ExportButtons url={url} onError={(e) => toastError(toast, e)} onDone={(n) => toast.success(`Downloaded ${n}`)} />
              ) : null
            }
            onReview={() => goTo("review")}
          />

          {perms.canApprove ? (
            <Card className="p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <ShieldCheck className="w-4 h-4 text-emerald-600" /> Approve
              </div>
              {blockers.length > 0 ? (
                <ul className="text-xs text-amber-800 dark:text-amber-300 space-y-1">
                  {blockers.map((b) => (
                    <li key={b} className="flex gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {b}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="text-xs text-emerald-700 dark:text-emerald-400">
                  The books and the bank agree as on {fmtDmy(st.asOf)}. Approving locks the reconciled rows.
                </div>
              )}
              <Field label="Notes (optional)">
                <textarea rows={2} maxLength={2000} className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
              <ErrorBanner message={approveError} />
              <div className="flex justify-end">
                <Button onClick={approve} loading={approving} disabled={blockers.length > 0 || dirty}>
                  Approve reconciliation
                </Button>
              </div>
            </Card>
          ) : (
            <div className="text-[11px] text-zinc-500">
              Someone with the “approve bank reconciliation” permission approves the statement once the difference is nil.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** The bank reconciliation statement: summary, then each list of reconciling items. */
export function ReconStatementView({
  st,
  actions,
  onReview,
}: {
  st: ReconStatement;
  actions?: React.ReactNode;
  onReview?: () => void;
}) {
  const pending = st.pendingReview.suggested + st.pendingReview.ambiguous;
  const exNet = st.excludedRows.net;
  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-zinc-950 dark:text-white">Bank reconciliation statement</h2>
          <div className="text-xs text-zinc-500">
            {st.account.code} · {st.account.name} · as on {fmtDmy(st.asOf)}
          </div>
        </div>
        {actions}
      </div>

      {st.warnings.map((w) => (
        <div key={w} className="flex gap-1.5 text-xs text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> {w}
        </div>
      ))}
      {pending + st.pendingReview.unmatched > 0 && (
        <div className="text-xs text-zinc-600 dark:text-zinc-400">
          Up to this date: {st.pendingReview.suggested} suggested, {st.pendingReview.ambiguous} with several candidates,{" "}
          {st.pendingReview.unmatched} unmatched bank row{st.pendingReview.unmatched === 1 ? "" : "s"}.{" "}
          {onReview && (
            <button type="button" onClick={onReview} className="text-emerald-700 dark:text-emerald-400 font-semibold underline cursor-pointer">
              Review them
            </button>
          )}
        </div>
      )}

      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 text-xs">
        <Line label="Balance as per books" value={st.bookBalance} strong />
        <Line label="Less: deposits not yet credited by the bank" value={st.depositsInTransit.total} sign="-" />
        <Line label="Add: payments not yet debited by the bank (cheques not presented)" value={st.unpresentedPayments.total} sign="+" />
        <Line label="Add: bank credits not in the books" value={st.bankCreditsNotInBooks.total} sign="+" />
        <Line label="Less: bank debits not in the books" value={st.bankDebitsNotInBooks.total} sign="-" />
        {!isZero(exNet) || st.excludedRows.items.length > 0 ? (
          <Line label="Add / (less): excluded bank rows (net)" value={exNet} sign="±" />
        ) : null}
        <Line label="Adjusted balance" value={st.adjustedBalance} strong />
        <Line
          label={`Balance as per bank statement${st.statementBalanceSource === "entered" ? " (entered)" : st.statementBalanceSource === "statement" ? " (from imported statement)" : ""}`}
          value={st.statementBalance}
          strong
        />
        <div
          className={`flex items-center justify-between gap-3 px-3 py-2.5 font-semibold ${
            st.difference === null
              ? "text-zinc-500"
              : st.isReconciled
                ? "bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300"
                : "bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-400"
          }`}
        >
          <span className="flex items-center gap-1.5">
            {st.difference === null ? null : st.isReconciled ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
            Difference
          </span>
          <span className="font-mono tabular-nums">{st.difference === null ? "—" : `₹${fmtMoney(st.difference)}`}</span>
        </div>
      </div>
      {st.cancelledPairs > 0 && (
        <div className="text-[11px] text-zinc-500">
          {st.cancelledPairs} entr{st.cancelledPairs === 1 ? "y and its reversal cancel" : "ies and their reversals cancel"} out and
          are left off.
        </div>
      )}

      <ItemList title="Deposits not yet credited by the bank" items={st.depositsInTransit.items} total={st.depositsInTransit.total} />
      <ItemList title="Payments not yet debited by the bank" items={st.unpresentedPayments.items} total={st.unpresentedPayments.total} />
      <ItemList title="Bank credits not in the books" items={st.bankCreditsNotInBooks.items} total={st.bankCreditsNotInBooks.total} />
      <ItemList title="Bank debits not in the books" items={st.bankDebitsNotInBooks.items} total={st.bankDebitsNotInBooks.total} />
      <ItemList title="Excluded bank rows" items={st.excludedRows.items} total={st.excludedRows.net} excluded />
    </Card>
  );
}

function Line({ label, value, sign, strong }: { label: string; value: string | null; sign?: string; strong?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-3 px-3 py-2 ${strong ? "font-semibold bg-zinc-50/60 dark:bg-zinc-900/50" : ""}`}>
      <span className="text-zinc-700 dark:text-zinc-300">{label}</span>
      <span className="font-mono tabular-nums whitespace-nowrap text-zinc-900 dark:text-zinc-100">
        {value === null ? "—" : `${sign && sign !== "±" ? `${sign} ` : ""}₹${fmtMoney(value)}`}
      </span>
    </div>
  );
}

function ItemList({ title, items, total, excluded }: { title: string; items: ReconItem[]; total: string; excluded?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-zinc-800 dark:text-zinc-200 py-1 cursor-pointer"
      >
        <span className="flex items-center gap-1">
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          {title} <Badge>{items.length}</Badge>
        </span>
        <span className="font-mono tabular-nums">₹{fmtMoney(total)}</span>
      </button>
      {open && (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Date</th>
              <th className={thCls}>{items[0].kind === "book" ? "Voucher" : "Source"}</th>
              <th className={thCls}>Particulars</th>
              <th className={thCls}>Ref</th>
              <th className={`${thCls} text-right`}>Amount</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={`${i.kind}-${i.id}`}>
                <td className={`${tdCls} whitespace-nowrap`}>{fmtDmy(i.date)}</td>
                <td className={`${tdCls} font-mono text-[11px]`}>{i.kind === "book" ? i.voucherNumber ?? "" : "Bank statement"}</td>
                <td className={tdCls}>
                  {i.description}
                  {i.clearedOn && <div className="text-[10px] text-zinc-500">Cleared by the bank on {fmtDmy(i.clearedOn)}</div>}
                  {i.matchStatus === "matched_later" && <div className="text-[10px] text-zinc-500">Recorded in the books after this date</div>}
                  {excluded && i.ignoreReason && <div className="text-[10px] text-zinc-500">Reason: {i.ignoreReason}</div>}
                </td>
                <td className={`${tdCls} font-mono text-[11px]`}>{i.reference ?? ""}</td>
                <td className={`${tdCls} ${numCls}`}>
                  {excluded ? (i.direction === "debit" ? "−" : "+") : ""}
                  {fmtMoney(i.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ approved reconciliations

export function BankHistory(ctx: BankCtx) {
  const { ledger, perms, today, refreshLedgers } = ctx;
  const toast = useToast();
  const { data, error, reload } = useLoad<{ reconciliations: Reconciliation[] }>(`${BASE}/reconciliations?accountId=${ledger.id}`);
  const [viewing, setViewing] = useState<Reconciliation | null>(null);
  const [reopening, setReopening] = useState<Reconciliation | null>(null);

  if (!data) return <Loading error={error} />;
  const list = data.reconciliations;
  if (!list.length) {
    return <EmptyState icon={<History className="w-8 h-8" />} title="No reconciliation approved yet for this ledger" />;
  }
  // Only the latest approved one can be reopened (the list is newest first).
  const latestApprovedId = list.find((r) => r.status === "approved")?.id;

  return (
    <div className="space-y-3">
      {list.map((r) => (
        <Card key={r.id} className="p-4 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold">As on {fmtDmy(r.asOf)}</span>
                {r.status === "approved" ? <Badge tone="emerald">approved</Badge> : <Badge tone="amber">reopened</Badge>}
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5">
                Approved{r.approvedBy ? ` by ${r.approvedBy}` : ""}
                {r.approvedAt ? ` on ${new Date(r.approvedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}
                {r.status === "approved" && ` · ${r.lockedRows} row${r.lockedRows === 1 ? "" : "s"} locked`}
              </div>
            </div>
            <div className="text-right text-[11px]">
              <div>
                Bank <span className="font-mono font-semibold">₹{fmtMoney(r.statementBalance)}</span>
              </div>
              <div>
                Books <span className="font-mono font-semibold">₹{fmtMoney(r.bookBalance)}</span>
              </div>
            </div>
          </div>
          {r.notes && <div className="text-[11px] text-zinc-600 dark:text-zinc-400">Notes: {r.notes}</div>}
          {r.status === "reopened" && (
            <div className="text-[11px] text-amber-800 dark:text-amber-300">
              Reopened{r.reopenedBy ? ` by ${r.reopenedBy}` : ""}
              {r.reopenedAt ? ` on ${new Date(r.reopenedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}: {r.reopenReason}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button variant="secondary" onClick={() => setViewing(r)}>
              <Eye className="w-3.5 h-3.5" /> View statement
            </Button>
            {perms.canExport && (
              <ExportButtons
                url={`${BASE}/reconciliations/${r.id}`}
                onError={(e) => toastError(toast, e)}
                onDone={(n) => toast.success(`Downloaded ${n}`)}
              />
            )}
            {perms.canApprove && r.id === latestApprovedId && (
              <Button variant="ghost" className="text-red-600 hover:text-red-700" onClick={() => setReopening(r)}>
                <RotateCcw className="w-3.5 h-3.5" /> Reopen
              </Button>
            )}
          </div>
        </Card>
      ))}

      {viewing && <SnapshotModal rec={viewing} onClose={() => setViewing(null)} />}
      {reopening && (
        <ReasonModal
          title="Reopen reconciliation"
          icon={<RotateCcw className="w-5 h-5 text-red-600" />}
          intro={
            <>
              The reconciliation as on <strong>{fmtDmy(reopening.asOf)}</strong> is marked reopened and its{" "}
              {reopening.lockedRows} locked row{reopening.lockedRows === 1 ? "" : "s"} can be changed again. The approved
              statement stays on record.
            </>
          }
          confirmLabel="Reopen"
          today={today}
          onClose={() => setReopening(null)}
          onSubmit={async (reason) => {
            await call(`${BASE}/reconciliations/${reopening.id}/reopen`, { body: { reason } });
            toast.success("Reconciliation reopened");
            setReopening(null);
            reload();
            refreshLedgers();
          }}
        />
      )}
    </div>
  );
}

function SnapshotModal({ rec, onClose }: { rec: Reconciliation; onClose: () => void }) {
  const { data, error } = useLoad<{ reconciliation: Reconciliation & { report: ReconStatement } }>(`${BASE}/reconciliations/${rec.id}`);
  return (
    <Modal title={`Approved statement · ${fmtDmy(rec.asOf)}`} icon={<ShieldCheck className="w-5 h-5 text-emerald-600" />} onClose={onClose} wide>
      {!data ? (
        <Loading error={error} />
      ) : (
        <div className="space-y-2">
          <div className="text-[11px] text-zinc-500">As approved — later changes in the books do not alter this copy.</div>
          <ReconStatementView st={data.reconciliation.report} />
        </div>
      )}
    </Modal>
  );
}
