import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { financialYears } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { YearEndClient } from "@/components/admin/year-end/YearEndClient";
import { todayIst } from "@/lib/services/collections/common";

export const instant = false;

const SECTION = "Year Closing & Audit";

export default async function AdminYearEndPage() {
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
    canViewClosing: can("accounting.view") || can("accounting.close_year") || can("audit.view"),
    canClose: can("accounting.close_year"),
    canAudit: can("audit.view") || can("audit.manage") || can("audit.observe") || can("audit.rectify"),
    canManageAudit: can("audit.manage"),
    canObserve: can("audit.observe"),
    canRectify: can("audit.rectify"),
    canExport: can("reports.export"),
    canViewBooks: can("accounting.view"),
    canViewBS: can("accounting.view_balance_sheet"),
    canViewBank: can("bank.reconcile") || can("bank.reconcile_approve") || can("audit.view"),
    canAuditView: can("audit.view"),
    canViewFunds: can("funds.view"),
  };
  if (!p.canViewClosing && !p.canAudit) {
    return <AccessDenied section={SECTION} requiredPermission="accounting.view or audit.view" />;
  }
  // Years for the audit forms and schedules: someone with only audit permissions cannot list them via the API.
  const years = await db
    .select({
      id: financialYears.id,
      label: financialYears.label,
      startDate: financialYears.startDate,
      endDate: financialYears.endDate,
      status: financialYears.status,
    })
    .from(financialYears)
    .where(eq(financialYears.societyId, staff.societyId))
    .orderBy(asc(financialYears.startDate));
  return <YearEndClient perms={p} years={years} today={todayIst()} />;
}
