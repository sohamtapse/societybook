import { formatDate, istTimestamp, type ReportDocument, type ReportRow } from "@/lib/services/reports/export";
import { money } from "@/lib/accounting/money";
import { getYearClosingDetail, runYearEndChecks, type ClosingCheck } from "./year-closing";

type Body = Omit<ReportDocument, "society" | "generatedAt" | "generatedBy">;

const STATUS_TEXT: Record<string, string> = { pass: "OK", fail: "NOT OK", warning: "Warning", info: "Note" };

/**
 * Financial year closing report: the result of the year, every year-end check (with the reason given
 * for each acknowledged warning), the closing vouchers and the balances carried forward. For a year
 * not closed yet it shows the checks as they stand now (a pre-closing report).
 */
export async function yearClosingReport(societyId: string, financialYearId: string) {
  const detail = await getYearClosingDetail(societyId, financialYearId);
  const fy = detail.financialYear;
  const latest = detail.closings.find((c) => c.status === "completed") ?? null;
  const live = latest ? null : await runYearEndChecks(societyId, financialYearId);
  const checks: ClosingCheck[] = latest?.checks ?? live?.checks ?? [];
  const acks = latest?.acknowledgements ?? {};

  const surplus = checks.find((c) => c.key === "surplus")?.details as { income: string; expenditure: string; surplus: string } | undefined;
  const summaryRows: ReportRow[] = [
    { cells: { name: "Status", value: latest ? `Closed on ${istTimestamp(new Date(String(latest.closedAt)))}${latest.closedBy ? ` by ${latest.closedBy}` : ""}` : fy.status === "closed" ? "Closed" : "Open (pre-closing checks)" } },
    { cells: { name: "Total income", value: surplus?.income ?? latest?.summary?.income ?? "" } },
    { cells: { name: "Total expenditure", value: surplus?.expenditure ?? latest?.summary?.expenditure ?? "" } },
  ];
  const s = latest?.summary?.surplus ?? surplus?.surplus;
  if (s) {
    summaryRows.push({
      cells: { name: money(s).isNegative() ? "Deficit transferred to General Reserve" : "Surplus transferred to General Reserve", value: s.replace("-", "") },
      style: "total",
    });
  }
  if (latest?.summary) {
    summaryRows.push(
      { cells: { name: "Trial balance before closing (Dr / Cr)", value: `${latest.summary.trialBalance.debit} / ${latest.summary.trialBalance.credit}` } },
      { cells: { name: "Closing voucher(s)", value: latest.summary.closingEntries.map((e) => e.voucherNumber).join(", ") || "None (no income or expenditure)" } },
      { cells: { name: "Balances carried forward to", value: detail.nextFinancialYear?.label ?? "" } }
    );
  }
  if (latest?.notes) summaryRows.push({ cells: { name: "Notes", value: latest.notes } });

  const sections: Body["sections"] = [
    {
      title: "Summary",
      columns: [
        { key: "name", label: "Particulars", width: 3 },
        { key: "value", label: "Value", width: 4 },
      ],
      rows: summaryRows,
    },
    {
      title: latest ? "Year-end checks at closing" : "Year-end checks (as of now)",
      columns: [
        { key: "label", label: "Check", width: 3 },
        { key: "status", label: "Result", width: 1 },
        { key: "message", label: "Details", width: 5 },
      ],
      rows: checks.map((c) => ({
        cells: {
          label: c.label,
          status: STATUS_TEXT[c.status] ?? c.status,
          message: acks[c.key] ? `${c.message}. Acknowledged: ${acks[c.key]}` : c.message,
        },
        style: c.status === "fail" ? ("total" as const) : undefined,
      })),
    },
  ];
  const cf = latest?.carryForward;
  if (cf) {
    const rows: ReportRow[] = cf.accounts.map((a) => {
      const b = money(a.balance);
      return {
        cells: {
          name: `${a.code}  ${a.name}`,
          debit: b.gt(0) ? a.balance : null,
          credit: b.lt(0) ? b.abs().toFixed(2) : null,
        },
      };
    });
    rows.push({ cells: { name: "Total", debit: cf.totalDebit, credit: cf.totalCredit }, style: "total" });
    sections.push({
      title: `Balances carried forward as on ${formatDate(cf.asOf)}`,
      columns: [
        { key: "name", label: "Ledger", width: 4 },
        { key: "debit", label: "Debit", type: "money" },
        { key: "credit", label: "Credit", type: "money" },
      ],
      rows,
    });
  }
  if (detail.closings.length > 1 || detail.closings.some((c) => c.status === "reopened")) {
    sections.push({
      title: "Closing history",
      columns: [
        { key: "closed", label: "Closed", width: 2 },
        { key: "status", label: "Status", width: 1 },
        { key: "reopened", label: "Reopened", width: 4 },
      ],
      rows: detail.closings.map((c) => ({
        cells: {
          closed: `${istTimestamp(new Date(String(c.closedAt)))}${c.closedBy ? `, ${c.closedBy}` : ""}`,
          status: c.status,
          reopened: c.reopenedAt
            ? `${istTimestamp(new Date(String(c.reopenedAt)))}${c.reopenedBy ? `, ${c.reopenedBy}` : ""}: ${c.reopenReason ?? ""}`
            : "",
        },
      })),
    });
  }

  const document: Body = {
    title: "Financial Year Closing Report",
    period: `${fy.label} (${formatDate(fy.startDate)} to ${formatDate(fy.endDate)})`,
    filters: [],
    sections,
    notes: [
      "Income and expenditure are closed into General Reserve / Accumulated Surplus by the closing voucher dated the last day of the year.",
      "Balance-sheet balances continue into the next year unchanged; no transaction is deleted or reset.",
    ],
    fileName: `Year-Closing_${fy.label}`,
  };
  return {
    financialYear: { id: fy.id, label: fy.label, status: fy.status },
    closed: !!latest,
    checks,
    acknowledgements: acks,
    summary: latest?.summary ?? null,
    carryForward: cf ?? null,
    document,
  };
}
