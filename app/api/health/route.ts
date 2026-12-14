import { connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { storage } from "@/lib/storage";
import { reportError } from "@/lib/observability";

/**
 * Public liveness / readiness check for load balancers and uptime monitors.
 * Returns only ok / degraded per dependency: error details go to the server log and
 * app_error_events (platform admins see them at /api/platform/monitoring), never to the caller.
 */
export async function GET() {
  await connection(); // always checked live, never prerendered
  const started = Date.now();
  let postgres = false;
  let objectStorage = false;

  try {
    await db.execute(sql`SELECT 1`);
    postgres = true;
  } catch (err) {
    await reportError(err, { source: "handled", label: "GET /api/health (postgres)" });
  }

  try {
    // Read-only reachability check: a HEAD on a key that never exists. Nothing is written.
    await storage.exists("_health/never-written");
    objectStorage = true;
  } catch (err) {
    await reportError(err, { source: "handled", label: "GET /api/health (object storage)" });
  }

  const ok = postgres && objectStorage;
  return Response.json(
    {
      status: ok ? "ok" : "degraded",
      service: "societybook",
      checks: { postgres: { ok: postgres }, objectStorage: { ok: objectStorage } },
      durationMs: Date.now() - started,
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } }
  );
}
