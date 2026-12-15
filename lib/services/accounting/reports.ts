import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, sumMoney } from "@/lib/accounting/money";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { NORMAL_BALANCE, type AccountType } from "@/lib/accounting/coa-template";
import { excludeClosingFrom } from "@/lib/services/reports/common";

/**
 * Every figure here is derived from journal_lines (the single source of truth).
 * No balance tables exist or are consulted. Entries with status 'posted' and 'reversed'
 * both count: a reversed entry and its mirror reversal net to zero in the ledger.
 */
const COUNTED = sql`('posted','reversed')`;

function assertDate(v: string | undefined | null, name: string) {
  if (v && !isValidIsoDate(v)) {
    throw new AccountingError(`${name} must be a valid YYYY-MM-DD date`, "INVALID_DATE", 400);
  }
}

type Row = Record<string, unknown>;
async function q(query: SQL): Promise<Row[]> {
  const res = await db.execute(query);
  return res.rows as Row[];
}

// ---------------------------------------------------------------- Trial balance
export interface TrialBalanceRow {
  accountId: string;
  code: string;
  name: string;
  accountType: AccountType;
  openingDebit: string;
  openingCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingDebit: string;
  closingCredit: string;
}

/**
 * Trial balance as on `asOf` (with opening / period columns when `from` is given). Accounts with no
 * balance and no movement are left out, unless `includeZero` is set: then every active ledger of the
 * chart is listed, with 0, as the printed report does.
 */
export async function trialBalance(params: { societyId: string; asOf: string; from?: string; includeZero?: boolean }) {
  assertDate(params.asOf, "asOf");
  assertDate(params.from, "from");
  const from = params.from ?? "0001-01-01";
  const rows = await q(sql`
    SELECT a.id, a.code, a.name, a.account_type, a.is_group, a.is_active,
      COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.entry_date < ${from}), 0) AS opening_net,
      COALESCE(SUM(l.debit)  FILTER (WHERE l.entry_date >= ${from}), 0) AS period_debit,
      COALESCE(SUM(l.credit) FILTER (WHERE l.entry_date >= ${from}), 0) AS period_credit
    FROM chart_of_accounts a
    LEFT JOIN (
      journal_lines l
      JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
        AND e.status IN ${COUNTED}
        -- the year-end closing entry counts only after the day it is dated (see reports/common)
        AND ${excludeClosingFrom(sql`e`, params.asOf)}
    ) ON l.society_id = a.society_id AND l.account_id = a.id AND l.entry_date <= ${params.asOf}
    WHERE a.society_id = ${params.societyId}
    GROUP BY a.id, a.code, a.name, a.account_type, a.is_group, a.is_active
    ORDER BY a.code`);

  const split = (net: ReturnType<typeof money>) =>
    net.gte(0) ? { dr: fmt(net), cr: "0.00" } : { dr: "0.00", cr: fmt(net.neg()) };

  // Ledgers listed even at 0 when includeZero is set: active, postable accounts.
  const keepZero = new Set(
    params.includeZero ? rows.filter((r) => !r.is_group && r.is_active !== false).map((r) => String(r.id)) : []
  );
  const out: TrialBalanceRow[] = rows
    .map((r) => {
      const opening = money(String(r.opening_net));
      const pd = money(String(r.period_debit));
      const pc = money(String(r.period_credit));
      const closing = opening.plus(pd).minus(pc);
      const o = split(opening);
      const c = split(closing);
      return {
        accountId: String(r.id),
        code: String(r.code),
        name: String(r.name),
        accountType: r.account_type as AccountType,
        openingDebit: o.dr,
        openingCredit: o.cr,
        periodDebit: fmt(pd),
        periodCredit: fmt(pc),
        closingDebit: c.dr,
        closingCredit: c.cr,
      };
    })
    // hide accounts that net to nothing and had no movement (all ledgers are kept with includeZero)
    .filter(
      (r) =>
        keepZero.has(r.accountId) ||
        !(
          money(r.closingDebit).isZero() &&
          money(r.closingCredit).isZero() &&
          money(r.periodDebit).isZero() &&
          money(r.periodCredit).isZero() &&
          money(r.openingDebit).isZero() &&
          money(r.openingCredit).isZero()
        )
    );

  const totals = {
    openingDebit: fmt(sumMoney(out.map((r) => money(r.openingDebit)))),
    openingCredit: fmt(sumMoney(out.map((r) => money(r.openingCredit)))),
    periodDebit: fmt(sumMoney(out.map((r) => money(r.periodDebit)))),
    periodCredit: fmt(sumMoney(out.map((r) => money(r.periodCredit)))),
    closingDebit: fmt(sumMoney(out.map((r) => money(r.closingDebit)))),
    closingCredit: fmt(sumMoney(out.map((r) => money(r.closingCredit)))),
  };
  return {
    asOf: params.asOf,
    from: params.from ?? null,
    rows: out,
    totals,
    isBalanced: money(totals.closingDebit).equals(money(totals.closingCredit)),
  };
}

// ---------------------------------------------------------------- Ledgers
export interface LedgerFilter {
  societyId: string;
  accountId?: string;
  flatId?: string;
  vendorId?: string;
  fundId?: string;
  from?: string;
  to: string;
  limit?: number;
}

export async function ledgerStatement(f: LedgerFilter) {
  if (!f.accountId && !f.flatId && !f.vendorId && !f.fundId) {
    throw new AccountingError("Provide accountId and/or a flat/vendor/fund filter", "FILTER_REQUIRED", 400);
  }
  assertDate(f.from, "from");
  assertDate(f.to, "to");
  const from = f.from ?? "0001-01-01";
  const limit = Math.min(Math.max(f.limit ?? 1000, 1), 5000);

  const filters: SQL[] = [sql`l.society_id = ${f.societyId}`, sql`e.status IN ${COUNTED}`];
  if (f.accountId) filters.push(sql`l.account_id = ${f.accountId}`);
  if (f.flatId) filters.push(sql`l.flat_id = ${f.flatId}`);
  if (f.vendorId) filters.push(sql`l.vendor_id = ${f.vendorId}`);
  if (f.fundId) filters.push(sql`l.fund_id = ${f.fundId}`);
  const where = sql.join(filters, sql` AND `);

  const [agg] = await q(sql`
    SELECT
      COALESCE(SUM(l.debit - l.credit) FILTER (WHERE l.entry_date < ${from}), 0) AS opening_net,
      COALESCE(SUM(l.debit)  FILTER (WHERE l.entry_date >= ${from} AND l.entry_date <= ${f.to}), 0) AS total_debit,
      COALESCE(SUM(l.credit) FILTER (WHERE l.entry_date >= ${from} AND l.entry_date <= ${f.to}), 0) AS total_credit
    FROM journal_lines l JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    WHERE ${where}`);

  const lines = await q(sql`
    SELECT l.id, l.line_number, l.entry_date, l.debit, l.credit, l.narration,
           l.account_id, a.code AS account_code, a.name AS account_name,
           l.flat_id, l.vendor_id, l.fund_id,
           e.id AS entry_id, e.voucher_number, e.description, e.source_type, e.status
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    WHERE ${where} AND l.entry_date >= ${from} AND l.entry_date <= ${f.to}
    ORDER BY l.entry_date, e.posted_at, e.voucher_number, l.line_number
    LIMIT ${limit + 1}`);

  const truncated = lines.length > limit;
  const shown = truncated ? lines.slice(0, limit) : lines;
  let running = money(String(agg.opening_net));
  const side = (n: ReturnType<typeof money>) => (n.isNegative() ? "Cr" : "Dr");
  const entries = shown.map((r) => {
    running = running.plus(money(String(r.debit))).minus(money(String(r.credit)));
    return {
      lineId: String(r.id),
      entryId: String(r.entry_id),
      voucherNumber: String(r.voucher_number),
      entryDate: String(r.entry_date).slice(0, 10),
      description: String(r.description),
      narration: (r.narration as string | null) ?? null,
      sourceType: String(r.source_type),
      entryStatus: String(r.status),
      accountId: String(r.account_id),
      accountCode: String(r.account_code),
      accountName: String(r.account_name),
      flatId: (r.flat_id as string | null) ?? null,
      vendorId: (r.vendor_id as string | null) ?? null,
      fundId: (r.fund_id as string | null) ?? null,
      debit: fmt(money(String(r.debit))),
      credit: fmt(money(String(r.credit))),
      // signed running balance, debit-positive; side tells Dr/Cr
      balance: fmt(running.abs()),
      balanceSide: side(running),
    };
  });

  const opening = money(String(agg.opening_net));
  const closing = opening.plus(money(String(agg.total_debit))).minus(money(String(agg.total_credit)));
  return {
    from: f.from ?? null,
    to: f.to,
    opening: { amount: fmt(opening.abs()), side: side(opening) },
    totalDebit: fmt(money(String(agg.total_debit))),
    totalCredit: fmt(money(String(agg.total_credit))),
    closing: { amount: fmt(closing.abs()), side: side(closing) },
    truncated,
    lines: entries,
  };
}

// ---------------------------------------------------------------- Dimension balances
export type Dimension = "flat" | "vendor" | "fund";
const DIM_COL: Record<Dimension, string> = { flat: "flat_id", vendor: "vendor_id", fund: "fund_id" };

/** Flat-wise outstanding / vendor payables / fund balances, derived from journal_lines. */
export async function dimensionBalances(params: {
  societyId: string;
  dimension: Dimension;
  asOf: string;
  accountId?: string;
  includeZero?: boolean;
}) {
  assertDate(params.asOf, "asOf");
  const col = sql.raw(`l.${DIM_COL[params.dimension]}`);
  const labelJoin =
    params.dimension === "flat"
      ? sql`JOIN flats d ON d.society_id = l.society_id AND d.id = l.flat_id`
      : params.dimension === "vendor"
        ? sql`JOIN vendors d ON d.society_id = l.society_id AND d.id = l.vendor_id`
        : sql`JOIN society_funds d ON d.society_id = l.society_id AND d.id = l.fund_id`;
  const labelCols =
    params.dimension === "flat"
      ? sql`d.flat_number AS code, d.flat_number AS name`
      : sql`d.code AS code, d.name AS name`;
  const labelGroup =
    params.dimension === "flat" ? sql`d.flat_number` : sql`d.code, d.name`;
  const accountFilter = params.accountId ? sql`AND l.account_id = ${params.accountId}` : sql``;

  const rows = await q(sql`
    SELECT ${col} AS dim_id, ${labelCols}, a.id AS account_id, a.code AS account_code, a.name AS account_name,
           COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit
    FROM journal_lines l
    JOIN journal_entries e ON e.society_id = l.society_id AND e.id = l.journal_entry_id
    JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
    ${labelJoin}
    WHERE l.society_id = ${params.societyId} AND e.status IN ${COUNTED}
      AND ${col} IS NOT NULL AND l.entry_date <= ${params.asOf} ${accountFilter}
    GROUP BY ${col}, ${labelGroup}, a.id, a.code, a.name
    ORDER BY code, a.code`);

  const mapped = rows.map((r) => {
    const net = money(String(r.debit)).minus(money(String(r.credit)));
    return {
      id: String(r.dim_id),
      code: String(r.code),
      name: String(r.name),
      accountId: String(r.account_id),
      accountCode: String(r.account_code),
      accountName: String(r.account_name),
      debit: fmt(money(String(r.debit))),
      credit: fmt(money(String(r.credit))),
      balance: fmt(net.abs()),
      balanceSide: net.isNegative() ? "Cr" : "Dr",
      _net: net,
    };
  });
  const filtered = params.includeZero ? mapped : mapped.filter((m) => !m._net.isZero());
  return {
    dimension: params.dimension,
    asOf: params.asOf,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    rows: filtered.map(({ _net, ...rest }) => rest),
  };
}

/**
 * Reconciliation invariant: for every control account, the sum of its dimension-wise
 * balances must equal its general-ledger balance. Any difference is flagged.
 */
export async function controlAccountReconciliation(params: { societyId: string; asOf: string }) {
  assertDate(params.asOf, "asOf");
  const out: Array<{
    accountId: string;
    code: string;
    name: string;
    dimension: Dimension;
    glBalance: string;
    subledgerTotal: string;
    difference: string;
    ok: boolean;
  }> = [];
  for (const dim of ["flat", "vendor", "fund"] as Dimension[]) {
    const flag = sql.raw(`a.requires_${dim}`);
    const col = sql.raw(`l.${DIM_COL[dim]}`);
    const rows = await q(sql`
      SELECT a.id, a.code, a.name,
        COALESCE(SUM(l.debit - l.credit), 0) AS gl_net,
        COALESCE(SUM(l.debit - l.credit) FILTER (WHERE ${col} IS NOT NULL), 0) AS sub_net
      FROM chart_of_accounts a
      LEFT JOIN (
        SELECT jl.* FROM journal_lines jl
        JOIN journal_entries je ON je.society_id = jl.society_id AND je.id = jl.journal_entry_id
        WHERE je.status IN ${COUNTED} AND jl.entry_date <= ${params.asOf}
      ) l ON l.society_id = a.society_id AND l.account_id = a.id
      WHERE a.society_id = ${params.societyId} AND ${flag}
      GROUP BY a.id, a.code, a.name ORDER BY a.code`);
    for (const r of rows) {
      const gl = money(String(r.gl_net));
      const sub = money(String(r.sub_net));
      out.push({
        accountId: String(r.id),
        code: String(r.code),
        name: String(r.name),
        dimension: dim,
        glBalance: fmt(gl),
        subledgerTotal: fmt(sub),
        difference: fmt(gl.minus(sub)),
        ok: gl.equals(sub),
      });
    }
  }
  return { asOf: params.asOf, rows: out, allReconciled: out.every((r) => r.ok) };
}

// ---------------------------------------------------------------- Journal register
export async function journalRegister(params: {
  societyId: string;
  from?: string;
  to?: string;
  sourceType?: string;
  status?: string;
  withLines?: boolean;
  limit?: number;
  offset?: number;
}) {
  assertDate(params.from, "from");
  assertDate(params.to, "to");
  const limit = Math.min(Math.max(params.limit ?? 100, 1), 500);
  const offset = Math.max(params.offset ?? 0, 0);
  const filters: SQL[] = [sql`e.society_id = ${params.societyId}`];
  if (params.from) filters.push(sql`e.entry_date >= ${params.from}`);
  if (params.to) filters.push(sql`e.entry_date <= ${params.to}`);
  if (params.sourceType) filters.push(sql`e.source_type = ${params.sourceType}`);
  if (params.status) filters.push(sql`e.status = ${params.status}`);
  const where = sql.join(filters, sql` AND `);

  const entries = await q(sql`
    SELECT e.*, (SELECT COALESCE(SUM(debit),0) FROM journal_lines l WHERE l.society_id = e.society_id AND l.journal_entry_id = e.id) AS total
    FROM journal_entries e WHERE ${where}
    ORDER BY e.entry_date DESC, e.posted_at DESC, e.voucher_number DESC
    LIMIT ${limit} OFFSET ${offset}`);
  const [{ n }] = await q(sql`SELECT COUNT(*)::int AS n FROM journal_entries e WHERE ${where}`);

  let linesByEntry = new Map<string, Row[]>();
  if (params.withLines && entries.length) {
    const ids = entries.map((e) => String(e.id));
    const lines = await q(sql`
      SELECT l.*, a.code AS account_code, a.name AS account_name
      FROM journal_lines l JOIN chart_of_accounts a ON a.society_id = l.society_id AND a.id = l.account_id
      WHERE l.society_id = ${params.societyId} AND l.journal_entry_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
      ORDER BY l.journal_entry_id, l.line_number`);
    linesByEntry = new Map();
    for (const l of lines) {
      const k = String(l.journal_entry_id);
      linesByEntry.set(k, [...(linesByEntry.get(k) ?? []), l]);
    }
  }
  return {
    total: Number(n),
    limit,
    offset,
    entries: entries.map((e) => ({
      id: String(e.id),
      voucherNumber: String(e.voucher_number),
      voucherSeries: String(e.voucher_series),
      entryDate: String(e.entry_date).slice(0, 10),
      description: String(e.description),
      sourceType: String(e.source_type),
      sourceId: (e.source_id as string | null) ?? null,
      status: String(e.status),
      reversedEntryId: (e.reversed_entry_id as string | null) ?? null,
      createdByUserId: (e.created_by_user_id as string | null) ?? null,
      postedAt: e.posted_at,
      total: fmt(money(String(e.total))),
      ...(params.withLines
        ? {
            lines: (linesByEntry.get(String(e.id)) ?? []).map((l) => ({
              lineNumber: Number(l.line_number),
              accountId: String(l.account_id),
              accountCode: String(l.account_code),
              accountName: String(l.account_name),
              debit: fmt(money(String(l.debit))),
              credit: fmt(money(String(l.credit))),
              narration: (l.narration as string | null) ?? null,
              flatId: (l.flat_id as string | null) ?? null,
              vendorId: (l.vendor_id as string | null) ?? null,
              fundId: (l.fund_id as string | null) ?? null,
            })),
          }
        : {}),
    })),
  };
}

/** Whole-ledger integrity check: any unbalanced entry (should be impossible) is reported. */
export async function ledgerIntegrityCheck(societyId: string) {
  const unbalanced = await q(sql`
    SELECT e.id, e.voucher_number, SUM(l.debit) AS d, SUM(l.credit) AS c
    FROM journal_entries e JOIN journal_lines l ON l.society_id = e.society_id AND l.journal_entry_id = e.id
    WHERE e.society_id = ${societyId}
    GROUP BY e.id, e.voucher_number HAVING SUM(l.debit) <> SUM(l.credit)`);
  const orphans = await q(sql`
    SELECT e.id, e.voucher_number FROM journal_entries e
    WHERE e.society_id = ${societyId}
      AND NOT EXISTS (SELECT 1 FROM journal_lines l WHERE l.society_id = e.society_id AND l.journal_entry_id = e.id)`);
  return {
    unbalancedEntries: unbalanced.map((r) => ({ id: String(r.id), voucherNumber: String(r.voucher_number) })),
    entriesWithoutLines: orphans.map((r) => ({ id: String(r.id), voucherNumber: String(r.voucher_number) })),
    ok: unbalanced.length === 0 && orphans.length === 0,
  };
}

export { NORMAL_BALANCE };
