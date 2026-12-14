import { createHash } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { authSessions, residentSessions } from "@/db/schema";
import { signAccessToken, signRefreshToken, type TokenUserPayload } from "./tokens";

/**
 * Refresh sessions for every account type.
 *
 * - Login creates a session row; both tokens carry its id (`sid`).
 * - Only a SHA-256 hash of the current refresh token is stored (never the token).
 * - Each refresh rotates the token. Presenting an older token (a replay, e.g. a stolen cookie)
 *   revokes the whole session. The one exception is the token rotated in the last
 *   ROTATION_GRACE_MS, so two tabs refreshing at the same moment do not log the user out.
 * - Logout revokes the session; a password reset or account disable bumps credentialVersion,
 *   which every check below also compares.
 * - Every authenticated request checks the session is still live (see requireAuth).
 */

export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // matches REFRESH_TOKEN_EXPIRY
export const ROTATION_GRACE_MS = 30 * 1000;

export type RevokeReason = "logout" | "token_reuse" | "expired" | "credentials_changed" | "account_inactive";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

type Subject =
  | { accountType: "staff"; userId: string; societyId: string }
  | { accountType: "platform"; platformUserId: string }
  | { accountType: "resident"; accountId: string; societyId: string };

export interface ClientInfo {
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Creates a session and signs both tokens for it. */
export async function startSession(
  payload: Omit<TokenUserPayload, "sid">,
  client: ClientInfo
): Promise<{ sid: string; accessToken: string; refreshToken: string }> {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const ip = client.ipAddress?.slice(0, 64) ?? null;
  const ua = client.userAgent?.slice(0, 500) ?? null;
  // The row is created first (its id goes into the tokens) with a placeholder hash, then the
  // real hash is set; both happen before any token leaves the server.
  const placeholder = hashToken(`pending:${crypto.randomUUID()}`);
  let sid: string;
  if (payload.accountType === "resident") {
    if (!payload.societyId) throw new Error("resident session needs societyId");
    const [row] = await db
      .insert(residentSessions)
      .values({
        societyId: payload.societyId,
        flatPortalAccountId: payload.sub,
        refreshTokenHash: placeholder,
        credentialVersion: payload.credentialVersion,
        expiresAt,
        ipAddress: ip,
        userAgent: ua,
      })
      .returning({ id: residentSessions.id });
    sid = row.id;
  } else {
    if (payload.accountType === "staff" && !payload.societyId) throw new Error("staff session needs societyId");
    const [row] = await db
      .insert(authSessions)
      .values({
        accountType: payload.accountType,
        userId: payload.accountType === "staff" ? payload.sub : null,
        platformUserId: payload.accountType === "platform" ? payload.sub : null,
        societyId: payload.accountType === "staff" ? payload.societyId! : null,
        refreshTokenHash: placeholder,
        credentialVersion: payload.credentialVersion,
        expiresAt,
        ipAddress: ip,
        userAgent: ua,
      })
      .returning({ id: authSessions.id });
    sid = row.id;
  }
  const full = { ...payload, sid };
  const [accessToken, refreshToken] = await Promise.all([signAccessToken(full), signRefreshToken(full)]);
  await setHash(payload.accountType, sid, hashToken(refreshToken));
  return { sid, accessToken, refreshToken };
}

async function setHash(accountType: TokenUserPayload["accountType"], sid: string, hash: string) {
  if (accountType === "resident") {
    await db.update(residentSessions).set({ refreshTokenHash: hash }).where(eq(residentSessions.id, sid));
  } else {
    await db.update(authSessions).set({ refreshTokenHash: hash }).where(eq(authSessions.id, sid));
  }
}

function subjectOf(p: TokenUserPayload): Subject | null {
  if (p.accountType === "staff" && p.societyId) return { accountType: "staff", userId: p.sub, societyId: p.societyId };
  if (p.accountType === "platform") return { accountType: "platform", platformUserId: p.sub };
  if (p.accountType === "resident" && p.societyId) return { accountType: "resident", accountId: p.sub, societyId: p.societyId };
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when the token's session exists, belongs to the token's subject, and is neither revoked nor expired. */
export async function isSessionLive(p: TokenUserPayload): Promise<boolean> {
  const s = subjectOf(p);
  if (!s || !p.sid || !UUID_RE.test(p.sid)) return false;
  const now = new Date();
  if (s.accountType === "resident") {
    const [r] = await db
      .select({ id: residentSessions.id, credentialVersion: residentSessions.credentialVersion })
      .from(residentSessions)
      .where(
        and(
          eq(residentSessions.id, p.sid),
          eq(residentSessions.societyId, s.societyId),
          eq(residentSessions.flatPortalAccountId, s.accountId),
          isNull(residentSessions.revokedAt),
          gt(residentSessions.expiresAt, now)
        )
      )
      .limit(1);
    return !!r && r.credentialVersion === p.credentialVersion;
  }
  const [r] = await db
    .select({ id: authSessions.id, credentialVersion: authSessions.credentialVersion })
    .from(authSessions)
    .where(
      and(
        eq(authSessions.id, p.sid),
        eq(authSessions.accountType, s.accountType),
        s.accountType === "staff" ? eq(authSessions.userId, s.userId) : eq(authSessions.platformUserId, s.platformUserId),
        s.accountType === "staff" ? eq(authSessions.societyId, s.societyId) : isNull(authSessions.societyId),
        isNull(authSessions.revokedAt),
        gt(authSessions.expiresAt, now)
      )
    )
    .limit(1);
  return !!r && r.credentialVersion === p.credentialVersion;
}

export type RotateResult =
  | { ok: true; accessToken: string; refreshToken: string }
  | { ok: false; reason: "no_session" | "revoked" | "expired" | "token_reuse" | "credentials_changed" };

/**
 * Rotates a refresh token. `currentCredentialVersion` is the account's live value (the caller has
 * already checked the account is active). The session row is locked, so two concurrent refreshes
 * of the same session are applied one after the other.
 */
export async function rotateSession(
  p: TokenUserPayload,
  presentedToken: string,
  currentCredentialVersion: number
): Promise<RotateResult> {
  const s = subjectOf(p);
  if (!s || !p.sid || !UUID_RE.test(p.sid)) return { ok: false, reason: "no_session" };
  const presented = hashToken(presentedToken);
  const table = s.accountType === "resident" ? "resident_sessions" : "auth_sessions";

  return db.transaction(async (tx) => {
    const res = await tx.execute(
      s.accountType === "resident"
        ? sql`SELECT id, refresh_token_hash, previous_token_hash, rotated_at, revoked_at, expires_at, credential_version
              FROM resident_sessions
              WHERE id = ${p.sid} AND society_id = ${s.societyId} AND flat_portal_account_id = ${s.accountId}
              FOR UPDATE`
        : sql`SELECT id, refresh_token_hash, previous_token_hash, rotated_at, revoked_at, expires_at, credential_version
              FROM auth_sessions
              WHERE id = ${p.sid} AND account_type = ${s.accountType}
                AND ${s.accountType === "staff" ? sql`user_id = ${s.userId} AND society_id = ${s.societyId}` : sql`platform_user_id = ${s.platformUserId}`}
              FOR UPDATE`
    );
    const row = res.rows[0] as
      | {
          id: string;
          refresh_token_hash: string;
          previous_token_hash: string | null;
          rotated_at: string | Date | null;
          revoked_at: string | Date | null;
          expires_at: string | Date;
          credential_version: number;
        }
      | undefined;
    if (!row) return { ok: false, reason: "no_session" } as const;
    if (row.revoked_at) return { ok: false, reason: "revoked" } as const;
    const revoke = async (reason: RevokeReason) => {
      await tx.execute(sql`UPDATE ${sql.raw(table)} SET revoked_at = now(), revoke_reason = ${reason} WHERE id = ${row.id}`);
    };
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await revoke("expired");
      return { ok: false, reason: "expired" } as const;
    }
    if (row.credential_version !== currentCredentialVersion || p.credentialVersion !== currentCredentialVersion) {
      await revoke("credentials_changed");
      return { ok: false, reason: "credentials_changed" } as const;
    }
    const isCurrent = presented === row.refresh_token_hash;
    const inGrace =
      !isCurrent &&
      !!row.previous_token_hash &&
      presented === row.previous_token_hash &&
      !!row.rotated_at &&
      Date.now() - new Date(row.rotated_at).getTime() <= ROTATION_GRACE_MS;
    if (!isCurrent && !inGrace) {
      // An old refresh token was replayed: whoever holds it is not the session's rightful owner.
      await revoke("token_reuse");
      return { ok: false, reason: "token_reuse" } as const;
    }
    const next: TokenUserPayload = {
      sub: p.sub,
      accountType: p.accountType,
      email: p.email,
      societyId: p.societyId,
      flatId: p.flatId,
      credentialVersion: currentCredentialVersion,
      sid: row.id,
    };
    const [accessToken, refreshToken] = await Promise.all([signAccessToken(next), signRefreshToken(next)]);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await tx.execute(sql`
      UPDATE ${sql.raw(table)}
      SET previous_token_hash = refresh_token_hash, refresh_token_hash = ${hashToken(refreshToken)},
          rotated_at = now(), last_used_at = now(), expires_at = ${expiresAt.toISOString()}
      WHERE id = ${row.id}`);
    return { ok: true, accessToken, refreshToken } as const;
  });
}

/** Revokes one session (logout). Unknown or foreign sessions are ignored. */
export async function revokeSession(p: TokenUserPayload, reason: RevokeReason = "logout") {
  const s = subjectOf(p);
  if (!s || !p.sid || !UUID_RE.test(p.sid)) return;
  if (s.accountType === "resident") {
    await db
      .update(residentSessions)
      .set({ revokedAt: new Date(), revokeReason: reason })
      .where(
        and(
          eq(residentSessions.id, p.sid),
          eq(residentSessions.flatPortalAccountId, s.accountId),
          eq(residentSessions.societyId, s.societyId),
          isNull(residentSessions.revokedAt)
        )
      );
    return;
  }
  await db
    .update(authSessions)
    .set({ revokedAt: new Date(), revokeReason: reason })
    .where(
      and(
        eq(authSessions.id, p.sid),
        s.accountType === "staff" ? eq(authSessions.userId, s.userId) : eq(authSessions.platformUserId, s.platformUserId),
        isNull(authSessions.revokedAt)
      )
    );
}

/** Revokes every live session of a staff user (all societies) or platform user, e.g. after a password reset. */
export async function revokeAllSessions(
  subject: { userId: string } | { platformUserId: string },
  reason: RevokeReason = "credentials_changed"
) {
  await db
    .update(authSessions)
    .set({ revokedAt: new Date(), revokeReason: reason })
    .where(
      and(
        "userId" in subject ? eq(authSessions.userId, subject.userId) : eq(authSessions.platformUserId, subject.platformUserId),
        isNull(authSessions.revokedAt)
      )
    );
}
