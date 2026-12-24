/**
 * Routine housekeeping (run daily from a scheduler, e.g. `npm run maintenance`):
 *  - operational data: error events > 30 days, login attempts > 90 days, sessions 30 days past expiry
 *  - societies whose subscription has ended are suspended (their data stays; extending the date restores access)
 *  - audit logs older than the retention window (2 days; a deliberate setting, see docs/deployment.md)
 * Never touches accounting data.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

async function main() {
  // Imported after the environment is loaded: the database client reads DATABASE_URL on import.
  const { purgeOperationalData } = await import("../lib/observability");
  const { purgeExpiredAuditLogs } = await import("../lib/audit");
  const { reconcileExpiredSubscriptions } = await import("../lib/subscriptions");
  const { suspended } = await reconcileExpiredSubscriptions();
  const removed = await purgeOperationalData();
  await purgeExpiredAuditLogs(2);
  console.log(JSON.stringify({ ok: true, at: new Date().toISOString(), suspended: suspended.map((s) => s.code), removed }));
  process.exit(0);
}

main().catch((e) => {
  console.error("maintenance failed:", e instanceof Error ? e.message : e);
  process.exit(1);
});
