import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { flats } from "@/db/schema";
import { requireSocietyStaff, AuthorizationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { AccountingClient, type AccountingData } from "@/components/admin/accounting/AccountingClient";
import { listAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { listFinancialYears } from "@/lib/services/accounting/financial-years";
import { listFunds, listVendors } from "@/lib/services/accounting/masters";

export const instant = false;

/** Dates/timestamps -> JSON-safe plain objects for the client component. */
function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

export default async function AdminAccountingPage() {
  let staff;
  try {
    staff = await requireSocietyStaff(undefined, "accounting.view");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (err instanceof AuthorizationError && !msg.includes("suspended")) {
      return <AccessDenied section="Accounting & Ledgers" requiredPermission="accounting.view" />;
    }
    redirect(msg.includes("suspended") ? "/login?suspended=1" : "/login");
  }

  const [accounts, financialYears, vendors, funds, flatRows] = await Promise.all([
    listAccounts(staff.societyId, { includeInactive: true }),
    listFinancialYears(staff.societyId),
    listVendors(staff.societyId),
    listFunds(staff.societyId),
    db
      .select({ id: flats.id, flatNumber: flats.flatNumber })
      .from(flats)
      .where(eq(flats.societyId, staff.societyId))
      .orderBy(asc(flats.flatNumber)),
  ]);

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();

  return (
    <AccountingClient
      // DB returns account_type as varchar; values are constrained by a CHECK to the AccountType union
      initial={plain({ accounts, financialYears, vendors, funds }) as unknown as AccountingData}
      flats={flatRows}
      perms={{
        canView: true,
        canCreateEntry: isAdmin || perms.has("accounting.create_entry"),
        canApprove: isAdmin || perms.has("accounting.approve_entry"),
        canManageSetup: isAdmin || perms.has("accounting.manage_setup"),
      }}
    />
  );
}
