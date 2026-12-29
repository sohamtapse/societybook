import { z } from "zod";
import { isoDate, uuid } from "@/lib/accounting/route-schemas";
import { trialBalance } from "@/lib/services/accounting/reports";
import { computeReconciliation, type ReconciliationStatement } from "@/lib/services/bank/reconcile";
import { fmt, money, ZERO } from "@/lib/accounting/money";
import type { AccountType } from "@/lib/accounting/coa-template";
import { formatDate, type ReportColumn, type ReportDocument, type ReportRow, type ReportSection } from "./export";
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

/** Tally-style statement rows: group names as headings (with their subtotal), ledgers indented under them. */
function tallyRows(rows: StatementRow[], keys: string[]): ReportRow[] {
  return rows.flatMap((r) => [
    {
      cells: { name: r.name, ...Object.fromEntries(keys.map((k, i) => [k, r.amounts[i]])) },
      style: r.isGroup ? ("heading" as const) : undefined,
      indent: r.level,
    },
    // Residential / commercial split of the ledger: informational lines, already inside its amount.
    ...(r.breakdown ?? []).map((b) => ({
      cells: { name: b.label, ...Object.fromEntries(keys.map((k, i) => [k, b.amounts[i]])) },
      style: "muted" as const,
      indent: r.level + 1,
    })),
  ]);
}

const cellsFor = (name: string, keys: string[], values: Array<string | null>) => ({
  name,
  ...Object.fromEntries(keys.map((k, i) => [k, values[i]])),
});

const csvIds = z
  .string()
  .optional()
  .transform((s) => (s ? s.split(",").map((x) => x.trim()).filter(Boolean) : undefined))
  .pipe(z.array(uuid).max(200).optional());

const rangeSchema = z.object({ from: isoDate, to: isoDate });

/**
 * Cash / bank book in the Tally horizontal form: receipts ("To ...") on the left, payments ("By ...")
 * on the right, the opening balance first on the left and the closing balance last on the right, so
 * both sides total the same. An overdrawn balance moves to the other side.
 */
function bookDoc(data: Awaited<ReturnType<typeof cashBankBook>>): Body {
  const title = data.kind === "cash" ? "Cash Book" : "Bank Book";
  const side = (label: string): ReportColumn[] => [
    { key: "date", label: "Date", type: "date" },
    { key: "particulars", label, width: 3 },
    { key: "voucher", label: "Vch No.", width: 1 },
    { key: "amount", label: "Amount", type: "money" },
  ];
  const sections: ReportSection[] = data.accounts.map((a) => {
    const opening = money(a.opening);
    const closing = money(a.closing);
    const left: ReportRow[] = [];
    const right: ReportRow[] = [];
    if (opening.gte(0)) left.push({ cells: { date: data.from, particulars: "To Opening balance", amount: fmt(opening) }, style: "heading" });
    else right.push({ cells: { date: data.from, particulars: "By Opening balance (overdrawn)", amount: fmt(opening.neg()) }, style: "heading" });
    for (const l of a.lines) {
      const text = [l.particulars, l.narration || l.description].filter(Boolean).join(" - ") + (l.reference ? ` (Ref ${l.reference})` : "");
      const voucher = l.voucherNumber + (l.entryStatus === "reversed" ? " (reversed)" : "");
      if (!money(l.receipt).isZero()) left.push({ cells: { date: l.date, particulars: `To ${text}`, voucher, amount: l.receipt }, indent: 1 });
      if (!money(l.payment).isZero()) right.push({ cells: { date: l.date, particulars: `By ${text}`, voucher, amount: l.payment }, indent: 1 });
    }
    if (closing.gte(0)) right.push({ cells: { date: data.to, particulars: "By Closing balance", amount: fmt(closing) }, style: "heading" });
    else left.push({ cells: { date: data.to, particulars: "To Closing balance (overdrawn)", amount: fmt(closing.neg()) }, style: "heading" });
    const leftTotal = (opening.gte(0) ? opening : ZERO).plus(money(a.receipts)).plus(closing.lt(0) ? closing.neg() : ZERO);
    const rightTotal = money(a.payments).plus(closing.gte(0) ? closing : ZERO).plus(opening.lt(0) ? opening.neg() : ZERO);
    return {
      title: `${a.code} ${a.name}`,
      columns: [],
      rows: [],
      sides: [
        { columns: side("Receipts"), rows: left, total: { cells: { particulars: "Total", amount: fmt(leftTotal) }, style: "total" } },
        { columns: side("Payments"), rows: right, total: { cells: { particulars: "Total", amount: fmt(rightTotal) }, style: "total" } },
      ],
    };
  });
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

/** Trial balance groups: assets first, as on the balance sheet and the accounting screen. */
const TB_GROUPS: Array<[AccountType, string]> = [
  ["asset", "Assets"],
  ["liability", "Liabilities"],
  ["equity", "Capital, Funds & Reserves"],
  ["income", "Income"],
  ["expense", "Expenditure"],
];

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
    run: (soc: string, p: { asOf: string; from?: string }) => trialBalance({ societyId: soc, ...p, includeZero: true }),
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
              ...TB_GROUPS.flatMap(([type, label]): ReportRow[] => {
                const list = data.rows.filter((r) => r.accountType === type);
                if (!list.length) return [];
                const sums = Object.fromEntries(
                  columns.slice(1).map((c) => [c.key, fmt(list.reduce((t, r) => t.plus(money(r[c.key as keyof typeof r])), ZERO))])
                );
                return [
                  { cells: { name: label, ...sums }, style: "heading" },
                  ...list.map((r): ReportRow => ({ cells: { ...r, name: `${r.code}  ${r.name}` }, indent: 1 })),
                ];
              }),
              { cells: { name: "Grand Total", ...data.totals }, style: "total" as const },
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
    run: (soc: string, p: { asOf: string; compareAsOf?: string }) => balanceSheet({ societyId: soc, ...p, includeZero: true }),
    toDoc: (data: Awaited<ReturnType<typeof balanceSheet>>): Body => {
      // Horizontal form: assets on the left, liabilities & funds on the right (the client's choice), equal totals.
      const keys = data.columns.map((_, i) => `c${i}`);
      const cols = (label: string): ReportColumn[] => [
        { key: "name", label, width: 4 },
        ...data.columns.map((d, i) => ({ key: keys[i], label: data.columns.length > 1 ? `As on ${formatDate(d)}` : "Amount", type: "money" as const })),
      ];
      const ie = data.incomeExpenditure;
      // A difference (books not balanced) is shown on the short side, as Tally does, so the totals agree;
      // the warning note below still says the balance sheet does not tally.
      const diff = data.difference.map((d) => money(d));
      const funds: ReportRow[] = [
        ...tallyRows(data.liabilities.rows, keys),
        ...tallyRows(data.equity.rows, keys),
        { cells: cellsFor("Income & Expenditure Account", keys, ie.total), style: "heading" },
        { cells: cellsFor("Opening balance (surplus brought forward)", keys, ie.broughtForward), indent: 1 },
        { cells: cellsFor("Add: surplus / (deficit) for the year", keys, ie.currentYear), indent: 1 },
      ];
      const assets: ReportRow[] = tallyRows(data.assets.rows, keys);
      if (diff.some((d) => d.gt(0))) funds.push({ cells: cellsFor("Difference in books", keys, diff.map((d) => (d.gt(0) ? fmt(d) : null))), style: "muted" });
      if (diff.some((d) => d.lt(0))) assets.push({ cells: cellsFor("Difference in books", keys, diff.map((d) => (d.lt(0) ? fmt(d.neg()) : null))), style: "muted" });
      const total = data.totalAssets.map((a, i) => {
        const l = money(data.totalLiabilitiesAndFunds[i]);
        return fmt(money(a).gt(l) ? money(a) : l);
      });
      return {
        title: "Balance Sheet",
        period: asOfText(data.asOf),
        filters: data.compareAsOf ? [{ label: "Compared with", value: formatDate(data.compareAsOf) }] : [],
        sections: [
          {
            columns: [],
            rows: [],
            sides: [
              { columns: cols("Assets"), rows: assets, total: { cells: cellsFor("Total", keys, total), style: "total" } },
              { columns: cols("Liabilities & Funds"), rows: funds, total: { cells: cellsFor("Total", keys, total), style: "total" } },
            ],
          },
        ],
        notes: [
          "Every active ledger of the chart of accounts is listed; a ledger with no balance shows 0.00.",
          ...(data.unitUsageSplit
            ? ["Lines starting \"of which:\" split a ledger's balance between residential units (flats) and commercial units (shops), by each unit's current type; they are part of the ledger's amount, not added to it."]
            : []),
          ...(data.isBalanced ? [] : [`WARNING: the balance sheet does not balance (difference ${data.difference.join(" / ")}).`]),
        ],
        fileName: `Balance-Sheet_${data.asOf}`,
      };
    },
  },
  "income-expenditure": {
    title: "Income and Expenditure",
    permission: ["accounting.view_balance_sheet"],
    schema: rangeSchema.extend({ compareFrom: isoDate.optional(), compareTo: isoDate.optional() }),
    run: (soc: string, p: { from: string; to: string; compareFrom?: string; compareTo?: string }) =>
      incomeAndExpenditure({ societyId: soc, ...p, includeZero: true }),
    toDoc: (data: Awaited<ReturnType<typeof incomeAndExpenditure>>): Body => {
      // Tally horizontal form: expenditure on the left, income on the right; the surplus is the
      // balancing figure on the expenditure side (a deficit on the income side), so the totals agree.
      const keys = data.periods.map((_, i) => `c${i}`);
      const cols = (label: string): ReportColumn[] => [
        { key: "name", label, width: 4 },
        ...data.periods.map((p, i) => ({ key: keys[i], label: data.periods.length > 1 ? range(p) : "Amount", type: "money" as const })),
      ];
      const surplus = data.surplus.map((x) => money(x));
      const left = tallyRows(data.expenditure.rows, keys);
      const right = tallyRows(data.income.rows, keys);
      if (surplus.some((x) => x.gt(0)))
        left.push({ cells: cellsFor("Excess of Income over Expenditure (surplus)", keys, surplus.map((x) => (x.gt(0) ? fmt(x) : null))), style: "heading" });
      if (surplus.some((x) => x.lt(0)))
        right.push({ cells: cellsFor("Excess of Expenditure over Income (deficit)", keys, surplus.map((x) => (x.lt(0) ? fmt(x.neg()) : null))), style: "heading" });
      const total = data.income.totals.map((inc, i) => {
        const e = money(data.expenditure.totals[i]);
        return fmt(money(inc).gt(e) ? money(inc) : e);
      });
      return {
        title: "Income and Expenditure Account",
        period: range(data.periods[0]),
        filters: data.periods[1] ? [{ label: "Compared with", value: range(data.periods[1]) }] : [],
        sections: [
          {
            columns: [],
            rows: [],
            sides: [
              { columns: cols("Expenditure"), rows: left, total: { cells: cellsFor("Total", keys, total), style: "total" } },
              { columns: cols("Income"), rows: right, total: { cells: cellsFor("Total", keys, total), style: "total" } },
            ],
          },
        ],
        notes: [
          "Every active income and expenditure ledger is listed; a ledger with no entries shows 0.00.",
          `Total income ${data.income.totals.join(" / ")}; total expenditure ${data.expenditure.totals.join(" / ")}; surplus / (deficit) ${data.surplus.join(" / ")}.`,
          ...(data.unitUsageSplit
            ? [
                "Lines starting \"of which:\" split a ledger between residential units (flats) and commercial units (shops), by the type of each unit when it was billed; they are part of the ledger's amount, not added to it. \"Other entries\" is what was not billed through maintenance bills (journals, adjustments).",
                `Billed to residential units ${data.unitUsageSplit.residential.join(" / ")}; billed to commercial units ${data.unitUsageSplit.commercial.join(" / ")}.`,
              ]
            : []),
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

