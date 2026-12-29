import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { societySettings } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { MaintenanceClient } from "@/components/admin/maintenance/MaintenanceClient";
import { listAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { listFunds } from "@/lib/services/accounting/masters";
import { getPenaltyTerms } from "@/lib/services/collections/late-penalty";
import { getFlatLabels } from "@/lib/services/collections/common";

export const instant = false;

export default async function AdminMaintenancePage() {
  let staff;
  try {
    staff = await requireSocietyStaff(undefined, "maintenance.view_all");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) {
      return <AccessDenied section="Maintenance & Bills" requiredPermission="maintenance.view_all" />;
    }
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const [accounts, funds, flats, latePenalty, [settings]] = await Promise.all([
    listAccounts(staff.societyId),
    listFunds(staff.societyId),
    getFlatLabels(db, staff.societyId),
    getPenaltyTerms(db, staff.societyId),
    db
      .select({
        rate: societySettings.overdueInterestRateAnnual,
        frequency: societySettings.billingFrequencyMonths,
        fyStartMonth: societySettings.financialYearStartMonth,
      })
      .from(societySettings)
      .where(eq(societySettings.societyId, staff.societyId))
      .limit(1),
  ]);

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const can = (p: string) => isAdmin || perms.has(p);

  return (
    <MaintenanceClient
      flats={flats.map((f) => ({ id: f.id, label: f.label, areaSqFt: f.areaSqFt }))}
      // Accounts a head may credit: active income / liability ledgers without flat/vendor dimensions.
      headAccounts={accounts
        .filter(
          (a) =>
            !a.isGroup &&
            a.isActive &&
            (a.accountType === "income" || a.accountType === "liability") &&
            !a.requiresFlat &&
            !a.requiresVendor
        )
        .map((a) => ({ id: a.id, code: a.code, name: a.name, requiresFund: a.requiresFund, systemKey: a.systemKey }))}
      funds={funds.filter((f) => f.isActive).map((f) => ({ id: f.id, name: f.name, controlAccountId: f.controlAccountId }))}
      defaultInterestRate={settings?.rate ?? "0.00"}
      latePenalty={latePenalty}
      billingFrequency={settings?.frequency ?? 1}
      fyStartMonth={settings?.fyStartMonth ?? 4}
      accountingReady={accounts.length > 0}
      perms={{
        canGenerate: can("maintenance.generate"),
        canConfigure: can("maintenance.configure"),
        canCollect: can("maintenance.collect"),
      }}
    />
  );
}
