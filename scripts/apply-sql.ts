import { existsSync, readFileSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { Pool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

neonConfig.webSocketConstructor = ws;

/** Applies one idempotent SQL script in a single transaction: `tsx scripts/apply-sql.ts <file.sql>` */
async function main() {
  const file = process.argv[2];
  if (!file || !existsSync(file)) throw new Error(`Usage: tsx scripts/apply-sql.ts <file.sql> (got: ${file})`);
  const url =
    process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(readFileSync(file, "utf8")); // simple protocol: multi-statement script
    await client.query("COMMIT");
    console.log(`✓ Applied ${file}`);
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
