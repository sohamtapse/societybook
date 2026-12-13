"use client";

import { useCallback, useState } from "react";
import { CheckCircle2, FileUp, History, Landmark, ListChecks, Scale } from "lucide-react";
import { Badge, EmptyState, Loading } from "@/components/admin/accounting/ui";
import { useLoad } from "@/components/collections/shared";
import { fmtDmy, fmtMoney, type ReportsContext } from "./shared";
import type { BankLedger } from "./bank-types";
import { BankStatements } from "./BankStatements";
import { BankReview } from "./BankReview";
import { BankReconcile, BankHistory } from "./BankReconcile";

export type BankTab = "review" | "statements" | "reconcile" | "history";

const SUBTABS: Array<{ id: BankTab; label: string; icon: typeof Landmark }> = [
  { id: "review", label: "Match transactions", icon: ListChecks },
  { id: "statements", label: "Bank statements", icon: FileUp },
  { id: "reconcile", label: "Reconciliation statement", icon: Scale },
  { id: "history", label: "Approved reconciliations", icon: History },
];

export interface BankCtx extends ReportsContext {
  ledger: BankLedger;
  /** Re-reads the ledger cards (balances, rows to review) after a change. */
  refreshLedgers: () => void;
  goTo: (tab: BankTab, importId?: string) => void;
}

export function BankPanel(ctx: ReportsContext) {
  const { data, error, reload } = useLoad<{ ledgers: BankLedger[] }>("/api/admin/bank-reconciliation/ledgers");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<BankTab>("review");
  const [importId, setImportId] = useState<string | null>(null);

  const goTo = useCallback((t: BankTab, imp?: string) => {
    if (imp) setImportId(imp);
    setTab(t);
  }, []);

  if (!data) return <Loading error={error} />;
  const ledgers = data.ledgers.filter((l) => l.isActive || l.statementTo);
  if (!ledgers.length) {
    return (
      <EmptyState
        icon={<Landmark className="w-8 h-8" />}
        title="No bank ledgers yet"
        hint="Open Accounting & Ledgers → Chart of accounts, edit the society's bank account ledger and set “Cash / bank book” to Bank book. Each bank account the society holds should have its own ledger."
      />
    );
  }
  const ledger = ledgers.find((l) => l.id === selectedId) ?? ledgers[0];
  const bctx: BankCtx = { ...ctx, ledger, refreshLedgers: reload, goTo };

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" role="radiogroup" aria-label="Bank ledger">
        {ledgers.map((l) => {
          const on = l.id === ledger.id;
          return (
            <button
              key={l.id}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => {
                if (l.id !== ledger.id) {
                  setSelectedId(l.id);
                  setImportId(null);
                }
              }}
              className={`text-left p-4 rounded-2xl border transition-colors cursor-pointer ${
                on
                  ? "border-emerald-500 bg-emerald-50/50 dark:bg-emerald-950/30 dark:border-emerald-700"
                  : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-zinc-700"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 truncate">{l.name}</div>
                  <div className="text-[10px] font-mono text-zinc-500">{l.code}</div>
                </div>
                {!l.isActive && <Badge>inactive</Badge>}
                {l.isActive && l.rowsToReview > 0 && <Badge tone="amber">{l.rowsToReview} to review</Badge>}
                {l.isActive && l.rowsToReview === 0 && l.reconciledTo && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" aria-label="Up to date" />
                )}
              </div>
              <div className="mt-2 text-base font-bold font-mono tabular-nums text-zinc-950 dark:text-white">
                ₹{fmtMoney(l.bookBalance)}
              </div>
              <div className="text-[10px] text-zinc-500">Balance as per books today</div>
              <div className="mt-2 grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <div className="text-zinc-400">Statement up to</div>
                  <div className="text-zinc-800 dark:text-zinc-200">{l.statementTo ? fmtDmy(l.statementTo) : "—"}</div>
                </div>
                <div>
                  <div className="text-zinc-400">Reconciled up to</div>
                  <div className="text-zinc-800 dark:text-zinc-200">{l.reconciledTo ? fmtDmy(l.reconciledTo) : "Never"}</div>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <nav aria-label="Bank reconciliation steps" className="flex gap-1 overflow-x-auto -mx-1 px-1 border-b border-zinc-200 dark:border-zinc-800">
        {SUBTABS.map((t) => {
          const Icon = t.icon;
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={on ? "page" : undefined}
              className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 -mb-px transition-colors cursor-pointer ${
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

      {/* Keyed by ledger so nothing from one bank account is ever shown under another. */}
      <div key={ledger.id}>
        {tab === "review" && <BankReview {...bctx} importId={importId} onImportChange={setImportId} />}
        {tab === "statements" && <BankStatements {...bctx} />}
        {tab === "reconcile" && <BankReconcile {...bctx} />}
        {tab === "history" && <BankHistory {...bctx} />}
      </div>
    </div>
  );
}
