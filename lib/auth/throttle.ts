import { sql } from "drizzle-orm";
import { db } from "@/db";
import { loginAttempts } from "@/db/schema";
import { hashPassword, verifyPassword } from "./password";

/**
 * Login throttling (brute-force protection) for staff, platform and resident logins.
 *
 * - Per account: MAX_FAILURES_PER_IDENTIFIER wrong passwords within WINDOW_MS block that account's
 *   login for the rest of the window. A successful login clears the count.
 * - Per IP address: MAX_FAILURES_PER_IP failures (any account) within WINDOW_MS block the address.
 * - The block always expires by itself, so nobody can lock an account out for good.
 * - While blocked, the password is not even checked, so guessing gains nothing.
 * Every attempt (including blocked ones) is recorded in login_attempts.
 */
export const WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILURES_PER_IDENTIFIER = 5;
export const MAX_FAILURES_PER_IP = 50;

export type LoginAccountType = "platform" | "staff" | "resident";
/** Failure reasons that count towards a block (guessing). Disabled accounts etc. do not. */
const COUNTED = sql.raw(`('invalid_password', 'account_not_found')`);

/**
 * The client's address as seen by our own proxy. Proxies append to X-Forwarded-For, so the entries
 * on the left are whatever the client sent (forgeable) and the right-most TRUSTED_PROXY_COUNT-th
 * entry is the one our proxy wrote. Default 1: one proxy in front (Vercel replaces the header with
 * the real client address, which is the same single entry). Falls back to X-Real-IP.
 */
export function clientIp(headers: Headers): string {
  const hops = (headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const trusted = Math.max(1, Number.parseInt(process.env.TRUSTED_PROXY_COUNT ?? "1", 10) || 1);
  const fromProxy = hops.length ? hops[Math.max(0, hops.length - trusted)] : "";
  return (fromProxy || headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

export interface Throttle {
  blocked: boolean;
  retryAfterSeconds: number;
}

/** Whether a login may be attempted now. */
export async function checkLoginThrottle(accountType: LoginAccountType, identifier: string, ip: string): Promise<Throttle> {
  const since = new Date(Date.now() - WINDOW_MS);
  const res = await db.execute(sql`
    WITH last_ok AS (
      SELECT max(attempted_at) AS t FROM login_attempts
      WHERE account_type = ${accountType} AND identifier = ${identifier} AND succeeded
        AND attempted_at > ${since.toISOString()}
    ),
    ident AS (
      SELECT attempted_at FROM login_attempts
      WHERE account_type = ${accountType} AND identifier = ${identifier} AND NOT succeeded
        AND failure_reason IN ${COUNTED}
        AND attempted_at > GREATEST(${since.toISOString()}::timestamptz, COALESCE((SELECT t FROM last_ok), '-infinity'))
      ORDER BY attempted_at DESC LIMIT ${MAX_FAILURES_PER_IDENTIFIER}
    ),
    by_ip AS (
      SELECT attempted_at FROM login_attempts
      WHERE ip_address = ${ip} AND NOT succeeded AND failure_reason IN ${COUNTED}
        AND attempted_at > ${since.toISOString()}
      ORDER BY attempted_at DESC LIMIT ${MAX_FAILURES_PER_IP}
    )
    SELECT (SELECT count(*) FROM ident)::int AS ident_n, (SELECT min(attempted_at) FROM ident) AS ident_oldest,
           (SELECT count(*) FROM by_ip)::int AS ip_n, (SELECT min(attempted_at) FROM by_ip) AS ip_oldest`);
  const r = res.rows[0] as { ident_n: number; ident_oldest: string | null; ip_n: number; ip_oldest: string | null };
  const until = (oldest: string | null) =>
    oldest ? Math.max(1, Math.ceil((new Date(oldest).getTime() + WINDOW_MS - Date.now()) / 1000)) : 0;
  let retry = 0;
  if (r.ident_n >= MAX_FAILURES_PER_IDENTIFIER) retry = Math.max(retry, until(r.ident_oldest));
  if (ip !== "unknown" && r.ip_n >= MAX_FAILURES_PER_IP) retry = Math.max(retry, until(r.ip_oldest));
  return { blocked: retry > 0, retryAfterSeconds: retry };
}

export async function recordLoginAttempt(params: {
  accountType: LoginAccountType;
  identifier: string;
  ip: string;
  succeeded: boolean;
  failureReason?: string;
}) {
  try {
    await db.insert(loginAttempts).values({
      accountType: params.accountType,
      identifier: params.identifier.slice(0, 255),
      ipAddress: params.ip,
      succeeded: params.succeeded,
      failureReason: params.failureReason ?? null,
    });
  } catch (e) {
    console.error("Failed to record login attempt:", e);
  }
}

export function throttledResponse(t: Throttle): Response {
  const minutes = Math.max(1, Math.ceil(t.retryAfterSeconds / 60));
  return Response.json(
    {
      error: `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      code: "LOGIN_THROTTLED",
      retryAfterSeconds: t.retryAfterSeconds,
    },
    { status: 429, headers: { "Retry-After": String(t.retryAfterSeconds) } }
  );
}

let dummyHash: Promise<string> | null = null;
/**
 * Checks a password against a throw-away hash. Used when the account does not exist, so a login
 * for an unknown email takes as long as one for a real account (no account enumeration by timing).
 */
export async function burnPasswordCheck(password: string) {
  dummyHash ??= hashPassword(`no-such-account-${Math.random()}`);
  await verifyPassword(await dummyHash, password).catch(() => false);
}
