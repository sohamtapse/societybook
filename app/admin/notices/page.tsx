import { redirect } from "next/navigation";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { NoticesClient } from "@/components/admin/notices/NoticesClient";
import { todayIst } from "@/lib/services/collections/common";

export const instant = false;

const SECTION = "Notices";

export default async function AdminNoticesPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) return <AccessDenied section={SECTION} requiredPermission="notices.view" />;
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const canManage = isAdmin || perms.has("notices.manage");
  if (!canManage && !perms.has("notices.view")) {
    return <AccessDenied section={SECTION} requiredPermission="notices.view" />;
  }

  return <NoticesClient canManage={canManage} today={todayIst()} />;
}
