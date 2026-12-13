import { redirect } from "next/navigation";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { financialYears } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { ReportsClient } from "@/components/admin/reports/ReportsClient";
import type { LedgerOpt } from "@/components/admin/reports/shared";
import { listAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { todayIst } from "@/lib/services/collections/common";

export const instant = false;

const SECTION = "Reports & Reconciliation";

export default async function AdminReportsPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) {
      return <AccessDenied section={SECTION} requiredPermission="accounting.view" />;
    }
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const can = (p: string) => isAdmin || perms.has(p);
  const p = {
    canView: can("accounting.view"),
    canViewBS: can("accounting.view_balance_sheet"),
    canExport: can("reports.export"),
    canReconcile: can("bank.reconcile"),
    canApprove: can("bank.reconcile_approve"),
    canCreateEntry: can("accounting.create_entry"),
  };
  if (!p.canView && !p.canViewBS && !p.canReconcile && !p.canApprove) {
    return <AccessDenied section={SECTION} requiredPermission="accounting.view" />;
  }

  const today = todayIst();
  const [accounts, [fy]] = await Promise.all([
    listAccounts(staff.societyId),
    db
      .select({ startDate: financialYears.startDate })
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

  const opt = (a: (typeof accounts)[number]): LedgerOpt => ({
    id: a.id,
    code: a.code,
    name: a.name,
    accountType: a.accountType,
    cashBankType: a.cashBankType === "cash" || a.cashBankType === "bank" ? a.cashBankType : null,
  });
  const postable = accounts.filter((a) => !a.isGroup);

  return (
    <ReportsClient
      today={today}
      fyStart={fy?.startDate ?? null}
      accountingReady={accounts.length > 0}
      perms={p}
      // Ledger list for the report filters (incl. inactive ledgers, which still have history).
      ledgers={p.canView ? postable.map(opt) : []}
      // What a bank-only item (charges, interest) can be booked to: active ledgers without a subledger.
      counterAccounts={
        p.canReconcile && p.canCreateEntry
          ? postable.filter((a) => a.isActive && !a.requiresFlat && !a.requiresVendor && !a.requiresFund).map(opt)
          : []
      }
    />
  );
}
