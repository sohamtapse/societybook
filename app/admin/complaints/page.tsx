import { redirect } from "next/navigation";
import { db } from "@/db";
import { requireSocietyStaff, AuthorizationError, AuthenticationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import { SessionRecover } from "@/components/collections/SessionRecover";
import { ComplaintsClient } from "@/components/admin/complaints/ComplaintsClient";
import { getFlatLabels, todayIst } from "@/lib/services/collections/common";

export const instant = false;

const SECTION = "Complaints";

export default async function AdminComplaintsPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.toLowerCase() : "";
    if (msg.includes("suspended")) redirect("/login?suspended=1");
    if (err instanceof AuthorizationError) return <AccessDenied section={SECTION} requiredPermission="complaints.view" />;
    if (err instanceof AuthenticationError) return <SessionRecover loginPath="/login" />;
    redirect("/login");
  }

  const isAdmin = Boolean(staff.isSystemAdmin);
  const perms = staff.permissions ?? new Set<string>();
  const can = (p: string) => isAdmin || perms.has(p);
  const p = {
    canView: can("complaints.view"),
    canCreate: can("complaints.create"),
    canAssign: can("complaints.assign"),
    canResolve: can("complaints.resolve"),
  };
  if (!p.canView && !p.canCreate && !p.canAssign && !p.canResolve) {
    return <AccessDenied section={SECTION} requiredPermission="complaints.view" />;
  }

  // Flat picker for recording a complaint: labels only (no owner details), this society's flats only.
  const flats = p.canCreate ? (await getFlatLabels(db, staff.societyId)).map((f) => ({ id: f.id, label: f.label })) : [];

  return <ComplaintsClient perms={p} flats={flats} userId={staff.id} today={todayIst()} />;
}
