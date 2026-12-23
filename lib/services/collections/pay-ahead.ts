import type Decimal from "decimal.js";
import { and, asc, eq, sql } from "drizzle-orm";
import { maintenanceHeads } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { fmt, money, ZERO } from "@/lib/accounting/money";
import type { DbOrTx } from "@/lib/services/accounting/types";
import { getBillingCycle } from "./billing-frequency";
import { getFlatLabels, getSystemAccounts, todayIst, type SystemAccounts } from "./common";
import { loadChargeContext, monthlyLines } from "./flat-charge";
import { fromMonthIndex, monthIndexOfDate, monthLabelOf, periodLabel, periodStart } from "./period";

/**
 * How far each flat has paid, and what paying ahead costs. Nothing here is stored: it all comes from
 * the ledger, the bills and the current charge heads. Money paid ahead is an ordinary payment kept
 * in the flat's advance; bills use it up as they are made.
 */

export interface OpenBill {
  /** First month the bill covers (month index). */
  start: number;
  /** Extra bills are owed, but do not move "paid up to". */
  regular: boolean;
  due: Decimal;
}

export interface StandingInput {
  /** Maintenance + interest receivable less advance (negative = in credit). */
  net: Decimal;
  advance: Decimal;
  /** Dues no bill explains (opening balance). */
  opening: Decimal;
  /** Unpaid bills, in the order payments settle them. */
  open: OpenBill[];
  /** First and last month covered by live regular bills (null = never billed). */
  firstBilled: number | null;
  lastBilled: number | null;
  /** Where billing starts for a flat never billed: this period, or earlier if the society is behind. */
  currentPeriodStart: number;
  /** What the flat pays ahead for one month; null when it cannot be worked out. */
  monthly: Decimal | null;
}

export interface Standing {
  /** Last month fully paid for (month index); null = nothing to say yet, or old dues are pending. */
  paidUpTo: number | null;
  /** Last month already billed (or the month before the current period, if never billed). */
  billedUpTo: number;
  /** Whole future months the flat's credit covers. */
  monthsAhead: number;
  /** Credit left over after those months. */
  remainder: Decimal;
}

/** Pure. */
export function flatStanding(i: StandingInput): Standing {
  const billedUpTo = i.lastBilled ?? i.currentPeriodStart - 1;
  if (i.net.gt(0)) {
    // Use the advance on the oldest dues first; the first regular bill it cannot cover is unpaid.
    let pool = i.advance.minus(i.opening);
    if (pool.lt(0)) return { paidUpTo: null, billedUpTo, monthsAhead: 0, remainder: ZERO };
    let unpaid: number | null = null;
    for (const b of i.open) {
      pool = pool.minus(b.due);
      if (pool.lt(0)) {
        if (b.regular) {
          unpaid = unpaid === null ? b.start : Math.min(unpaid, b.start);
        }
        pool = ZERO;
      }
    }
    const last = unpaid === null ? i.lastBilled : unpaid - 1;
    return { paidUpTo: last !== null && i.firstBilled !== null && last >= i.firstBilled ? last : null, billedUpTo, monthsAhead: 0, remainder: ZERO };
  }
  const credit = i.net.negated();
  const monthsAhead = i.monthly?.gt(0) ? credit.dividedToIntegerBy(i.monthly).toNumber() : 0;
  return {
    paidUpTo: i.lastBilled !== null || monthsAhead > 0 ? billedUpTo + monthsAhead : null,
    billedUpTo,
    monthsAhead,
    remainder: i.monthly?.gt(0) ? credit.minus(i.monthly.times(monthsAhead)) : credit,
  };
}

export interface FlatAccount extends StandingInput {
  /** The society has never made a regular bill. */
  societyNeverBilled: boolean;
  standing: Standing;
  /** The part of `monthly` the full-year discount applies to. */
  eligibleMonthly: Decimal;
  /** Why the monthly amount is not known. */
  problem: string | null;
}

/** Everything about paying ahead for the given flats (all flats when omitted). */
export async function loadFlatAccounts(
  conn: DbOrTx,
  societyId: string,
  flatIds?: string[],
  opts: { acc?: SystemAccounts; today?: string } = {}
): Promise<Map<string, FlatAccount>> {
  const acc = opts.acc ?? (await getSystemAccounts(conn, societyId));
  const only = (col: string) =>
    flatIds ? sql`AND ${sql.raw(col)} IN (${sql.join(flatIds.map((f) => sql`${f}`), sql`, `)})` : sql``;
  if (flatIds && !flatIds.length) return new Map();

  const labels = await getFlatLabels(conn, societyId, flatIds);
  const heads = await conn
    .select()
    .from(maintenanceHeads)
    .where(and(eq(maintenanceHeads.societyId, societyId), eq(maintenanceHeads.isActive, true), eq(maintenanceHeads.payAhead, true)))
    .orderBy(asc(maintenanceHeads.displayOrder), asc(maintenanceHeads.code));
  const charges = await loadChargeContext(conn, societyId, heads);
  const cycle = await getBillingCycle(conn, societyId);
  const thisPeriod = periodStart(monthIndexOfDate(opts.today ?? todayIst()), cycle.frequency, cycle.fyStartMonth);

  const balances = await conn.execute(sql`
    SELECT flat_id,
           SUM(debit - credit) FILTER (WHERE account_id <> ${acc.member_advances})::text AS due,
           SUM(credit - debit) FILTER (WHERE account_id = ${acc.member_advances})::text AS advance
    FROM journal_lines
    WHERE society_id = ${societyId} AND flat_id IS NOT NULL ${only("flat_id")}
      AND account_id IN (${acc.maintenance_receivable}, ${acc.interest_receivable}, ${acc.member_advances})
      AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.society_id = journal_lines.society_id AND je.id = journal_lines.journal_entry_id AND je.status IN ('posted','reversed'))
    GROUP BY flat_id`);
  const covered = await conn.execute(sql`
    SELECT flat_id, MIN(billing_year * 12 + billing_month - 1)::int AS first,
           MAX(billing_year * 12 + billing_month - 1 + period_months - 1)::int AS last
    FROM maintenance_demands
    WHERE society_id = ${societyId} AND status = 'posted' AND demand_type = 'regular' ${only("flat_id")}
    GROUP BY flat_id`);
  // A flat not billed yet will be billed from where the society has reached, not from today.
  const reached = await conn.execute(sql`
    SELECT MAX(billing_year * 12 + billing_month - 1 + period_months - 1)::int AS last
    FROM maintenance_demands WHERE society_id = ${societyId} AND status = 'posted' AND demand_type = 'regular'`);
  const societyLast = (reached.rows[0] as { last: number | null }).last;
  const currentPeriodStart = societyLast === null ? thisPeriod : Math.min(thisPeriod, societyLast + 1);
  // Same order as payments settle them (see allocation.ts).
  const open = await conn.execute(sql`
    SELECT d.flat_id, (d.billing_year * 12 + d.billing_month - 1)::int AS start, d.demand_type,
           (d.total_amount - COALESCE(p.paid, 0))::text AS due
    FROM maintenance_demands d
    LEFT JOIN (
      SELECT demand_id, SUM(allocated_amount) AS paid FROM payment_allocations
      WHERE society_id = ${societyId} AND reversed_at IS NULL AND demand_id IS NOT NULL GROUP BY demand_id
    ) p ON p.demand_id = d.id
    WHERE d.society_id = ${societyId} AND d.status = 'posted' ${only("d.flat_id")}
      AND d.total_amount - COALESCE(p.paid, 0) > 0
    ORDER BY d.bill_date, d.demand_number`);

  const bal = new Map((balances.rows as Array<{ flat_id: string; due: string | null; advance: string | null }>).map((r) => [r.flat_id, r]));
  const cov = new Map((covered.rows as Array<{ flat_id: string; first: number; last: number }>).map((r) => [r.flat_id, r]));
  const openBy = new Map<string, OpenBill[]>();
  for (const r of open.rows as Array<{ flat_id: string; start: number; demand_type: string; due: string }>) {
    const list = openBy.get(r.flat_id) ?? [];
    list.push({ start: r.start, regular: r.demand_type === "regular", due: money(r.due) });
    openBy.set(r.flat_id, list);
  }

  const out = new Map<string, FlatAccount>();
  for (const f of labels) {
    const due = money(bal.get(f.id)?.due ?? "0");
    const advance = money(bal.get(f.id)?.advance ?? "0");
    const bills = openBy.get(f.id) ?? [];
    const opening = due.minus(bills.reduce((s, b) => s.plus(b.due), ZERO));
    const { lines, problem } = monthlyLines(charges, f);
    const total = lines.reduce((s, l) => s.plus(money(l.amount)), ZERO);
    const input: StandingInput = {
      net: due.minus(advance),
      advance,
      opening: opening.gt(0) ? opening : ZERO,
      open: bills,
      firstBilled: cov.get(f.id)?.first ?? null,
      lastBilled: cov.get(f.id)?.last ?? null,
      currentPeriodStart,
      monthly: problem || total.lte(0) ? null : total,
    };
    out.set(f.id, {
      ...input,
      societyNeverBilled: societyLast === null,
      standing: flatStanding(input),
      eligibleMonthly: lines.filter((l) => l.head.yearDiscount).reduce((s, l) => s.plus(money(l.amount)), ZERO),
      problem: problem ?? (total.lte(0) ? "No monthly charges are set for this flat" : null),
    });
  }
  return out;
}

/** flat -> "March 2028", or null. */
export async function paidUpToLabels(conn: DbOrTx, societyId: string): Promise<Map<string, string | null>> {
  const accounts = await loadFlatAccounts(conn, societyId);
  return new Map([...accounts].map(([id, a]) => [id, a.standing.paidUpTo === null ? null : monthLabelOf(a.standing.paidUpTo)]));
}

// ---------------------------------------------------------------------------------------------
// Full-year discount: how much, and is it earned (pure)
// ---------------------------------------------------------------------------------------------

export type DiscountType = "percent" | "fixed" | "months_free";
export interface OfferTerms {
  startsOn: string;
  lastPaymentDate: string;
  discountType: DiscountType;
  value: string;
}

export interface YearQuote {
  /** Charges of the year the discount is worked out on. */
  eligible: Decimal;
  discount: Decimal;
  /** Still to pay to have the whole year paid after the discount (zero or less = already earned). */
  toPay: Decimal;
  /** The same without the discount. */
  withoutDiscount: Decimal;
}

/**
 * The year is paid when all present dues, and every month up to the year's end not billed yet, are
 * covered by the flat's money plus the discount. null = no discount is possible for this flat.
 */
export function yearQuote(terms: OfferTerms, a: Pick<FlatAccount, "net" | "monthly" | "eligibleMonthly" | "firstBilled" | "standing" | "societyNeverBilled">): YearQuote | null {
  if (!a.monthly || a.eligibleMonthly.lte(0)) return null;
  const from = monthIndexOfDate(terms.startsOn);
  const to = from + 11;
  // Before the society's very first bill nothing says where billing starts, so the year means all of it.
  const billedUpTo = a.societyNeverBilled ? from - 1 : a.standing.billedUpTo;
  const toBill = Math.max(0, to - billedUpTo);
  // Months of this year the flat is charged for: all 12, or fewer when its first bill came later.
  const firstMonth = Math.max(from, a.firstBilled ?? billedUpTo + 1);
  const months = Math.max(0, to - firstMonth + 1);
  if (!months) return null;
  const eligible = a.eligibleMonthly.times(months);
  const value = money(terms.value);
  const raw =
    terms.discountType === "percent"
      ? eligible.times(value).dividedBy(100).toDecimalPlaces(2)
      : terms.discountType === "months_free"
        ? a.eligibleMonthly.times(value)
        : value;
  const discount = raw.gt(eligible) ? eligible : raw;
  if (discount.lte(0)) return null;
  const withoutDiscount = a.net.plus(a.monthly.times(toBill));
  return { eligible, discount, toPay: withoutDiscount.minus(discount), withoutDiscount };
}

export const PAY_AHEAD_MONTHS = [3, 6, 12] as const;

export interface PayAheadView {
  paidUpTo: string | null;
  /** One month's charges paid ahead; null when they cannot be worked out (`problem` says why). */
  monthly: string | null;
  problem: string | null;
  /** Present dues are included in every amount. */
  duesIncluded: string;
  options: Array<{ months: number; amount: string; paidUpTo: string }>;
  yearOffer: null | {
    yearLabel: string;
    lastPaymentDate: string;
    discount: string;
    fullAmount: string;
    amount: string;
    /** The year has not begun: the discount is added with its first bill. */
    startsLater: boolean;
  };
  /** Discounts this flat already has. */
  discounts: Array<{ yearLabel: string; amount: string }>;
}

export function yearLabelOf(startsOn: string): string {
  const { year, month } = fromMonthIndex(monthIndexOfDate(startsOn));
  return periodLabel(year, month, 12);
}

/** What one flat can pay ahead today. */
export async function payAheadView(conn: DbOrTx, societyId: string, flatId: string): Promise<PayAheadView> {
  const today = todayIst();
  const account = (await loadFlatAccounts(conn, societyId, [flatId], { today })).get(flatId);
  if (!account) throw new AccountingError("Flat not found", "NOT_FOUND", 404);
  const { frequency } = await getBillingCycle(conn, societyId);
  const { net, monthly, standing } = account;
  const dues = net.gt(0) ? net : ZERO;

  const options = monthly
    ? PAY_AHEAD_MONTHS.filter((m) => m % frequency === 0).map((months) => ({
        months,
        amount: fmt(dues.plus(monthly.times(months)).minus(standing.remainder)),
        paidUpTo: monthLabelOf(standing.billedUpTo + standing.monthsAhead + months),
      }))
    : [];

  const res = await conn.execute(sql`
    SELECT o.starts_on::text AS starts_on, o.last_payment_date::text AS last_payment_date, o.discount_type, o.value::text AS value,
           o.is_active, d.amount::text AS given
    FROM maintenance_year_offers o
    LEFT JOIN maintenance_year_discounts d
      ON d.society_id = o.society_id AND d.offer_id = o.id AND d.flat_id = ${flatId} AND d.reversed_at IS NULL
    WHERE o.society_id = ${societyId}
    ORDER BY o.starts_on`);
  const offers = res.rows as Array<{ starts_on: string; last_payment_date: string; discount_type: DiscountType; value: string; is_active: boolean; given: string | null }>;
  const open = offers.find((o) => o.is_active && !o.given && o.last_payment_date >= today);
  let yearOffer: PayAheadView["yearOffer"] = null;
  if (open) {
    const terms: OfferTerms = { startsOn: open.starts_on, lastPaymentDate: open.last_payment_date, discountType: open.discount_type, value: open.value };
    const q = yearQuote(terms, account);
    if (q && q.toPay.gt(0)) {
      yearOffer = {
        yearLabel: yearLabelOf(open.starts_on),
        lastPaymentDate: open.last_payment_date,
        discount: fmt(q.discount),
        fullAmount: fmt(q.withoutDiscount),
        amount: fmt(q.toPay),
        startsLater: open.starts_on > today,
      };
    }
  }
  return {
    paidUpTo: standing.paidUpTo === null ? null : monthLabelOf(standing.paidUpTo),
    monthly: monthly ? fmt(monthly) : null,
    problem: account.problem,
    duesIncluded: fmt(dues),
    options,
    yearOffer,
    discounts: offers.filter((o) => o.given).map((o) => ({ yearLabel: yearLabelOf(o.starts_on), amount: o.given! })),
  };
}
