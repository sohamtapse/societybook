"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, Eye, History, PlusCircle, Sparkles } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBanner,
  Field,
  Spinner,
  TableWrap,
  inputCls,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { useToast } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { MONTHS, call, errMsg, fmtDate, inr, newIdempotencyKey, todayIndia, useLoad } from "@/components/collections/shared";
import {
  FREQUENCY_LABEL,
  fromMonthIndex,
  monthIndexOfDate,
  periodLabel,
  periodStart,
  periodStartMonths,
  toFrequency,
} from "@/lib/services/collections/period";
import { termsKey, type PenaltyTerms } from "@/lib/services/collections/penalty-terms";
import type { MaintPanelProps } from "./MaintenanceClient";

interface Head {
  id: string;
  code: string;
  name: string;
  calculationMethod: "fixed_per_flat" | "per_sqft";
  defaultRate: string;
  isActive: boolean;
}
type BillType = "regular" | "supplementary";
interface Plan {
  billType: BillType;
  reason: string | null;
  periodMonths: number;
  periodLabel: string;
  billDate: string;
  dueDate: string;
  interestRateAnnual: string;
  penalty: PenaltyTerms | null;
  bills: Array<{
    flatId: string;
    flatLabel: string;
    unitTypeName: string | null;
    items: Array<{ headId: string; name: string; amount: string; method?: string }>;
    principal: string;
    overduePrincipal: string;
    interest: string;
    interestMonths: number;
    total: string;
    /** Late penalties added to the flat's earlier bills. */
    penalties: Array<{ demandId: string; demandNumber: string; periodLabel: string; amount: string; months: Array<{ label: string }> }>;
    paymentPending: boolean;
    existingBills: string[];
  }>;
  skipped: Array<{ flatId: string; flatLabel: string; reason: string }>;
  totals: { flats: number; principal: string; interest: string; total: string; penalty: string };
}
interface Run {
  id: string;
  billingYear: number;
  billingMonth: number;
  periodMonths: number;
  billDate: string;
  dueDate: string;
  demandCount: number;
  totalAmount: string;
  latePenaltyAmount: string;
  interestRateAnnual: string;
  runType: BillType;
  notes: string | null;
  createdAt: string;
}
interface GenerateResult {
  run: Run;
  replay: boolean;
  skipped: Plan["skipped"];
  advancesApplied: string;
  yearDiscounts: { flats: number; total: string };
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function GeneratePanel({
  flats,
  goTo,
  defaultInterestRate,
  latePenalty,
  billingFrequency,
  fyStartMonth,
}: MaintPanelProps & { defaultInterestRate: string; latePenalty: PenaltyTerms; billingFrequency: number; fyStartMonth: number }) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const today = todayIndia();

  const headsLoad = useLoad<{ heads: Head[] }>("/api/admin/maintenance/heads");
  const heads = headsLoad.data?.heads ?? null;
  const runsLoad = useLoad<{ runs: Run[] }>("/api/admin/maintenance/runs");
  const runs = runsLoad.data?.runs ?? [];
  // Regular bills start on the society's billing period; extra bills are for a single month.
  const frequency = toFrequency(billingFrequency);
  const current = fromMonthIndex(periodStart(monthIndexOfDate(today), frequency, fyStartMonth));
  const [year, setYear] = useState(current.year);
  const [month, setMonth] = useState(current.month);
  const [billDate, setBillDate] = useState(today);
  const [dueDate, setDueDate] = useState(addDays(today, 15));
  // null = every active head (the default until the user unticks one).
  const [headSel, setHeadSel] = useState<string[] | null>(null);
  const [allFlats, setAllFlats] = useState(true);
  const [flatIds, setFlatIds] = useState<string[]>([]);
  const [flatQuery, setFlatQuery] = useState("");
  // The society's late penalty replaces late interest.
  const penaltyOn = latePenalty.type !== "none";
  const [chargePenalty, setChargePenalty] = useState(true);
  const [chargeInterest, setChargeInterest] = useState(!penaltyOn && Number(defaultInterestRate) > 0);
  const [rate, setRate] = useState(defaultInterestRate);
  const [applyAdvances, setApplyAdvances] = useState(true);
  const [notes, setNotes] = useState("");
  // Extra (supplementary) bill: a one-off charge for a month that may already have its regular bill.
  const [billType, setBillType] = useState<BillType>("regular");
  const [reason, setReason] = useState("");
  const extra = billType === "supplementary";

  // The preview is tied to the exact inputs it was made for (and owns the idempotency key used to post it).
  const [preview, setPreview] = useState<{ plan: Plan; sig: string; idemKey: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [result, setResult] = useState<GenerateResult | null>(null);

  const activeHeads = useMemo(() => heads?.filter((h) => h.isActive) ?? [], [heads]);
  const headIds = useMemo(
    () => (headSel ?? activeHeads.map((h) => h.id)).filter((id) => activeHeads.some((h) => h.id === id)),
    [headSel, activeHeads]
  );
  const setHeadIds = (fn: (ids: string[]) => string[]) => setHeadSel(fn(headIds));

  const inputsSig = JSON.stringify({ billType, reason, year, month, billDate, dueDate, headIds, allFlats, flatIds, chargeInterest, chargePenalty, rate, applyAdvances, notes });
  // Any change to the inputs invalidates the preview.
  const plan = preview && preview.sig === inputsSig ? preview.plan : null;
  const filteredFlats = useMemo(() => {
    const n = flatQuery.trim().toLowerCase();
    return n ? flats.filter((f) => f.label.toLowerCase().includes(n)) : flats;
  }, [flats, flatQuery]);

  function body() {
    if (extra) {
      return {
        billType: "supplementary" as const,
        reason: reason.trim(),
        billingYear: year,
        billingMonth: month,
        billDate,
        dueDate,
        // An extra bill always names its heads explicitly.
        headIds,
        ...(allFlats ? {} : { flatIds }),
        chargeInterest: false,
        applyAdvances,
      };
    }
    return {
      billingYear: year,
      billingMonth: month,
      periodMonths: frequency,
      billDate,
      dueDate,
      // Send headIds only when a subset is chosen; "all active heads" is the default.
      ...(headIds.length && headIds.length !== activeHeads.length ? { headIds } : {}),
      ...(allFlats ? {} : { flatIds }),
      chargeInterest,
      ...(chargeInterest && rate.trim() !== "" ? { interestRateAnnual: rate.trim() } : {}),
      ...(penaltyOn && chargePenalty ? { chargePenalty: true, penaltyKey: termsKey(latePenalty) } : {}),
      applyAdvances,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
  }

  function switchType(t: BillType) {
    if (t === billType) return;
    setBillType(t);
    setPreview(null);
    setError(null);
    setResult(null);
    // Extra bills start with no heads ticked so the charge is chosen on purpose; regular bills use all.
    setHeadSel(t === "supplementary" ? [] : null);
    if (frequency > 1) {
      const m = t === "supplementary" ? fromMonthIndex(monthIndexOfDate(today)) : current;
      setYear(m.year);
      setMonth(m.month);
    }
  }

  function validate(): string | null {
    if (!billDate || !dueDate) return "Choose the bill date and due date.";
    if (dueDate < billDate) return "Due date cannot be before the bill date.";
    if (!headIds.length) return extra ? "Tick the charge(s) for the extra bill." : "Select at least one charge head.";
    if (extra && reason.trim().length < 3) return "Write the reason for the extra bill (it is printed on the bill).";
    if (!allFlats && !flatIds.length) return "Select at least one flat, or choose All flats.";
    if (chargeInterest && !/^\d{1,3}(\.\d{1,2})?$/.test(rate.trim())) return "Interest rate should be a number like 18 or 21.5.";
    if (chargeInterest && Number(rate) > 100) return "Interest rate must be 0–100% per year.";
    return null;
  }

  async function runPreview() {
    const v = validate();
    if (v) return setError(v);
    setError(null);
    setResult(null);
    setPreviewing(true);
    const sig = inputsSig;
    try {
      const r = await call<{ plan: Plan }>("/api/admin/maintenance/demands/preview", { body: body() });
      setPreview({ plan: r.plan, sig, idemKey: newIdempotencyKey("billing") });
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setPreviewing(false);
    }
  }

  async function generate() {
    if (!plan || !preview) return;
    const idemKey = preview.idemKey;
    const alreadyBilled = plan.bills.filter((b) => b.existingBills.length > 0).length;
    const ok = await askConfirm({
      title: `Generate ${plan.totals.flats} ${plan.billType === "supplementary" ? "extra " : ""}bill${plan.totals.flats === 1 ? "" : "s"} for ${plan.periodLabel}?`,
      message: (
        <span className="space-y-2 block">
          <span className="block">
            Total <strong>{inr(plan.totals.total)}</strong> will be posted to the ledger. Bills cannot be edited afterwards — a
            wrong bill has to be cancelled (with a correction entry) and generated again.
          </span>
          {plan.totals.penalty !== "0.00" && (
            <span className="block">
              Late penalties of <strong>{inr(plan.totals.penalty)}</strong> will also be added to earlier unpaid bills.
            </span>
          )}
          {plan.billType === "supplementary" && alreadyBilled > 0 && (
            <span className="block">
              <strong>{alreadyBilled}</strong> of these flat{alreadyBilled === 1 ? " already has a bill" : "s already have bills"} for{" "}
              {plan.periodLabel}; this is charged <strong>in addition</strong>.
            </span>
          )}
        </span>
      ),
      confirmLabel: plan.billType === "supplementary" ? "Generate extra bills" : "Generate & post",
    });
    if (!ok) return;
    setGenerating(true);
    setError(null);
    try {
      const r = await call<GenerateResult>("/api/admin/maintenance/demands", {
        body: body(),
        headers: { "Idempotency-Key": idemKey },
      });
      setResult(r);
      setPreview(null);
      toast.success(
        r.replay
          ? "These bills were already generated (no duplicates were created)."
          : `${r.run.demandCount} ${r.run.runType === "supplementary" ? "extra " : ""}bills generated for ${periodLabel(r.run.billingYear, r.run.billingMonth, r.run.periodMonths)}.`
      );
      runsLoad.reload();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setGenerating(false);
    }
  }

  if (!heads) return headsLoad.error ? <ErrorBanner message={headsLoad.error} /> : <Spinner />;
  if (!activeHeads.length) {
    return (
      <EmptyState
        icon={<Sparkles className="w-8 h-8" />}
        title="No active charge heads"
        hint="Add charge heads (e.g. Maintenance, Sinking fund) in the Charge heads tab before generating bills."
      />
    );
  }

  return (
    <div className="space-y-5">
      {result && (
        <Card className="p-4 border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/20">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-emerald-800 dark:text-emerald-300 space-y-1">
              <div className="font-semibold text-sm flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" />
                {result.run.demandCount} {result.run.runType === "supplementary" ? "extra " : ""}bills · {inr(result.run.totalAmount)} ·{" "}
                {periodLabel(result.run.billingYear, result.run.billingMonth, result.run.periodMonths)}
              </div>
              {result.yearDiscounts.flats > 0 && (
                <div>
                  {result.yearDiscounts.flats} flat(s) had already paid the full year and got their discount, {inr(result.yearDiscounts.total)} in all.
                </div>
              )}
              {result.run.latePenaltyAmount !== "0.00" && <div>Late penalties of {inr(result.run.latePenaltyAmount)} were added to earlier unpaid bills.</div>}
              {result.advancesApplied !== "0.00" && <div>Advances of {inr(result.advancesApplied)} were used against these bills.</div>}
              {result.skipped.length > 0 && <div>{result.skipped.length} flat(s) were skipped (see the preview reasons).</div>}
            </div>
            <Button onClick={() => goTo("bills", { runId: result.run.id })}>View these bills →</Button>
          </div>
        </Card>
      )}

      <Card className="p-5 space-y-4">
        <div className="space-y-2">
          <div role="radiogroup" aria-label="Kind of bill" className="inline-flex p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900 gap-1">
            {(
              [
                { id: "regular", label: `Regular ${FREQUENCY_LABEL[frequency].toLowerCase()} bills`, icon: Sparkles },
                { id: "supplementary", label: "Extra bill", icon: PlusCircle },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const on = billType === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => switchType(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
                    on ? "bg-white dark:bg-zinc-800 text-zinc-950 dark:text-white shadow-xs" : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-zinc-500">
            {extra
              ? "A one-off charge (e.g. an electricity share or a repair) for a month that may already have its regular bill. It is charged in addition, needs a reason that is printed on the bill, and carries no interest."
              : frequency === 1
                ? "The month's bill for each flat. A flat gets one regular bill per month; for a one-off extra charge, use Extra bill."
                : `One bill per flat for ${frequency} months, at ${frequency} times the monthly charges. No month is ever billed twice; for a one-off extra charge, use Extra bill. The frequency is set in Society Settings.`}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Field label={extra || frequency === 1 ? "Billing month" : "Billing period"}>
            <select value={month} onChange={(e) => setMonth(Number(e.target.value))} className={inputCls}>
              {extra || frequency === 1
                ? MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))
                : periodStartMonths(frequency, fyStartMonth).map((m) => (
                    <option key={m} value={m}>
                      {periodLabel(year || current.year, m, frequency)}
                    </option>
                  ))}
            </select>
          </Field>
          <Field label={extra || frequency === 1 ? "Year" : "Year it starts in"}>
            <input
              type="number"
              min={2000}
              max={2100}
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className={inputCls}
            />
          </Field>
          <Field label="Bill date">
            <input
              type="date"
              value={billDate}
              onChange={(e) => {
                const v = e.target.value;
                // Keep the same gap to the due date when the bill date moves.
                if (v && billDate && dueDate) {
                  const gap = Math.round((Date.parse(dueDate) - Date.parse(billDate)) / 86_400_000);
                  setDueDate(addDays(v, Math.max(gap, 0)));
                }
                setBillDate(v);
              }}
              className={inputCls}
            />
          </Field>
          <Field label="Due date">
            <input type="date" value={dueDate} min={billDate} onChange={(e) => setDueDate(e.target.value)} className={inputCls} />
          </Field>
        </div>

        <div className="grid lg:grid-cols-2 gap-5">
          <div>
            <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">
              {extra ? "Charge(s) for the extra bill" : "Charge heads"}
            </div>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
              {activeHeads.map((h) => (
                <label key={h.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs cursor-pointer">
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={headIds.includes(h.id)}
                      onChange={(e) => setHeadIds((ids) => (e.target.checked ? [...ids, h.id] : ids.filter((x) => x !== h.id)))}
                    />
                    {h.name}
                  </span>
                  <span className="font-mono text-zinc-500">
                    {inr(h.defaultRate)}
                    {h.calculationMethod === "per_sqft" ? " / sq ft" : " / flat"}
                    {!extra && frequency > 1 && " / month"}
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1.5">Flats</div>
            <div className="flex gap-4 text-xs mb-2">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="radio" checked={allFlats} onChange={() => setAllFlats(true)} /> All flats ({flats.length})
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input type="radio" checked={!allFlats} onChange={() => setAllFlats(false)} /> Selected flats
                {!allFlats && ` (${flatIds.length})`}
              </label>
            </div>
            {!allFlats && (
              <div className="rounded-lg border border-zinc-200 dark:border-zinc-800">
                <div className="p-2 border-b border-zinc-100 dark:border-zinc-800 flex gap-2">
                  <input value={flatQuery} onChange={(e) => setFlatQuery(e.target.value)} placeholder="Filter flats" className={inputCls} aria-label="Filter flats" />
                  <Button type="button" variant="ghost" onClick={() => setFlatIds([...new Set([...flatIds, ...filteredFlats.map((f) => f.id)])])}>
                    All
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setFlatIds([])}>
                    None
                  </Button>
                </div>
                <div className="max-h-48 overflow-y-auto p-1">
                  {filteredFlats.map((f) => (
                    <label key={f.id} className="flex items-center gap-2 px-2 py-1 text-xs cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900 rounded">
                      <input
                        type="checkbox"
                        checked={flatIds.includes(f.id)}
                        onChange={(e) => setFlatIds((ids) => (e.target.checked ? [...ids, f.id] : ids.filter((x) => x !== f.id)))}
                      />
                      {f.label}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-2">
            {!extra && penaltyOn && (
              <div>
                <label className="flex items-center gap-2 text-xs cursor-pointer">
                  <input type="checkbox" checked={chargePenalty} onChange={(e) => setChargePenalty(e.target.checked)} />
                  Add the late penalty to unpaid bills (
                  {latePenalty.type === "fixed" ? inr(latePenalty.value) : `${Number(latePenalty.value)}%`} for each late month)
                </label>
                <p className="text-[11px] text-zinc-500 mt-1 ml-5">
                  Only bills past their due date, for months from {fmtDate(latePenalty.from!)}. If you leave it out now, these months are not
                  charged later.
                </p>
              </div>
            )}
            {!extra && !penaltyOn && (
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input type="checkbox" checked={chargeInterest} onChange={(e) => setChargeInterest(e.target.checked)} />
                Charge interest on overdue dues
              </label>
            )}
            {!extra && chargeInterest && (
              <Field label="Interest rate (% per year)" hint={
                  frequency === 1
                    ? "Simple interest for one month on unpaid principal of bills already past their due date."
                    : "Simple interest on principal past its due date, for each month it was late since the flat's last bill."
                }>
                <input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" className={`${inputCls} w-32`} />
              </Field>
            )}
            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input type="checkbox" checked={applyAdvances} onChange={(e) => setApplyAdvances(e.target.checked)} />
              Use flats&apos; advance balances against these bills
            </label>
          </div>
          {extra ? (
            <Field label="Reason (printed on the bill)" hint="e.g. Electricity charges for common area, December">
              <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} className={inputCls} />
            </Field>
          ) : (
            <Field label="Note (optional)">
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={1000} className={inputCls} />
            </Field>
          )}
        </div>

        <ErrorBanner message={error} />

        <div className="flex justify-end">
          <Button onClick={runPreview} loading={previewing} variant={plan ? "secondary" : "primary"}>
            <Eye className="w-3.5 h-3.5" /> {plan ? "Refresh preview" : extra ? "Preview extra bills" : "Preview bills"}
          </Button>
        </div>
      </Card>

      {plan && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-2">
                Preview — {plan.periodLabel}
                {plan.billType === "supplementary" && <Badge tone="violet">Extra bill</Badge>}
              </h3>
              {plan.reason && <p className="text-[11px] text-zinc-600 dark:text-zinc-400">Reason: {plan.reason}</p>}
              <p className="text-[11px] text-zinc-500">
                Bill date {fmtDate(plan.billDate)} · due {fmtDate(plan.dueDate)}
                {plan.interestRateAnnual !== "0.00" && ` · interest ${plan.interestRateAnnual}% p.a.`}
              </p>
            </div>
            <div className="text-right">
              <div className="text-lg font-bold font-mono">{inr(plan.totals.total)}</div>
              <div className="text-[11px] text-zinc-500">
                {plan.totals.flats} bills{!plan.penalty && ` · interest ${inr(plan.totals.interest)}`}
              </div>
              {plan.penalty && (
                <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                  + {inr(plan.totals.penalty)} late penalty on earlier bills
                </div>
              )}
              <div>
              </div>
            </div>
          </div>

          {plan.penalty && plan.billDate < plan.penalty.from! && (
            <p className="p-3 rounded-lg text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
              No late penalty on this run: the bill date is before {fmtDate(plan.penalty.from!)}, the day the penalty was turned on.
            </p>
          )}
          {plan.bills.some((b) => b.paymentPending && b.penalties.length > 0) && (
            <p role="alert" className="p-3 rounded-lg text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
              <strong>Payments waiting for approval:</strong>{" "}
              {plan.bills.filter((b) => b.paymentPending && b.penalties.length > 0).map((b) => b.flatLabel).join(", ")}. Approve or reject them in
              Payments &amp; Receipts first, or these flats get a penalty although they may have paid.
            </p>
          )}

          {plan.skipped.length > 0 && (
            <div className="p-3 rounded-lg text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
              <div className="font-semibold mb-1">{plan.skipped.length} flat(s) will be skipped:</div>
              <ul className="list-disc pl-5 space-y-0.5 max-h-32 overflow-y-auto">
                {plan.skipped.map((s) => (
                  <li key={s.flatId}>
                    {s.flatLabel} — {s.reason}
                  </li>
                ))}
              </ul>
              {!extra && plan.skipped.some((x) => x.reason.startsWith("Already billed")) && (
                <div className="mt-2">
                  To charge something more for {plan.periodLabel} (e.g. electricity), switch to{" "}
                  <button type="button" onClick={() => switchType("supplementary")} className="font-semibold underline cursor-pointer">
                    Extra bill
                  </button>
                  .
                </div>
              )}
            </div>
          )}

          {plan.bills.length > 0 && (
            <div className="max-h-[420px] overflow-y-auto">
              <TableWrap>
                <thead>
                  <tr>
                    <th className={thCls}>Flat</th>
                    <th className={thCls}>Charges</th>
                    {plan.billType === "supplementary" && <th className={thCls}>Already billed this month</th>}
                    <th className={`${thCls} text-right`}>Overdue</th>
                    <th className={`${thCls} text-right`}>{plan.penalty ? "Late penalty on earlier bills" : "Interest"}</th>
                    <th className={`${thCls} text-right`}>Bill total</th>
                  </tr>
                </thead>
                <tbody>
                  {plan.bills.map((b) => (
                    <tr key={b.flatId}>
                      <td className={`${tdCls} font-semibold whitespace-nowrap`}>
                        {b.flatLabel}
                        {b.unitTypeName && <span className="block text-[10px] font-normal text-zinc-500">{b.unitTypeName}</span>}
                      </td>
                      <td className={`${tdCls} text-zinc-500`}>{b.items.map((i) => `${i.name} ${inr(i.amount)}${i.method === "unit_override" ? " (special)" : ""}`).join(" · ")}</td>
                      {plan.billType === "supplementary" && (
                        <td className={`${tdCls} text-zinc-500 whitespace-nowrap font-mono text-[11px]`}>
                          {b.existingBills.length ? b.existingBills.join(", ") : "—"}
                        </td>
                      )}
                      <td className={`${tdCls} ${numCls}`}>{b.overduePrincipal === "0.00" ? "—" : inr(b.overduePrincipal)}</td>
                      {plan.penalty ? (
                        <td className={`${tdCls} ${numCls}`}>
                          {b.penalties.length === 0
                            ? "—"
                            : b.penalties.map((p) => (
                                <span key={p.demandId} className="block whitespace-nowrap" title={`${p.demandNumber}: ${p.months.map((m) => m.label).join(", ")}`}>
                                  <span className="text-[10px] text-zinc-500">
                                    {p.periodLabel}
                                    {p.months.length > 1 && ` (${p.months.length} months)`}
                                  </span>{" "}
                                  +{inr(p.amount)}
                                </span>
                              ))}
                        </td>
                      ) : (
                        <td className={`${tdCls} ${numCls}`}>
                          {b.interest === "0.00" ? "—" : inr(b.interest)}
                          {b.interestMonths > 1 && <span className="block text-[10px] text-zinc-400">{b.interestMonths} months</span>}
                        </td>
                      )}
                      <td className={`${tdCls} ${numCls} font-semibold`}>{inr(b.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            </div>
          )}

          <div className="flex justify-end">
            <Button onClick={generate} loading={generating} disabled={!plan.bills.length}>
              <Sparkles className="w-3.5 h-3.5" /> {`Generate ${plan.totals.flats} ${plan.billType === "supplementary" ? "extra " : ""}bill${plan.totals.flats === 1 ? "" : "s"}`}
            </Button>
          </div>
        </Card>
      )}

      {runs.length > 0 && (
        <Card className="p-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <History className="w-4 h-4" /> Recent billing runs
          </h3>
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Period</th>
                <th className={thCls}>Bill date</th>
                <th className={thCls}>Due date</th>
                <th className={`${thCls} text-right`}>Bills</th>
                <th className={`${thCls} text-right`}>Total</th>
                <th className={thCls}></th>
              </tr>
            </thead>
            <tbody>
              {runs.slice(0, 12).map((r) => (
                <tr key={r.id}>
                  <td className={tdCls}>
                    <div className="flex items-center gap-1.5">
                      {periodLabel(r.billingYear, r.billingMonth, r.periodMonths)}
                      {r.runType === "supplementary" && <Badge tone="violet">Extra</Badge>}
                    </div>
                    {r.runType === "supplementary" && r.notes && <div className="text-[10px] text-zinc-500 max-w-xs truncate">{r.notes}</div>}
                  </td>
                  <td className={tdCls}>{fmtDate(r.billDate)}</td>
                  <td className={tdCls}>{fmtDate(r.dueDate)}</td>
                  <td className={`${tdCls} ${numCls}`}>{r.demandCount}</td>
                  <td className={`${tdCls} ${numCls}`}>
                    {inr(r.totalAmount)}
                    {r.latePenaltyAmount !== "0.00" && <span className="block text-[10px] text-zinc-500">+ {inr(r.latePenaltyAmount)} late penalty</span>}
                  </td>
                  <td className={`${tdCls} text-right`}>
                    <button className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer" onClick={() => goTo("bills", { runId: r.id })}>
                      Bills →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
      )}
    </div>
  );
}
