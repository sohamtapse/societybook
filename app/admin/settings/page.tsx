import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { societies, societySettings } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError } from "@/lib/auth/context";
import { SettingsClient, SocietySettingsData } from "@/components/admin/SettingsClient";
import { AccessDenied } from "@/components/admin/AccessDenied";

export const instant = false;

export default async function AdminSettingsPage() {
  let staff;
  try {
    staff = await requireSocietyStaff(undefined, "society.manage_settings");
  } catch (err: unknown) {
    if (err instanceof AuthorizationError && !err.message.toLowerCase().includes("suspended")) {
      return <AccessDenied section="Society Settings" requiredPermission="society.manage_settings" />;
    }
    const msg = err instanceof Error ? err.message : "";
    if (msg.toLowerCase().includes("suspended")) {
      redirect("/login?suspended=1");
    }
    redirect("/login");
  }

  // 1. Fetch society record
  const [society] = await db
    .select({
      id: societies.id,
      code: societies.code,
      name: societies.name,
      registrationNumber: societies.registrationNumber,
      city: societies.city,
      state: societies.state,
      status: societies.status,
    })
    .from(societies)
    .where(eq(societies.id, staff.societyId))
    .limit(1);

  if (!society) {
    throw new Error("Society not found");
  }

  // 2. Fetch or create default settings
  let [settings] = await db
    .select()
    .from(societySettings)
    .where(eq(societySettings.societyId, staff.societyId))
    .limit(1);

  if (!settings) {
    [settings] = await db
      .insert(societySettings)
      .values({
        societyId: staff.societyId,
        financialYearStartMonth: 4, // April 1
        financialYearStartDay: 1,
        receiptPrefix: "REC",
        voucherPrefix: "JV",
        overdueInterestRateAnnual: "18.00",
        residentComplaintsVisible: true,
      })
      .returning();
  }

  const initialData: SocietySettingsData = {
    society,
    settings: {
      financialYearStartMonth: settings.financialYearStartMonth,
      financialYearStartDay: settings.financialYearStartDay,
      receiptPrefix: settings.receiptPrefix,
      voucherPrefix: settings.voucherPrefix,
      overdueInterestRateAnnual: settings.overdueInterestRateAnnual,
      residentComplaintsVisible: settings.residentComplaintsVisible,
      expenseMakerChecker: settings.expenseMakerChecker,
      billingFrequencyMonths: settings.billingFrequencyMonths,
      latePenaltyType: settings.latePenaltyType as "none" | "fixed" | "percent",
      latePenaltyValue: settings.latePenaltyValue,
      latePenaltyMax: settings.latePenaltyMax,
      latePenaltyFrom: settings.latePenaltyFrom,
    },
  };

  return <SettingsClient initialData={initialData} />;
}
