import { redirect } from "next/navigation";
import { eq, and, isNull } from "drizzle-orm";
import { db } from "@/db";
import {
  users,
  userSocietyRoles,
  societyRoles,
  societyLimits,
  permissions,
  residents,
  flatOccupancies,
  flats,
  wings,
} from "@/db/schema";
import { requireSocietyStaff, AuthorizationError } from "@/lib/auth/context";
import { AccessDenied } from "@/components/admin/AccessDenied";
import {
  StaffClient,
  StaffUser,
  SocietyRoleItem,
  PermissionItem,
  ResidentOption,
} from "@/components/admin/StaffClient";

export const instant = false;

export default async function AdminStaffPage() {
  let staff;
  try {
    staff = await requireSocietyStaff();
  } catch (err: unknown) {
    if (err instanceof AuthorizationError && !err.message.toLowerCase().includes("suspended")) {
      return <AccessDenied section="Staff & Roles" requiredPermission="staff.manage" />;
    }
    const msg = err instanceof Error ? err.message : "";
    if (msg.toLowerCase().includes("suspended")) {
      redirect("/login?suspended=1");
    }
    redirect("/login");
  }

  if (
    !staff.isSystemAdmin &&
    !staff.permissions?.has("staff.manage") &&
    !staff.permissions?.has("staff.manage_roles")
  ) {
    return <AccessDenied section="Staff & Roles" requiredPermission="staff.manage" />;
  }

  // 1. Fetch staff members in this society
  const staffMembers = await db
    .select({
      id: users.id,
      email: users.email,
      fullName: users.fullName,
      phone: users.phone,
      status: users.status,
      lastLoginAt: users.lastLoginAt,
      roleId: societyRoles.id,
      roleName: societyRoles.name,
      roleIsAdmin: societyRoles.isSystemAdmin,
      isActive: userSocietyRoles.isActive,
      assignedAt: userSocietyRoles.assignedAt,
    })
    .from(userSocietyRoles)
    .innerJoin(users, eq(users.id, userSocietyRoles.userId))
    .innerJoin(societyRoles, and(eq(societyRoles.id, userSocietyRoles.roleId), eq(societyRoles.societyId, staff.societyId)))
    .where(eq(userSocietyRoles.societyId, staff.societyId))
    .orderBy(users.fullName);

  // 2. Fetch society roles (auto-seeds standard Maharashtra roles if none exist)
  let rolesList = await db
    .select({
      id: societyRoles.id,
      name: societyRoles.name,
      description: societyRoles.description,
      isSystemAdmin: societyRoles.isSystemAdmin,
      createdAt: societyRoles.createdAt,
    })
    .from(societyRoles)
    .where(eq(societyRoles.societyId, staff.societyId))
    .orderBy(societyRoles.name);

  if (rolesList.length === 0) {
    const standardRoles = [
      { name: "Society Admin", description: "Full society administrative privileges", isSystemAdmin: true },
      { name: "Chairman", description: "Managing committee chairman with approval authorities", isSystemAdmin: false },
      { name: "Secretary", description: "Society secretary managing operations and communications", isSystemAdmin: false },
      { name: "Treasurer", description: "Managing financial records and accounting approvals", isSystemAdmin: false },
      { name: "Accountant", description: "Day-to-day bookkeeper and invoice clerk", isSystemAdmin: false },
      { name: "Committee Member", description: "Managing committee member with review rights", isSystemAdmin: false },
    ];

    rolesList = await db
      .insert(societyRoles)
      .values(standardRoles.map((r) => ({ ...r, societyId: staff.societyId })))
      .returning();
  }

  // 3. Fetch catalog permissions
  const catalogPermissions = await db
    .select({
      id: permissions.id,
      code: permissions.code,
      module: permissions.module,
      description: permissions.description,
    })
    .from(permissions)
    .orderBy(permissions.module, permissions.code);

  // 4. Fetch society maxUsers limit
  const [limitRecord] = await db
    .select({ maxUsers: societyLimits.maxUsers })
    .from(societyLimits)
    .where(eq(societyLimits.societyId, staff.societyId))
    .limit(1);

  // 5. Fetch current flat owners/residents for quick-fill when adding staff
  const residentRows = await db
    .select({
      id: residents.id,
      fullName: residents.fullName,
      email: residents.email,
      phone: residents.phone,
      flatNumber: flats.flatNumber,
      wingName: wings.name,
    })
    .from(residents)
    .leftJoin(
      flatOccupancies,
      and(
        eq(flatOccupancies.residentId, residents.id),
        eq(flatOccupancies.societyId, staff.societyId),
        isNull(flatOccupancies.endDate)
      )
    )
    .leftJoin(flats, and(eq(flats.id, flatOccupancies.flatId), eq(flats.societyId, staff.societyId)))
    .leftJoin(wings, and(eq(wings.id, flats.wingId), eq(wings.societyId, staff.societyId)))
    .where(eq(residents.societyId, staff.societyId))
    .orderBy(residents.fullName);

  const formattedResidents: ResidentOption[] = residentRows.map((r) => ({
    id: r.id,
    fullName: r.fullName,
    email: r.email,
    phone: r.phone,
    flatLabel: r.flatNumber ? (r.wingName ? `${r.wingName} - ${r.flatNumber}` : r.flatNumber) : null,
  }));

  const formattedStaff: StaffUser[] = staffMembers.map((s) => ({
    ...s,
    lastLoginAt: s.lastLoginAt ? s.lastLoginAt.toISOString() : null,
    assignedAt: s.assignedAt.toISOString(),
  }));

  const formattedRoles: SocietyRoleItem[] = rolesList.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <StaffClient
      initialStaff={formattedStaff}
      initialRoles={formattedRoles}
      allPermissions={catalogPermissions}
      residentsList={formattedResidents}
      maxUsersAllowed={limitRecord?.maxUsers ?? 10}
      you={{
        id: staff.id,
        isAdmin: !!staff.isSystemAdmin,
        permissions: [...(staff.permissions ?? [])],
      }}
    />
  );
}
