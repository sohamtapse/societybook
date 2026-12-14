import { cookies, headers } from "next/headers";
import { eq, and } from "drizzle-orm";
import { db } from "@/db";
import {
  platformUsers,
  users,
  flatPortalAccounts,
  userSocietyRoles,
  rolePermissions,
  permissions,
  societyRoles,
  societies,
} from "@/db/schema";
import {
  verifyAccessToken,
  TokenUserPayload,
  AccountType,
} from "./tokens";
import { ACCESS_COOKIE_NAME } from "./cookies";
import { isSessionLive } from "./sessions";

export interface AuthenticatedUser {
  id: string;
  accountType: AccountType;
  email?: string;
  societyId?: string;
  flatId?: string;
  credentialVersion: number;
  permissions?: Set<string>;
  isSystemAdmin?: boolean;
  roleNames?: string[];
}

export class AuthenticationError extends Error {
  constructor(message = "Unauthenticated") {
    super(message);
    this.name = "AuthenticationError";
  }
}

export class AuthorizationError extends Error {
  constructor(message = "Forbidden") {
    super(message);
    this.name = "AuthorizationError";
  }
}

/**
 * Extracts and verifies the access token from Authorization header or HTTP-only cookie.
 */
export async function getVerifiedTokenPayload(): Promise<TokenUserPayload | null> {
  const reqHeaders = await headers();
  const authHeader = reqHeaders.get("authorization");

  let token: string | null = null;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.substring(7);
  } else {
    const cookieStore = await cookies();
    token = cookieStore.get(ACCESS_COOKIE_NAME)?.value ?? null;
  }

  if (!token) {
    return null;
  }

  return verifyAccessToken(token);
}

/**
 * Enforces authentication and validates that the account is active and credential version matches DB.
 */
export async function requireAuth(): Promise<AuthenticatedUser> {
  const payload = await getVerifiedTokenPayload();
  if (!payload) {
    throw new AuthenticationError("Missing or invalid authentication token");
  }
  // The session behind the token must still be live: logout, a replayed refresh token or a
  // password reset end it at once, not only when the 15-minute access token expires.
  // The session check and the account lookups are independent, so they run in parallel (one
  // database round trip instead of three or four on every request); the results are then checked
  // in the same order as before, so the error a caller sees does not change.
  const sessionLive = isSessionLive(payload);

  if (payload.accountType === "platform") {
    const [live, [pUser]] = await Promise.all([
      sessionLive,
      db
        .select({
          id: platformUsers.id,
          email: platformUsers.email,
          status: platformUsers.status,
          credentialVersion: platformUsers.credentialVersion,
        })
        .from(platformUsers)
        .where(eq(platformUsers.id, payload.sub))
        .limit(1),
    ]);
    if (!live) throw new AuthenticationError("Your session has ended. Please sign in again");

    if (!pUser || pUser.status !== "active") {
      throw new AuthenticationError("Platform account is inactive or not found");
    }

    if (pUser.credentialVersion !== payload.credentialVersion) {
      throw new AuthenticationError("Credentials have been revoked. Please re-login");
    }

    return {
      id: pUser.id,
      accountType: "platform",
      email: pUser.email,
      credentialVersion: pUser.credentialVersion,
    };
  }

  if (payload.accountType === "staff") {
    if (!payload.societyId) {
      if (!(await sessionLive)) throw new AuthenticationError("Your session has ended. Please sign in again");
      throw new AuthorizationError("Staff token must include a society context");
    }
    const societyId = payload.societyId;

    const [live, [u], [soc], activeRoles] = await Promise.all([
      sessionLive,
      db
        .select({
          id: users.id,
          email: users.email,
          status: users.status,
          credentialVersion: users.credentialVersion,
        })
        .from(users)
        .where(eq(users.id, payload.sub))
        .limit(1),
      db
        .select({ id: societies.id, status: societies.status })
        .from(societies)
        .where(eq(societies.id, societyId))
        .limit(1),
      // Active society roles, permissions and admin status of this user in this society
      db
        .select({
          permissionCode: permissions.code,
          isSystemAdmin: societyRoles.isSystemAdmin,
          roleName: societyRoles.name,
        })
        .from(userSocietyRoles)
        .innerJoin(
          societyRoles,
          and(
            eq(societyRoles.id, userSocietyRoles.roleId),
            eq(societyRoles.societyId, userSocietyRoles.societyId)
          )
        )
        .leftJoin(
          rolePermissions,
          and(
            eq(rolePermissions.roleId, userSocietyRoles.roleId),
            eq(rolePermissions.societyId, userSocietyRoles.societyId)
          )
        )
        .leftJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
        .where(
          and(
            eq(userSocietyRoles.userId, payload.sub),
            eq(userSocietyRoles.societyId, societyId),
            eq(userSocietyRoles.isActive, true)
          )
        ),
    ]);
    if (!live) throw new AuthenticationError("Your session has ended. Please sign in again");

    if (!u || u.status !== "active") {
      throw new AuthenticationError("User account is inactive or not found");
    }

    if (u.credentialVersion !== payload.credentialVersion) {
      throw new AuthenticationError("Credentials have been revoked. Please re-login");
    }

    if (!soc || soc.status !== "active") {
      throw new AuthorizationError(
        soc?.status === "suspended"
          ? "Society account is suspended. Access denied"
          : "Society is inactive or not found"
      );
    }

    const isSystemAdmin = activeRoles.some((r) => r.isSystemAdmin);
    const roleNames = Array.from(
      new Set(activeRoles.map((r) => r.roleName).filter(Boolean))
    );
    const userPerms = new Set<string>(
      activeRoles.map((r) => r.permissionCode).filter(Boolean) as string[]
    );

    return {
      id: u.id,
      accountType: "staff",
      email: u.email,
      societyId,
      credentialVersion: u.credentialVersion,
      permissions: userPerms,
      isSystemAdmin,
      roleNames,
    };
  }

  if (payload.accountType === "resident") {
    // The account and its society's status in one query (the society comes from the account row,
    // never from the token).
    const [live, [flatAccount]] = await Promise.all([
      sessionLive,
      db
        .select({
          id: flatPortalAccounts.id,
          societyId: flatPortalAccounts.societyId,
          flatId: flatPortalAccounts.flatId,
          status: flatPortalAccounts.status,
          credentialVersion: flatPortalAccounts.credentialVersion,
          societyStatus: societies.status,
        })
        .from(flatPortalAccounts)
        .leftJoin(societies, eq(societies.id, flatPortalAccounts.societyId))
        .where(eq(flatPortalAccounts.id, payload.sub))
        .limit(1),
    ]);
    if (!live) throw new AuthenticationError("Your session has ended. Please sign in again");

    if (!flatAccount || flatAccount.status !== "active") {
      throw new AuthenticationError("Flat portal account is disabled or not found");
    }

    if (flatAccount.credentialVersion !== payload.credentialVersion) {
      throw new AuthenticationError("Portal credentials have been reset. Please re-login");
    }

    // Verify resident's society is active
    if (flatAccount.societyStatus !== "active") {
      throw new AuthorizationError("Society portal is currently suspended");
    }

    return {
      id: flatAccount.id,
      accountType: "resident",
      societyId: flatAccount.societyId,
      flatId: flatAccount.flatId,
      credentialVersion: flatAccount.credentialVersion,
    };
  }

  if (!(await sessionLive)) throw new AuthenticationError("Your session has ended. Please sign in again");
  throw new AuthenticationError("Unknown account type");
}

/**
 * Enforces Platform Super Admin access only.
 */
export async function requirePlatformAdmin(): Promise<AuthenticatedUser> {
  const auth = await requireAuth();
  if (auth.accountType !== "platform") {
    throw new AuthorizationError("Platform Super Admin access required");
  }
  return auth;
}

/**
 * Enforces Society Staff access and verifies tenant boundary.
 * Never trust societyId sent from browser.
 */
export async function requireSocietyStaff(
  targetSocietyId?: string,
  requiredPermission?: string
): Promise<AuthenticatedUser & { societyId: string }> {
  const auth = await requireAuth();
  if (auth.accountType !== "staff" || !auth.societyId) {
    throw new AuthorizationError("Society staff access required");
  }

  if (targetSocietyId && auth.societyId !== targetSocietyId) {
    throw new AuthorizationError("Cross-tenant access prohibited");
  }

  if (
    requiredPermission &&
    !auth.isSystemAdmin &&
    !auth.permissions?.has(requiredPermission)
  ) {
    throw new AuthorizationError(`Missing required permission: ${requiredPermission}`);
  }

  return auth as AuthenticatedUser & { societyId: string };
}

/**
 * Enforces Resident access for their own allocated flat.
 */
export async function requireResident(
  targetSocietyId?: string,
  targetFlatId?: string
): Promise<AuthenticatedUser & { societyId: string; flatId: string }> {
  const auth = await requireAuth();
  if (auth.accountType !== "resident" || !auth.societyId || !auth.flatId) {
    throw new AuthorizationError("Resident portal access required");
  }

  if (targetSocietyId && auth.societyId !== targetSocietyId) {
    throw new AuthorizationError("Cross-tenant access prohibited");
  }

  if (targetFlatId && auth.flatId !== targetFlatId) {
    throw new AuthorizationError("Access denied for this flat");
  }

  return auth as AuthenticatedUser & { societyId: string; flatId: string };
}

