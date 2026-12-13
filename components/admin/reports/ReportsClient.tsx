"use client";

import { useCallback, useEffect, useState } from "react";
import { FileBarChart, Landmark } from "lucide-react";
import { ReportsPanel } from "./ReportsPanel";
import { BankPanel } from "./BankPanel";
import type { ReportsContext } from "./shared";

const TABS = [
  { id: "reports", label: "Financial reports", icon: FileBarChart },
  { id: "bank", label: "Bank reconciliation", icon: Landmark },
] as const;
type Tab = (typeof TABS)[number]["id"];
const isTab = (v: string): v is Tab => TABS.some((t) => t.id === v);

export function ReportsClient(props: ReportsContext & { accountingReady: boolean }) {
  const { perms, accountingReady } = props;
  const canReports = perms.canView || perms.canViewBS;
  const canBank = perms.canReconcile || perms.canApprove;
  const visible = TABS.filter((t) => (t.id === "reports" ? canReports : canBank));
  const [tab, setTab] = useState<Tab>(visible[0]?.id ?? "reports");

  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  const goTo = useCallback((t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
  }, []);

  const active: Tab = visible.some((t) => t.id === tab) ? tab : visible[0]?.id ?? "reports";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Reports &amp; Reconciliation</h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Books of account and financial statements straight from the ledger, and matching of bank statements with the
          books. Exports carry the society&apos;s name, the period and when they were generated.
        </p>
      </div>

      {!accountingReady ? (
        <div className="p-5 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-800 dark:text-amber-300">
          Accounting is not set up yet. Open <strong>Accounting &amp; Ledgers</strong> and set up the chart of accounts and
          financial year first — every report is drawn from the ledger.
        </div>
      ) : (
        <>
          {visible.length > 1 && (
            <nav
              aria-label="Reports sections"
              className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1 border-b border-zinc-200 dark:border-zinc-800"
            >
              {visible.map((t) => {
                const Icon = t.icon;
                const on = t.id === active;
                return (
                  <button
                    key={t.id}
                    onClick={() => goTo(t.id)}
                    aria-current={on ? "page" : undefined}
                    className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 -mb-px transition-colors cursor-pointer ${
                      on
                        ? "border-emerald-600 text-zinc-950 dark:text-white"
                        : "border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {t.label}
                  </button>
                );
              })}
            </nav>
          )}

          {active === "reports" && <ReportsPanel {...props} />}
          {active === "bank" && <BankPanel {...props} />}
        </>
      )}
    </div>
  );
}
