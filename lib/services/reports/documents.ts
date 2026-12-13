import { z } from "zod";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { trialBalance } from "@/lib/services/accounting/reports";
import { computeReconciliation, type ReconciliationStatement } from "@/lib/services/bank/reconcile";
import { formatDate, type ReportDocument, type ReportRow, type ReportSection } from "./export";
import { observationsReport } from "@/lib/services/audit/audits";
import { fundSchedule } from "@/lib/services/closing/fund-schedule";
import { CLOSING_VIEW } from "@/lib/services/closing/permissions";
import { yearClosingReport } from "@/lib/services/closing/report";
import {
  balanceSheet,
  cashBankBook,
  generalLedger,
  incomeAndExpenditure,
  payablesSchedule,
  receivablesSchedule,
  type StatementRow,
} from "./statements";

/**
 * The report catalogue: for each report, its query parameters, required permission, the data
 * function (JSON) and the conversion to the export model (CSV / Excel / PDF).
 */

type Body = Omit<ReportDocument, "society" | "generatedAt" | "generatedBy">;

const range = (p: { from: string; to: string }) => `${formatDate(p.from)} to ${formatDate(p.to)}`;
const asOfText = (d: string) => `As on ${formatDate(d)}`;

function statementRows(rows: StatementRow[], keys: string[]): ReportRow[] {
  return rows.map((r) => ({
    cells: { name: `${r.code}  ${r.name}`, ...Object.fromEntries(keys.map((k, i) => [k, r.amounts[i]])) },
    style: r.isGroup ? "heading" : undefined,
    indent: r.level,
  }));
}

const csvIds = z
  .string()
  .optional()
  .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
  .pipe(z.array(uuid).max(200).optional());

const rangeSchema = z.object({ from: isoDate, to: isoDate });

function bookDoc(data: Awaited<ReturnType<typeof cashBankBook>>): Body {
  const title = data.kind === "cash" ? "Cash Book" : "Bank Book";
  const columns = [
    { key: "date", label: "Date", type: "date" as const },
    { key: "voucher", label: "Voucher", width: 1 },
    { key: "particulars", label: "Particulars", width: 3 },
    { key: "reference", label: "Ref / UTR", width: 1 },
    { key: "receipt", label: "Receipt (Dr)", type: "money" as const },
    { key: "payment", label: "Payment (Cr)", type: "money" as const },
    { key: "balance", label: "Balance", type: "money" as const },
  ];
  const sections: ReportSection[] = data.accounts.map((a) => ({
    title: `${a.code} ${a.name}`,
    columns,
    rows: [
      { cells: { particulars: "Opening balance", balance: a.opening }, style: "muted" },
      ...a.lines.map((l) => ({
        cells: {
          date: l.date,
          voucher: l.voucherNumber + (l.entryStatus === "reversed" ? " (reversed)" : ""),
          particulars: [l.particulars, l.narration || l.description].filter(Boolean).join(" - "),
          reference: l.reference,
          receipt: l.receipt === "0.00" ? null : l.receipt,
          payment: l.payment === "0.00" ? null : l.payment,
          balance: l.balance,
        },
      })),
      { cells: { particulars: "Total / closing balance", receipt: a.receipts, payment: a.payments, balance: a.closing }, style: "total" },
    ],
  }));
  if (data.accounts.length > 1) {
    sections.push({
      title: "All ledgers",
      columns: [
        { key: "name", label: "Total", width: 3 },
        { key: "opening", label: "Opening", type: "money" },
        { key: "receipts", label: "Receipts", type: "money" },
        { key: "payments", label: "Payments", type: "money" },
        { key: "closing", label: "Closing", type: "money" },
      ],
      rows: [{ cells: { name: "All ledgers", ...data.totals }, style: "total" }],
    });
  }
  return {
    title,
    period: range(data),
    filters: [],
    sections,
    notes: ["Receipts are debits and payments are credits to the ledger. Only posted entries are included."],
    fileName: `${title.replace(/ /g, "-")}_${data.from}_${data.to}`,
  };
}

export const REPORTS = {
  "cash-book": {
    title: "Cash Book",
    permission: ["accounting.view"],
    schema: rangeSchema.extend({ accountId: uuid.optional() }),
    run: (soc: string, p: { from: string; to: string; accountId?: string }) => cashBankBook({ societyId: soc, kind: "cash", ...p }),
    toDoc: bookDoc,
  },
  "bank-book": {
    title: "Bank Book",
    permission: ["accounting.view"],
    schema: rangeSchema.extend({ accountId: uuid.optional() }),
    run: (soc: string, p: { from: string; to: string; accountId?: string }) => cashBankBook({ societyId: soc, kind: "bank", ...p }),
    toDoc: bookDoc,
  },
  "general-ledger": {
    title: "General Ledger",
    permission: ["accounting.view"],
    schema: rangeSchema.extend({ accountIds: csvIds }),
    run: (soc: string, p: { from: string; to: string; accountIds?: string[] }) => generalLedger({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof generalLedger>>): Body => ({
      title: "General Ledger",
      period: range(data),
      filters: [],
      sections: data.accounts.map((a) => ({
        title: `${a.code} ${a.name}`,
        columns: [
          { key: "date", label: "Date", type: "date" },
          { key: "voucher", label: "Voucher", width: 1 },
          { key: "description", label: "Description", width: 4 },
          { key: "debit", label: "Debit", type: "money" },
          { key: "credit", label: "Credit", type: "money" },
          { key: "balance", label: "Balance", type: "money" },
          { key: "side", label: "Dr/Cr" },
        ],
        rows: [
          { cells: { description: "Opening balance", balance: a.opening.amount, side: a.opening.side }, style: "muted" },
          ...a.lines.map((l) => ({
            cells: {
              date: l.date,
              voucher: l.voucherNumber + (l.entryStatus === "reversed" ? " (reversed)" : ""),
              description: l.narration ? `${l.description} - ${l.narration}` : l.description,
              debit: l.debit === "0.00" ? null : l.debit,
              credit: l.credit === "0.00" ? null : l.credit,
              balance: l.balance,
              side: l.balanceSide,
            },
          })),
          {
            cells: { description: "Total / closing balance", debit: a.totalDebit, credit: a.totalCredit, balance: a.closing.amount, side: a.closing.side },
            style: "total",
          },
        ],
      })),
      notes: data.truncated ? ["The period has too many lines; narrow the date range or choose ledgers. Output is truncated."] : [],
      fileName: `General-Ledger_${data.from}_${data.to}`,
    }),
  },
  "trial-balance": {
    title: "Trial Balance",
    permission: ["accounting.view"],
    schema: z.object({ asOf: isoDate, from: isoDate.optional() }),
    run: (soc: string, p: { asOf: string; from?: string }) => trialBalance({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof trialBalance>>): Body => {
      const withPeriod = !!data.from;
      const columns = [
        { key: "name", label: "Account", width: 4 },
        ...(withPeriod
          ? [
              { key: "openingDebit", label: "Opening Dr", type: "money" as const },
              { key: "openingCredit", label: "Opening Cr", type: "money" as const },
              { key: "periodDebit", label: "Period Dr", type: "money" as const },
              { key: "periodCredit", label: "Period Cr", type: "money" as const },
            ]
          : []),
        { key: "closingDebit", label: "Debit", type: "money" as const },
        { key: "closingCredit", label: "Credit", type: "money" as const },
      ];
      return {
        title: "Trial Balance",
        period: withPeriod ? range({ from: data.from!, to: data.asOf }) : asOfText(data.asOf),
        filters: [],
        sections: [
          {
            columns,
            rows: [
              ...data.rows.map((r) => ({ cells: { ...r, name: `${r.code}  ${r.name}` } })),
              { cells: { name: "Total", ...data.totals }, style: "total" as const },
            ],
          },
        ],
        notes: data.isBalanced ? [] : ["WARNING: the trial balance does not tally."],
        fileName: `Trial-Balance_${data.asOf}`,
      };
    },
  },
  "balance-sheet": {
    title: "Balance Sheet",
    permission: ["accounting.view_balance_sheet"],
    schema: z.object({ asOf: isoDate, compareAsOf: isoDate.optional() }),
    run: (soc: string, p: { asOf: string; compareAsOf?: string }) => balanceSheet({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof balanceSheet>>): Body => {
      const keys = data.columns.map((_, i) => `c${i}`);
      const columns = [
        { key: "name", label: "Particulars", width: 4 },
        ...data.columns.map((d, i) => ({ key: keys[i], label: `As on ${formatDate(d)}`, type: "money" as const })),
      ];
      const tot = (label: string, values: string[]): ReportRow => ({
        cells: { name: label, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) },
        style: "total",
      });
      return {
        title: "Balance Sheet",
        period: asOfText(data.asOf),
        filters: data.compareAsOf ? [{ label: "Compared with", value: formatDate(data.compareAsOf) }] : [],
        sections: [
          {
            title: "Liabilities and funds",
            columns,
            rows: [
              ...statementRows(data.liabilities.rows, keys),
              tot("Total liabilities", data.liabilities.totals),
              ...statementRows(data.equity.rows, keys),
              tot("Total funds and reserves", data.equity.totals),
              { cells: { name: "Income & expenditure: surplus brought forward", ...Object.fromEntries(keys.map((k, i) => [k, data.incomeExpenditure.broughtForward[i]])) } },
              { cells: { name: "Income & expenditure: surplus for the current year", ...Object.fromEntries(keys.map((k, i) => [k, data.incomeExpenditure.currentYear[i]])) } },
              tot("Total liabilities and funds", data.totalLiabilitiesAndFunds),
            ],
          },
          {
            title: "Assets",
            columns,
            rows: [...statementRows(data.assets.rows, keys), tot("Total assets", data.totalAssets)],
          },
        ],
        notes: data.isBalanced ? [] : [`WARNING: the balance sheet does not balance (difference ${data.difference.join(" / ")}).`],
        fileName: `Balance-Sheet_${data.asOf}`,
      };
    },
  },
  "income-expenditure": {
    title: "Income and Expenditure",
    permission: ["accounting.view_balance_sheet"],
    schema: rangeSchema.extend({ compareFrom: isoDate.optional(), compareTo: isoDate.optional() }),
    run: (soc: string, p: { from: string; to: string; compareFrom?: string; compareTo?: string }) =>
      incomeAndExpenditure({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof incomeAndExpenditure>>): Body => {
      const keys = data.periods.map((_, i) => `c${i}`);
      const columns = [
        { key: "name", label: "Particulars", width: 4 },
        ...data.periods.map((p, i) => ({ key: keys[i], label: range(p), type: "money" as const })),
      ];
      const tot = (label: string, values: string[]): ReportRow => ({
        cells: { name: label, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) },
        style: "total",
      });
      return {
        title: "Income and Expenditure Account",
        period: range(data.periods[0]),
        filters: data.periods[1] ? [{ label: "Compared with", value: range(data.periods[1]) }] : [],
        sections: [
          { title: "Income", columns, rows: [...statementRows(data.income.rows, keys), tot("Total income", data.income.totals)] },
          {
            title: "Expenditure",
            columns,
            rows: [...statementRows(data.expenditure.rows, keys), tot("Total expenditure", data.expenditure.totals)],
          },
          { columns, rows: [tot("Surplus / (deficit)", data.surplus)] },
        ],
        fileName: `Income-Expenditure_${data.periods[0].from}_${data.periods[0].to}`,
      };
    },
  },
  receivables: {
    title: "Receivables",
    permission: ["accounting.view"],
    schema: z.object({ asOf: isoDate }),
    run: (soc: string, p: { asOf: string }) => receivablesSchedule({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof receivablesSchedule>>): Body => ({
      title: "Member Receivables (Flat-wise)",
      period: asOfText(data.asOf),
      filters: [],
      sections: [
        {
          columns: [
            { key: "flat", label: "Flat", width: 1 },
            { key: "ownerName", label: "Owner", width: 2 },
            { key: "dues", label: "Dues", type: "money" },
            { key: "advances", label: "Advance", type: "money" },
            { key: "netOutstanding", label: "Net outstanding", type: "money" },
            { key: "pendingVerificationAmount", label: "Pending verification", type: "money" },
          ],
          rows: [
            ...data.rows.map((r) => ({
              cells: { ...r, flat: [r.building, r.wing, r.flatNumber].filter(Boolean).join(" / ") },
            })),
            { cells: { flat: "Total", ...data.totals }, style: "total" as const },
            { cells: { flat: "As per ledger", dues: data.ledgerControl.dues, advances: data.ledgerControl.advances }, style: "muted" as const },
          ],
        },
      ],
      notes: [
        "Payments pending verification have been submitted by residents but are not yet verified or posted; they are NOT deducted from dues.",
        ...(data.reconciled ? [] : ["WARNING: the flat-wise totals do not agree with the ledger."]),
      ],
      fileName: `Receivables_${data.asOf}`,
    }),
  },
  payables: {
    title: "Payables",
    permission: ["accounting.view"],
    schema: z.object({ asOf: isoDate }),
    run: (soc: string, p: { asOf: string }) => payablesSchedule({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof payablesSchedule>>): Body => ({
      title: "Vendor Payables (with ageing)",
      period: asOfText(data.asOf),
      filters: [],
      sections: [
        {
          columns: [
            { key: "vendor", label: "Vendor", width: 3 },
            { key: "payable", label: "Payable (ledger)", type: "money" },
            { key: "unpaidBills", label: "Unpaid bills", type: "money" },
            { key: "notDue", label: "Not due", type: "money" },
            { key: "d0_30", label: "1-30 days", type: "money" },
            { key: "d31_60", label: "31-60 days", type: "money" },
            { key: "d61_90", label: "61-90 days", type: "money" },
            { key: "d90plus", label: "> 90 days", type: "money" },
          ],
          rows: [
            ...data.rows.map(({ isActive, ...r }) => ({ cells: { ...r, vendor: `${r.code}  ${r.name}${isActive ? "" : " (inactive)"}` } })),
            { cells: { vendor: "Total", ...data.totals }, style: "total" as const },
            { cells: { vendor: "As per ledger", payable: data.ledgerControl }, style: "muted" as const },
          ],
        },
      ],
      notes: [
        "Ageing is by bill due date (bill date when no due date). A negative payable is an advance paid to the vendor.",
        ...(data.reconciled ? [] : ["WARNING: the vendor-wise totals do not agree with the ledger."]),
      ],
      fileName: `Payables_${data.asOf}`,
    }),
  },
  "bank-reconciliation": {
    title: "Bank Reconciliation Statement",
    permission: ["bank.reconcile", "bank.reconcile_approve", "audit.view"],
    schema: z.object({ accountId: uuid, asOf: isoDate, statementBalance: z.string().regex(/^-?\d+(\.\d{1,2})?$/).optional() }),
    run: (soc: string, p: { accountId: string; asOf: string; statementBalance?: string }) =>
      computeReconciliation({ societyId: soc, ...p }),
    toDoc: (data: ReconciliationStatement): Body => reconciliationDoc(data),
  },
  "fund-schedule": {
    title: "Fund-wise Statement",
    permission: ["accounting.view", "funds.view", "audit.view"],
    schema: rangeSchema,
    run: (soc: string, p: { from: string; to: string }) => fundSchedule({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof fundSchedule>>): Body => ({
      title: "Fund-wise Statement",
      period: range(data),
      filters: [],
      sections: [
        {
          columns: [
            { key: "fund", label: "Fund", width: 3 },
            { key: "opening", label: "Opening", type: "money" },
            { key: "additions", label: "Additions", type: "money" },
            { key: "utilisations", label: "Utilised", type: "money" },
            { key: "closing", label: "Closing", type: "money" },
            { key: "invested", label: "Invested", type: "money" },
            { key: "uninvested", label: "Uninvested", type: "money" },
          ],
          rows: [
            ...data.funds.map((f) => ({
              cells: {
                fund: `${f.code}  ${f.name}${f.controlAccountCode ? ` (${f.controlAccountCode})` : ""}${f.isActive ? "" : " (inactive)"}`,
                opening: f.opening,
                additions: f.additions,
                utilisations: f.utilisations,
                closing: f.closing,
                invested: f.invested,
                uninvested: f.uninvested,
              },
            })),
            { cells: { fund: "Total", ...data.totals }, style: "total" as const },
          ],
        },
      ],
      notes: [
        "Balances are from each fund's own ledger; investments are fund-tagged asset ledgers (e.g. fixed deposits).",
        ...data.funds.filter((f) => f.overdrawn).map((f) => `WARNING: ${f.name} is overdrawn.`),
        ...data.funds.filter((f) => f.overInvested).map((f) => `WARNING: ${f.name} has more invested than its balance.`),
        ...(data.reconciled ? [] : ["WARNING: the fund register does not agree with the books."]),
      ],
      fileName: `Fund-Statement_${data.from}_${data.to}`,
    }),
  },
  "year-closing": {
    title: "Financial Year Closing Report",
    permission: CLOSING_VIEW,
    schema: z.object({ financialYearId: uuid }),
    run: (soc: string, p: { financialYearId: string }) => yearClosingReport(soc, p.financialYearId),
    toDoc: (data: Awaited<ReturnType<typeof yearClosingReport>>): Body => data.document,
  },
  "audit-observations": {
    title: "Audit Observations",
    permission: ["audit.view", "audit.manage", "audit.observe", "audit.rectify"],
    schema: z.object({
      financialYearId: uuid.optional(),
      sessionId: uuid.optional(),
      status: z.enum(["open", "in_review", "rectified"]).optional(),
    }),
    run: (soc: string, p: { financialYearId?: string; sessionId?: string; status?: string }) =>
      observationsReport({ societyId: soc, ...p }),
    toDoc: (data: Awaited<ReturnType<typeof observationsReport>>): Body => ({
      title: "Audit Observations and Rectification Status",
      period: data.rows[0] ? `Financial year ${[...new Set(data.rows.map((r) => r.financialYear))].join(", ")}` : "",
      filters: [],
      sections: [
        {
          title: "Summary",
          columns: [
            { key: "name", label: "Status", width: 3 },
            { key: "n", label: "Count", type: "number" },
          ],
          rows: [
            { cells: { name: "Open", n: data.summary.open } },
            { cells: { name: "Awaiting auditor's review", n: data.summary.inReview } },
            { cells: { name: "Rectified", n: data.summary.rectified } },
            { cells: { name: "Total", n: data.summary.total }, style: "total" as const },
            { cells: { name: "High / critical not yet rectified", n: data.summary.highOrCritical }, style: "muted" as const },
          ],
        },
        {
          title: "Observations",
          columns: [
            { key: "no", label: "No.", width: 1 },
            { key: "observation", label: "Observation", width: 4 },
            { key: "severity", label: "Severity", width: 1 },
            { key: "reference", label: "Reference", width: 1 },
            { key: "status", label: "Status", width: 1 },
            { key: "rectification", label: "Rectification / auditor's remarks", width: 4 },
          ],
          rows: data.rows.map((r) => ({
            cells: {
              no: `${r.financialYear} #${r.number}`,
              observation: `${r.title}: ${r.description}`,
              severity: r.severity,
              reference: r.reference,
              status: r.status.replace("_", " "),
              rectification: [r.rectification, r.auditorRemarks ? `Auditor: ${r.auditorRemarks}` : null].filter(Boolean).join(" | "),
            },
          })),
        },
      ],
      fileName: "Audit-Observations",
    }),
  },
} as const;

export type ReportKey = keyof typeof REPORTS;
export const isReportKey = (k: string): k is ReportKey => Object.prototype.hasOwnProperty.call(REPORTS, k);

export function reconciliationDoc(data: ReconciliationStatement, approval?: { approvedBy: string | null; approvedAt: unknown; status: string }): Body {
  const columns = [
    { key: "date", label: "Date", type: "date" as const },
    { key: "voucher", label: "Voucher", width: 1 },
    { key: "description", label: "Particulars", width: 4 },
    { key: "reference", label: "Ref / UTR", width: 1 },
    { key: "amount", label: "Amount", type: "money" as const },
  ];
  const items = (title: string, list: ReconciliationStatement["depositsInTransit"]): ReportSection => ({
    title,
    columns,
    rows: [
      ...list.items.map((i) => ({
        cells: {
          date: i.date,
          voucher: i.voucherNumber ?? "",
          description: i.clearedOn ? `${i.description} (cleared ${formatDate(i.clearedOn)})` : i.description,
          reference: i.reference,
          amount: i.amount,
        },
      })),
      { cells: { description: "Total", amount: list.total }, style: "total" as const },
    ],
  });
  return {
    title: "Bank Reconciliation Statement",
    period: asOfText(data.asOf),
    filters: [
      { label: "Bank ledger", value: `${data.account.code} ${data.account.name}` },
      ...(approval
        ? [{ label: "Status", value: `${approval.status}${approval.approvedBy ? `, approved by ${approval.approvedBy}` : ""}` }]
        : [{ label: "Status", value: data.isReconciled ? "Tallied (not yet approved)" : "Draft" }]),
    ],
    sections: [
      {
        title: "Summary",
        columns: [
          { key: "name", label: "Particulars", width: 4 },
          { key: "amount", label: "Amount", type: "money" },
        ],
        rows: [
          { cells: { name: "Balance as per books", amount: data.bookBalance }, style: "total" },
          { cells: { name: "Less: deposits not yet credited by bank", amount: data.depositsInTransit.total } },
          { cells: { name: "Add: payments not yet debited by bank (unpresented)", amount: data.unpresentedPayments.total } },
          { cells: { name: "Add: bank credits not recorded in books", amount: data.bankCreditsNotInBooks.total } },
          { cells: { name: "Less: bank debits not recorded in books", amount: data.bankDebitsNotInBooks.total } },
          { cells: { name: "Add/(less): statement rows excluded with reason (net)", amount: data.excludedRows.net } },
          { cells: { name: "Adjusted balance", amount: data.adjustedBalance }, style: "total" },
          { cells: { name: `Balance as per bank statement${data.statementBalanceSource === "entered" ? " (entered)" : ""}`, amount: data.statementBalance } },
          { cells: { name: "Difference", amount: data.difference }, style: "total" },
        ],
      },
      items("Deposits recorded in books, not yet credited by bank", data.depositsInTransit),
      items("Payments recorded in books, not yet debited by bank", data.unpresentedPayments),
      items("Credits in bank statement, not recorded in books", data.bankCreditsNotInBooks),
      items("Debits in bank statement, not recorded in books", data.bankDebitsNotInBooks),
      {
        title: "Statement rows excluded from matching",
        columns: [...columns.filter((c) => c.key !== "voucher"), { key: "reason", label: "Reason", width: 2 }],
        rows: data.excludedRows.items.map((i) => ({
          cells: { date: i.date, description: `${i.description} (${i.direction})`, reference: i.reference, amount: i.amount, reason: i.ignoreReason },
        })),
      },
    ],
    notes: [
      ...(data.cancelledPairs ? [`${data.cancelledPairs} entry/reversal pair(s) that cancel out are not listed.`] : []),
      ...data.warnings,
    ],
    fileName: `Bank-Reconciliation_${data.account.code}_${data.asOf}`,
  };
}

