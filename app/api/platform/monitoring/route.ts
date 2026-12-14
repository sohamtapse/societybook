import { connection } from "next/server";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { requirePlatformAdmin } from "@/lib/auth/context";
import { accountingErrorResponse } from "@/lib/accounting/errors";
import { logPlatformAction } from "@/lib/audit";
import { purgeOperationalData } from "@/lib/observability";

/**
 * Operational health for platform admins: database latency, error counts and the latest errors,
 * login failures and throttling, live sessions and stored-file totals. Counts only: no society
 * financial data, no personal data beyond what an error message already carried (scrubbed).
 */
export async function GET(request: Request) {
  try {
    await connection();
    await requirePlatformAdmin();
    const hours = z.coerce.number().int().min(1).max(720).catch(24).parse(new URL(request.url).searchParams.get("hours") ?? 24);
    const since = new Date(Date.now() - hours * 3_600_000).toISOString();

    const t0 = performance.now();
    await db.execute(sql`SELECT 1`);
    const dbLatencyMs = Math.round(performance.now() - t0);

    const [errors, recent, logins, sessions, files, tenants] = await Promise.all([
      db.execute(sql`SELECT source, count(*)::int AS n FROM app_error_events WHERE occurred_at >= ${since} GROUP BY source`),
      db.execute(sql`
        SELECT e.id, e.occurred_at, e.request_id, e.source, e.method, e.path, e.route, e.error_name, e.message, e.digest, s.name AS society
        FROM app_error_events e LEFT JOIN societies s ON s.id = e.society_id
        ORDER BY e.occurred_at DESC LIMIT 25`),
      db.execute(sql`
        SELECT count(*) FILTER (WHERE succeeded)::int AS succeeded,
               count(*) FILTER (WHERE NOT succeeded)::int AS failed,
               count(*) FILTER (WHERE failure_reason = 'throttled')::int AS throttled,
               count(DISTINCT ip_address) FILTER (WHERE NOT succeeded)::int AS failing_ips
        FROM login_attempts WHERE attempted_at >= ${since}`),
      db.execute(sql`
        SELECT (SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > now() AND account_type = 'staff')::int AS staff,
               (SELECT count(*) FROM auth_sessions WHERE revoked_at IS NULL AND expires_at > now() AND account_type = 'platform')::int AS platform,
               (SELECT count(*) FROM resident_sessions WHERE revoked_at IS NULL AND expires_at > now())::int AS resident,
               (SELECT count(*) FROM auth_sessions WHERE revoke_reason = 'token_reuse' AND revoked_at >= ${since})::int
                 + (SELECT count(*) FROM resident_sessions WHERE revoke_reason = 'token_reuse' AND revoked_at >= ${since})::int AS token_reuse`),
      db.execute(sql`SELECT count(*)::int AS files, COALESCE(sum(size_bytes), 0)::bigint AS bytes FROM attachments`),
      db.execute(sql`SELECT count(*)::int AS societies, count(*) FILTER (WHERE status = 'active')::int AS active FROM societies`),
    ]);

    const bySource: Record<string, number> = {};
    for (const r of errors.rows as Array<{ source: string; n: number }>) bySource[r.source] = Number(r.n);
    const f = files.rows[0] as { files: number; bytes: string | number };
    return Response.json(
      {
        success: true,
        windowHours: hours,
        generatedAt: new Date().toISOString(),
        database: { ok: true, latencyMs: dbLatencyMs },
        errors: { total: Object.values(bySource).reduce((a, b) => a + b, 0), bySource, recent: recent.rows },
        logins: logins.rows[0],
        sessions: sessions.rows[0],
        storage: { files: Number(f.files), bytes: Number(f.bytes) },
        societies: tenants.rows[0],
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return accountingErrorResponse(error, "GET /api/platform/monitoring");
  }
}

/** { action: "purge" }: deletes old operational rows (errors > 30 days, login attempts > 90 days, sessions 30 days past expiry). */
export async function POST(request: Request) {
  try {
    const admin = await requirePlatformAdmin();
    z.object({ action: z.literal("purge") }).strict().parse(await request.json());
    const removed = await purgeOperationalData();
    await logPlatformAction({ platformUserId: admin.id, action: "monitoring.purge", entityType: "operational_data", metadata: removed });
    return Response.json({ success: true, removed });
  } catch (error) {
    return accountingErrorResponse(error, "POST /api/platform/monitoring");
  }
}
