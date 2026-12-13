"use client";

import { useState } from "react";
import { Eye, EyeOff, FolderOpen, Landmark } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  Loading,
  TableWrap,
  fmtDate,
  inputCls,
  inr,
  numCls,
  tdCls,
  thCls,
} from "@/components/admin/accounting/ui";
import { useLoad } from "@/components/collections/shared";
import { ExportButtons, type ReportDoc } from "@/components/admin/reports/shared";
import { DocView } from "@/components/admin/reports/ReportsPanel";
import { useToast, toastError } from "@/components/ui/toast";
import type { FyOption, YearEndPerms } from "./types";

interface Schedule {
  key: string;
  label: string;
  hint: string;
  query: (fy: FyOption, asOf: string) => string;
  allowed: (p: YearEndPerms) => boolean;
}

const SCHEDULES: Schedule[] = [
  {
    key: "trial-balance",
    label: "Trial balance",
    hint: "Ledger balances at the year end (movement during the year)",
    query: (fy, asOf) => `asOf=${asOf}&from=${fy.startDate}`,
    allowed: (p) => p.canViewBooks,
  },
  {
    key: "balance-sheet",
    label: "Balance sheet",
    hint: "Assets and liabilities at the year end",
    query: (_fy, asOf) => `asOf=${asOf}`,
    allowed: (p) => p.canViewBS,
  },
  {
    key: "income-expenditure",
    label: "Income & expenditure account",
    hint: "Income and expenditure of the year",
    query: (fy, asOf) => `from=${fy.startDate}&to=${asOf}`,
    allowed: (p) => p.canViewBS,
  },
  {
    key: "receivables",
    label: "Member dues schedule",
    hint: "Flat-wise maintenance receivable at the year end",
    query: (_fy, asOf) => `asOf=${asOf}`,
    allowed: (p) => p.canViewBooks,
  },
  {
    key: "payables",
    label: "Creditors schedule",
    hint: "Vendor-wise amounts payable at the year end",
    query: (_fy, asOf) => `asOf=${asOf}`,
    allowed: (p) => p.canViewBooks,
  },
  {
    key: "fund-schedule",
    label: "Fund-wise statement",
    hint: "Each fund's opening, additions, utilisation, closing and investments",
    query: (fy, asOf) => `from=${fy.startDate}&to=${asOf}`,
    allowed: (p) => p.canViewBooks || p.canViewFunds || p.canAuditView,
  },
  {
    key: "general-ledger",
    label: "General ledger",
    hint: "Every posting of the year, ledger by ledger",
    query: (fy, asOf) => `from=${fy.startDate}&to=${asOf}`,
    allowed: (p) => p.canViewBooks,
  },
  {
    key: "year-closing",
    label: "Year closing report",
    hint: "Checks, acknowledgements, closing vouchers and balances carried forward",
    query: (fy) => `financialYearId=${fy.id}`,
    allowed: (p) => p.canViewClosing,
  },
  {
    key: "audit-observations",
    label: "Audit observations",
    hint: "Observations of the year with their responses and status",
    query: (fy) => `financialYearId=${fy.id}`,
    allowed: (p) => p.canAudit,
  },
];

interface Reconciliation {
  id: string;
  accountCode: string;
  accountName: string;
  asOf: string;
  statementBalance: string;
  bookBalance: string;
  difference: string;
  status: string;
  approvedAt: string | null;
  approvedBy: string | null;
}

export function SchedulesPanel({ perms, years, today }: { perms: YearEndPerms; years: FyOption[]; today: string }) {
  const toast = useToast();
  // Default: the latest year that has ended, else the current one.
  const ended = years.filter((y) => y.endDate < today);
  const [fyId, setFyId] = useState((ended[ended.length - 1] ?? years[years.length - 1]).id);
  const fy = years.find((y) => y.id === fyId) ?? years[years.length - 1];
  const asOf = fy.endDate < today ? fy.endDate : today;
  const [viewing, setViewing] = useState<string | null>(null);
  const list = SCHEDULES.filter((s) => s.allowed(perms));
  const viewed = list.find((s) => s.key === viewing) ?? null;
  const viewUrl = viewed ? `/api/admin/reports/${viewed.key}?${viewed.query(fy, asOf)}` : null;
  const doc = useLoad<{ document: ReportDoc }>(viewUrl);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Financial year">
          <select
            className={inputCls}
            value={fyId}
            name="schedule-fy"
            onChange={(e) => {
              setFyId(e.target.value);
              setViewing(null);
            }}
          >
            {[...years].reverse().map((y) => (
              <option key={y.id} value={y.id}>
                FY {y.label} ({y.status})
              </option>
            ))}
          </select>
        </Field>
        <p className="text-[11px] text-zinc-500 pb-2">
          Schedules as of {fmtDate(asOf)}
          {asOf !== fy.endDate && " (the year has not ended yet)"}.
        </p>
      </div>

      {list.length === 0 ? (
        <EmptyState icon={<FolderOpen className="w-8 h-8" />} title="No schedules available for your role" />
      ) : (
        <Card className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {list.map((s) => (
            <div key={s.key} className="flex flex-wrap items-center justify-between gap-3 p-3 sm:px-4" data-schedule={s.key}>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{s.label}</div>
                <div className="text-[11px] text-zinc-500">{s.hint}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" onClick={() => setViewing(viewing === s.key ? null : s.key)}>
                  {viewing === s.key ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  {viewing === s.key ? "Hide" : "View"}
                </Button>
                {perms.canExport && (
                  <ExportButtons
                    url={`/api/admin/reports/${s.key}?${s.query(fy, asOf)}`}
                    onError={(e) => toastError(toast, e)}
                    onDone={(n) => toast.success(`Downloaded ${n}`)}
                  />
                )}
              </div>
            </div>
          ))}
        </Card>
      )}

      {viewed && (doc.data ? <DocView doc={doc.data.document} /> : <Loading error={doc.error} />)}

      {perms.canViewBank && <Reconciliations fy={fy} canExport={perms.canExport} />}
    </div>
  );
}

function Reconciliations({ fy, canExport }: { fy: FyOption; canExport: boolean }) {
  const toast = useToast();
  const recs = useLoad<{ reconciliations: Reconciliation[] }>("/api/admin/bank-reconciliation/reconciliations");
  const rows = (recs.data?.reconciliations ?? []).filter((r) => r.asOf >= fy.startDate && r.asOf <= fy.endDate);
  return (
    <Card className="p-4 sm:p-5 space-y-3">
      <h3 className="text-sm font-bold text-zinc-950 dark:text-white flex items-center gap-2">
        <Landmark className="w-4 h-4" /> Bank reconciliations — FY {fy.label}
      </h3>
      {!recs.data ? (
        <Loading error={recs.error} />
      ) : rows.length === 0 ? (
        <p className="text-xs text-zinc-500">No bank reconciliation approved in this year.</p>
      ) : (
        <TableWrap>
          <thead>
            <tr>
              <th className={thCls}>Bank</th>
              <th className={thCls}>As of</th>
              <th className={`${thCls} text-right`}>Statement</th>
              <th className={`${thCls} text-right`}>Books</th>
              <th className={`${thCls} text-right`}>Difference</th>
              <th className={thCls}>Status</th>
              {canExport && <th className={thCls}>Export</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-reconciliation={r.id}>
                <td className={tdCls}>
                  <span className="font-mono">{r.accountCode}</span> {r.accountName}
                </td>
                <td className={tdCls}>{fmtDate(r.asOf)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(r.statementBalance)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(r.bookBalance)}</td>
                <td className={`${tdCls} ${numCls}`}>{inr(r.difference)}</td>
                <td className={tdCls}>
                  <Badge tone={r.status === "approved" ? "emerald" : "amber"}>{r.status}</Badge>
                </td>
                {canExport && (
                  <td className={tdCls}>
                    <ExportButtons
                      url={`/api/admin/bank-reconciliation/reconciliations/${r.id}`}
                      onError={(e) => toastError(toast, e)}
                      onDone={(n) => toast.success(`Downloaded ${n}`)}
                    />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </Card>
  );
}
