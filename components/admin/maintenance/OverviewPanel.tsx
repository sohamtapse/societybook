"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CalendarCheck, Clock, PiggyBank, RefreshCw, Search, Wallet } from "lucide-react";
import { Button, Card, EmptyState, Loading, TableWrap, inputCls, numCls, tdCls, thCls } from "@/components/admin/accounting/ui";
import { useToast, toastError } from "@/components/ui/toast";
import { useConfirm } from "@/components/ui/confirm";
import { StatCard, call, fmtDate, inr, todayIndia, useLoad } from "@/components/collections/shared";
import type { MaintPanelProps } from "./MaintenanceClient";

interface Row {
  flatId: string;
  flatLabel: string;
  ownerName: string | null;
  maintenanceDue: string;
  interestDue: string;
  advance: string;
  net: string;
  overdue: string;
  overdueBills: number;
  pendingVerification: number;
  pendingAmount: string;
  paidUpTo: string | null;
}
interface Data {
  asOf: string;
  rows: Row[];
  totals: { maintenanceDue: string; interestDue: string; advance: string; net: string; overdue: string };
  summary: {
    collectedThisMonth: string;
    billedThisMonth: string;
    currentPeriodLabel: string | null;
    pendingVerificationCount: number;
    pendingVerificationAmount: string;
  };
}

type Show = "all" | "dues" | "overdue" | "advance";

const pos = (v: string) => !v.startsWith("-") && v !== "0.00";

export function OverviewPanel({ perms, goTo }: MaintPanelProps) {
  const toast = useToast();
  const askConfirm = useConfirm();
  const { data, error, loading: reloading, reload: load } = useLoad<Data>("/api/admin/maintenance/outstanding");
  const [q, setQ] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [applying, setApplying] = useState(false);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.rows
      .filter((r) => {
        if (show === "dues" && !pos(r.net)) return false;
        if (show === "overdue" && !pos(r.overdue)) return false;
        if (show === "advance" && !pos(r.advance)) return false;
        if (!needle) return true;
        return r.flatLabel.toLowerCase().includes(needle) || (r.ownerName ?? "").toLowerCase().includes(needle);
      });
  }, [data, q, show]);

  const flatsWithAdvance = data?.rows.filter((r) => pos(r.advance) && (pos(r.maintenanceDue) || pos(r.interestDue))).length ?? 0;

  async function applyAdvances() {
    const ok = await askConfirm({
      title: "Use advances against dues?",
      message:
        "For every flat that has both an advance (credit) and unpaid dues, the advance will be used to settle the oldest dues first. This posts journal entries dated today.",
      confirmLabel: "Apply advances",
    });
    if (!ok) return;
    setApplying(true);
    try {
      const r = await call<{ applied: string; entries: number; flatsChecked: number }>(
        "/api/admin/maintenance/apply-advances",
        { body: { date: todayIndia() } }
      );
      if (r.entries > 0) toast.success(`Applied ${inr(r.applied)} of advances (${r.entries} entr${r.entries === 1 ? "y" : "ies"}).`);
      else toast.info("Nothing to apply: no flat has both an advance and unpaid dues.");
      load();
    } catch (e) {
      toastError(toast, e, "Couldn't apply advances");
    } finally {
      setApplying(false);
    }
  }

  if (!data) return <Loading error={error} />;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatCard
          label="Total dues"
          value={inr(data.totals.net)}
          tone={pos(data.totals.net) ? "red" : "emerald"}
          hint={`Interest / penalty ${inr(data.totals.interestDue)} · less advances`}
          icon={<Wallet className="w-3.5 h-3.5" />}
        />
        <StatCard
          label="Overdue"
          value={inr(data.totals.overdue)}
          tone={pos(data.totals.overdue) ? "amber" : "zinc"}
          hint="Unpaid bills past due date"
          icon={<AlertTriangle className="w-3.5 h-3.5" />}
        />
        <StatCard
          label="Collected this month"
          value={inr(data.summary.collectedThisMonth)}
          tone="emerald"
          hint={`Billed ${data.summary.currentPeriodLabel ? `for ${data.summary.currentPeriodLabel}` : "this month"} ${inr(data.summary.billedThisMonth)}`}
          icon={<CalendarCheck className="w-3.5 h-3.5" />}
        />
        <StatCard
          label="Awaiting verification"
          value={inr(data.summary.pendingVerificationAmount)}
          tone={data.summary.pendingVerificationCount ? "amber" : "zinc"}
          hint={
            data.summary.pendingVerificationCount ? (
              <a href="/admin/payments#pending" className="underline underline-offset-2 hover:text-zinc-800 dark:hover:text-zinc-200">
                {data.summary.pendingVerificationCount} payment{data.summary.pendingVerificationCount === 1 ? "" : "s"} to check →
              </a>
            ) : (
              "Nothing pending"
            )
          }
          icon={<Clock className="w-3.5 h-3.5" />}
        />
      </div>

      <Card className="p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-2 justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search flat or owner"
                aria-label="Search flat or owner"
                className={`${inputCls} pl-8 w-56`}
              />
            </div>
            <select value={show} onChange={(e) => setShow(e.target.value as Show)} className={`${inputCls} w-auto`} aria-label="Show">
              <option value="all">All flats</option>
              <option value="dues">With dues</option>
              <option value="overdue">Overdue only</option>
              <option value="advance">With advance</option>
            </select>
          </div>
          <div className="flex items-center gap-2">
            {perms.canGenerate && (
              <Button variant="secondary" onClick={applyAdvances} loading={applying} disabled={!flatsWithAdvance} title={flatsWithAdvance ? undefined : "No flat has both an advance and unpaid dues"}>
                <PiggyBank className="w-3.5 h-3.5" /> Apply advances{flatsWithAdvance ? ` (${flatsWithAdvance})` : ""}
              </Button>
            )}
            <Button variant="ghost" onClick={load} loading={reloading} aria-label="Refresh">
              {!reloading && <RefreshCw className="w-3.5 h-3.5" />} Refresh
            </Button>
          </div>
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={<Wallet className="w-8 h-8" />} title={data.rows.length ? "No flats match" : "No flats yet"} />
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th className={thCls}>Flat</th>
                <th className={thCls}>Owner</th>
                <th className={`${thCls} text-right`}>Maintenance</th>
                <th className={`${thCls} text-right`}>Interest / penalty</th>
                <th className={`${thCls} text-right`}>Advance</th>
                <th className={`${thCls} text-right`}>Net due</th>
                <th className={`${thCls} text-right`}>Overdue</th>
                <th className={thCls}>Paid up to</th>
                <th className={thCls}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.flatId} className="hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                  <td className={`${tdCls} font-semibold whitespace-nowrap`}>{r.flatLabel}</td>
                  <td className={`${tdCls} text-zinc-500`}>{r.ownerName ?? "—"}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(r.maintenanceDue)}</td>
                  <td className={`${tdCls} ${numCls}`}>{inr(r.interestDue)}</td>
                  <td className={`${tdCls} ${numCls} text-emerald-700 dark:text-emerald-400`}>{pos(r.advance) ? inr(r.advance) : "—"}</td>
                  <td className={`${tdCls} ${numCls} font-semibold ${pos(r.net) ? "text-red-600 dark:text-red-400" : ""}`}>{inr(r.net)}</td>
                  <td className={`${tdCls} ${numCls}`}>
                    {pos(r.overdue) ? (
                      <span className="text-amber-700 dark:text-amber-400">
                        {inr(r.overdue)} <span className="text-[10px] text-zinc-400">({r.overdueBills})</span>
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap`}>{r.paidUpTo ?? "—"}</td>
                  <td className={`${tdCls} text-right whitespace-nowrap`}>
                    {r.pendingVerification > 0 && (
                      <span className="mr-2 text-[10px] font-semibold text-amber-600" title={`${inr(r.pendingAmount)} awaiting verification`}>
                        {r.pendingVerification} pending
                      </span>
                    )}
                    <button
                      onClick={() => goTo("bills", { flatId: r.flatId })}
                      className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                    >
                      Bills →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold bg-zinc-50 dark:bg-zinc-900">
                <td className={tdCls} colSpan={2}>
                  Total ({data.rows.length} flats)
                </td>
                <td className={`${tdCls} ${numCls}`}>{inr(data.totals.maintenanceDue)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(data.totals.interestDue)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(data.totals.advance)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(data.totals.net)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(data.totals.overdue)}</td>
                <td className={tdCls}></td>
                <td className={tdCls}></td>
              </tr>
            </tfoot>
          </TableWrap>
        )}
        <p className="text-[11px] text-zinc-400">As of {fmtDate(data.asOf)}. Totals are for all flats, not just the filtered rows.</p>
      </Card>
    </div>
  );
}
