/**
 * Removes files from object storage that nothing uses any more.
 *
 *   npx tsx scripts/cleanup-storage.ts           # dry run: only lists what would be deleted
 *   npx tsx scripts/cleanup-storage.ts --apply   # actually deletes
 *
 * The only files SocietyBook keeps are UPI QR images (one per payment method). Deleted:
 *   - _health/…                         leftovers of the old health check (it no longer writes files)
 *   - societies/<id>/…                  when that society no longer exists
 *   - societies/<id>/payment-proofs/…   payment proof uploads were removed (the UTR is the evidence)
 *   - societies/<id>/payment-methods/…  QR images no payment method points to (replaced / removed)
 * Anything else is reported and left alone.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

import { sql } from "drizzle-orm";
import { db } from "../db";

/** files-sdk is ESM-only: load it with import() (scripts run as CommonJS). Same bucket as lib/storage.ts. */
async function openStorage() {
  const { Files } = await import("files-sdk");
  const { neon } = await import("files-sdk/neon");
  return new Files({ adapter: neon({ bucket: process.env.STORAGE_BUCKET || "uploads" }) });
}

const APPLY = process.argv.includes("--apply");

async function main() {
  const storage = await openStorage();
  const societyIds = new Set(
    ((await db.execute(sql`SELECT id FROM societies`)).rows as Array<{ id: string }>).map((r) => r.id)
  );
  const usedQr = new Set(
    (
      (await db.execute(sql`SELECT qr_image_object_key AS k FROM society_payment_methods WHERE qr_image_object_key IS NOT NULL`))
        .rows as Array<{ k: string }>
    ).map((r) => r.k)
  );

  const remove: Array<{ key: string; size: number; why: string }> = [];
  const keep: string[] = [];
  const unknown: string[] = [];

  for await (const f of storage.listAll()) {
    const key = f.key;
    const size = f.size ?? 0;
    const m = /^societies\/([0-9a-f-]{36})\/([^/]+)\//.exec(key);
    if (key.startsWith("_health/")) remove.push({ key, size, why: "old health-check probe" });
    else if (m && !societyIds.has(m[1])) remove.push({ key, size, why: "society no longer exists" });
    else if (m && m[2] === "payment-proofs") remove.push({ key, size, why: "payment proofs are no longer kept" });
    else if (m && m[2] === "payment-methods" && !usedQr.has(key)) remove.push({ key, size, why: "QR not used by any payment option" });
    else if (m && m[2] === "payment-methods") keep.push(key);
    else unknown.push(key);
  }

  const byReason = new Map<string, { n: number; bytes: number }>();
  for (const r of remove) {
    const g = byReason.get(r.why) ?? { n: 0, bytes: 0 };
    g.n++;
    g.bytes += r.size;
    byReason.set(r.why, g);
  }
  console.log(`${APPLY ? "Deleting" : "Would delete"} ${remove.length} file(s):`);
  for (const [why, g] of byReason) console.log(`  ${String(g.n).padStart(4)} × ${why} (${g.bytes} bytes)`);
  console.log(`Keeping ${keep.length} QR image(s) in use.`);
  if (unknown.length) console.log(`Left alone (not recognised): ${unknown.length}\n  ${unknown.join("\n  ")}`);

  if (APPLY && remove.length) {
    for (let i = 0; i < remove.length; i += 500) await storage.delete(remove.slice(i, i + 500).map((r) => r.key));
    // nothing in the database may point at a deleted proof
    await db.execute(sql`UPDATE payments SET proof_object_key = NULL WHERE proof_object_key IS NOT NULL`);
    console.log("Done.");
  } else if (!APPLY) {
    console.log("\nDry run — nothing deleted. Re-run with --apply to delete.");
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
