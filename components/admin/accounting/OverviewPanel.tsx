"use client";

import { useEffect, useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import {
  CalendarPlus,
  CheckCircle2,
  Lock,
  LockOpen,
  Rocket,
  ScrollText,
  Scale,
  AlertTriangle,
  Star,
} from "lucide-react";
import type { PanelProps } from "./AccountingClient";
import {
  api,
  Badge,
  Button,
  Card,
  Field,
  fmtDate,
  inputCls,
  Modal,
  todayIso,
  type FinancialYear,
  type Period,
} from "./ui";

/** Indian FY starts in April: before April, the running FY began last calendar year. */
function currentFyStartYear() {
  const now = new Date();
  return now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
}

interface Health {
  entries: number;
  tbBalanced: boolean;
  tbTotal: string;
  reconciled: boolean;
  integrityOk: boolean;
  unreconciled: number;
}

export function OverviewPanel({ data, perms, refresh, goTo }: PanelProps) {
  const isSetUp = data.accounts.length > 0 && data.financialYears.length > 0;
  return isSetUp ? (
    <SetUpOverview data={data} perms={perms} refresh={refresh} goTo={goTo} />
  ) : (
    <FirstTimeSetup canSetup={perms.canManageSetup} refresh={refresh} />
  );
}

// ------------------------------------------------------------------ first-time setup
function FirstTimeSetup({ canSetup, refresh }: { canSetup: boolean; refresh: PanelProps["refresh"] }) {
  const toast = useToast();
  const [startYear, setStartYear] = useState(currentFyStartYear());
  const [loading, setLoading] = useState(false);

  async function run() {
    setLoading(true);
    try {
      await api("/api/admin/accounting/setup", { method: "POST", body: { startYear } });
      toast.success("Accounting is set up. Your chart of accounts and first financial year are ready.");
      await refresh();
    } catch (e) {
      toastError(toast, e);
    } finally {
      setLoading(false);
    }
  }

  const years = Array.from({ length: 6 }, (_, i) => currentFyStartYear() - 3 + i);

  return (
    <Card className="p-6 sm:p-8 max-w-2xl">
      <div className="flex items-start gap-4">
        <div className="w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
          <Rocket className="w-5 h-5" />
        </div>
        <div className="space-y-4 min-w-0">
          <div>
            <h2 className="text-base font-bold text-zinc-950 dark:text-white">Set up your society&apos;s books</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 leading-relaxed">
              This creates a standard chart of accounts for a housing society (cash, bank, maintenance receivable,
              sundry creditors, sinking/repairs/reserve funds, income and expense heads) and your first financial
              year with 12 monthly periods. You can add or rename accounts afterwards.
            </p>
          </div>
          {canSetup ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="sm:w-56">
                  <Field label="First financial year">
                    <select
                      className={inputCls}
                      value={startYear}
                      onChange={(e) => setStartYear(Number(e.target.value))}
                    >
                      {years.map((y) => (
                        <option key={y} value={y}>
                          {y}-{String(y + 1).slice(2)} (Apr {y} – Mar {y + 1})
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                <Button onClick={run} loading={loading}>
                  <Rocket className="w-4 h-4" /> Set up accounting
                </Button>
              </div>
            </>
          ) : (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              Accounting has not been set up yet. Ask your society admin (needs the{" "}
              <code className="font-mono">accounting.manage_setup</code> permission).
            </p>
          )}
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ set-up overview
function SetUpOverview({ data, perms, refresh, goTo }: Omit<PanelProps, "flats">) {
  const toast = useToast();
  const [health, setHealth] = useState<Health | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const asOf = todayIso();
        const [j, tb, rec] = await Promise.all([
          api<{ total: number }>("/api/admin/accounting/journals?limit=1"),
          api<{ isBalanced: boolean; totals: { closingDebit: string } }>(
            `/api/admin/accounting/trial-balance?asOf=${asOf}`
          ),
          api<{
            control: { allReconciled: boolean; rows: Array<{ ok: boolean }> };
            integrity: { ok: boolean };
          }>(`/api/admin/accounting/reconciliation?asOf=${asOf}`),
        ]);
        if (!cancelled) {
          setHealth({
            entries: j.total,
            tbBalanced: tb.isBalanced,
            tbTotal: tb.totals.closingDebit,
            reconciled: rec.control.allReconciled,
            integrityOk: rec.integrity.ok,
            unreconciled: rec.control.rows.filter((r) => !r.ok).length,
          });
        }
      } catch (e) {
        if (!cancelled) toastError(toast, e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [toast]);

  const postable = data.accounts.filter((a) => !a.isGroup && a.isActive).length;

  return (
    <div className="space-y-6">
      {/* health tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label="Journal entries" value={health ? String(health.entries) : "…"} />
        <Stat label="Postable accounts" value={String(postable)} />
        <HealthStat
          label="Trial balance"
          ok={health?.tbBalanced}
          okText="Balanced"
          badText="Out of balance"
        />
        <HealthStat
          label="Subledgers"
          ok={health ? health.reconciled && health.integrityOk : undefined}
          okText="Reconciled"
          badText={health ? `${health.unreconciled} mismatch(es)` : ""}
        />
      </div>

      {/* quick actions */}
      <div className="flex flex-wrap gap-2">
        {perms.canCreateEntry && (
          <Button onClick={() => goTo("journals")}>
            <ScrollText className="w-4 h-4" /> New journal entry
          </Button>
        )}
        <Button variant="secondary" onClick={() => goTo("trial-balance")}>
          <Scale className="w-4 h-4" /> View trial balance
        </Button>
        {perms.canManageSetup && (
          <Button variant="secondary" onClick={() => setAddOpen(true)}>
            <CalendarPlus className="w-4 h-4" /> Add financial year
          </Button>
        )}
      </div>

      {/* financial years & periods */}
      <div className="space-y-4">
        <h2 className="text-sm font-bold text-zinc-950 dark:text-white">Financial years &amp; periods</h2>
        {[...data.financialYears]
          .sort((a, b) => b.startDate.localeCompare(a.startDate))
          .map((fy) => (
            <FinancialYearCard
              key={fy.id}
              fy={fy}
              // The year today's date falls in: entries are booked by date, whatever year is marked current.
              todaysYear={data.financialYears.find((y) => y.startDate <= todayIso() && todayIso() <= y.endDate) ?? null}
              perms={perms}
              refresh={refresh}
            />
          ))}
      </div>

      {addOpen && (
        <AddFinancialYearModal
          existing={data.financialYears}
          onClose={() => setAddOpen(false)}
          onDone={async () => {
            setAddOpen(false);
            await refresh(["financialYears"]);
          }}
        />
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Card className="p-4">
      <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="text-2xl font-bold text-zinc-950 dark:text-white mt-1 tabular-nums">{value}</div>
    </Card>
  );
}

function HealthStat({
  label,
  ok,
  okText,
  badText,
}: {
  label: string;
  ok: boolean | undefined;
  okText: string;
  badText: string;
}) {
  return (
    <Card className="p-4">
      <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-500">{label}</div>
      <div
        className={`mt-1.5 text-sm font-bold flex items-center gap-1.5 ${
          ok === undefined
            ? "text-zinc-400"
            : ok
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-red-600 dark:text-red-400"
        }`}
      >
        {ok === undefined ? (
          "Checking…"
        ) : ok ? (
          <>
            <CheckCircle2 className="w-4 h-4" /> {okText}
          </>
        ) : (
          <>
            <AlertTriangle className="w-4 h-4" /> {badText}
          </>
        )}
      </div>
    </Card>
  );
}

function FinancialYearCard({
  fy,
  todaysYear,
  perms,
  refresh,
}: {
  fy: FinancialYear;
  todaysYear: FinancialYear | null;
  perms: PanelProps["perms"];
  refresh: PanelProps["refresh"];
}) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Period | null>(null);
  const [unlocking, setUnlocking] = useState<Period | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [throughOpen, setThroughOpen] = useState(false);
  const [through, setThrough] = useState(1);

  async function toggleLock(p: Period, reason?: string) {
    setBusy(p.id);
    try {
      await api(`/api/admin/accounting/periods/${p.id}/lock`, {
        method: "POST",
        body: { locked: !p.isLocked, ...(reason ? { reason } : {}) },
      });
      toast.success(p.isLocked ? `Unlocked ${p.name}` : `Locked ${p.name}`);
      await refresh(["financialYears"]);
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
      setConfirm(null);
      setUnlocking(null);
      setUnlockReason("");
    }
  }

  async function lockThrough() {
    setBusy("through");
    try {
      const res = await api<{ lockedCount: number }>(`/api/admin/accounting/periods/lock-through`, {
        method: "POST",
        body: { financialYearId: fy.id, throughPeriodNumber: through },
      });
      const name = fy.periods.find((p) => p.periodNumber === through)?.name ?? `period ${through}`;
      toast.success(
        res.lockedCount ? `Locked ${res.lockedCount} period${res.lockedCount === 1 ? "" : "s"} up to ${name}` : `Every period up to ${name} was already locked`
      );
      await refresh(["financialYears"]);
      setThroughOpen(false);
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  async function makeCurrent() {
    const t = todayIso();
    if (!(fy.startDate <= t && t <= fy.endDate)) {
      const ok = await askConfirm({
        title: `Make FY ${fy.label} current?`,
        message: (
          <>
            Today ({fmtDate(t)}) is not in FY {fy.label} ({fmtDate(fy.startDate)} – {fmtDate(fy.endDate)})
            {todaysYear ? <>; it falls in FY {todaysYear.label}</> : null}. Marking it current does not change where
            entries go: bills, receipts and journals are always booked into the year of their date. Usually the
            current year should be the one today falls in.
          </>
        ),
        confirmLabel: `Make FY ${fy.label} current anyway`,
        tone: "danger",
      });
      if (!ok) return;
    }
    setBusy("current");
    try {
      await api(`/api/admin/accounting/financial-years/${fy.id}`, { method: "PATCH", body: { isCurrent: true } });
      toast.success(`FY ${fy.label} is now the current year`);
      await refresh(["financialYears"]);
    } catch (e) {
      toastError(toast, e);
    } finally {
      setBusy(null);
    }
  }

  const today = todayIso();
  const locked = fy.periods.filter((p) => p.isLocked).length;
  const todayOutside = fy.isCurrent && !(fy.startDate <= today && today <= fy.endDate);

  return (
    <Card className="p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <h3 className="text-sm font-bold text-zinc-950 dark:text-white">FY {fy.label}</h3>
          {fy.isCurrent && (
            <Badge tone="emerald">
              <Star className="w-2.5 h-2.5 mr-0.5" /> current
            </Badge>
          )}
          <Badge tone={fy.status === "open" ? "blue" : "zinc"}>{fy.status}</Badge>
          <span className="text-[11px] text-zinc-500">
            {fmtDate(fy.startDate)} – {fmtDate(fy.endDate)} · {locked}/12 periods locked
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {perms.canApprove && fy.status !== "closed" && locked < fy.periods.length && (
            <Button
              variant="ghost"
              onClick={() => {
                // Default: up to the last month that has ended.
                const ended = fy.periods.filter((p) => p.endDate < today);
                setThrough(ended.length ? ended[ended.length - 1].periodNumber : 1);
                setThroughOpen(true);
              }}
            >
              <Lock className="w-3.5 h-3.5" /> Lock up to…
            </Button>
          )}
          {!fy.isCurrent && perms.canManageSetup && fy.status !== "closed" && (
            <Button variant="ghost" onClick={makeCurrent} loading={busy === "current"}>
              Make current
            </Button>
          )}
        </div>
      </div>
      {todayOutside && (
        <div
          role="note"
          className="flex items-start gap-2 p-3 rounded-lg text-xs bg-amber-50 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
          <span>
            FY {fy.label} is marked current, but today ({fmtDate(today)}) is{" "}
            {todaysYear ? (
              <>
                in FY {todaysYear.label}. New bills, receipts and journals dated today go into FY {todaysYear.label}.
                {perms.canManageSetup && todaysYear.status !== "closed" && <> Use “Make current” on FY {todaysYear.label}.</>}
              </>
            ) : (
              <>outside every financial year set up. Add the financial year for today.</>
            )}
          </span>
        </div>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {fy.periods.map((p) => {
          const isNow = p.startDate <= today && today <= p.endDate;
          return (
            <div
              key={p.id}
              className={`rounded-lg border px-2.5 py-2 flex items-center justify-between gap-2 ${
                p.isLocked
                  ? "border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/20"
                  : isNow
                    ? "border-emerald-300 dark:border-emerald-800"
                    : "border-zinc-200 dark:border-zinc-800"
              }`}
            >
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">{p.name}</div>
                <div className="text-[10px] text-zinc-500">
                  {p.isLocked ? "Locked" : isNow ? "Open · this month" : "Open"}
                </div>
              </div>
              {perms.canApprove && fy.status !== "closed" ? (
                <button
                  onClick={() => (p.isLocked ? setUnlocking(p) : setConfirm(p))}
                  disabled={busy === p.id}
                  aria-label={`${p.isLocked ? "Unlock" : "Lock"} ${p.name}`}
                  title={p.isLocked ? "Unlock period" : "Lock period"}
                  className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-white disabled:opacity-40 cursor-pointer"
                >
                  {p.isLocked ? <Lock className="w-3.5 h-3.5 text-amber-600" /> : <LockOpen className="w-3.5 h-3.5" />}
                </button>
              ) : (
                p.isLocked && <Lock className="w-3.5 h-3.5 text-amber-600" />
              )}
            </div>
          );
        })}
      </div>

      {confirm && (
        <Modal title={`Lock ${confirm.name}?`} icon={<Lock className="w-5 h-5 text-amber-600" />} onClose={() => setConfirm(null)}>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            No entries can be posted, reversed or back-dated into {fmtDate(confirm.startDate)} –{" "}
            {fmtDate(confirm.endDate)} while it is locked. Lock a month once its books are final. You can unlock it
            later if a correction is needed.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button onClick={() => toggleLock(confirm)} loading={busy === confirm.id}>
              <Lock className="w-3.5 h-3.5" /> Lock period
            </Button>
          </div>
        </Modal>
      )}

      {unlocking && (
        <Modal
          title={`Unlock ${unlocking.name}?`}
          icon={<LockOpen className="w-5 h-5 text-amber-600" />}
          onClose={() => {
            setUnlocking(null);
            setUnlockReason("");
          }}
        >
          <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            Entries can again be posted into {fmtDate(unlocking.startDate)} – {fmtDate(unlocking.endDate)}. The unlock is
            recorded in the audit log with the reason below.
          </p>
          <Field label="Reason">
            <textarea
              className={inputCls}
              rows={2}
              maxLength={1000}
              name="unlock-reason"
              value={unlockReason}
              onChange={(e) => setUnlockReason(e.target.value)}
              placeholder="e.g. correcting a misposted bank charge"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setUnlocking(null);
                setUnlockReason("");
              }}
            >
              Cancel
            </Button>
            <Button
              onClick={() => toggleLock(unlocking, unlockReason.trim())}
              loading={busy === unlocking.id}
              disabled={unlockReason.trim().length < 3}
            >
              <LockOpen className="w-3.5 h-3.5" /> Unlock period
            </Button>
          </div>
        </Modal>
      )}

      {throughOpen && (
        <Modal title={`Lock periods — FY ${fy.label}`} icon={<Lock className="w-5 h-5 text-amber-600" />} onClose={() => setThroughOpen(false)}>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 leading-relaxed">
            Month-end close: every open period from the start of the year up to the chosen month is locked. Periods
            already locked stay locked.
          </p>
          <Field label="Lock up to and including">
            <select
              className={inputCls}
              name="lock-through"
              value={through}
              onChange={(e) => setThrough(Number(e.target.value))}
            >
              {fy.periods.map((p) => (
                <option key={p.id} value={p.periodNumber}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setThroughOpen(false)}>
              Cancel
            </Button>
            <Button onClick={lockThrough} loading={busy === "through"}>
              <Lock className="w-3.5 h-3.5" /> Lock periods
            </Button>
          </div>
        </Modal>
      )}
    </Card>
  );
}

function AddFinancialYearModal({
  existing,
  onClose,
  onDone,
}: {
  existing: FinancialYear[];
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const toast = useToast();
  const latestStart = existing.reduce((m, f) => Math.max(m, Number(f.startDate.slice(0, 4))), 0);
  const [startYear, setStartYear] = useState(latestStart ? latestStart + 1 : currentFyStartYear());
  const [makeCurrent, setMakeCurrent] = useState(false);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    try {
      const r = await api<{ financialYear: FinancialYear }>("/api/admin/accounting/financial-years", {
        method: "POST",
        body: { startYear, makeCurrent },
      });
      toast.success(`Created FY ${r.financialYear.label}`);
      await onDone();
    } catch (err) {
      toastError(toast, err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal title="Add financial year" icon={<CalendarPlus className="w-5 h-5 text-emerald-600" />} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <Field label="Starts in year" hint="Uses the financial-year start month from Society Settings (default 1 April).">
          <input
            type="number"
            className={inputCls}
            value={startYear}
            min={1990}
            max={2200}
            onChange={(e) => setStartYear(Number(e.target.value))}
          />
        </Field>
        <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
          <input type="checkbox" checked={makeCurrent} onChange={(e) => setMakeCurrent(e.target.checked)} />
          Make this the current financial year
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={loading}>
            Create year
          </Button>
        </div>
      </form>
    </Modal>
  );
}
