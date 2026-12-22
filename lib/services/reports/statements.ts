import { sql } from "drizzle-orm";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, sumMoney, ZERO } from "@/lib/accounting/money";
import type Decimal from "decimal.js";
import {
  ALWAYS,
  COUNTED,
  assertDate,
  assertRange,
  entryReference,
  excludeClosingFrom,
  financialYearOf,
  m,
  q,
  type Row,
} from "./common";
import { billedIncomeByUsage, flatBalancesByUsage, hasCommercial, type UsageSplit } from "./unit-usage";

/**
 * Financial statements and books, all derived from posted journal lines (the single source of
 * truth). Nothing here writes to the database.
 */

type AccountType = "asset" | "liability" | "equity" | "income" | "expense";

// ================================================================== cash book / bank book

export interface BookLine {
  date: string;
  voucherNumber: string;
  entryId: string;
  description: string;
  narration: string | null;
  particulars: string;
  sourceType: string;
  reference: string | null;
  entryStatus: string;
  receipt: string;
  payment: string;
  balance: string;
}

/**
 * Cash book (kind = cash) or bank book (kind = bank): every cash/bank ledger of that kind (or one
 * chosen ledger) with opening balance, receipts (debits), payments (credits), the other side of
 * each voucher ("particulars"), running balance and closing balance.
 */
export async function cashBankBook(params: {
  societyId: string;
  kind: "cash" | "bank";
  accountId?: string;
  from: string;
  to: string;
}) {
  assertRange(params.from, params.to);
  const accounts = await q(sql`
    SELECT id, code, name, is_active FROM chart_of_accounts
    WHERE society_id = ${params.societyId} AND cash_bank_type = ${params.kind}
      ${params.accountId ? sql`AND id = ${params.accountId}` : sql``}
    ORDER BY code`);
  if (params.accountId && accounts.length === 0) {
    throw new AccountingError(`That account is not a ${params.kind} ledger`, "INVALID_ACCOUNT", 422);
  }
  const out = [];
  for (const a of accounts) {
    const accountId = String(a.id);
    const [op] = await q(sql`
      SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
      FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      WHERE l.society_id = ${params.societyId} AND l.account_id = ${accountId}
        AND e.status IN ${COUNTED} AND l.entry_date < ${params.from}`);
    const rows = await q(sql`
      SELECT l.id, l.entry_date::text AS entry_date, l.debit, l.credit, l.narration,
             e.id AS entry_id, e.voucher_number, e.description, e.source_type, e.status, ref.reference,
             (SELECT string_agg(DISTINCT a2.name, ', ' ORDER BY a2.name)
                FROM journal_lines l2 JOIN chart_of_accounts a2 ON a2.society_id = l2.society_id AND a2.id = l2.account_id
               WHERE l2.society_id = l.society_id AND l2.journal_entry_id = l.journal_entry_id AND l2.account_id <> l.account_id
             ) AS particulars
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      LEFT JOIN LATERAL (${entryReference(sql`e`)}) ref ON true
      WHERE l.society_id = ${params.societyId} AND l.account_id = ${accountId}
        AND e.status IN ${COUNTED} AND l.entry_date >= ${params.from} AND l.entry_date <= ${params.to}
      ORDER BY l.entry_date, e.posted_at, e.voucher_number, l.line_number`);
    const opening = m(op.net);
    let running = opening;
    let receipts = ZERO;
    let payments = ZERO;
    const lines: BookLine[] = rows.map((r) => {
      const dr = m(r.debit);
      const cr = m(r.credit);
      receipts = receipts.plus(dr);
      payments = payments.plus(cr);
      running = running.plus(dr).minus(cr);
      return {
        date: String(r.entry_date),
        voucherNumber: String(r.voucher_number),
        entryId: String(r.entry_id),
        description: String(r.description),
        narration: (r.narration as string | null) ?? null,
        particulars: (r.particulars as string | null) ?? "",
        sourceType: String(r.source_type),
        reference: (r.reference as string | null) ?? null,
        entryStatus: String(r.status),
        receipt: fmt(dr),
        payment: fmt(cr),
        balance: fmt(running),
      };
    });
    // Inactive ledgers with nothing to show are left out.
    if (!a.is_active && lines.length === 0 && opening.isZero()) continue;
    out.push({
      accountId,
      code: String(a.code),
      name: String(a.name),
      opening: fmt(opening),
      receipts: fmt(receipts),
      payments: fmt(payments),
      closing: fmt(running),
      lines,
    });
  }
  return {
    kind: params.kind,
    from: params.from,
    to: params.to,
    accounts: out,
    totals: {
      opening: fmt(sumMoney(out.map((a) => money(a.opening)))),
      receipts: fmt(sumMoney(out.map((a) => money(a.receipts)))),
      payments: fmt(sumMoney(out.map((a) => money(a.payments)))),
      closing: fmt(sumMoney(out.map((a) => money(a.closing)))),
    },
  };
}

// ================================================================== general ledger

const GL_LINE_LIMIT = 20000;

/** Every ledger (or the chosen ones) with opening balance, period lines, running and closing balance. */
export async function generalLedger(params: { societyId: string; from: string; to: string; accountIds?: string[] }) {
  assertRange(params.from, params.to);
  const ids = params.accountIds?.length ? params.accountIds : null;
  const accountFilter = ids ? sql`AND a.id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql``;
  const balances = await q(sql`
    SELECT a.id, a.code, a.name, a.account_type,
      COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.entry_date < ${params.from}), 0) AS opening,
      COALESCE(SUM(l.debit) FILTER (WHERE l.entry_date >= ${params.from}), 0) AS pd,
      COALESCE(SUM(l.credit) FILTER (WHERE l.entry_date >= ${params.from}), 0) AS pc
    FROM chart_of_accounts a
    JOIN journal_lines l ON l.society_id = a.society_id AND l.account_id = a.id
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE a.society_id = ${params.societyId} AND e.status IN ${COUNTED} AND l.entry_date <= ${params.to} ${accountFilter}
    GROUP BY a.id, a.code, a.name, a.account_type
    ORDER BY a.code`);
  const lines = await q(sql`
    SELECT l.account_id, l.entry_date::text AS entry_date, l.debit, l.credit, l.narration,
           e.voucher_number, e.description, e.status
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED}
      AND l.entry_date >= ${params.from} AND l.entry_date <= ${params.to} ${accountFilter}
    ORDER BY a.code, l.entry_date, e.posted_at, e.voucher_number, l.line_number
    LIMIT ${GL_LINE_LIMIT + 1}`);
  const truncated = lines.length > GL_LINE_LIMIT;
  const byAccount = new Map<string, Row[]>();
  for (const l of lines.slice(0, GL_LINE_LIMIT)) {
    const k = String(l.account_id);
    if (!byAccount.has(k)) byAccount.set(k, []);
    byAccount.get(k)!.push(l);
  }
  const side = (n: Decimal) => (n.isNegative() ? "Cr" : "Dr");
  const accounts = balances
    .map((b) => {
      const opening = m(b.opening);
      let running = opening;
      const ls = (byAccount.get(String(b.id)) ?? []).map((l) => {
        running = running.plus(m(l.debit)).minus(m(l.credit));
        return {
          date: String(l.entry_date),
          voucherNumber: String(l.voucher_number),
          description: String(l.description),
          narration: (l.narration as string | null) ?? null,
          entryStatus: String(l.status),
          debit: fmt(m(l.debit)),
          credit: fmt(m(l.credit)),
          balance: fmt(running.abs()),
          balanceSide: side(running),
        };
      });
      const closing = opening.plus(m(b.pd)).minus(m(b.pc));
      return {
        accountId: String(b.id),
        code: String(b.code),
        name: String(b.name),
        accountType: String(b.account_type) as AccountType,
        opening: { amount: fmt(opening.abs()), side: side(opening) },
        totalDebit: fmt(m(b.pd)),
        totalCredit: fmt(m(b.pc)),
        closing: { amount: fmt(closing.abs()), side: side(closing) },
        lines: ls,
        _empty: opening.isZero() && m(b.pd).isZero() && m(b.pc).isZero(),
      };
    })
    .filter((a) => !a._empty)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    .map(({ _empty, ...rest }) => rest);
  return { from: params.from, to: params.to, truncated, accounts };
}

// ================================================================== grouped statements

interface AccountNode {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  parentId: string | null;
  isGroup: boolean;
  isActive: boolean;
}

export interface StatementRow {
  accountId: string;
  code: string;
  name: string;
  level: number;
  isGroup: boolean;
  amounts: string[];
  /**
   * Residential / commercial split of a ledger (only when the society has commercial amounts).
   * The parts add up to `amounts`; "other" is what the split cannot attribute to a unit.
   */
  breakdown?: Array<{ part: BreakdownPart; label: string; amounts: string[] }>;
}

async function chart(societyId: string): Promise<AccountNode[]> {
  const rows = await q(sql`
    SELECT id, code, name, account_type, parent_account_id, is_group, is_active FROM chart_of_accounts
    WHERE society_id = ${societyId} ORDER BY code`);
  return rows.map((r) => ({
    id: String(r.id),
    code: String(r.code),
    name: String(r.name),
    type: r.account_type as AccountType,
    parentId: (r.parent_account_id as string | null) ?? null,
    isGroup: Boolean(r.is_group),
    isActive: r.is_active !== false,
  }));
}

/**
 * Net debit per account between two dates (inclusive); `from` null = since the beginning.
 * Year-end closing entries dated on or after `closingCutoff` are left out (see reports/common).
 */
async function netDebits(societyId: string, from: string | null, to: string, closingCutoff: string) {
  const rows = await q(sql`
    SELECT l.account_id, COALESCE(SUM(l.debit - l.credit), 0) AS net
    FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE l.society_id = ${societyId} AND e.status IN ${COUNTED} AND l.entry_date <= ${to}
      ${from ? sql`AND l.entry_date >= ${from}` : sql``}
      AND ${excludeClosingFrom(sql`e`, closingCutoff)}
    GROUP BY l.account_id`);
  return new Map(rows.map((r) => [String(r.account_id), m(r.net)]));
}

/**
 * Rows for one account type, grouped by the chart's hierarchy. Each column is a map of
 * accountId -> amount in the statement's natural sign (debit-positive for assets/expenses,
 * credit-positive for liabilities/equity/income). Accounts that are zero in every column are hidden,
 * unless `includeZero` is set: then every active ledger of the chart is listed (with 0), as in Tally.
 */
function grouped(nodes: AccountNode[], type: AccountType, columns: Array<Map<string, Decimal>>, includeZero = false) {
  const sign = type === "asset" || type === "expense" ? 1 : -1;
  const children = new Map<string | null, AccountNode[]>();
  const ofType = nodes.filter((n) => n.type === type);
  const ids = new Set(ofType.map((n) => n.id));
  for (const n of ofType) {
    const p = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    if (!children.has(p)) children.set(p, []);
    children.get(p)!.push(n);
  }
  const rows: StatementRow[] = [];
  const walk = (n: AccountNode, level: number): Decimal[] => {
    const at = rows.length;
    let totals: Decimal[];
    if (n.isGroup) {
      totals = columns.map(() => ZERO);
      // A group can itself carry postings only if it was a ledger earlier; count them too.
      columns.forEach((c, i) => (totals[i] = totals[i].plus((c.get(n.id) ?? ZERO).times(sign))));
      for (const ch of children.get(n.id) ?? []) {
        const t = walk(ch, level + 1);
        totals = totals.map((x, i) => x.plus(t[i]));
      }
    } else {
      totals = columns.map((c) => (c.get(n.id) ?? ZERO).times(sign));
    }
    const hasChildRows = rows.length > at;
    const listedAsZero = includeZero && !n.isGroup && n.isActive;
    if (hasChildRows || listedAsZero || totals.some((t) => !t.isZero())) {
      rows.splice(at, 0, {
        accountId: n.id,
        code: n.code,
        name: n.name,
        level,
        isGroup: n.isGroup,
        amounts: totals.map((t) => fmt(t)),
      });
    }
    return totals;
  };
  let total = columns.map(() => ZERO);
  for (const root of children.get(null) ?? []) {
    const t = walk(root, 0);
    total = total.map((x, i) => x.plus(t[i]));
  }
  return { rows, totals: total };
}

export type BreakdownPart = "residential" | "commercial" | "other";

const PART_LABEL: Record<BreakdownPart, string> = {
  residential: "of which: Residential (flats)",
  commercial: "of which: Commercial (shops)",
  other: "of which: Other entries",
};

/**
 * Adds the residential / commercial split under each ledger row that has one. `splits` are per
 * column and already in the statement's natural sign. Rows (and parts) that are zero are skipped;
 * "other" (the ledger amount the split does not cover) appears only when it is not zero.
 */
function attachBreakdown(rows: StatementRow[], splits: UsageSplit[]) {
  for (const r of rows) {
    if (r.isGroup) continue;
    const parts = splits.map((s) => s.get(r.accountId));
    if (parts.every((p) => !p || (p.residential.isZero() && p.commercial.isZero()))) continue;
    const res = parts.map((p) => p?.residential ?? ZERO);
    const com = parts.map((p) => p?.commercial ?? ZERO);
    const other = r.amounts.map((a, i) => money(a).minus(res[i]).minus(com[i]));
    r.breakdown = [
      { part: "residential" as const, label: PART_LABEL.residential, amounts: res.map(fmt) },
      { part: "commercial" as const, label: PART_LABEL.commercial, amounts: com.map(fmt) },
      ...(other.some((o) => !o.isZero()) ? [{ part: "other" as const, label: PART_LABEL.other, amounts: other.map(fmt) }] : []),
    ];
  }
}

/** Flip a split's sign (debit-positive balances shown on the credit side). */
function negate(s: UsageSplit): UsageSplit {
  return new Map([...s].map(([k, v]) => [k, { residential: v.residential.neg(), commercial: v.commercial.neg() }]));
}

/** Income minus expenditure from the given balances (credit-positive). */
function surplusOf(nodes: AccountNode[], bal: Map<string, Decimal>) {
  let s = ZERO;
  for (const n of nodes) {
    const v = bal.get(n.id);
    if (!v) continue;
    if (n.type === "income" || n.type === "expense") s = s.minus(v);
  }
  return s;
}

/**
 * Balance sheet as on `asOf` (optionally with a comparative date). Income and expenditure not yet
 * closed into reserves are shown as "Income & Expenditure account": surplus brought forward from
 * earlier years plus the surplus/deficit of the current financial year. Assets must equal
 * liabilities + equity + that surplus; `isBalanced` says whether they do.
 */
export async function balanceSheet(params: { societyId: string; asOf: string; compareAsOf?: string; includeZero?: boolean }) {
  assertDate(params.asOf, "asOf");
  assertDate(params.compareAsOf, "compareAsOf");
  const dates = [params.asOf, ...(params.compareAsOf ? [params.compareAsOf] : [])];
  const nodes = await chart(params.societyId);
  const cols = await Promise.all(dates.map((d) => netDebits(params.societyId, null, d, d)));
  const fys = await Promise.all(dates.map((d) => financialYearOf(params.societyId, d)));
  // Split the unclosed surplus at each date into "brought forward" and "current year".
  const priorCols = await Promise.all(
    dates.map((d, i) => {
      const fy = fys[i];
      if (!fy) return Promise.resolve(new Map<string, Decimal>());
      const dayBefore = new Date(`${fy.startDate}T00:00:00Z`);
      dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
      // Same closing cutoff as the column itself, so a closed earlier year shows as reserves, not as
      // surplus brought forward, exactly as in the column's own balances.
      return netDebits(params.societyId, null, dayBefore.toISOString().slice(0, 10), d);
    })
  );
  const totalSurplus = cols.map((c) => surplusOf(nodes, c));
  const broughtForward = priorCols.map((c) => surplusOf(nodes, c));
  const currentYear = totalSurplus.map((t, i) => t.minus(broughtForward[i]));

  const z = !!params.includeZero;
  const assets = grouped(nodes, "asset", cols, z);
  const liabilities = grouped(nodes, "liability", cols, z);
  const equity = grouped(nodes, "equity", cols, z);
  // Member dues and advances split between residential and commercial units (flat dimension).
  const flatSplits = await Promise.all(dates.map((d) => flatBalancesByUsage(params.societyId, d, d)));
  const showSplit = hasCommercial(flatSplits);
  if (showSplit) {
    attachBreakdown(assets.rows, flatSplits);
    attachBreakdown(liabilities.rows, flatSplits.map(negate));
  }
  const totalAssets = assets.totals;
  const totalLiabilitiesAndFunds = dates.map((_, i) =>
    liabilities.totals[i].plus(equity.totals[i]).plus(totalSurplus[i])
  );
  const difference = dates.map((_, i) => totalAssets[i].minus(totalLiabilitiesAndFunds[i]));
  return {
    asOf: params.asOf,
    compareAsOf: params.compareAsOf ?? null,
    columns: dates,
    financialYears: fys.map((f) => f?.label ?? null),
    liabilities: { rows: liabilities.rows, totals: liabilities.totals.map(fmt) },
    equity: { rows: equity.rows, totals: equity.totals.map(fmt) },
    incomeExpenditure: {
      broughtForward: broughtForward.map(fmt),
      currentYear: currentYear.map(fmt),
      total: totalSurplus.map(fmt),
    },
    assets: { rows: assets.rows, totals: totalAssets.map(fmt) },
    totalLiabilitiesAndFunds: totalLiabilitiesAndFunds.map(fmt),
    totalAssets: totalAssets.map(fmt),
    difference: difference.map(fmt),
    isBalanced: difference.every((d) => d.isZero()),
    unitUsageSplit: showSplit,
  };
}

/** Income & expenditure statement for a period (optionally with a comparative period). */
export async function incomeAndExpenditure(params: {
  societyId: string;
  from: string;
  to: string;
  compareFrom?: string;
  compareTo?: string;
  /** List every active income/expense ledger, with 0 when unused. */
  includeZero?: boolean;
}) {
  assertRange(params.from, params.to);
  if (!!params.compareFrom !== !!params.compareTo) {
    throw new AccountingError("Give both compareFrom and compareTo", "INVALID_RANGE", 400);
  }
  if (params.compareFrom && params.compareTo) assertRange(params.compareFrom, params.compareTo);
  const periods = [
    { from: params.from, to: params.to },
    ...(params.compareFrom && params.compareTo ? [{ from: params.compareFrom, to: params.compareTo }] : []),
  ];
  const nodes = await chart(params.societyId);
  const cols = await Promise.all(periods.map((p) => netDebits(params.societyId, p.from, p.to, ALWAYS)));
  const income = grouped(nodes, "income", cols, !!params.includeZero);
  const expenditure = grouped(nodes, "expense", cols, !!params.includeZero);
  const surplus = periods.map((_, i) => income.totals[i].minus(expenditure.totals[i]));
  // Billed income split between residential and commercial units (only shown when there is any
  // commercial income in the statement).
  const incomeIds = new Set(nodes.filter((n) => n.type === "income").map((n) => n.id));
  const billed = (await Promise.all(periods.map((p) => billedIncomeByUsage(params.societyId, p.from, p.to)))).map(
    (s) => new Map([...s].filter(([id]) => incomeIds.has(id)))
  );
  const showSplit = hasCommercial(billed);
  if (showSplit) attachBreakdown(income.rows, billed);
  const sumOf = (s: UsageSplit, part: "residential" | "commercial") => [...s.values()].reduce((a, v) => a.plus(v[part]), ZERO);
  return {
    periods,
    /** Billed income (maintenance and interest on bills) by usage of the unit, per period. */
    unitUsageSplit: showSplit
      ? { residential: billed.map((s) => fmt(sumOf(s, "residential"))), commercial: billed.map((s) => fmt(sumOf(s, "commercial"))) }
      : null,
    income: { rows: income.rows, totals: income.totals.map(fmt) },
    expenditure: { rows: expenditure.rows, totals: expenditure.totals.map(fmt) },
    surplus: surplus.map(fmt),
  };
}

// ================================================================== receivables / payables

/**
 * Flat-wise receivables as on a date from the flat dimension: dues (flat-dimension asset ledgers such
 * as Maintenance / Interest Receivable) less advances (flat-dimension liability ledgers), plus
 * payments residents have submitted that are still awaiting verification (shown separately; they
 * are NOT deducted, because they are not yet received in the books).
 */
export async function receivablesSchedule(params: { societyId: string; asOf: string }) {
  assertDate(params.asOf, "asOf");
  const rows = await q(sql`
    SELECT f.id, f.flat_number, w.name AS wing_name, b.name AS building_name,
      (SELECT r.full_name FROM flat_occupancies o JOIN residents r ON r.society_id = o.society_id AND r.id = o.resident_id
        WHERE o.society_id = f.society_id AND o.flat_id = f.id AND o.occupancy_type = 'primary_owner'
          AND o.start_date <= ${params.asOf} AND (o.end_date IS NULL OR o.end_date >= ${params.asOf})
        ORDER BY o.is_primary DESC, o.start_date LIMIT 1) AS owner_name,
      COALESCE(x.dues, 0) AS dues, COALESCE(x.advances, 0) AS advances,
      COALESCE(pv.amount, 0) AS pending_amount, COALESCE(pv.n, 0) AS pending_count
    FROM flats f
    LEFT JOIN wings w ON w.society_id = f.society_id AND w.id = f.wing_id
    LEFT JOIN buildings b ON b.society_id = f.society_id AND b.id = f.building_id
    LEFT JOIN (
      SELECT l.flat_id,
        SUM(l.debit - l.credit) FILTER (WHERE a.account_type = 'asset') AS dues,
        SUM(l.credit - l.debit) FILTER (WHERE a.account_type = 'liability') AS advances
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
      WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED} AND l.flat_id IS NOT NULL
        AND l.entry_date <= ${params.asOf}
      GROUP BY l.flat_id
    ) x ON x.flat_id = f.id
    LEFT JOIN (
      SELECT flat_id, SUM(amount) AS amount, COUNT(*)::int AS n FROM payments
      WHERE society_id = ${params.societyId} AND status = 'pending_verification' AND payment_date <= ${params.asOf}
      GROUP BY flat_id
    ) pv ON pv.flat_id = f.id
    WHERE f.society_id = ${params.societyId}
    ORDER BY b.name NULLS FIRST, w.name NULLS FIRST, f.flat_number`);
  const out = rows
    .map((r) => {
      const dues = m(r.dues);
      const adv = m(r.advances);
      return {
        flatId: String(r.id),
        flatNumber: String(r.flat_number),
        wing: (r.wing_name as string | null) ?? null,
        building: (r.building_name as string | null) ?? null,
        ownerName: (r.owner_name as string | null) ?? null,
        dues: fmt(dues),
        advances: fmt(adv),
        netOutstanding: fmt(dues.minus(adv)),
        pendingVerificationAmount: fmt(m(r.pending_amount)),
        pendingVerificationCount: Number(r.pending_count),
      };
    })
    .filter((r) => !(money(r.dues).isZero() && money(r.advances).isZero() && r.pendingVerificationCount === 0));
  // Control totals straight from the general ledger, so any subledger gap is visible.
  const [gl] = await q(sql`
    SELECT COALESCE(SUM(l.debit - l.credit) FILTER (WHERE a.account_type = 'asset'), 0) AS dues,
           COALESCE(SUM(l.credit - l.debit) FILTER (WHERE a.account_type = 'liability'), 0) AS advances
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED} AND a.requires_flat
      AND l.entry_date <= ${params.asOf}`);
  const totals = {
    dues: fmt(sumMoney(out.map((r) => money(r.dues)))),
    advances: fmt(sumMoney(out.map((r) => money(r.advances)))),
    netOutstanding: fmt(sumMoney(out.map((r) => money(r.netOutstanding)))),
    pendingVerificationAmount: fmt(sumMoney(out.map((r) => money(r.pendingVerificationAmount)))),
  };
  return {
    asOf: params.asOf,
    rows: out,
    totals,
    ledgerControl: { dues: fmt(m(gl.dues)), advances: fmt(m(gl.advances)) },
    reconciled: money(totals.dues).equals(m(gl.dues)) && money(totals.advances).equals(m(gl.advances)),
  };
}

/**
 * Vendor-wise payables as on a date from the vendor dimension (positive = payable, negative =
 * advance paid), with unpaid approved bills aged by due date. Bills and payments after `asOf`
 * are ignored, so the schedule can be produced for any past date.
 */
export async function payablesSchedule(params: { societyId: string; asOf: string }) {
  assertDate(params.asOf, "asOf");
  const rows = await q(sql`
    SELECT v.id, v.code, v.name, v.is_active, COALESCE(x.net, 0) AS payable
    FROM vendors v
    LEFT JOIN (
      SELECT l.vendor_id, SUM(l.credit - l.debit) AS net
      FROM journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
      WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED} AND l.vendor_id IS NOT NULL
        AND l.entry_date <= ${params.asOf}
      GROUP BY l.vendor_id
    ) x ON x.vendor_id = v.id
    WHERE v.society_id = ${params.societyId}
    ORDER BY v.name`);
  const bills = await q(sql`
    SELECT b.vendor_id, (${params.asOf}::date - COALESCE(b.due_date, b.bill_date)) AS days,
           b.total_amount - COALESCE((
             SELECT SUM(a.amount) FROM vendor_payment_allocations a
             JOIN vendor_payments p ON p.society_id = a.society_id AND p.id = a.vendor_payment_id
             WHERE a.society_id = b.society_id AND a.bill_id = b.id AND p.payment_date <= ${params.asOf}
               AND (a.reversed_at IS NULL OR p.reversal_journal_entry_id IS NOT NULL AND (
                 SELECT re.entry_date FROM journal_entries re
                  WHERE re.society_id = p.society_id AND re.id = p.reversal_journal_entry_id) > ${params.asOf})
           ), 0) AS outstanding
    FROM bills b
    WHERE b.society_id = ${params.societyId} AND b.bill_type = 'vendor_bill' AND b.journal_entry_id IS NOT NULL
      AND b.posting_date <= ${params.asOf}
      AND (b.cancellation_journal_entry_id IS NULL OR (
        SELECT ce.entry_date FROM journal_entries ce
         WHERE ce.society_id = b.society_id AND ce.id = b.cancellation_journal_entry_id) > ${params.asOf})`);
  type Bucket = "notDue" | "d0_30" | "d31_60" | "d61_90" | "d90plus";
  const aging = new Map<string, Record<Bucket, Decimal>>();
  for (const b of bills) {
    const out = m(b.outstanding);
    if (out.lte(0)) continue;
    const d = Number(b.days);
    const k: Bucket = d <= 0 ? "notDue" : d <= 30 ? "d0_30" : d <= 60 ? "d31_60" : d <= 90 ? "d61_90" : "d90plus";
    const v = String(b.vendor_id);
    if (!aging.has(v)) aging.set(v, { notDue: ZERO, d0_30: ZERO, d31_60: ZERO, d61_90: ZERO, d90plus: ZERO });
    aging.get(v)![k] = aging.get(v)![k].plus(out);
  }
  const out = rows
    .map((r) => {
      const a = aging.get(String(r.id));
      const unpaid = a ? sumMoney(Object.values(a)) : ZERO;
      return {
        vendorId: String(r.id),
        code: String(r.code),
        name: String(r.name),
        isActive: Boolean(r.is_active),
        payable: fmt(m(r.payable)),
        unpaidBills: fmt(unpaid),
        notDue: fmt(a?.notDue ?? ZERO),
        d0_30: fmt(a?.d0_30 ?? ZERO),
        d31_60: fmt(a?.d31_60 ?? ZERO),
        d61_90: fmt(a?.d61_90 ?? ZERO),
        d90plus: fmt(a?.d90plus ?? ZERO),
      };
    })
    .filter((r) => !(money(r.payable).isZero() && money(r.unpaidBills).isZero()));
  const sum = (k: keyof (typeof out)[number]) => fmt(sumMoney(out.map((r) => money(String(r[k])))));
  const [gl] = await q(sql`
    SELECT COALESCE(SUM(l.credit - l.debit), 0) AS net
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED} AND a.requires_vendor
      AND l.entry_date <= ${params.asOf}`);
  const totals = {
    payable: sum("payable"),
    unpaidBills: sum("unpaidBills"),
    notDue: sum("notDue"),
    d0_30: sum("d0_30"),
    d31_60: sum("d31_60"),
    d61_90: sum("d61_90"),
    d90plus: sum("d90plus"),
  };
  return {
    asOf: params.asOf,
    rows: out,
    totals,
    ledgerControl: fmt(m(gl.net)),
    reconciled: money(totals.payable).equals(m(gl.net)),
  };
}

