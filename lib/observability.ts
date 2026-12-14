import { after } from "next/server";
import { headers } from "next/headers";
import { lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { appErrorEvents } from "@/db/schema";

/**
 * Error reporting and request correlation.
 *
 * Every server error (a 500 from a route, or an uncaught error caught by instrumentation.ts) is:
 *  1. written to the server log as one JSON line (with the stack, for operators),
 *  2. stored in app_error_events (no request body, cookies, tokens or SQL parameters), which the
 *     platform monitoring endpoint summarises, and
 *  3. optionally POSTed to ERROR_WEBHOOK_URL (e.g. a Slack / Teams / incident webhook).
 * Reporting never throws: a failure to report must not turn into a second error.
 */

export type ErrorSource = "handled" | "route" | "render" | "action" | "proxy";

export interface ErrorContext {
  source: ErrorSource;
  label?: string;
  method?: string;
  path?: string;
  route?: string;
  requestId?: string;
  digest?: string;
  societyId?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_RETENTION_DAYS = 30;

/** Request id set by proxy.ts (x-request-id), when called inside a request. */
export async function currentRequestId(): Promise<string | undefined> {
  try {
    return (await headers()).get("x-request-id") ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Message safe to store: drizzle's "Failed query: ... params: ..." carries the query's values
 * (names, phone numbers), so only the part before "params:" is kept; anything that looks like a
 * token or a long secret is masked.
 */
export function scrubMessage(message: string): string {
  return message
    .replace(/params:[\s\S]*$/i, "params: [removed]")
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[token]")
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g, "[secret]")
    .slice(0, 1000);
}

function describe(err: unknown): { name: string; message: string; stack?: string; digest?: string } {
  if (err instanceof Error) {
    // drizzle wraps the driver error: the cause holds the real Postgres message
    const cause = (err as { cause?: unknown }).cause;
    const causeMsg = cause instanceof Error ? ` | cause: ${cause.message}` : "";
    const digest = (err as { digest?: unknown }).digest;
    return {
      name: err.name,
      message: `${err.message}${causeMsg}`,
      stack: err.stack,
      digest: typeof digest === "string" ? digest : undefined,
    };
  }
  return { name: "NonError", message: String(err) };
}

export async function reportError(err: unknown, ctx: ErrorContext): Promise<void> {
  try {
    const d = describe(err);
    const requestId = ctx.requestId ?? (await currentRequestId());
    const message = scrubMessage(d.message);
    console.error(
      JSON.stringify({
        level: "error",
        time: new Date().toISOString(),
        source: ctx.source,
        label: ctx.label,
        method: ctx.method,
        path: ctx.path,
        route: ctx.route,
        requestId,
        error: d.name,
        message,
        digest: ctx.digest ?? d.digest,
        stack: d.stack,
      })
    );
    await db
      .insert(appErrorEvents)
      .values({
        requestId: requestId?.slice(0, 64) ?? null,
        source: ctx.source,
        method: ctx.method?.slice(0, 16) ?? null,
        path: (ctx.path ?? null)?.split("?")[0].slice(0, 512) ?? null,
        route: (ctx.route ?? ctx.label ?? null)?.slice(0, 255) ?? null,
        errorName: d.name.slice(0, 128),
        message,
        digest: (ctx.digest ?? d.digest)?.slice(0, 64) ?? null,
        societyId: ctx.societyId && UUID_RE.test(ctx.societyId) ? ctx.societyId : null,
      })
      .catch((e) => console.error("Failed to store error event:", e));
    const hook = process.env.ERROR_WEBHOOK_URL;
    if (hook) {
      await fetch(hook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: `SocietyBook error (${ctx.source}) ${ctx.route ?? ctx.label ?? ctx.path ?? ""}: ${message.slice(0, 300)}${requestId ? ` [request ${requestId}]` : ""}`,
          service: "societybook",
          source: ctx.source,
          route: ctx.route ?? ctx.label,
          message,
          requestId,
          time: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(3000),
      }).catch((e) => console.error("Error webhook failed:", e instanceof Error ? e.message : e));
    }
    // Keep the table small: roughly one report in fifty removes events past the retention window.
    if (Math.random() < 0.02) {
      await db
        .delete(appErrorEvents)
        .where(lt(appErrorEvents.occurredAt, new Date(Date.now() - ERROR_RETENTION_DAYS * 86_400_000)))
        .catch(() => {});
    }
  } catch (e) {
    console.error("reportError failed:", e);
  }
}

/**
 * For synchronous error mappers: reports after the response is sent (Route Handler `after`), or
 * immediately when called outside a request (scripts, tests).
 */
export function reportErrorLater(err: unknown, ctx: ErrorContext): void {
  try {
    after(() => reportError(err, ctx));
  } catch {
    void reportError(err, ctx);
  }
}

/** Removes operational records past their retention: error events, old login attempts, dead sessions. */
export async function purgeOperationalData() {
  const day = 86_400_000;
  const now = Date.now();
  const count = (r: { rowCount?: number | null }) => r.rowCount ?? 0;
  const errors = (await db.delete(appErrorEvents).where(lt(appErrorEvents.occurredAt, new Date(now - ERROR_RETENTION_DAYS * day))).returning({ id: appErrorEvents.id })).length;
  const loginAttempts = count(await db.execute(sql`DELETE FROM login_attempts WHERE attempted_at < ${new Date(now - 90 * day).toISOString()}`));
  const staffSessions = count(await db.execute(sql`DELETE FROM auth_sessions WHERE expires_at < ${new Date(now - 30 * day).toISOString()}`));
  const residentSessions = count(await db.execute(sql`DELETE FROM resident_sessions WHERE expires_at < ${new Date(now - 30 * day).toISOString()}`));
  return { errors, loginAttempts, staffSessions, residentSessions };
}
