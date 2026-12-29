"use client";

import { useCallback, useEffect, useState } from "react";
import { BadgePercent, CalendarHeart, FileStack, Home, Layers, LayoutGrid, Sparkles } from "lucide-react";
import { OverviewPanel } from "./OverviewPanel";
import { BillsPanel } from "./BillsPanel";
import type { PenaltyTerms } from "@/lib/services/collections/penalty-terms";
import { GeneratePanel } from "./GeneratePanel";
import { HeadsPanel } from "./HeadsPanel";
import { UnitTypesPanel } from "./UnitTypesPanel";
import { SpecialAmountsPanel } from "./SpecialAmountsPanel";
import { YearDiscountPanel } from "./YearDiscountPanel";

export interface FlatOpt {
  id: string;
  label: string;
  areaSqFt: string | null;
}
export interface HeadAccountOpt {
  id: string;
  code: string;
  name: string;
  requiresFund: boolean;
  systemKey: string | null;
}
export interface FundOpt {
  id: string;
  name: string;
  controlAccountId: string | null;
}
export interface MaintPerms {
  canGenerate: boolean;
  canConfigure: boolean;
  canCollect: boolean;
}

/** Pre-set filters when one tab sends the user to the bills list. */
export interface BillsFilter {
  flatId?: string;
  runId?: string;
  billingYear?: number;
  billingMonth?: number;
  payState?: string;
}

export interface MaintPanelProps {
  flats: FlatOpt[];
  perms: MaintPerms;
  goTo: (tab: MaintTab, filter?: BillsFilter) => void;
}

const TABS = [
  { id: "overview", label: "Dues overview", icon: LayoutGrid },
  { id: "bills", label: "Bills", icon: FileStack },
  { id: "generate", label: "Generate bills", icon: Sparkles },
  { id: "heads", label: "Charge heads", icon: Layers },
  { id: "unit-types", label: "Unit types", icon: Home },
  { id: "special-amounts", label: "Special amounts", icon: BadgePercent },
  { id: "year-discount", label: "Full-year discount", icon: CalendarHeart },
] as const;
export type MaintTab = (typeof TABS)[number]["id"];
const isTab = (v: string): v is MaintTab => TABS.some((t) => t.id === v);

export function MaintenanceClient({
  flats,
  headAccounts,
  funds,
  defaultInterestRate,
  latePenalty,
  billingFrequency,
  fyStartMonth,
  accountingReady,
  perms,
}: {
  flats: FlatOpt[];
  headAccounts: HeadAccountOpt[];
  funds: FundOpt[];
  defaultInterestRate: string;
  latePenalty: PenaltyTerms;
  /** Months each regular bill covers. */
  billingFrequency: number;
  fyStartMonth: number;
  accountingReady: boolean;
  perms: MaintPerms;
}) {
  const [tab, setTab] = useState<MaintTab>("overview");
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

  const goTo = useCallback((t: MaintTab, filter?: BillsFilter) => {
    if (t === "bills") setBillsFilter(filter ?? {});
    setTab(t);
    history.replaceState(null, "", `#${t}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const visible = TABS.filter((t) => t.id !== "generate" || perms.canGenerate);
  const active: MaintTab = visible.some((t) => t.id === tab) ? tab : "overview";
  const props: MaintPanelProps = { flats, perms, goTo };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Maintenance &amp; Bills
        </h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Maintenance bills, flat-wise dues and advances. Every amount is read from the society&apos;s ledger.
        </p>
      </div>

      {!accountingReady ? (
        <div className="p-5 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-800 dark:text-amber-300">
          Accounting is not set up yet. Open <strong>Accounting &amp; Ledgers</strong> and set up the chart of accounts and
          financial year first — bills are posted to the ledger, so they need it.
        </div>
      ) : (
        <>
          <nav
            aria-label="Maintenance sections"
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

          {active === "overview" && <OverviewPanel {...props} />}
          {active === "bills" && <BillsPanel key={JSON.stringify(billsFilter)} {...props} initialFilter={billsFilter} />}
          {active === "generate" && <GeneratePanel {...props} defaultInterestRate={defaultInterestRate} latePenalty={latePenalty} billingFrequency={billingFrequency} fyStartMonth={fyStartMonth} />}
          {active === "heads" && <HeadsPanel {...props} headAccounts={headAccounts} funds={funds} />}
          {active === "unit-types" && <UnitTypesPanel {...props} />}
          {active === "special-amounts" && <SpecialAmountsPanel {...props} />}
          {active === "year-discount" && <YearDiscountPanel {...props} fyStartMonth={fyStartMonth} />}
        </>
      )}
    </div>
  );
}
