"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CalendarCheck,
  CheckCircle2,
  Info,
  Lock,
  RefreshCw,
  RotateCcw,
  Scale,
  XCircle,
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
  TableWrap,
  errMsg,
  fmtDate,
  inputCls,
  inr,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { call, useLoad } from "@/components/collections/shared";
import { ExportButtons } from "@/components/admin/reports/shared";
import { useToast, toastError } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import {
  CHECK_TONE,
  type Check,
  type ChecksResult,
  type ClosingDetail,
  type ClosingRecord,
  type OpeningBalances,
  type YearEndPerms,
  type YearRow,
} from "./types";

const fmtTime = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";

function CheckIcon({ status }: { status: Check["status"] }) {
  const cls = "w-4 h-4 shrink-0 mt-0.5";
  if (status === "pass") return <CheckCircle2 className={`${cls} text-emerald-600`} aria-label="Passed" />;
  if (status === "fail") return <XCircle className={`${cls} text-red-600`} aria-label="Failed" />;
  if (status === "warning") return <AlertTriangle className={`${cls} text-amber-500`} aria-label="Warning" />;
  return <Info className={`${cls} text-blue-500`} aria-label="Information" />;
}

function CheckList({ checks }: { checks: Check[] }) {
  return (
    <ul className="divide-y divide-zinc-100 dark:divide-zinc-800" data-testid="check-list">
      {checks.map((c) => (
        <li key={c.key} className="flex items-start gap-2.5 py-2" data-check={c.key} data-status={c.status}>
          <CheckIcon status={c.status} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{c.label}</span>
              <Badge tone={CHECK_TONE[c.status]}>{c.status}</Badge>
            </div>
            <div className="text-[11px] text-zinc-500 mt-0.5 break-words">{c.message}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ClosingPanel({ perms }: { perms: YearEndPerms }) {
  const list = useLoad<{ financialYears: YearRow[] }>("/api/admin/year-closing");
  const [picked, setPicked] = useState<string | null>(null);
  const years = list.data?.financialYears ?? [];
  // Default: the earliest year still open (the next one to close), else the latest year.
  const fallback = years.find((y) => y.status !== "closed") ?? years[years.length - 1];
  const selected = years.find((y) => y.id === picked) ?? fallback ?? null;

  if (!list.data) return <Loading error={list.error} />;
  if (!years.length) return <EmptyState icon={<CalendarCheck className="w-8 h-8" />} title="No financial years yet" />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Financial years">
        {years.map((y) => {
          const on = y.id === selected?.id;
          return (
            <button
              key={y.id}
              onClick={() => setPicked(y.id)}
              aria-pressed={on}
              data-fy={y.label}
              className={`text-left px-3 py-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                on
                  ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-400"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold text-zinc-900 dark:text-zinc-100">
                FY {y.label}
                {y.isCurrent && <Badge tone="blue">current</Badge>}
                <Badge tone={y.status === "closed" ? "zinc" : "emerald"}>{y.status}</Badge>
              </div>
              <div className="text-[10px] text-zinc-500 mt-0.5">
                {fmtDate(y.startDate)} – {fmtDate(y.endDate)}
                {y.closingCount > 0 && ` · closed ${y.closingCount}×`}
              </div>
            </button>
          );
        })}
      </div>

      {selected && (
        <YearView
          key={selected.id}
          year={selected}
          perms={perms}
          // Stay on this year after closing / reopening it (the default would jump to the next open year).
          onChanged={() => {
            setPicked(selected.id);
            list.reload();
          }}
        />
      )}
    </div>
  );
}

function YearView({ year, perms, onChanged }: { year: YearRow; perms: YearEndPerms; onChanged: () => void }) {
  const toast = useToast();
  const isOpen = year.status !== "closed";
  const checks = useLoad<ChecksResult>(isOpen ? `/api/admin/year-closing/${year.id}/checks` : null);
  const detail = useLoad<ClosingDetail>(`/api/admin/year-closing/${year.id}`);
  const [reopening, setReopening] = useState(false);
  const [openingFor, setOpeningFor] = useState<{ id: string; label: string } | null>(null);

  const refresh = () => {
    checks.reload();
    detail.reload();
    onChanged();
  };

  return (
    <div className="space-y-4">
      {isOpen && (
        <Card className="p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-zinc-950 dark:text-white">Year-end checks — FY {year.label}</h2>
            <Button variant="secondary" onClick={checks.reload} loading={checks.loading} aria-label="Run checks again">
              <RefreshCw className="w-3.5 h-3.5" /> Run again
            </Button>
          </div>
          {!checks.data ? (
            <Loading error={checks.error} />
          ) : (
            <>
              {checks.error && <ErrorBanner message={checks.error} />}
              <div className="text-xs text-zinc-600 dark:text-zinc-400" data-testid="checks-summary">
                {checks.data.blockingCount > 0 ? (
                  <span className="text-red-600 font-semibold">
                    {checks.data.blockingCount} check{checks.data.blockingCount === 1 ? "" : "s"} must pass before this year
                    can be closed.
                  </span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                    No blocking issues. {checks.data.acknowledgementsRequired.length > 0 && "Warnings need a reason to close."}
                  </span>
                )}
              </div>
              <CheckList checks={checks.data.checks} />
              {perms.canClose ? (
                <CloseForm
                  year={year}
                  result={checks.data}
                  onClosed={() => {
                    refresh();
                  }}
                />
              ) : (
                <p className="text-[11px] text-zinc-500">Closing a year needs the accounting.close_year permission.</p>
              )}
            </>
          )}
        </Card>
      )}

      <Card className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-zinc-950 dark:text-white">Closing history — FY {year.label}</h2>
          <div className="flex flex-wrap gap-2 items-center">
            {perms.canExport && year.closingCount > 0 && (
              <ExportButtons
                url={`/api/admin/reports/year-closing?financialYearId=${year.id}`}
                onError={(e) => toastError(toast, e)}
                onDone={(n) => toast.success(`Downloaded ${n}`)}
              />
            )}
            {!isOpen && perms.canClose && (
              <Button variant="danger" onClick={() => setReopening(true)}>
                <RotateCcw className="w-3.5 h-3.5" /> Reopen year
              </Button>
            )}
          </div>
        </div>
        {!detail.data ? (
          <Loading error={detail.error} />
        ) : detail.data.closings.length === 0 ? (
          <p className="text-xs text-zinc-500">This year has not been closed yet.</p>
        ) : (
          <div className="space-y-4">
            {detail.data.nextFinancialYear && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400">
                Balances carried forward to <strong>FY {detail.data.nextFinancialYear.label}</strong>
                <Badge tone={detail.data.nextFinancialYear.status === "closed" ? "zinc" : "emerald"}>
                  {detail.data.nextFinancialYear.status}
                </Badge>
                <Button
                  variant="secondary"
                  onClick={() => setOpeningFor(detail.data!.nextFinancialYear!)}
                >
                  <Scale className="w-3.5 h-3.5" /> Verify opening balances
                </Button>
              </div>
            )}
            {detail.data.closings.map((c) => (
              <ClosingCard key={c.id} closing={c} />
            ))}
          </div>
        )}
      </Card>

      {reopening && (
        <ReopenModal
          year={year}
          onClose={() => setReopening(false)}
          onDone={() => {
            setReopening(false);
            refresh();
          }}
        />
      )}
      {openingFor && <OpeningModal fy={openingFor} onClose={() => setOpeningFor(null)} />}
    </div>
  );
}

function CloseForm({ year, result, onClosed }: { year: YearRow; result: ChecksResult; onClosed: () => void }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [acks, setAcks] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = new Map(result.checks.map((c) => [c.key, c]));
  const missing = result.acknowledgementsRequired.filter((k) => (acks[k] ?? "").trim().length < 3);
  const blocked = !result.canClose || result.blockingCount > 0;

  const submit = async () => {
    setError(null);
    const ok = await askConfirm({
      title: `Close FY ${year.label}?`,
      message: (
        <>
          Every income and expense balance is moved to General Reserve by a closing voucher dated{" "}
          {fmtDate(year.endDate)}, all periods are locked and no entry can be posted into this year. Balances are
          carried forward to the next year. A year can be reopened later, with a reason.
        </>
      ),
      confirmLabel: "Close year",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const acknowledgements: Record<string, string> = {};
      for (const k of result.acknowledgementsRequired) acknowledgements[k] = acks[k].trim();
      const res = await call<{ summary: { surplus: string; closingEntries: Array<{ voucherNumber: string }> }; nextFinancialYear: { label: string } }>(
        `/api/admin/year-closing/${year.id}/close`,
        { body: { acknowledgements, notes: notes.trim() || null } }
      );
      toast.success(
        `FY ${year.label} closed (${res.summary.closingEntries.map((e) => e.voucherNumber).join(", ") || "no closing voucher needed"}). Balances carried forward to FY ${res.nextFinancialYear.label}.`
      );
      onClosed();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-3" data-testid="close-form">
      {result.acknowledgementsRequired.map((k) => (
        <Field key={k} label={`Reason to close despite: ${labels.get(k)?.label ?? k}`} hint="At least 3 characters. Kept with the closing record.">
          <textarea
            className={inputCls}
            rows={2}
            maxLength={1000}
            name={`ack-${k}`}
            value={acks[k] ?? ""}
            onChange={(e) => setAcks((a) => ({ ...a, [k]: e.target.value }))}
          />
        </Field>
      ))}
      <Field label="Notes (optional)">
        <textarea className={inputCls} rows={2} maxLength={4000} name="close-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <ErrorBanner message={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="danger" onClick={submit} loading={busy} disabled={blocked || missing.length > 0}>
          <Lock className="w-3.5 h-3.5" /> Close FY {year.label}
        </Button>
        {blocked && <span className="text-[11px] text-red-600">Fix the failed checks first.</span>}
        {!blocked && missing.length > 0 && (
          <span className="text-[11px] text-amber-600">Give a reason for each warning above.</span>
        )}
      </div>
    </div>
  );
}

function ClosingCard({ closing: c }: { closing: ClosingRecord }) {
  const [showChecks, setShowChecks] = useState(false);
  const [showCf, setShowCf] = useState(false);
  const acks = Object.entries(c.acknowledgements ?? {});
  return (
    <div
      className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 sm:p-4 space-y-3"
      data-testid="closing-record"
      data-status={c.status}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge tone={c.status === "completed" ? "emerald" : "amber"}>{c.status}</Badge>
        <span className="text-zinc-700 dark:text-zinc-300">
          Closed {fmtTime(c.closedAt)}
          {c.closedBy && ` by ${c.closedBy}`}
        </span>
      </div>
      {c.reopenedAt && (
        <div className="text-xs text-amber-700 dark:text-amber-400">
          Reopened {fmtTime(c.reopenedAt)}
          {c.reopenedBy && ` by ${c.reopenedBy}`} — {c.reopenReason}
        </div>
      )}
      {c.summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          <Stat label="Income" value={inr(c.summary.income)} />
          <Stat label="Expenditure" value={inr(c.summary.expenditure)} />
          <Stat label={Number(c.summary.surplus) < 0 ? "Deficit" : "Surplus"} value={inr(c.summary.surplus)} />
          <Stat
            label="Closing vouchers"
            value={c.summary.closingEntries.map((e) => e.voucherNumber).join(", ") || "none"}
          />
        </div>
      )}
      {c.notes && <div className="text-xs text-zinc-600 dark:text-zinc-400">Notes: {c.notes}</div>}
      {acks.length > 0 && (
        <div className="text-xs space-y-1">
          <div className="font-semibold text-zinc-700 dark:text-zinc-300">Warnings acknowledged</div>
          {acks.map(([k, v]) => (
            <div key={k} className="text-zinc-600 dark:text-zinc-400">
              <span className="font-mono text-[10px]">{k}</span>: {v}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {c.checks && (
          <Button variant="secondary" onClick={() => setShowChecks((v) => !v)}>
            {showChecks ? "Hide" : "Show"} checks at closing
          </Button>
        )}
        {c.carryForward && (
          <Button variant="secondary" onClick={() => setShowCf((v) => !v)}>
            {showCf ? "Hide" : "Show"} balances carried forward
          </Button>
        )}
      </div>
      {showChecks && c.checks && <CheckList checks={c.checks} />}
      {showCf && c.carryForward && (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Code</th>
              <th className={thCls}>Ledger</th>
              <th className={thCls}>Type</th>
              <th className={`${thCls} text-right`}>Balance (Dr + / Cr −)</th>
            </tr>
          </thead>
          <tbody>
            {c.carryForward.accounts.map((a) => (
              <tr key={a.accountId}>
                <td className={`${tdCls} font-mono`}>{a.code}</td>
                <td className={tdCls}>{a.name}</td>
                <td className={tdCls}>{a.accountType}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(a.balance)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className={tdCls} colSpan={3}>
                Totals as of {fmtDate(c.carryForward.asOf)} (Dr / Cr)
              </td>
              <td className={`${tdCls} ${numCls}`}>
                {inr(c.carryForward.totalDebit)} / {inr(c.carryForward.totalCredit)}
              </td>
            </tr>
          </tbody>
        </TableWrap>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="font-mono text-zinc-900 dark:text-zinc-100 break-words">{value}</div>
    </div>
  );
}

function ReopenModal({ year, onClose, onDone }: { year: YearRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await call(`/api/admin/year-closing/${year.id}/reopen`, { body: { reason: reason.trim() } });
      toast.success(`FY ${year.label} reopened. Its closing voucher was reversed.`);
      onDone();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Reopen FY ${year.label}`} icon={<RotateCcw className="w-4 h-4 text-amber-600" />} onClose={onClose}>
      <p className="text-xs text-zinc-600 dark:text-zinc-400">
        The closing voucher is reversed and the periods locked by closing are unlocked again, so entries can be
        corrected. Only the latest closed year can be reopened. The year must be closed again afterwards.
      </p>
      <Field label="Reason" hint="At least 3 characters. Kept in the closing history and audit log.">
        <textarea className={inputCls} rows={3} maxLength={1000} name="reopen-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <ErrorBanner message={error} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" onClick={submit} loading={busy} disabled={reason.trim().length < 3}>
          Reopen year
        </Button>
      </div>
    </Modal>
  );
}

function OpeningModal({ fy, onClose }: { fy: { id: string; label: string }; onClose: () => void }) {
  const ob = useLoad<OpeningBalances>(`/api/admin/year-closing/${fy.id}/opening-balances`);
  const d = ob.data;
  return (
    <Modal title={`Opening balances — FY ${fy.label}`} icon={<Scale className="w-4 h-4" />} onClose={onClose} wide>
      {!d ? (
        <Loading error={ob.error} />
      ) : (
        <div className="space-y-3">
          <div className="text-xs text-zinc-600 dark:text-zinc-400" data-testid="opening-status">
            {d.source === "carried_forward" ? (
              d.matchesCarryForward ? (
                <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                  Opening balances as of {fmtDate(d.asOf)} match what FY {d.previousYear?.label} carried forward.
                </span>
              ) : (
                <span className="text-red-600 font-semibold">
                  Opening balances differ from the carry-forward of FY {d.previousYear?.label}
                  {d.dimensionDifferences > 0 && ` (${d.dimensionDifferences} flat / vendor / fund balances differ)`}.
                </span>
              )
            ) : d.source === "previous_year_not_closed" ? (
              <span className="text-amber-700">
                FY {d.previousYear?.label} is not closed: {d.unclosedIncomeExpenditure} income / expense balances are not
                closed into General Reserve yet.
              </span>
            ) : (
              <span>First year of the books: opening balances come from the opening balance entry.</span>
            )}
          </div>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Code</th>
                <th className={thCls}>Ledger</th>
                <th className={`${thCls} text-right`}>Debit</th>
                <th className={`${thCls} text-right`}>Credit</th>
                {d.source === "carried_forward" && <th className={`${thCls} text-right`}>Carried forward</th>}
                {d.source === "carried_forward" && <th className={`${thCls} text-right`}>Difference</th>}
              </tr>
            </thead>
            <tbody>
              {d.accounts.map((a) => (
                <tr key={a.accountId}>
                  <td className={`${tdCls} font-mono`}>{a.code}</td>
                  <td className={tdCls}>{a.name}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(a.debit)}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(a.credit)}</td>
                  {d.source === "carried_forward" && <td className={`${tdCls} ${numCls}`}>{inr(a.carriedForward)}</td>}
                  {d.source === "carried_forward" && (
                    <td className={`${tdCls} ${numCls} ${Number(a.difference) !== 0 ? "text-red-600" : ""}`}>
                      {inr(a.difference)}
                    </td>
                  )}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className={tdCls} colSpan={2}>
                  Total
                </td>
                <td className={`${tdCls} ${numCls}`}>{inr(d.totals.debit)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(d.totals.credit)}</td>
                {d.source === "carried_forward" && <td className={tdCls} colSpan={2} />}
              </tr>
            </tbody>
          </TableWrap>
        </div>
      )}
    </Modal>
  );
}
