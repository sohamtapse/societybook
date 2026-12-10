import { redirect } from "next/navigation";
import { db } from "@/db";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { PaymentsClient } from "@/components/admin/payments/PaymentsClient";
import { listAccounts } from "@/lib/services/accounting/chart-of-accounts";
import { getFlatLabels } from "@/lib/services/collections/common";

export const instant = false;

export default async function AdminPaymentsPage() {
  let staff;
  try {
    staff = await requireSocietyStaff(undefined, "maintenance.view_all");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) {
      return <AccessDenied section="Payments & Receipts" requiredPermission="maintenance.view_all" />;
    }
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const [accounts, flats] = await Promise.all([listAccounts(staff.societyId), getFlatLabels(db, staff.societyId)]);

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const can = (p: string) => isAdmin || perms.has(p);

  return (
    <PaymentsClient
      flats={flats.map((f) => ({ id: f.id, label: f.label }))}
      // Where money can be received: active cash/bank asset ledgers without flat/vendor/fund dimensions.
      depositAccounts={accounts
        .filter((a) => a.accountType === "asset" && !a.isGroup && a.isActive && !a.requiresFlat && !a.requiresVendor && !a.requiresFund)
        .filter((a) => a.systemKey === "cash" || a.systemKey === "bank" || /cash|bank/i.test(a.name))
        .map((a) => ({ id: a.id, code: a.code, name: a.name }))}
      accountingReady={accounts.length > 0}
      perms={{
        canCollect: can("maintenance.collect"),
        canReverse: can("accounting.approve_entry"),
        canConfigure: can("maintenance.configure"),
      }}
    />
  );
}
