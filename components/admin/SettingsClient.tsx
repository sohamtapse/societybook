"use client";

import { useState } from "react";
import { toastError, useToast } from "@/components/ui/toast";
import { USUAL_YEARLY_LIMIT, yearlyPercent, type PenaltyType } from "@/lib/services/collections/penalty-terms";
import { BILLING_FREQUENCIES, FREQUENCY_LABEL, periodLabel, periodStartMonths, toFrequency } from "@/lib/services/collections/period";
import {
  Settings,
  Building2,
  Calendar,
  CalendarRange,
  Percent,
  Receipt,
  FileText,
  AlarmClock,
  Loader2,
  MessageSquareWarning,
  Save,
  ShieldCheck,
} from "lucide-react";

export interface SocietySettingsData {
  society: {
    id: string;
    code: string;
    name: string;
    registrationNumber: string | null;
    city: string | null;
    state: string | null;
    status: string;
  };
  settings: {
    financialYearStartMonth: number;
    financialYearStartDay: number;
    receiptPrefix: string;
    voucherPrefix: string;
    overdueInterestRateAnnual: string;
    residentComplaintsVisible: boolean;
    expenseMakerChecker: boolean;
    billingFrequencyMonths: number;
    latePenaltyType: PenaltyType;
    latePenaltyValue: string;
    latePenaltyMax: string | null;
    latePenaltyFrom: string | null;
  };
}

export function SettingsClient({ initialData }: { initialData: SocietySettingsData }) {
  const toast = useToast();
  const { society, settings } = initialData;

  const [receiptPrefix, setReceiptPrefix] = useState(settings.receiptPrefix);
  const [voucherPrefix, setVoucherPrefix] = useState(settings.voucherPrefix);
  const [interestRate, setInterestRate] = useState(settings.overdueInterestRateAnnual);
  const [complaintsVisible, setComplaintsVisible] = useState(settings.residentComplaintsVisible);
  const [makerChecker, setMakerChecker] = useState(settings.expenseMakerChecker);
  const [startMonth, setStartMonth] = useState(String(settings.financialYearStartMonth));
  const [frequency, setFrequency] = useState(toFrequency(settings.billingFrequencyMonths));
  const [startDay, setStartDay] = useState(String(settings.financialYearStartDay));

  const [penaltyType, setPenaltyType] = useState<PenaltyType>(settings.latePenaltyType);
  const [penaltyValue, setPenaltyValue] = useState(settings.latePenaltyType === "none" ? "" : settings.latePenaltyValue);
  const [penaltyMax, setPenaltyMax] = useState(settings.latePenaltyMax ?? "");
  const [penaltyFrom, setPenaltyFrom] = useState(settings.latePenaltyFrom);
  const penaltyOn = penaltyType !== "none";
  // For the example and the warning: what it comes to on ₹1,000 of monthly maintenance.
  const penaltyYearly = yearlyPercent(penaltyType, Number(penaltyValue), 1000);

  const [loading, setLoading] = useState(false);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);

    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          financialYearStartMonth: parseInt(startMonth, 10),
          financialYearStartDay: parseInt(startDay, 10),
          receiptPrefix: receiptPrefix.trim().toUpperCase(),
          voucherPrefix: voucherPrefix.trim().toUpperCase(),
          overdueInterestRateAnnual: interestRate.trim(),
          residentComplaintsVisible: complaintsVisible,
          expenseMakerChecker: makerChecker,
          billingFrequencyMonths: frequency,
          latePenalty: penaltyOn
            ? { type: penaltyType, value: penaltyValue.trim(), max: penaltyMax.trim() || null }
            : { type: "none" },
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save settings");
      setPenaltyFrom(data.settings?.latePenaltyFrom ?? null);

      toast.success("Society settings updated successfully.");
    } catch (err: unknown) {
      toastError(toast, err, "Error saving settings");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 max-w-4xl">
      {/* Header */}
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Society Settings
        </h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Configure financial year boundaries, billing voucher prefixes, and operational rules.
        </p>
      </div>



      {/* Society Metadata Card */}
      <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-zinc-100 dark:bg-zinc-800 flex items-center justify-center text-zinc-700 dark:text-zinc-300">
            <Building2 className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-zinc-950 dark:text-white">
              {society.name}
            </h2>
            <div className="flex items-center gap-2 text-xs text-zinc-500 font-mono mt-0.5">
              <span>Code: {society.code}</span>
              <span>&bull;</span>
              <span>{society.city || "Mumbai"}, {society.state || "Maharashtra"}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Configuration Form */}
      <form onSubmit={handleSaveSettings} className="space-y-6">
        {/* Financial Year Section */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <Calendar className="w-4 h-4 text-emerald-600" />
            <span>Financial Year &amp; Statutory Books</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                Start Month
              </label>
              <select
                value={startMonth}
                onChange={(e) => setStartMonth(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
              >
                <option value="4">April (Standard Indian Financial Year: Apr 1 - Mar 31)</option>
                <option value="1">January (Calendar Year: Jan 1 - Dec 31)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                Start Day
              </label>
              <input
                type="number"
                min={1}
                max={31}
                value={startDay}
                onChange={(e) => setStartDay(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
              />
            </div>
          </div>
        </div>

        {/* Maintenance billing frequency */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <CalendarRange className="w-4 h-4 text-emerald-600" />
            <span>Maintenance Billing</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="billing-frequency" className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                How often bills are made
              </label>
              <select
                id="billing-frequency"
                value={frequency}
                onChange={(e) => setFrequency(toFrequency(Number(e.target.value)))}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
              >
                {BILLING_FREQUENCIES.map((f) => (
                  <option key={f} value={f}>
                    {FREQUENCY_LABEL[f]}
                  </option>
                ))}
              </select>
              <span className="text-[10px] text-zinc-400 mt-1 block">Same for every flat. Members can still pay ahead.</span>
            </div>
            <p className="text-[11px] text-zinc-500 self-center">
              {frequency === 1
                ? "One bill per flat every month."
                : `One bill per flat for ${frequency} months together: ${periodStartMonths(frequency, parseInt(startMonth, 10))
                    .map((m) => periodLabel(2000, m, frequency).replace(/ \d{4}/g, ""))
                    .join(", ")}. Charge heads stay per month; the bill is ${frequency} times the monthly amount.`}{" "}
              Bills already made are never changed.
            </p>
          </div>
        </div>

        {/* Late penalty */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <AlarmClock className="w-4 h-4 text-emerald-600" />
            <span>Late Penalty</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label htmlFor="penalty-type" className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                For each month a bill stays unpaid
              </label>
              <select
                id="penalty-type"
                value={penaltyType}
                onChange={(e) => setPenaltyType(e.target.value as PenaltyType)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
              >
                <option value="none">No late penalty</option>
                <option value="fixed">Fixed amount (₹)</option>
                <option value="percent">Percentage (%)</option>
              </select>
            </div>
            {penaltyOn && (
              <>
                <div>
                  <label htmlFor="penalty-value" className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    {penaltyType === "fixed" ? "Penalty per month (₹)" : "Penalty per month (%)"}
                  </label>
                  <input
                    id="penalty-value"
                    type="text"
                    inputMode="decimal"
                    required
                    pattern="\d{1,8}(\.\d{1,2})?"
                    title="A number like 50 or 1.75"
                    placeholder={penaltyType === "fixed" ? "e.g. 50" : "e.g. 1.75"}
                    value={penaltyValue}
                    onChange={(e) => setPenaltyValue(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
                  />
                  <span className="text-[10px] text-zinc-400 mt-1 block">
                    {penaltyType === "fixed" ? "The full amount, even when part of the bill is paid." : "Of the maintenance still unpaid on the bill."}
                  </span>
                </div>
                <div>
                  <label htmlFor="penalty-max" className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Most per bill (₹, optional)
                  </label>
                  <input
                    id="penalty-max"
                    type="text"
                    inputMode="decimal"
                    pattern="\d{1,8}(\.\d{1,2})?"
                    title="A number like 600, or empty"
                    placeholder="No limit"
                    value={penaltyMax}
                    onChange={(e) => setPenaltyMax(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
                  />
                  <span className="text-[10px] text-zinc-400 mt-1 block">Penalties on one bill stop at this amount.</span>
                </div>
              </>
            )}
          </div>
          {penaltyOn ? (
            <>
              <p className="text-[11px] text-zinc-500">
                Added to each unpaid bill when the flat&apos;s next regular bill is generated, if the due date has passed. It is worked out on
                maintenance only, never on an earlier penalty, and it replaces the overdue interest below.{" "}
                {penaltyFrom ? `Counted from ${penaltyFrom.split("-").reverse().join("/")}, the day it was turned on.` : "Counted from the day you save it; earlier months are not charged."}
              </p>
              {penaltyYearly !== null && penaltyYearly > USUAL_YEARLY_LIMIT && (
                <p role="alert" className="p-3 rounded-lg text-xs bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-900/60">
                  {penaltyType === "fixed" ? `On ₹1,000 a month this is ${penaltyYearly}% a year.` : `This is ${penaltyYearly}% a year.`} Maharashtra&apos;s
                  model bye-laws allow at most {USUAL_YEARLY_LIMIT}% a year on late dues. Check your bye-laws or ask your auditor before using it.
                </p>
              )}
            </>
          ) : (
            <p className="text-[11px] text-zinc-500">Unpaid bills get no penalty. Overdue interest (below) can still be charged.</p>
          )}
        </div>

        {/* Voucher Prefixes & Overdue Interest */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-4">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <Receipt className="w-4 h-4 text-emerald-600" />
            <span>Voucher Sequences &amp; Interest Policy</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                Receipt Prefix
              </label>
              <input
                type="text"
                required
                maxLength={16}
                value={receiptPrefix}
                onChange={(e) => setReceiptPrefix(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
              />
              <span className="text-[10px] text-zinc-400 mt-1 block">e.g. REC/2026/001</span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                Journal Voucher Prefix
              </label>
              <input
                type="text"
                required
                maxLength={16}
                value={voucherPrefix}
                onChange={(e) => setVoucherPrefix(e.target.value.toUpperCase())}
                className="w-full px-3 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
              />
              <span className="text-[10px] text-zinc-400 mt-1 block">e.g. JV/2026/001</span>
            </div>

            <div>
              <label className="block text-xs font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                Overdue Interest Rate (% Annual)
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={interestRate}
                  onChange={(e) => setInterestRate(e.target.value)}
                  className="w-full pl-3 pr-8 py-2 text-xs rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 font-mono"
                />
                <Percent className="w-3.5 h-3.5 text-zinc-400 absolute right-3 top-1/2 -translate-y-1/2" />
              </div>
              <span className="text-[10px] text-zinc-400 mt-1 block">{penaltyOn ? "Not used while the late penalty is on" : "Maharashtra model bye-laws default: 18-21%"}</span>
            </div>
          </div>
        </div>

        {/* Expense approval policy */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Expense Approval Policy</span>
          </div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={makerChecker}
              onChange={(e) => setMakerChecker(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-emerald-600"
            />
            <span>
              <span className="block text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Maker-checker for bills and expenses
              </span>
              <span className="block text-[11px] text-zinc-500 mt-0.5">
                When on, the person who enters a bill cannot approve it. A second authorised person must approve it before it is posted to the books.
              </span>
            </span>
          </label>
        </div>

        {/* Resident portal */}
        <div className="p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 shadow-xs space-y-3">
          <div className="flex items-center gap-2 text-sm font-bold text-zinc-950 dark:text-white border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <MessageSquareWarning className="w-4 h-4 text-emerald-600" />
            <span>Resident Complaints</span>
          </div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={complaintsVisible}
              onChange={(e) => setComplaintsVisible(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-emerald-600"
            />
            <span>
              <span className="block text-xs font-semibold text-zinc-800 dark:text-zinc-200">
                Residents can see and send complaints in their portal
              </span>
              <span className="block text-[11px] text-zinc-500 mt-0.5">
                When off, the Complaints tab is hidden from residents and they cannot send new ones. Complaints already sent stay with the staff.
              </span>
            </span>
          </label>
        </div>

        {/* Action Button */}
        <div className="flex items-center justify-end">
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 dark:bg-white dark:hover:bg-zinc-200 text-white dark:text-zinc-950 text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save Society Settings</span>
          </button>
        </div>
      </form>
    </div>
  );
}
