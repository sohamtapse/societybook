import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { permissions, rolePermissions, societyRoles, userSocietyRoles } from "@/db/schema";
import { AuthorizationError, type AuthenticatedUser } from "./context";

/**
 * Keeps staff.manage and staff.manage_roles from being a way up: nobody can give themselves or
 * others more than they hold, by assigning a role, editing one, or taking over an account.
 * Society admins may do all of it within their own society.
 */
type Staff = AuthenticatedUser & { societyId: string };

const missing = (staff: Staff, codes: string[]) => codes.filter((c) => !staff.permissions?.has(c));

async function permissionsOfRole(societyId: string, roleId: string) {
  const rows = await db
    .select({ code: permissions.code })
    .from(rolePermissions)
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(and(eq(rolePermissions.societyId, societyId), eq(rolePermissions.roleId, roleId)));
  return rows.map((r) => r.code);
}

/** The actor may hand out this role of their society. */
export async function assertCanAssignRole(staff: Staff, role: { id: string; isSystemAdmin: boolean }) {
  if (staff.isSystemAdmin) return;
  if (role.isSystemAdmin) throw new AuthorizationError("Only a Society Admin can add another Society Admin");
  const more = missing(staff, await permissionsOfRole(staff.societyId, role.id));
  if (more.length) throw new AuthorizationError(`This role has permissions you do not have yourself: ${more.join(", ")}`);
}

/** The actor may switch exactly these permissions of this role on or off. */
export function assertCanChangeRole(staff: Staff, role: { isSystemAdmin: boolean }, changedCodes: string[]) {
  if (staff.isSystemAdmin) return;
  if (role.isSystemAdmin) throw new AuthorizationError("Only a Society Admin can change an admin role");
  const more = missing(staff, changedCodes);
  if (more.length) throw new AuthorizationError(`You can only change permissions you have yourself. Not yours: ${more.join(", ")}`);
}

/**
 * The actor may set this person's password, which means being able to sign in as them: they must
 * not hold more than the actor, and must not work for any other society (one password opens all).
 */
export async function assertCanResetPassword(staff: Staff, userId: string) {
  if (userId === staff.id) return;
  const [elsewhere] = await db
    .select({ id: userSocietyRoles.id })
    .from(userSocietyRoles)
    .where(and(eq(userSocietyRoles.userId, userId), ne(userSocietyRoles.societyId, staff.societyId)))
    .limit(1);
  if (elsewhere) {
    throw new AuthorizationError(
      "This person also uses the same login outside your society, so their password cannot be reset here. Please contact SocietyBook support"
    );
  }
  if (staff.isSystemAdmin) return;
  const roles = await db
    .select({ id: societyRoles.id, isSystemAdmin: societyRoles.isSystemAdmin })
    .from(userSocietyRoles)
    .innerJoin(societyRoles, and(eq(societyRoles.societyId, userSocietyRoles.societyId), eq(societyRoles.id, userSocietyRoles.roleId)))
    .where(and(eq(userSocietyRoles.societyId, staff.societyId), eq(userSocietyRoles.userId, userId)));
  if (roles.some((r) => r.isSystemAdmin)) throw new AuthorizationError("Only a Society Admin can reset a Society Admin's password");
  for (const r of roles) {
    const more = missing(staff, await permissionsOfRole(staff.societyId, r.id));
    if (more.length) throw new AuthorizationError(`This person has permissions you do not have yourself: ${more.join(", ")}`);
  }
}
