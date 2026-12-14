import { existsSync } from "node:fs";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import ws from "ws";
import * as schema from "./schema";

if (!process.env.DATABASE_URL && existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is not set");
}

// Required for Node.js / non-browser environments when using WebSockets with Neon
if (typeof WebSocket === "undefined") {
  neonConfig.webSocketConstructor = ws;
}

// Connections per server process. Neon's pooled endpoint (PgBouncer) accepts thousands of client
// connections, so a long-running server under heavy load can raise this (e.g. 20-30); serverless
// instances keep the default. Throughput is roughly connections / database round-trip time.
const poolMax = Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10);
const pool = new Pool({ connectionString, max: poolMax > 0 && poolMax <= 100 ? poolMax : 10 });

export const db = drizzle(pool, { schema });
export type Database = typeof db;

