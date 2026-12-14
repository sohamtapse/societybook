/**
 * Concurrency / load test against a running server.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/load-test.ts http://localhost:3100 [--users 40] [--seconds 60] [--flats 60]
 *
 * Builds a throw-away society A (flats with resident logins, staff, a month of bills) and a small
 * society B, then:
 *   1. login burst: every resident and staff member signs in at the same moment
 *   2. mixed traffic: N virtual users (staff + residents of A, some of B) loop over everyday pages
 *   3. races: many people act on the same record at the same instant (numbering, status changes,
 *      double approval of a payment, payments against one bill, journals, idempotent retries)
 *   4. notice fan-out to every flat while residents keep reading
 * and checks: no 5xx, no unexpected status, B never sees A's data, every race has exactly one
 * winner, ledger + integrity checks pass, no server error was recorded. Removes everything after.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { flatOccupancies, flats, permissions, residents, rolePermissions, societies, societyLimits, societyRoles, societySettings, userSocietyRoles, users } from "../db/schema";
import { hashPassword } from "../lib/auth/password";
import { provisionFlatPortalAccount } from "../lib/services/provisioning";
import { seedComplaintCategories } from "../lib/services/roles/standard";
import { runIntegrityChecks } from "./check-integrity";

const BASE = process.argv[2]?.startsWith("http") ? process.argv[2] : "http://localhost:3000";
const ORIGIN = new URL(BASE).origin;
const arg = (name: string, def: number) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : def;
};
const USERS = arg("users", 40);
const SECONDS = arg("seconds", 60);
const FLATS = arg("flats", 60);
const STAFF = 12;
const PASSWORD = "LoadTestPass123!x";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

// ------------------------------------------------------------------ measurements
const samples = new Map<string, number[]>();
const statuses = new Map<string, Map<number, number>>();
const unexpected: string[] = [];
function record(label: string, ms: number, status: number) {
  if (!samples.has(label)) samples.set(label, []);
  samples.get(label)!.push(ms);
  if (!statuses.has(label)) statuses.set(label, new Map());
  const m = statuses.get(label)!;
  m.set(status, (m.get(status) ?? 0) + 1);
}
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
};

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ✗ ${name}${detail !== undefined ? "  -> " + JSON.stringify(detail).slice(0, 500) : ""}`);
  }
}

const RUN_OCTET = Math.floor(Math.random() * 200) + 20;
let ipSeq = 0;

class Client {
  jar = new Map<string, string>();
  ip = `203.0.${RUN_OCTET}.${(ipSeq++ % 250) + 1}`;
  async req(method: string, path: string, body?: unknown, opts: { label?: string; expect?: number[]; headers?: Record<string, string> } = {}) {
    const t0 = performance.now();
    let status = 0;
    let json: Json = {};
    try {
      const r = await fetch(BASE + path, {
        method,
        headers: {
          "x-forwarded-for": this.ip,
          ...(method !== "GET" ? { origin: ORIGIN, "content-type": "application/json" } : {}),
          ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
          ...opts.headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const c of r.headers.getSetCookie()) {
        const kv = c.split(";")[0];
        const i = kv.indexOf("=");
        const v = kv.slice(i + 1);
        if (v) this.jar.set(kv.slice(0, i), v);
        else this.jar.delete(kv.slice(0, i));
      }
      status = r.status;
      json = (r.headers.get("content-type") ?? "").includes("json") ? await r.json().catch(() => ({})) : { bytes: (await r.arrayBuffer()).byteLength };
    } catch (e) {
      json = { networkError: String(e) };
    }
    const ms = performance.now() - t0;
    const label = opts.label ?? `${method} ${path.split("?")[0].replace(/[0-9a-f-]{36}/g, ":id")}`;
    record(label, ms, status);
    const ok = opts.expect ?? [200, 201];
    if (!ok.includes(status)) unexpected.push(`${label} -> ${status} ${JSON.stringify(json).slice(0, 200)}`);
    return { status, body: json, ms };
  }
  get = (p: string, o?: Parameters<Client["req"]>[3]) => this.req("GET", p, undefined, o);
  post = (p: string, b?: unknown, o?: Parameters<Client["req"]>[3]) => this.req("POST", p, b ?? {}, o);
}

const ist = (d = 0) => new Date(Date.now() + 330 * 60_000 + d * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const stamp = Date.now();
  const startedAt = new Date();
  const ids = { societies: [] as string[], users: [] as string[] };
  const today = ist();
  const [ty, tm] = today.split("-").map(Number);
  const fyStart = tm >= 4 ? ty : ty - 1;

  console.log(`Load test: ${FLATS} flats, ${STAFF} staff, ${USERS} virtual users for ${SECONDS}s against ${BASE}`);
  console.log("\n[setup]");
  const t0 = performance.now();
  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `LT${tag}${stamp}`.slice(0, 32), name: `Load Test ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 1000, maxUsers: 100 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedComplaintCategories(db, s.id);
    return s;
  };
  const socA = await mkSociety("A");
  const socB = await mkSociety("B");
  const allPerms = await db.select({ id: permissions.id }).from(permissions);
  const staffOf = async (soc: { id: string }, n: number, tag: string) => {
    const [role] = await db.insert(societyRoles).values({ societyId: soc.id, name: `Load staff ${tag}`, isSystemAdmin: false }).returning();
    await db.insert(rolePermissions).values(allPerms.map((p) => ({ societyId: soc.id, roleId: role.id, permissionId: p.id })));
    const hash = await hashPassword(PASSWORD);
    const out: Array<{ id: string; email: string }> = [];
    for (let i = 0; i < n; i++) {
      const [u] = await db.insert(users).values({ email: `lt_${tag}${i}_${stamp}@test.internal`, fullName: `Load ${tag}${i}`, passwordHash: hash, status: "active" }).returning();
      ids.users.push(u.id);
      await db.insert(userSocietyRoles).values({ userId: u.id, societyId: soc.id, roleId: role.id, isActive: true });
      out.push(u);
    }
    return out;
  };
  const staffA = await staffOf(socA, STAFF, "a");
  const staffB = await staffOf(socB, 2, "b");
  const flatsOf = async (soc: { id: string; code: string }, n: number) => {
    const out: Array<{ id: string; username: string; password: string }> = [];
    for (let i = 0; i < n; i++) {
      const [f] = await db.insert(flats).values({ societyId: soc.id, flatNumber: String(101 + i), areaSqFt: "900.00", status: "occupied" }).returning();
      const [r] = await db.insert(residents).values({ societyId: soc.id, fullName: `Resident ${i}` }).returning();
      await db.insert(flatOccupancies).values({ societyId: soc.id, flatId: f.id, residentId: r.id, occupancyType: i % 4 === 3 ? "tenant" : "primary_owner", isPrimary: true, startDate: ist(-60) });
      const p = await db.transaction((tx) => provisionFlatPortalAccount(tx, { societyId: soc.id, flatId: f.id, societyCode: soc.code, flatNumber: f.flatNumber }));
      out.push({ id: f.id, username: p.account.username, password: p.temporaryPassword });
    }
    return out;
  };
  const flatsA = await flatsOf(socA, FLATS);
  const flatsB = await flatsOf(socB, 5);
  console.log(`  data created in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

  try {
    // ------------------------------------------------------------ 1. login burst
    console.log("\n[1] Login burst: everyone signs in at the same moment");
    const sA = staffA.map(() => new Client());
    const sB = staffB.map(() => new Client());
    const rA = flatsA.map(() => new Client());
    const rB = flatsB.map(() => new Client());
    const burst0 = performance.now();
    const logins = await Promise.all([
      ...staffA.map((u, i) => sA[i].post("/api/auth/login", { email: u.email, password: PASSWORD }, { label: "login (staff)" })),
      ...staffB.map((u, i) => sB[i].post("/api/auth/login", { email: u.email, password: PASSWORD }, { label: "login (staff)" })),
      ...flatsA.map((f, i) => rA[i].post("/api/auth/resident-login", { username: f.username, password: f.password }, { label: "login (resident)" })),
      ...flatsB.map((f, i) => rB[i].post("/api/auth/resident-login", { username: f.username, password: f.password }, { label: "login (resident)" })),
    ]);
    const burstS = (performance.now() - burst0) / 1000;
    check(`${logins.length} simultaneous logins all succeed (${burstS.toFixed(1)}s for the whole burst)`, logins.every((l) => l.status === 200), logins.filter((l) => l.status !== 200).map((l) => [l.status, l.body]));

    // accounting + one month of bills (via the API, like a real admin)
    const admin = sA[0];
    let r = await admin.post("/api/admin/accounting/setup", { startYear: fyStart });
    check("accounting set up for the current year", r.status === 201, r.body);
    await sB[0].post("/api/admin/accounting/setup", { startYear: fyStart });
    r = await admin.post("/api/admin/maintenance/heads", { code: "MAINT", name: "Maintenance", calculationMethod: "fixed_per_flat", defaultRate: "2500" });
    const billMonth = { billingYear: ty, billingMonth: tm, billDate: `${today.slice(0, 7)}-01`, dueDate: today };
    r = await admin.post("/api/admin/maintenance/demands", billMonth, { headers: { "Idempotency-Key": `lt-${stamp}` } });
    check(`bills generated for ${FLATS} flats`, r.status === 201 && r.body.run?.demandCount === FLATS, r.body);
    const accounts: Json[] = (await admin.get("/api/admin/accounting/accounts")).body.accounts;
    const acct = (k: string) => accounts.find((a) => a.systemKey === k || a.code === k)!.id as string;
    const cats: Json[] = (await admin.get("/api/admin/complaints/categories")).body.categories;

    // ------------------------------------------------------------ 2. mixed traffic
    console.log(`\n[2] Mixed traffic: ${USERS} virtual users for ${SECONDS}s`);
    const staffPages = [
      "/api/admin/complaints", "/api/admin/complaints?status=open,in_progress&sort=priority", "/api/admin/notices",
      "/api/admin/notifications", "/api/admin/maintenance/outstanding", "/api/admin/maintenance/demands",
      `/api/admin/accounting/trial-balance?asOf=${today}`, "/api/admin/payments?status=pending_verification",
      "/api/admin/flats",
    ];
    const residentPages = ["/api/resident/dues", "/api/resident/notices", "/api/resident/notifications", "/api/resident/complaints", "/api/resident/payments"];
    const leaks: string[] = [];
    const flatIdsA = new Set(flatsA.map((f) => f.id));
    const deadline = Date.now() + SECONDS * 1000;
    let writes = 0;
    const vu = async (n: number) => {
      // 30% staff of A, 60% residents of A, 10% society B (staff + residents) watching for leaks
      const kind = n % 10 < 3 ? "staffA" : n % 10 < 9 ? "resA" : "B";
      while (Date.now() < deadline) {
        if (kind === "staffA") {
          const c = sA[n % sA.length];
          if (Math.random() < 0.15) {
            writes++;
            const f = flatsA[Math.floor(Math.random() * flatsA.length)];
            await c.post("/api/admin/complaints", { categoryId: cats[n % cats.length].id, title: `Load complaint ${n}`, description: "Raised during the load test", flatId: f.id }, { label: "POST complaint" });
          } else {
            await c.get(staffPages[Math.floor(Math.random() * staffPages.length)]);
          }
        } else if (kind === "resA") {
          const c = rA[n % rA.length];
          await c.get(residentPages[Math.floor(Math.random() * residentPages.length)]);
        } else {
          const useStaff = Math.random() < 0.5;
          const c = useStaff ? sB[n % sB.length] : rB[n % rB.length];
          const page = useStaff ? staffPages[Math.floor(Math.random() * staffPages.length)] : residentPages[Math.floor(Math.random() * residentPages.length)];
          const res = await c.get(page, { label: `B ${page.split("?")[0]}` });
          const text = JSON.stringify(res.body);
          for (const id of flatIdsA) if (text.includes(id)) leaks.push(`${page} contained A's flat ${id}`);
          if (text.includes("Load complaint")) leaks.push(`${page} contained A's complaint`);
        }
      }
    };
    const mix0 = performance.now();
    await Promise.all(Array.from({ length: USERS }, (_, i) => vu(i)));
    const mixS = (performance.now() - mix0) / 1000;
    const mixCount = [...samples.entries()].filter(([k]) => !k.startsWith("login")).reduce((a, [, v]) => a + v.length, 0);
    console.log(`  ${mixCount} requests in ${mixS.toFixed(0)}s (${(mixCount / mixS).toFixed(1)} req/s), ${writes} complaints written`);
    check("society B never saw society A's data under load", leaks.length === 0, leaks.slice(0, 5));

    // ------------------------------------------------------------ 3. races
    console.log("\n[3] Races: many people act on the same record at the same instant");
    // 3a numbering
    const before = (await admin.get("/api/admin/complaints?pageSize=1")).body.total as number;
    const made = await Promise.all(sA.map((c, i) => c.post("/api/admin/complaints", { categoryId: cats[0].id, title: `Race complaint ${i}`, description: "Simultaneous" }, { label: "POST complaint (race)" })));
    const numbers = made.map((m) => m.body.complaint?.complaintNumber).sort((a, b) => a - b);
    const all = await db.execute(sql`SELECT complaint_number FROM complaints WHERE society_id = ${socA.id} ORDER BY 1`);
    const seq = (all.rows as Array<{ complaint_number: number }>).map((x) => Number(x.complaint_number));
    check(`${sA.length} simultaneous complaints: all saved, numbers unique`, made.every((m) => m.status === 201) && new Set(numbers).size === sA.length, numbers);
    check(`complaint numbers 1..${seq.length} have no gaps or duplicates`, seq.every((n, i) => n === i + 1) && seq.length === before + sA.length, [seq.length, before]);
    // 3b status race
    const target = made[0].body.complaint.id as string;
    const starts = await Promise.all(sA.map((c) => c.post(`/api/admin/complaints/${target}/status`, { action: "start" }, { label: "status race", expect: [200, 409] })));
    check(`${sA.length} people press "start" together: exactly one wins, the rest get 409`, starts.filter((s) => s.status === 200).length === 1 && starts.filter((s) => s.status === 409).length === sA.length - 1, starts.map((s) => s.status));
    const ev = await db.execute(sql`SELECT count(*)::int AS n FROM complaint_events WHERE complaint_id = ${target} AND event = 'start'`);
    check("history has exactly one 'start'", Number((ev.rows[0] as Json).n) === 1, ev.rows);
    // 3c comments
    const comments = await Promise.all(sA.map((c, i) => c.post(`/api/admin/complaints/${target}/comments`, { body: `Simultaneous comment ${i}` }, { label: "comment race" })));
    const cc = await db.execute(sql`SELECT count(*)::int AS n FROM complaint_comments WHERE complaint_id = ${target}`);
    check(`${sA.length} simultaneous comments all kept`, comments.every((c) => c.status === 201) && Number((cc.rows[0] as Json).n) === sA.length, cc.rows);

    // 3d double approval of resident payments
    const payers = rA.slice(0, 20);
    const subs = await Promise.all(payers.map((c, i) => c.post("/api/resident/payments", { amount: "2500", paymentDate: today, mode: "upi", utrReference: `LT${String(stamp).slice(-8)}${String(i).padStart(3, "0")}` }, { label: "resident submits UTR" })));
    check("20 residents submit UTR payments together", subs.every((s) => s.status === 201), subs.filter((s) => s.status !== 201).map((s) => s.body));
    const payIds = subs.map((s) => s.body.payment?.id as string).filter(Boolean);
    const approvals = await Promise.all(
      payIds.flatMap((id, i) => [
        sA[(2 * i) % sA.length].post(`/api/admin/payments/${id}/verify`, { decision: "approve" }, { label: "approve race", expect: [200, 409] }),
        sA[(2 * i + 1) % sA.length].post(`/api/admin/payments/${id}/verify`, { decision: "approve" }, { label: "approve race", expect: [200, 409] }),
      ])
    );
    const okPerPayment = payIds.map((_, i) => [approvals[2 * i], approvals[2 * i + 1]].filter((a) => a.status === 200).length);
    check("each payment approved by two people at once: exactly one approval wins", okPerPayment.every((n) => n === 1), approvals.map((a) => a.status));
    const rc = await db.execute(sql`SELECT payment_id, count(*)::int AS n FROM receipts WHERE society_id = ${socA.id} AND payment_id IN ${payIds} GROUP BY 1`);
    check("exactly one receipt per payment (no double receipt)", rc.rows.length === payIds.length && (rc.rows as Json[]).every((x) => Number(x.n) === 1), rc.rows.length);
    const je = await db.execute(sql`SELECT count(*)::int AS n FROM payments WHERE id IN ${payIds} AND status = 'approved' AND journal_entry_id IS NOT NULL`);
    check("every approved payment journalised once", Number((je.rows[0] as Json).n) === payIds.length, je.rows);

    // 3e several collectors record cash against the same flat's bill at once
    const flat = flatsA[Math.min(40, flatsA.length - 1)];
    const cash = await Promise.all(sA.slice(0, 6).map((c, i) => c.post("/api/admin/payments", { flatId: flat.id, amount: "1000", paymentDate: today, mode: "cash", approveNow: true, remarks: `cash ${i}` }, { label: "cash on same bill (race)" })));
    check("6 collectors record cash on the same bill at once: all saved", cash.every((c) => c.status === 201), cash.map((c) => [c.status, c.body.code]));
    const over = await db.execute(sql`
      SELECT d.total_amount, COALESCE(sum(a.allocated_amount), 0) AS collected
      FROM maintenance_demands d LEFT JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id AND a.reversed_at IS NULL
      WHERE d.society_id = ${socA.id} AND d.flat_id = ${flat.id} GROUP BY d.id`);
    const o = over.rows[0] as Json;
    check("the bill is collected exactly once (2500.00); the extra 3500.00 is an advance, never over-allocated", Number(o.collected) === 2500 && Number(o.total_amount) === 2500, o);

    // 3f manual journals in parallel + idempotent retries
    const jl = (amt: string) => [{ accountId: acct("bank"), debit: amt }, { accountId: acct("4101"), credit: amt }];
    const js = await Promise.all(sA.map((c, i) => c.post("/api/admin/accounting/journals", { entryDate: today, description: `Parallel journal ${i}`, lines: jl("100.00") }, { label: "journal (race)" })));
    const vnos = js.map((j) => j.body.entry?.voucherNumber ?? j.body.voucherNumber);
    check(`${sA.length} journals posted together get distinct voucher numbers`, js.every((j) => j.status === 201) && new Set(vnos).size === sA.length, vnos);
    const key = `lt-idem-${stamp}`;
    const retries = await Promise.all(sA.slice(0, 6).map((c) => c.post("/api/admin/accounting/journals", { entryDate: today, description: "Retried journal", lines: jl("777.00") }, { label: "journal retry (same key)", headers: { "Idempotency-Key": key }, expect: [200, 201, 409] })));
    const dup = await db.execute(sql`SELECT count(*)::int AS n, max(idempotency_key) AS k FROM journal_entries WHERE society_id = ${socA.id} AND description = 'Retried journal'`);
    check("the same request retried 6 times at once is posted exactly once", Number((dup.rows[0] as Json).n) === 1 && retries.every((x) => x.status < 500), [dup.rows, retries.map((x) => x.status)]);

    // ------------------------------------------------------------ 4. notice fan-out under read load
    console.log("\n[4] Notice to every flat while residents keep reading");
    const readers = Promise.all(rA.map((c) => c.get("/api/resident/notifications", { label: "resident reads during fan-out" })));
    const pub = await admin.post("/api/admin/notices", { title: "Load test notice", body: "Sent to everyone", publish: true }, { label: "publish notice to all" });
    await readers;
    check(`notice published to all ${FLATS} flats (${pub.ms.toFixed(0)} ms)`, pub.status === 201, pub.body);
    const got = await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE society_id = ${socA.id} AND recipient_type = 'resident' AND type = 'notice.published'`);
    check(`every flat got exactly one notification`, Number((got.rows[0] as Json).n) === FLATS, got.rows);
    const gotB = await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE society_id = ${socB.id} AND title LIKE '%Load test notice%'`);
    check("society B got none", Number((gotB.rows[0] as Json).n) === 0, gotB.rows);

    // ------------------------------------------------------------ 5. after the storm
    console.log("\n[5] After the load: correctness");
    const tb = await admin.get(`/api/admin/accounting/trial-balance?asOf=${today}`);
    check("trial balance still balanced", tb.status === 200 && tb.body.isBalanced === true, tb.body.totals ?? tb.body);
    for (const s of [socA, socB]) {
      const res = (await runIntegrityChecks(s.id)).filter((x) => x.problems > 0);
      check(`integrity checks pass for society ${s === socA ? "A" : "B"}`, res.length === 0, res);
    }
    const errs = await db.execute(sql`SELECT count(*)::int AS n, max(message) AS sample FROM app_error_events WHERE occurred_at >= ${startedAt.toISOString()}`);
    check("no server error recorded during the run", Number((errs.rows[0] as Json).n) === 0, errs.rows);
    const fiveXX = [...statuses.values()].reduce((a, m) => a + [...m].filter(([s]) => s >= 500 || s === 0).reduce((x, [, n]) => x + n, 0), 0);
    check("no 5xx or dropped connections", fiveXX === 0, fiveXX);
    check("no unexpected responses", unexpected.length === 0, unexpected.slice(0, 8));
  } catch (e) {
    failed++;
    failures.push(`load test stopped early: ${e instanceof Error ? e.message : String(e)}`);
    console.error("\n!! load test stopped early:", e);
  } finally {
    // ------------------------------------------------------------ report
    console.log("\n[latency] per request type (ms)");
    console.log(`  ${"request".padEnd(52)} ${"n".padStart(5)} ${"p50".padStart(6)} ${"p95".padStart(6)} ${"p99".padStart(6)} ${"max".padStart(6)}  statuses`);
    for (const [label, xs] of [...samples].sort((a, b) => pct(b[1], 95) - pct(a[1], 95))) {
      const st = [...(statuses.get(label) ?? new Map())].map(([s, n]) => `${s}×${n}`).join(" ");
      console.log(`  ${label.slice(0, 52).padEnd(52)} ${String(xs.length).padStart(5)} ${pct(xs, 50).toFixed(0).padStart(6)} ${pct(xs, 95).toFixed(0).padStart(6)} ${pct(xs, 99).toFixed(0).padStart(6)} ${Math.max(...xs).toFixed(0).padStart(6)}  ${st}`);
    }

    console.log("\n[cleanup]");
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        for (const t of ["attachments", "complaint_events", "complaint_comments", "complaints", "receipts", "payment_verifications", "payment_allocations", "payments", "maintenance_demand_items", "maintenance_demands", "maintenance_billing_runs", "maintenance_heads", "fund_transactions", "journal_lines", "journal_entries", "voucher_sequences", "subscriptions"]) {
          await tx.execute(sql`DELETE FROM ${sql.raw(t)} WHERE society_id = ${id}`);
        }
        await tx.execute(sql`DELETE FROM societies WHERE id = ${id}`);
      }
    });
    if (ids.users.length) await db.delete(users).where(inArray(users.id, ids.users));
    await db.execute(sql`DELETE FROM login_attempts WHERE identifier LIKE ${`%${stamp}%`}`);
    const left = await db.select({ id: societies.id }).from(societies).where(eq(societies.code, `LTA${stamp}`));
    console.log(`  removed 2 societies, ${ids.users.length} users${left.length ? " (WARNING: society A still present)" : ""}`);
  }

  console.log(`\n==== ${passed} passed, ${failed} failed ====`);
  if (failed) {
    console.log("Failures:\n - " + failures.join("\n - "));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
