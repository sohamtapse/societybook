import { redirect } from "next/navigation";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { financialYears } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { ExpensesClient } from "@/components/admin/expenses/ExpensesClient";
import { listAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { listFunds } from "@/lib/services/accounting/masters";
import { todayIst } from "@/lib/services/collections/common";

export const instant = false;

export default async function AdminExpensesPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) {
      return <AccessDenied section="Expenses & Funds" requiredPermission="expenses.view" />;
    }
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const can = (p: string) => isAdmin || perms.has(p);
  if (!can("expenses.view") && !can("funds.view")) {
    return <AccessDenied section="Expenses & Funds" requiredPermission="expenses.view" />;
  }

  const today = todayIst();
  const [accounts, funds, [fy]] = await Promise.all([
    listAccounts(staff.societyId),
    listFunds(staff.societyId),
    db
      .select({ startDate: financialYears.startDate, endDate: financialYears.endDate })
      .from(financialYears)
      .where(
        and(
          eq(financialYears.societyId, staff.societyId),
          lte(financialYears.startDate, today),
          gte(financialYears.endDate, today)
        )
      )
      .limit(1),
  ]);

  const postable = accounts.filter((a) => a.isActive && !a.isGroup);
  const opt = (a: (typeof accounts)[number]) => ({
    id: a.id,
    code: a.code,
    name: a.name,
    accountType: a.accountType as "asset" | "liability" | "equity" | "income" | "expense",
    requiresFund: a.requiresFund,
  });

  return (
    <ExpensesClient
      today={today}
      fyStart={fy?.startDate ?? null}
      accountingReady={accounts.some((a) => a.systemKey === "sundry_creditors")}
      // What a bill can be charged to: expense / asset ledgers, or a fund ledger (with its fund).
      expenseAccounts={postable
        .filter(
          (a) =>
            !a.requiresFlat &&
            !a.requiresVendor &&
            (a.requiresFund || a.accountType === "expense" || a.accountType === "asset")
        )
        .map(opt)}
      // Money is paid from: cash / bank style asset ledgers without a subledger.
      paidFromAccounts={postable
        .filter((a) => a.accountType === "asset" && !a.requiresFlat && !a.requiresVendor && !a.requiresFund)
        .map((a) => ({ ...opt(a), systemKey: a.systemKey }))}
      // Other side of a fund contribution / utilization: any ledger without a subledger.
      counterAccounts={postable
        .filter((a) => !a.requiresFlat && !a.requiresVendor && !a.requiresFund)
        .map((a) => ({ ...opt(a), systemKey: a.systemKey }))}
      // Ledgers a new fund can be controlled by.
      fundControlAccounts={postable
        .filter((a) => a.requiresFund && (a.accountType === "liability" || a.accountType === "equity"))
        .map(opt)}
      funds={funds.map((f) => ({
        id: f.id,
        code: f.code,
        name: f.name,
        fundType: f.fundType,
        controlAccountId: f.controlAccountId,
        isActive: f.isActive,
      }))}
      perms={{
        canView: can("expenses.view"),
        canCreate: can("expenses.create"),
        canApprove: can("expenses.approve"),
        canPay: can("expenses.pay"),
        canViewFunds: can("funds.view"),
        canManageFunds: can("funds.manage"),
      }}
    />
  );
}
