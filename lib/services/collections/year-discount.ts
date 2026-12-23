import { randomUUID } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  chartOfAccounts,
  maintenanceYearDiscounts,
  maintenanceYearOffers,
  paymentAllocations,
  societySettings,
} from "@/db/schema";
import { AccountingError, isUniqueViolation } from "@/lib/accounting/errors";
import { isValidIsoDate } from "@/lib/accounting/dates";
import { fmt, money, parseMoney } from "@/lib/accounting/money";
import { postJournalEntry, reverseJournalEntry } from "@/lib/services/accounting/posting";
import type { DbTx } from "@/lib/services/accounting/types";
import { getFlatLabels, todayIst, type SystemAccounts } from "./common";
import { loadFlatAccounts, yearLabelOf, yearQuote, type DiscountType } from "./pay-ahead";
import { applyAdvancesForFlatInTx, type Payment } from "./payments";

/**
 * Optional discount for paying a whole year (off unless the society adds an offer for that year).
 *
 * Bills stay at their full amount. When a flat's money, received by the offer's last date, covers
 * all its dues and every month to the year's end less the discount, the discount is credited to the
 * flat's advance: Dr Discount allowed / Cr Member Advances. It is worked out again from the ledger
 * each time, so it does not matter how the money came (cash, UPI, online) or in how many payments.
 *
 * It is checked when a payment is confirmed, and when bills are made (for members who paid before
 * the year began, whose discount belongs to the new year's accounts).
 */

export const DISCOUNT_ACCOUNT_KEY = "discount_allowed";

/** The expense ledger discounts are booked to; created the first time a society adds an offer. */
async function ensureDiscountAccount(tx: DbTx, societyId: string): Promise<string> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"coa:" + societyId}, 0))`);
  const rows = await tx
    .select({
      id: chartOfAccounts.id,
      code: chartOfAccounts.code,
      key: chartOfAccounts.systemKey,
      type: chartOfAccounts.accountType,
      isGroup: chartOfAccounts.isGroup,
    })
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.societyId, societyId));
  const existing = rows.find((r) => r.key === DISCOUNT_ACCOUNT_KEY);
  if (existing) return existing.id;
  if (!rows.some((r) => r.key === "member_advances")) {
    throw new AccountingError("Set up accounting first: the discount is recorded in the accounts", "ACCOUNTING_NOT_SET_UP", 422);
  }
  const used = new Set(rows.map((r) => r.code));
  let n = 5109;
  while (used.has(String(n))) n++;
  const parent = rows.find((r) => r.code === "5000" && r.isGroup && r.type === "expense");
  const [created] = await tx
    .insert(chartOfAccounts)
    .values({
      societyId,
      code: String(n),
      name: "Discount allowed to members",
      accountType: "expense",
      parentAccountId: parent?.id ?? null,
      isSystemAccount: true,
      systemKey: DISCOUNT_ACCOUNT_KEY,
    })
    .returning({ id: chartOfAccounts.id });
  return created.id;
}

// ---------------------------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------------------------

export interface OfferInput {
  /** Calendar year the 12 months begin in (from the society's financial-year month). */
  startYear: number;
  lastPaymentDate: string;
  discountType: DiscountType;
  value: string | number;
  isActive?: boolean;
}

function checkTerms(startsOn: string, lastPaymentDate: string, discountType: DiscountType, rawValue: string | number) {
  const value = parseMoney(rawValue, "value");
  if (value.lte(0)) throw new AccountingError("The discount must be more than zero", "INVALID_DISCOUNT", 400);
  if (discountType === "percent" && value.gt(100)) throw new AccountingError("A percentage cannot be more than 100", "INVALID_DISCOUNT", 400);
  if (discountType === "months_free" && (!value.isInteger() || value.gt(11))) {
    throw new AccountingError("Months free must be a whole number from 1 to 11", "INVALID_DISCOUNT", 400);
  }
  if (!isValidIsoDate(lastPaymentDate)) throw new AccountingError("Last date must be YYYY-MM-DD", "INVALID_DATE", 400);
  const nextYear = `${Number(startsOn.slice(0, 4)) + 1}${startsOn.slice(4)}`;
  if (lastPaymentDate < startsOn || lastPaymentDate >= nextYear) {
    throw new AccountingError(`The last date to pay must be within ${yearLabelOf(startsOn)}`, "INVALID_DATE", 400);
  }
  return fmt(value);
}

export async function listOffers(societyId: string) {
  const [offers, given] = await Promise.all([
    db.select().from(maintenanceYearOffers).where(eq(maintenanceYearOffers.societyId, societyId)).orderBy(desc(maintenanceYearOffers.startsOn)),
    db
      .select()
      .from(maintenanceYearDiscounts)
      .where(eq(maintenanceYearDiscounts.societyId, societyId))
      .orderBy(desc(maintenanceYearDiscounts.createdAt)),
  ]);
  const labels = new Map((await getFlatLabels(db, societyId, [...new Set(given.map((g) => g.flatId))])).map((f) => [f.id, f.label]));
  return offers.map((o) => {
    const discounts = given
      .filter((g) => g.offerId === o.id)
      .map((g) => ({
        id: g.id,
        flatId: g.flatId,
        flatLabel: labels.get(g.flatId) ?? "",
        paymentId: g.paymentId,
        amount: g.amount,
        createdAt: g.createdAt,
        reversed: !!g.reversedAt,
      }));
    const live = discounts.filter((d) => !d.reversed);
    return {
      id: o.id,
      startsOn: o.startsOn,
      yearLabel: yearLabelOf(o.startsOn),
      lastPaymentDate: o.lastPaymentDate,
      discountType: o.discountType as DiscountType,
      value: o.value,
      isActive: o.isActive,
      open: o.isActive && o.lastPaymentDate >= todayIst(),
      discounts,
      givenCount: live.length,
      givenTotal: fmt(live.reduce((s, d) => s.plus(money(d.amount)), money(0))),
    };
  });
}

export async function createOffer(societyId: string, userId: string, input: OfferInput) {
  const [s] = await db
    .select({ m: societySettings.financialYearStartMonth })
    .from(societySettings)
    .where(eq(societySettings.societyId, societyId))
    .limit(1);
  const startsOn = `${input.startYear}-${String(s?.m ?? 4).padStart(2, "0")}-01`;
  const value = checkTerms(startsOn, input.lastPaymentDate, input.discountType, input.value);
  try {
    return await db.transaction(async (tx) => {
      await ensureDiscountAccount(tx, societyId);
      const [o] = await tx
        .insert(maintenanceYearOffers)
        .values({
          societyId,
          startsOn,
          lastPaymentDate: input.lastPaymentDate,
          discountType: input.discountType,
          value,
          isActive: input.isActive ?? true,
          createdByUserId: userId,
        })
        .returning();
      return o;
    });
  } catch (e) {
    if (isUniqueViolation(e, "maintenance_year_offers_society_year_uq")) {
      throw new AccountingError(`There is already a discount for ${yearLabelOf(startsOn)}. Edit that one`, "DUPLICATE", 409);
    }
    throw e;
  }
}

/** Changes apply to payments from now on; discounts already given keep their own terms. */
export async function updateOffer(societyId: string, offerId: string, patch: Partial<Omit<OfferInput, "startYear">>) {
  const where = and(eq(maintenanceYearOffers.societyId, societyId), eq(maintenanceYearOffers.id, offerId));
  return db.transaction(async (tx) => {
    const [o] = await tx.select().from(maintenanceYearOffers).where(where).for("update").limit(1);
    if (!o) throw new AccountingError("Discount not found", "NOT_FOUND", 404);
    const lastPaymentDate = patch.lastPaymentDate ?? o.lastPaymentDate;
    const discountType = patch.discountType ?? (o.discountType as DiscountType);
    const value = checkTerms(o.startsOn, lastPaymentDate, discountType, patch.value ?? o.value);
    const [u] = await tx
      .update(maintenanceYearOffers)
      .set({ lastPaymentDate, discountType, value, isActive: patch.isActive ?? o.isActive, updatedAt: new Date() })
      .where(where)
      .returning();
    return u;
  });
}

export async function deleteOffer(societyId: string, offerId: string) {
  return db.transaction(async (tx) => {
    const where = and(eq(maintenanceYearOffers.societyId, societyId), eq(maintenanceYearOffers.id, offerId));
    const [o] = await tx.select().from(maintenanceYearOffers).where(where).for("update").limit(1);
    if (!o) throw new AccountingError("Discount not found", "NOT_FOUND", 404);
    const [used] = await tx
      .select({ id: maintenanceYearDiscounts.id })
      .from(maintenanceYearDiscounts)
      .where(and(eq(maintenanceYearDiscounts.societyId, societyId), eq(maintenanceYearDiscounts.offerId, offerId)))
      .limit(1);
    if (used) {
      throw new AccountingError("Members have already received this discount, so it is kept for the record. Turn it off instead", "IN_USE", 409);
    }
    await tx.delete(maintenanceYearOffers).where(where);
    return o;
  });
}

// ---------------------------------------------------------------------------------------------
// Giving the discount
// ---------------------------------------------------------------------------------------------

/**
 * Gives the discount of the year containing `date` to those of `flatIds` that have earned it and do
 * not have it yet. The caller holds the flats' row locks. Returns flat -> amount given.
 */
export async function grantYearDiscountsInTx(
  tx: DbTx,
  p: { societyId: string; flatIds: string[]; date: string; userId?: string | null; acc: SystemAccounts }
): Promise<Map<string, string>> {
  const given = new Map<string, string>();
  const { societyId } = p;
  if (!p.flatIds.length) return given;
  const [offer] = await tx
    .select()
    .from(maintenanceYearOffers)
    .where(
      and(
        eq(maintenanceYearOffers.societyId, societyId),
        eq(maintenanceYearOffers.isActive, true),
        sql`${maintenanceYearOffers.startsOn} <= ${p.date}::date AND ${p.date}::date < ${maintenanceYearOffers.startsOn} + interval '1 year'`
      )
    )
    .orderBy(desc(maintenanceYearOffers.startsOn))
    .limit(1);
  if (!offer) return given;

  const ids = sql.join(
    p.flatIds.map((f) => sql`${f}`),
    sql`, `
  );
  const res = await tx.execute(sql`
    SELECT f.id AS flat_id,
      EXISTS (SELECT 1 FROM maintenance_year_discounts d
              WHERE d.society_id = f.society_id AND d.offer_id = ${offer.id} AND d.flat_id = f.id AND d.reversed_at IS NULL) AS has,
      (SELECT p.id FROM payments p WHERE p.society_id = f.society_id AND p.flat_id = f.id AND p.status = 'approved'
         AND p.payment_date <= ${offer.lastPaymentDate} ORDER BY p.verified_at DESC NULLS LAST, p.created_at DESC LIMIT 1) AS payment_id,
      -- money that came after the last date does not count towards the discount
      (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.society_id = f.society_id AND p.flat_id = f.id
         AND p.status = 'approved' AND p.payment_date > ${offer.lastPaymentDate})::text AS late
    FROM flats f WHERE f.society_id = ${societyId} AND f.id IN (${ids})`);
  const candidates = (res.rows as Array<{ flat_id: string; has: boolean; payment_id: string | null; late: string }>).filter(
    (r) => !r.has && r.payment_id
  );
  if (!candidates.length) return given;

  const flatIds = candidates.map((c) => c.flat_id);
  const accounts = await loadFlatAccounts(tx, societyId, flatIds, { acc: p.acc, today: p.date });
  const labels = new Map((await getFlatLabels(tx, societyId, flatIds)).map((f) => [f.id, f.label]));
  const yearLabel = yearLabelOf(offer.startsOn);
  let discountAccount: string | null = null;
  for (const c of candidates) {
    const account = accounts.get(c.flat_id);
    const quote = account && yearQuote({ ...offer, discountType: offer.discountType as DiscountType }, account);
    if (!quote || quote.toPay.plus(money(c.late)).gt(0)) continue;
    discountAccount ??= await ensureDiscountAccount(tx, societyId);
    const id = randomUUID();
    const amount = fmt(quote.discount);
    const label = labels.get(c.flat_id) ?? "";
    const { entry } = await postJournalEntry(
      {
        societyId,
        entryDate: p.date,
        description: `Full-year discount ${yearLabel} to Flat ${label}`,
        sourceType: "year_discount",
        sourceId: id,
        idempotencyKey: `year-discount:${id}`,
        voucherSeries: "JV",
        createdByUserId: p.userId ?? null,
        lines: [
          { accountId: discountAccount, debit: amount, narration: `Flat ${label}` },
          { accountId: p.acc.member_advances, credit: amount, flatId: c.flat_id, narration: `Full-year discount ${yearLabel}` },
        ],
      },
      tx
    );
    await tx.insert(maintenanceYearDiscounts).values({
      id,
      societyId,
      offerId: offer.id,
      flatId: c.flat_id,
      paymentId: c.payment_id!,
      discountType: offer.discountType,
      value: offer.value,
      eligibleAmount: fmt(quote.eligible),
      amount,
      journalEntryId: entry.id,
      createdByUserId: p.userId ?? null,
      createdAt: new Date(),
    });
    given.set(c.flat_id, amount);
  }
  return given;
}

/**
 * After `payment` was reversed: takes back discounts of the flat that relied on it (the payment that
 * earned the discount, or any received before it). Bills the discount had settled become due again,
 * and what is left of the flat's own money is used on them. Returns the reversal entries.
 */
export async function reverseYearDiscountsInTx(
  tx: DbTx,
  p: { societyId: string; payment: Payment; date: string; reason: string; userId?: string | null }
): Promise<string[]> {
  const { societyId, payment } = p;
  const live = await tx
    .select()
    .from(maintenanceYearDiscounts)
    .where(
      and(
        eq(maintenanceYearDiscounts.societyId, societyId),
        eq(maintenanceYearDiscounts.flatId, payment.flatId),
        isNull(maintenanceYearDiscounts.reversedAt)
      )
    );
  const out: string[] = [];
  const reason = `Payment reversed: ${p.reason}`;
  const reverse = async (entryId: string) => {
    const r = await reverseJournalEntry({ societyId, entryId, reversalDate: p.date, reason, userId: p.userId }, tx);
    out.push(r.entry.id);
    return r.entry.id;
  };
  for (const d of live) {
    const own = d.paymentId === payment.id;
    // A payment confirmed after the discount was given: the discount did not need it.
    if (!own && payment.verifiedAt && payment.verifiedAt > d.createdAt) continue;
    if (!own) {
      // Bills settled from the other payment's advance may have used the discount: undo, then redo below.
      const mine = and(
        eq(paymentAllocations.societyId, societyId),
        eq(paymentAllocations.paymentId, d.paymentId),
        eq(paymentAllocations.allocationType, "advance"),
        isNull(paymentAllocations.reversedAt)
      );
      const used = await tx.selectDistinct({ id: paymentAllocations.journalEntryId }).from(paymentAllocations).where(mine);
      for (const u of used) if (u.id) await reverse(u.id);
      await tx.update(paymentAllocations).set({ reversedAt: new Date() }).where(mine);
    }
    const reversalId = await reverse(d.journalEntryId);
    await tx
      .update(maintenanceYearDiscounts)
      .set({ reversedAt: new Date(), reversalJournalEntryId: reversalId })
      .where(and(eq(maintenanceYearDiscounts.societyId, societyId), eq(maintenanceYearDiscounts.id, d.id)));
    if (!own) await applyAdvancesForFlatInTx(tx, { societyId, flatId: payment.flatId, date: p.date, userId: p.userId });
  }
  return out;
}

/** The live discount a payment earned, if any. */
export async function discountOfPayment(societyId: string, paymentId: string) {
  const [d] = await db
    .select({ amount: maintenanceYearDiscounts.amount, startsOn: maintenanceYearOffers.startsOn })
    .from(maintenanceYearDiscounts)
    .innerJoin(
      maintenanceYearOffers,
      and(eq(maintenanceYearOffers.societyId, maintenanceYearDiscounts.societyId), eq(maintenanceYearOffers.id, maintenanceYearDiscounts.offerId))
    )
    .where(
      and(
        eq(maintenanceYearDiscounts.societyId, societyId),
        eq(maintenanceYearDiscounts.paymentId, paymentId),
        isNull(maintenanceYearDiscounts.reversedAt)
      )
    )
    .limit(1);
  return d ? { amount: d.amount, yearLabel: yearLabelOf(d.startsOn) } : null;
}
