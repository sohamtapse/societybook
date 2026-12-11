/**
 * Compares every Drizzle table in db/schema with the live database (tables + columns + nullability).
 * Run: npx tsx scripts/check-schema-drift.ts   (exit code 1 on any drift)
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { db } from "../db";
import * as schema from "../db/schema";

async function main() {
  const res = await db.execute(sql`
    SELECT table_name, column_name, is_nullable
    FROM information_schema.columns WHERE table_schema = 'public'`);
  const live = new Map<string, Map<string, boolean>>();
  for (const r of res.rows as Array<{ table_name: string; column_name: string; is_nullable: string }>) {
    if (!live.has(r.table_name)) live.set(r.table_name, new Map());
    live.get(r.table_name)!.set(r.column_name, r.is_nullable === "YES");
  }
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const value of Object.values(schema)) {
    if (!(value instanceof PgTable)) continue;
    const cfg = getTableConfig(value);
    seen.add(cfg.name);
    const cols = live.get(cfg.name);
    if (!cols) {
      problems.push(`table ${cfg.name}: missing in database`);
      continue;
    }
    const declared = new Set<string>();
    for (const c of cfg.columns) {
      declared.add(c.name);
      if (!cols.has(c.name)) problems.push(`${cfg.name}.${c.name}: missing in database`);
      else if (cols.get(c.name) !== !c.notNull) {
        problems.push(`${cfg.name}.${c.name}: nullability differs (schema notNull=${c.notNull}, db nullable=${cols.get(c.name)})`);
      }
    }
    for (const name of cols.keys()) {
      if (!declared.has(name)) problems.push(`${cfg.name}.${name}: in database but not in schema`);
    }
  }
  for (const t of live.keys()) if (!seen.has(t)) problems.push(`table ${t}: in database but not in schema`);
  if (problems.length) {
    console.log(problems.join("\n"));
    console.log(`\n✗ ${problems.length} drift issue(s)`);
    process.exit(1);
  }
  console.log("✓ Drizzle schema matches the database");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
