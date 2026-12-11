"use client";

import { useCallback, useEffect, useState } from "react";
import { Banknote, FileText, LayoutGrid, PiggyBank, Store } from "lucide-react";
import { OverviewPanel } from "./OverviewPanel";
import { BillsPanel } from "./BillsPanel";
import { PaymentsPanel } from "./PaymentsPanel";
import { VendorsPanel } from "./VendorsPanel";
import { FundsPanel } from "./FundsPanel";
import type { AccountOpt, ExpPerms, FundOpt } from "./types";

export interface ExpensesContext {
  today: string;
  fyStart: string | null;
  expenseAccounts: AccountOpt[];
  paidFromAccounts: AccountOpt[];
  counterAccounts: AccountOpt[];
  fundControlAccounts: AccountOpt[];
  funds: FundOpt[];
  perms: ExpPerms;
  goTo: (tab: ExpTab, filter?: BillsFilter) => void;
}

/** Pre-set filters when another tab sends the user to the bills list. */
export interface BillsFilter {
  status?: string;
  vendorId?: string;
}

const TABS = [
  { id: "overview", label: "Overview", icon: LayoutGrid, needs: "expenses" },
  { id: "bills", label: "Bills & expenses", icon: FileText, needs: "expenses" },
  { id: "payments", label: "Vendor payments", icon: Banknote, needs: "expenses" },
  { id: "vendors", label: "Vendors", icon: Store, needs: "expenses" },
  { id: "funds", label: "Funds", icon: PiggyBank, needs: "funds" },
] as const;
export type ExpTab = (typeof TABS)[number]["id"];
const isTab = (v: string): v is ExpTab => TABS.some((t) => t.id === v);

export function ExpensesClient(
  props: Omit<ExpensesContext, "goTo"> & { accountingReady: boolean }
) {
  const { perms, accountingReady } = props;
  const [tab, setTab] = useState<ExpTab>(perms.canView ? "overview" : "funds");
  const [billsFilter, setBillsFilter] = useState<BillsFilter>({});

  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  const goTo = useCallback((t: ExpTab, filter?: BillsFilter) => {
    if (t === "bills") setBillsFilter(filter ?? {});
    setTab(t);
    history.replaceState(null, "", `#${t}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const visible = TABS.filter((t) => (t.needs === "funds" ? perms.canViewFunds : perms.canView));
  const active: ExpTab = visible.some((t) => t.id === tab) ? tab : visible[0].id;
  const ctx: ExpensesContext = { ...props, goTo };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">Expenses &amp; Funds</h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Vendor bills, approvals, payments to vendors and the society&apos;s sinking / repairs / reserve funds. Every
          approved amount is posted to the ledger automatically.
        </p>
      </div>

      {!accountingReady ? (
        <div className="p-5 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-800 dark:text-amber-300">
          Accounting is not set up yet. Open <strong>Accounting &amp; Ledgers</strong> and set up the chart of accounts and
          financial year first — bills and fund movements are posted to the ledger, so they need it.
        </div>
      ) : (
        <>
          <nav
            aria-label="Expenses sections"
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

          {active === "overview" && <OverviewPanel {...ctx} />}
          {active === "bills" && <BillsPanel key={JSON.stringify(billsFilter)} {...ctx} initialFilter={billsFilter} />}
          {active === "payments" && <PaymentsPanel {...ctx} />}
          {active === "vendors" && <VendorsPanel {...ctx} />}
          {active === "funds" && <FundsPanel {...ctx} />}
        </>
      )}
    </div>
  );
}
