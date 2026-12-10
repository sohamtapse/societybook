"use client";

import { useCallback, useEffect, useState } from "react";
import { Clock, HandCoins, ListChecks, ReceiptText, Settings2 } from "lucide-react";
import { PendingPanel } from "./PendingPanel";
import { PaymentsListPanel } from "./PaymentsListPanel";
import { RecordPanel } from "./RecordPanel";
import { ReceiptsPanel } from "./ReceiptsPanel";
import { SettingsPanel } from "./SettingsPanel";

export interface FlatOpt {
  id: string;
  label: string;
}
export interface DepositAccountOpt {
  id: string;
  code: string;
  name: string;
}
export interface PaymentPerms {
  canCollect: boolean;
  canReverse: boolean;
  canConfigure: boolean;
}
export interface PayPanelProps {
  flats: FlatOpt[];
  depositAccounts: DepositAccountOpt[];
  perms: PaymentPerms;
  goTo: (tab: PayTab) => void;
}

const TABS = [
  { id: "pending", label: "To verify", icon: Clock },
  { id: "all", label: "All payments", icon: ListChecks },
  { id: "record", label: "Record payment", icon: HandCoins },
  { id: "receipts", label: "Receipts", icon: ReceiptText },
  { id: "settings", label: "Payment options", icon: Settings2 },
] as const;
export type PayTab = (typeof TABS)[number]["id"];
const isTab = (v: string): v is PayTab => TABS.some((t) => t.id === v);

export function PaymentsClient({
  flats,
  depositAccounts,
  accountingReady,
  perms,
}: {
  flats: FlatOpt[];
  depositAccounts: DepositAccountOpt[];
  accountingReady: boolean;
  perms: PaymentPerms;
}) {
  const [tab, setTab] = useState<PayTab>("pending");

  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  const goTo = useCallback((t: PayTab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const visible = TABS.filter((t) => t.id !== "record" || perms.canCollect);
  const active: PayTab = visible.some((t) => t.id === tab) ? tab : "pending";
  const props: PayPanelProps = { flats, depositAccounts, perms, goTo };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Payments &amp; Receipts</h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Verify UPI / bank transfer references from residents, record cash and cheques, and issue receipts.
        </p>
      </div>

      {!accountingReady && (
        <div className="p-4 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
          Accounting is not set up yet, so payments cannot be approved. Set up the chart of accounts and financial year under
          Accounting &amp; Ledgers first. You can still configure payment options.
        </div>
      )}

      <nav aria-label="Payment sections" className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1 border-b border-zinc-200 dark:border-zinc-800">
        {visible.map((t) => {
          const Icon = t.icon;
          const on = t.id === active;
          return (
            <button
              key={t.id}
              onClick={() => goTo(t.id)}
              aria-current={on ? "page" : undefined}
              className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 -mb-px transition-colors cursor-pointer ${
                on ? "border-emerald-600 text-zinc-950 dark:text-white" : "border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </nav>

      {active === "pending" && <PendingPanel {...props} />}
      {active === "all" && <PaymentsListPanel {...props} />}
      {active === "record" && <RecordPanel {...props} />}
      {active === "receipts" && <ReceiptsPanel {...props} />}
      {active === "settings" && <SettingsPanel {...props} />}
    </div>
  );
}
