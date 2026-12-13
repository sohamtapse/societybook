"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarCheck, ClipboardCheck, FolderOpen } from "lucide-react";
import { ClosingPanel } from "./ClosingPanel";
import { AuditPanel } from "./AuditPanel";
import { SchedulesPanel } from "./SchedulesPanel";
import type { FyOption, YearEndPerms } from "./types";

const TABS = [
  { id: "closing", label: "Year closing", icon: CalendarCheck },
  { id: "audits", label: "Audits & observations", icon: ClipboardCheck },
  { id: "schedules", label: "Auditor schedules", icon: FolderOpen },
] as const;
type Tab = (typeof TABS)[number]["id"];
const isTab = (v: string): v is Tab => TABS.some((t) => t.id === v);

export function YearEndClient({ perms, years, today }: { perms: YearEndPerms; years: FyOption[]; today: string }) {
  const visible = TABS.filter((t) =>
    t.id === "closing" ? perms.canViewClosing : t.id === "audits" ? perms.canAudit : perms.canViewClosing || perms.canAudit
  );
  const [tab, setTab] = useState<Tab>(visible[0]?.id ?? "closing");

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

  const active: Tab = visible.some((t) => t.id === tab) ? tab : visible[0]?.id ?? "closing";

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-zinc-950 dark:text-white">
          Year Closing &amp; Audit
        </h1>
        <p className="text-xs sm:text-sm text-zinc-500 dark:text-zinc-400 mt-1">
          Close a financial year after the year-end checks, carry its balances forward, and run audits: observations,
          management responses, auditor verification and the schedules an auditor needs.
        </p>
      </div>

      {years.length === 0 ? (
        <div className="p-5 rounded-2xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-sm text-amber-800 dark:text-amber-300">
          No financial year is set up yet. Open <strong>Accounting &amp; Ledgers</strong> and set up the chart of accounts
          and financial year first.
        </div>
      ) : (
        <>
          {visible.length > 1 && (
            <nav
              aria-label="Year-end sections"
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
          {active === "closing" && <ClosingPanel perms={perms} />}
          {active === "audits" && <AuditPanel perms={perms} years={years} />}
          {active === "schedules" && <SchedulesPanel perms={perms} years={years} today={today} />}
        </>
      )}
    </div>
  );
}
