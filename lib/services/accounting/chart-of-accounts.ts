import { and, asc, count, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { bankStatementImports, chartOfAccounts, journalLines } from "@/db/schema";
import { AccountingError } from "@/lib/accounting/errors";
import { DEFAULT_COA_TEMPLATE, type AccountType } from "@/lib/accounting/coa-template";
import { logSocietyAction } from "@/lib/audit";
import type { DbOrTx, DbTx } from "./types";

export const ACCOUNT_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export async function listAccounts(societyId: string, opts: { includeInactive?: boolean } = {}) {
  const rows = await db
    .select()
    .from(chartOfAccounts)
    .where(
      opts.includeInactive
        ? eq(chartOfAccounts.societyId, societyId)
        : and(eq(chartOfAccounts.societyId, societyId), eq(chartOfAccounts.isActive, true))
    )
    .orderBy(asc(chartOfAccounts.code));
  return rows;
}

/** Seeds missing accounts from the template. Existing codes are left untouched (idempotent). */
export async function seedChartOfAccounts(
  societyId: string,
  userId?: string,
  tx?: DbTx
): Promise<{ created: number; skipped: number }> {
  const run = async (conn: DbTx) => {
    await conn.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"coa:" + societyId}, 0))`);
    const existing = await conn
      .select({ id: chartOfAccounts.id, code: chartOfAccounts.code })
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.societyId, societyId));
    const idByCode = new Map(existing.map((e) => [e.code, e.id]));
    let created = 0;
    let skipped = 0;
    for (const t of DEFAULT_COA_TEMPLATE) {
      if (idByCode.has(t.code)) {
        skipped++;
        continue;
      }
      const parentId = t.parentCode ? idByCode.get(t.parentCode) ?? null : null;
      if (t.parentCode && !parentId) {
        throw new AccountingError(`Template parent ${t.parentCode} missing for ${t.code}`, "TEMPLATE_ERROR", 500);
      }
      const [row] = await conn
        .insert(chartOfAccounts)
        .values({
          societyId,
          code: t.code,
          name: t.name,
          accountType: t.accountType,
          parentAccountId: parentId,
          isGroup: t.isGroup ?? false,
          requiresFlat: t.requiresFlat ?? false,
          requiresVendor: t.requiresVendor ?? false,
          requiresFund: t.requiresFund ?? false,
          isSystemAccount: t.isSystemAccount ?? false,
          systemKey: t.systemKey ?? null,
          cashBankType: t.cashBankType ?? null,
        })
        .returning({ id: chartOfAccounts.id });
      idByCode.set(t.code, row.id);
      created++;
    }
    return { created, skipped };
  };
  const result = tx ? await run(tx) : await db.transaction(run);
  if (userId) {
    await logSocietyAction({
      societyId,
      actorType: "staff",
      actorId: userId,
      action: "accounting.coa.seed",
      entityType: "chart_of_accounts",
      metadata: result,
    });
  }
  return result;
}

export interface CreateAccountInput {
  societyId: string;
  code: string;
  name: string;
  accountType: AccountType;
  parentAccountId?: string | null;
  isGroup?: boolean;
  requiresFlat?: boolean;
  requiresVendor?: boolean;
  requiresFund?: boolean;
  /** cash | bank: the ledger appears in the cash book / bank book (bank ledgers can be reconciled). */
  cashBankType?: CashBankType | null;
  userId: string;
}

export type CashBankType = "cash" | "bank";

/** A cash/bank ledger must be a plain asset ledger without subledger dimensions. */
function assertCashBankShape(a: {
  cashBankType: string | null;
  accountType: string;
  isGroup: boolean;
  requiresFlat: boolean;
  requiresVendor: boolean;
  requiresFund: boolean;
}) {
  if (!a.cashBankType) return;
  if (a.cashBankType !== "cash" && a.cashBankType !== "bank") {
    throw new AccountingError("cashBankType must be cash or bank", "INVALID_FLAGS", 400);
  }
  if (a.accountType !== "asset" || a.isGroup || a.requiresFlat || a.requiresVendor || a.requiresFund) {
    throw new AccountingError(
      "Only a plain asset ledger (not a group, no flat/vendor/fund dimension) can be a cash or bank ledger",
      "INVALID_FLAGS",
      422
    );
  }
}

export async function createAccount(input: CreateAccountInput) {
  const code = input.code.trim();
  if (!ACCOUNT_CODE_RE.test(code)) {
    throw new AccountingError("Account code must be 1-32 chars: letters, digits, . _ -", "INVALID_CODE", 400);
  }
  const isGroup = input.isGroup ?? false;
  const requires = !!(input.requiresFlat || input.requiresVendor || input.requiresFund);
  if (isGroup && requires) {
    throw new AccountingError("Group accounts cannot require subledger dimensions", "INVALID_FLAGS", 422);
  }
  assertCashBankShape({
    cashBankType: input.cashBankType ?? null,
    accountType: input.accountType,
    isGroup,
    requiresFlat: !!input.requiresFlat,
    requiresVendor: !!input.requiresVendor,
    requiresFund: !!input.requiresFund,
  });

  const account = await db.transaction(async (tx) => {
    if (input.parentAccountId) {
      const [parent] = await tx
        .select()
        .from(chartOfAccounts)
        .where(
          and(
            eq(chartOfAccounts.societyId, input.societyId),
            eq(chartOfAccounts.id, input.parentAccountId)
          )
        )
        .limit(1);
      if (!parent) throw new AccountingError("Parent account not found", "PARENT_NOT_FOUND", 422);
      if (!parent.isGroup) throw new AccountingError("Parent account must be a group account", "PARENT_NOT_GROUP", 422);
      if (parent.accountType !== input.accountType) {
        throw new AccountingError("Account type must match its parent's type", "TYPE_MISMATCH", 422);
      }
    }
    const [dup] = await tx
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.societyId, input.societyId), eq(chartOfAccounts.code, code)))
      .limit(1);
    if (dup) throw new AccountingError(`Account code ${code} already exists`, "DUPLICATE_CODE", 409);

    const [row] = await tx
      .insert(chartOfAccounts)
      .values({
        societyId: input.societyId,
        code,
        name: input.name.trim(),
        accountType: input.accountType,
        parentAccountId: input.parentAccountId ?? null,
        isGroup,
        requiresFlat: input.requiresFlat ?? false,
        requiresVendor: input.requiresVendor ?? false,
        requiresFund: input.requiresFund ?? false,
        cashBankType: input.cashBankType ?? null,
      })
      .returning();
    return row;
  });

  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "accounting.account.create",
    entityType: "chart_of_accounts",
    entityId: account.id,
    metadata: { code: account.code, name: account.name },
  });
  return account;
}

export interface UpdateAccountInput {
  societyId: string;
  accountId: string;
  name?: string;
  isActive?: boolean;
  requiresFlat?: boolean;
  requiresVendor?: boolean;
  requiresFund?: boolean;
  cashBankType?: CashBankType | null;
  userId: string;
}

export async function updateAccount(input: UpdateAccountInput) {
  const account = await db.transaction(async (tx) => {
    const [acc] = await tx
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.societyId, input.societyId), eq(chartOfAccounts.id, input.accountId)))
      .for("update")
      .limit(1);
    if (!acc) throw new AccountingError("Account not found", "NOT_FOUND", 404);

    const changingFlags =
      (input.requiresFlat !== undefined && input.requiresFlat !== acc.requiresFlat) ||
      (input.requiresVendor !== undefined && input.requiresVendor !== acc.requiresVendor) ||
      (input.requiresFund !== undefined && input.requiresFund !== acc.requiresFund);

    if (acc.isSystemAccount && (changingFlags || input.isActive === false)) {
      throw new AccountingError(
        "System accounts cannot be deactivated or have their dimension rules changed",
        "SYSTEM_ACCOUNT",
        422
      );
    }
    if (changingFlags) {
      if (acc.isGroup) {
        throw new AccountingError("Group accounts cannot require subledger dimensions", "INVALID_FLAGS", 422);
      }
      const [{ n }] = await tx
        .select({ n: count() })
        .from(journalLines)
        .where(and(eq(journalLines.societyId, input.societyId), eq(journalLines.accountId, acc.id)));
      if (n > 0) {
        throw new AccountingError(
          "Dimension rules cannot change once the account has postings",
          "ACCOUNT_IN_USE",
          422
        );
      }
    }
    const merged = {
      cashBankType: input.cashBankType !== undefined ? input.cashBankType : acc.cashBankType,
      accountType: acc.accountType,
      isGroup: acc.isGroup,
      requiresFlat: input.requiresFlat ?? acc.requiresFlat,
      requiresVendor: input.requiresVendor ?? acc.requiresVendor,
      requiresFund: input.requiresFund ?? acc.requiresFund,
    };
    if (merged.cashBankType !== acc.cashBankType) {
      if (acc.systemKey === "cash" || acc.systemKey === "bank") {
        throw new AccountingError("The system cash and bank ledgers keep their type", "SYSTEM_ACCOUNT", 422);
      }
      if (acc.cashBankType === "bank") {
        const [{ n }] = await tx
          .select({ n: count() })
          .from(bankStatementImports)
          .where(and(eq(bankStatementImports.societyId, input.societyId), eq(bankStatementImports.accountId, acc.id)));
        if (n > 0) {
          throw new AccountingError(
            "This bank ledger has imported bank statements, so it must stay a bank ledger",
            "ACCOUNT_IN_USE",
            422
          );
        }
      }
    }
    assertCashBankShape(merged);
    const [row] = await tx
      .update(chartOfAccounts)
      .set({
        cashBankType: merged.cashBankType,
        name: input.name?.trim() ?? acc.name,
        isActive: input.isActive ?? acc.isActive,
        requiresFlat: input.requiresFlat ?? acc.requiresFlat,
        requiresVendor: input.requiresVendor ?? acc.requiresVendor,
        requiresFund: input.requiresFund ?? acc.requiresFund,
      })
      .where(and(eq(chartOfAccounts.societyId, input.societyId), eq(chartOfAccounts.id, acc.id)))
      .returning();
    return row;
  });

  await logSocietyAction({
    societyId: input.societyId,
    actorType: "staff",
    actorId: input.userId,
    action: "accounting.account.update",
    entityType: "chart_of_accounts",
    entityId: account.id,
    metadata: { code: account.code },
  });
  return account;
}

/** Finds a well-known account (e.g. 'maintenance_receivable') for other modules' posting code. */
export async function getSystemAccount(conn: DbOrTx, societyId: string, systemKey: string) {
  const [acc] = await conn
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.societyId, societyId), eq(chartOfAccounts.systemKey, systemKey)))
    .limit(1);
  if (!acc) {
    throw new AccountingError(
      `System account '${systemKey}' is not set up. Seed the chart of accounts first`,
      "SYSTEM_ACCOUNT_MISSING",
      422
    );
  }
  return acc;
}
