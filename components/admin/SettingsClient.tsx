"use client";

import { useState } from "react";
import {
  Settings,
  Building2,
  Calendar,
  Percent,
  Receipt,
  FileText,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Save,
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
  };
}

export function SettingsClient({ initialData }: { initialData: SocietySettingsData }) {
  const { society, settings } = initialData;

  const [receiptPrefix, setReceiptPrefix] = useState(settings.receiptPrefix);
  const [voucherPrefix, setVoucherPrefix] = useState(settings.voucherPrefix);
  const [interestRate, setInterestRate] = useState(settings.overdueInterestRateAnnual);
  const [complaintsVisible, setComplaintsVisible] = useState(settings.residentComplaintsVisible);
  const [startMonth, setStartMonth] = useState(String(settings.financialYearStartMonth));
  const [startDay, setStartDay] = useState(String(settings.financialYearStartDay));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccess(null);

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
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save settings");

      setSuccess("Society settings updated successfully.");
      setTimeout(() => setSuccess(null), 3000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Error saving settings");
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

      {error && (
        <div className="p-3.5 rounded-xl text-xs bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400 border border-red-200 dark:border-red-900 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {success && (
        <div className="p-3.5 rounded-xl text-xs bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-900 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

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
              <span className="text-[10px] text-zinc-400 mt-1 block">Maharashtra model bye-laws default: 18-21%</span>
            </div>
          </div>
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
