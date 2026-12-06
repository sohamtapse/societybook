"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  CalendarRange,
  FileText,
  ListTree,
  Scale,
  ScrollText,
  Users2,
  Wallet,
  Landmark,
} from "lucide-react";
import {
  api,
  type Account,
  type FinancialYear,
  type FlatOption,
  type Fund,
  type Perms,
  type Vendor,
} from "./ui";
import { OverviewPanel } from "./OverviewPanel";
import { AccountsPanel } from "./AccountsPanel";
import { JournalsPanel } from "./JournalsPanel";
import { TrialBalancePanel } from "./TrialBalancePanel";
import { LedgerPanel } from "./LedgerPanel";
import { BalancesPanel } from "./BalancesPanel";
import { OpeningBalancesPanel } from "./OpeningBalancesPanel";
import { MastersPanel } from "./MastersPanel";

export interface AccountingData {
  accounts: Account[];
  financialYears: FinancialYear[];
  vendors: Vendor[];
  funds: Fund[];
}

export interface PanelProps {
  data: AccountingData;
  flats: FlatOption[];
  perms: Perms;
  refresh: (what?: Array<keyof AccountingData>) => Promise<void>;
  goTo: (tab: TabId, opts?: LedgerJump) => void;
}

/** Lets one tab open the ledger pre-filtered (e.g. clicking a flat's outstanding). */
export interface LedgerJump {
  kind: "account" | "flat" | "vendor" | "fund";
  id: string;
  accountId?: string;
}

const TABS = [
  { id: "overview", label: "Overview", icon: CalendarRange },
  { id: "journals", label: "Journals", icon: ScrollText },
  { id: "trial-balance", label: "Trial Balance", icon: Scale },
  { id: "ledger", label: "Ledgers", icon: BookOpen },
  { id: "balances", label: "Outstanding", icon: Wallet },
  { id: "accounts", label: "Chart of Accounts", icon: ListTree },
  { id: "masters", label: "Vendors & Funds", icon: Users2 },
  { id: "opening", label: "Opening Balances", icon: Landmark },
] as const;
export type TabId = (typeof TABS)[number]["id"];

const isTab = (v: string): v is TabId => TABS.some((t) => t.id === v);

export function AccountingClient({
  initial,
  flats,
  perms,
}: {
  initial: AccountingData;
  flats: FlatOption[];
  perms: Perms;
}) {
  const [data, setData] = useState<AccountingData>(initial);
  const [tab, setTab] = useState<TabId>("overview");
  const [ledgerJump, setLedgerJump] = useState<LedgerJump | null>(null);

  const isSetUp = data.accounts.length > 0 && data.financialYears.length > 0;

  // Remember the open tab in the URL hash so a refresh lands on the same tab.
  useEffect(() => {
    const fromHash = () => {
      const h = window.location.hash.slice(1);
      if (isTab(h)) setTab(h);
    };
    fromHash();
    window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);

  const goTo = useCallback((t: TabId, jump?: LedgerJump) => {
    setLedgerJump(jump ?? null);
    setTab(t);
    history.replaceState(null, "", `#${t}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const refresh = useCallback(async (what?: Array<keyof AccountingData>) => {
    const want = new Set(what ?? ["accounts", "financialYears", "vendors", "funds"]);
    const [a, f, v, fu] = await Promise.all([
      want.has("accounts") ? api<{ accounts: Account[] }>("/api/admin/accounting/accounts?includeInactive=true") : null,
      want.has("financialYears") ? api<{ financialYears: FinancialYear[] }>("/api/admin/accounting/financial-years") : null,
      want.has("vendors") ? api<{ vendors: Vendor[] }>("/api/admin/accounting/vendors") : null,
      want.has("funds") ? api<{ funds: Fund[] }>("/api/admin/accounting/funds") : null,
    ]);
    setData((d) => ({
      accounts: a?.accounts ?? d.accounts,
      financialYears: f?.financialYears ?? d.financialYears,
      vendors: v?.vendors ?? d.vendors,
      funds: fu?.funds ?? d.funds,
    }));
  }, []);

  const props: PanelProps = { data, flats, perms, refresh, goTo };
  const activeTab: TabId = isSetUp ? tab : "overview";

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
            Accounting &amp; Ledgers
          </h1>
          <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
            Double-entry books for your society. Every figure here is calculated from posted journal entries.
          </p>
        </div>
        {isSetUp && (
          <div className="text-[11px] font-mono text-zinc-500">
            FY{" "}
            <span className="text-zinc-900 dark:text-zinc-100 font-semibold">
              {data.financialYears.find((f) => f.isCurrent)?.label ?? "—"}
            </span>
          </div>
        )}
      </div>

      {isSetUp && (
        <nav
          aria-label="Accounting sections"
          className="flex gap-1 overflow-x-auto -mx-1 px-1 pb-1 border-b border-zinc-200 dark:border-zinc-800"
        >
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = t.id === activeTab;
            return (
              <button
                key={t.id}
                onClick={() => goTo(t.id)}
                aria-current={active ? "page" : undefined}
                className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 -mb-px transition-colors cursor-pointer ${
                  active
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

      {activeTab === "overview" && <OverviewPanel {...props} />}
      {activeTab === "journals" && <JournalsPanel {...props} />}
      {activeTab === "trial-balance" && <TrialBalancePanel {...props} />}
      {activeTab === "ledger" && <LedgerPanel {...props} jump={ledgerJump} />}
      {activeTab === "balances" && <BalancesPanel {...props} />}
      {activeTab === "accounts" && <AccountsPanel {...props} />}
      {activeTab === "masters" && <MastersPanel {...props} />}
      {activeTab === "opening" && <OpeningBalancesPanel {...props} />}

      <p className="text-[11px] text-zinc-400 flex items-center gap-1.5">
        <FileText className="w-3 h-3" />
        The default chart of accounts and fund classification are a starting template — have them reviewed by your
        society&apos;s accountant or auditor.
      </p>
    </div>
  );
}
