/**
 * Live HTTP verification of the late penalty: settings, preview, bills, removal, permissions and
 * isolation between societies.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/verify-penalty-routes.ts http://localhost:3100
 *
 * Uses its own throw-away societies and removes them.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { flats, permissions, rolePermissions, societies, societyLimits, societyRoles, societySettings, userSocietyRoles, users } from "../db/schema";
import { hashPassword } from "../lib/auth/password";
import { seedChartOfAccounts } from "../lib/services/accounting/chart-of-accounts";
import { createFinancialYear } from "../lib/services/accounting/financial-years";
import { createHead } from "../lib/services/collections/billing";
import { todayIst } from "../lib/services/collections/common";
import { provisionFlatPortalAccount } from "../lib/services/provisioning";

const BASE = process.argv[2] ?? "http://localhost:3100";
const ORIGIN = new URL(BASE).origin;
const PASSWORD = "VerifyPass123!x";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(name);
  console.log(ok ? `  ✓ ${name}` : `  ✗ ${name}  -> ${JSON.stringify(detail)?.slice(0, 400)}`);
}

class Client {
  jar = new Map<string, string>();
  async req(method: string, path: string, body?: unknown) {
    const r = await fetch(BASE + path, {
      method,
      redirect: "manual",
      headers: {
        ...(method !== "GET" ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of r.headers.getSetCookie()) {
      const [k, ...v] = c.split(";")[0].split("=");
      this.jar.set(k, v.join("="));
    }
    const text = await r.text();
    let json: Json = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* a page */
    }
    return { status: r.status, body: json, text };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b: unknown = {}) => this.req("POST", p, b);
  put = (p: string, b: unknown = {}) => this.req("PUT", p, b);
}

async function main() {
  const stamp = Date.now();
  const societyIds: string[] = [];
  const userIds: string[] = [];
  const today = todayIst();
  // Three past months, oldest first, and this one, whatever the date.
  const [ty, tm] = today.split("-").map(Number);
  const months = [3, 2, 1, 0].map((k) => new Date(Date.UTC(ty, tm - 1 - k, 1))).map((d) => ({ y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }));
  const iso = (x: { y: number; m: number }, day: number) => `${x.y}-${String(x.m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const mk = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `VP${tag}${stamp}`, name: `Verify Penalty ${tag}`, status: "active" }).returning();
    societyIds.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 30 });
    await db.insert(societySettings).values({ societyId: s.id, overdueInterestRateAnnual: "12.00" });
    await seedChartOfAccounts(s.id);
    const staff = async (name: string, perms: string[], isSystemAdmin = false) => {
      const [u] = await db.insert(users).values({ email: `vp_${tag}${name}_${stamp}@test.internal`.toLowerCase(), fullName: name, passwordHash: await hashPassword(PASSWORD), status: "active" }).returning();
      userIds.push(u.id);
      const [r] = await db.insert(societyRoles).values({ societyId: s.id, name, isSystemAdmin }).returning();
      if (perms.length) {
        const ps = await db.select().from(permissions).where(inArray(permissions.code, perms));
        await db.insert(rolePermissions).values(ps.map((p) => ({ societyId: s.id, roleId: r.id, permissionId: p.id })));
      }
      await db.insert(userSocietyRoles).values({ userId: u.id, societyId: s.id, roleId: r.id, isActive: true });
      const c = new Client();
      const l = await c.post("/api/auth/login", { email: u.email, password: PASSWORD });
      if (l.status !== 200) throw new Error(`login ${name}: ${l.status}`);
      return Object.assign(c, { id: u.id });
    };
    const admin = await staff("Admin", [], true);
    for (const y of new Set([months[0], months[3]].map((x) => (x.m >= 4 ? x.y : x.y - 1)))) await createFinancialYear({ societyId: s.id, startYear: y, userId: admin.id });
    const mkFlat = async (n: string) => {
      const [f] = await db.insert(flats).values({ societyId: s.id, flatNumber: n, status: "occupied" }).returning();
      const p = await db.transaction((tx) => provisionFlatPortalAccount(tx, { societyId: s.id, flatId: f.id, societyCode: s.code, flatNumber: n }));
      const c = new Client();
      const l = await c.post("/api/auth/resident-login", { username: p.account.username, password: p.temporaryPassword });
      if (l.status !== 200) throw new Error(`resident login ${l.status}`);
      return { id: f.id, c };
    };
    const [f1, f2] = [await mkFlat("101"), await mkFlat("102")];
    await createHead(s.id, { code: "M", name: "Maintenance", calculationMethod: "fixed_per_flat", defaultRate: "1000" });
    return { s, admin, f1, f2, staff };
  };

  try {
    const [A, B] = [await mk("A"), await mk("B")];
    const viewer = await A.staff("Viewer", ["maintenance.view_all"]);
    const D = "/api/admin/maintenance/demands";
    const settings = (latePenalty?: Json) => ({ financialYearStartMonth: 4, financialYearStartDay: 1, receiptPrefix: "REC", voucherPrefix: "JV", overdueInterestRateAnnual: "12.00", residentComplaintsVisible: true, ...(latePenalty ? { latePenalty } : {}) });
    const body = (k: number, over: Json = {}) => ({ billingYear: months[k].y, billingMonth: months[k].m, billDate: iso(months[k], 1), dueDate: iso(months[k], 15), ...over });
    let nk = 0;
    const gen = (c: Client, b: Json) => c.post(D, { ...b, idempotencyKey: `vp-${stamp}-${++nk}` });
    const read = async (id: string) => (await db.select().from(societySettings).where(eq(societySettings.societyId, id)))[0];

    console.log("\n[1] Settings");
    let r = await A.admin.put("/api/admin/settings", settings({ type: "fixed", value: "50" }));
    check("admin turns on a fixed penalty; it starts today", r.status === 200 && r.body.settings.latePenaltyValue === "50.00" && r.body.settings.latePenaltyFrom === today, r.body);
    r = await A.admin.put("/api/admin/settings", settings());
    check("a client that does not send it leaves it as it is", r.status === 200 && r.body.settings.latePenaltyType === "fixed", r.body);
    for (const [name, bad] of Object.entries({ "no value": { type: "fixed" }, zero: { type: "fixed", value: "0" }, "over 100%": { type: "percent", value: "150" }, negative: { type: "fixed", value: "-5" }, text: { type: "fixed", value: "abc" }, "limit under one month": { type: "fixed", value: "50", max: "10" }, "unknown type": { type: "daily", value: "5" } }))
      check(`${name} -> 400`, (r = await A.admin.put("/api/admin/settings", settings(bad))).status === 400, r.body);
    check("none of that was saved", (await read(A.s.id)).latePenaltyValue === "50.00");
    check("someone without society.manage_settings -> 403", (await viewer.put("/api/admin/settings", settings({ type: "none" }))).status === 403);
    check("society B still has none", (await read(B.s.id)).latePenaltyType === "none");
    r = await A.admin.get("/admin/settings");
    check("settings page shows it", r.status === 200 && r.text.includes("Late Penalty"), r.status);

    console.log("\n[2] The client's example over HTTP");
    await db.update(societySettings).set({ latePenaltyFrom: iso(months[0], 1) }).where(eq(societySettings.societyId, A.s.id));
    r = await gen(A.admin, body(0, { chargePenalty: true }));
    check("month 1: no penalty yet", r.status === 201 && r.body.run.latePenaltyAmount === "0.00", r.body);
    r = await A.admin.post(`${D}/preview`, body(1, { chargePenalty: true }));
    check("preview shows ₹50 on each flat's unpaid bill", r.status === 200 && r.body.plan.totals.penalty === "100.00" && r.body.plan.totals.total === "2000.00", r.body.plan?.totals);
    const key = r.body.plan.penaltyKey;
    r = await A.admin.post(`${D}/preview`, body(1, { chargeInterest: true }));
    check("interest and penalty together are refused", r.status === 409 && r.body.code === "PENALTY_REPLACES_INTEREST", r.body);
    r = await gen(A.admin, body(1, { chargePenalty: true, penaltyKey: "fixed:5.00::x" }));
    check("terms changed since the preview -> 409, nothing billed", r.status === 409 && r.body.code === "PENALTY_CHANGED", r.body);
    check("viewer cannot generate", (await gen(viewer, body(1, { chargePenalty: true }))).status === 403);
    r = await gen(A.admin, body(1, { chargePenalty: true, penaltyKey: key }));
    check("month 2: ₹100 of penalties", r.status === 201 && r.body.run.latePenaltyAmount === "100.00", r.body);
    r = await gen(A.admin, body(2, { chargePenalty: true, penaltyKey: key }));
    check("month 3", r.status === 201 && r.body.run.latePenaltyAmount === "200.00", r.body);
    r = await A.f1.c.get("/api/resident/dues");
    const amounts = (r.body.demands as Json[]).map((d) => d.totalAmount).reverse();
    check("resident sees 1,100 + 1,050 + 1,000 = 3,150", amounts.join() === "1100.00,1050.00,1000.00" && r.body.summary.payable === "3150.00", [amounts, r.body.summary]);
    const first = (r.body.demands as Json[]).at(-1)!;
    r = await A.f1.c.get(`/api/resident/demands/${first.id}`);
    check("and why: two months of ₹50", r.body.penalties?.length === 2 && r.body.penalties.every((p: Json) => p.amount === "50.00"), r.body.penalties);
    check("another flat cannot open that bill", (await A.f2.c.get(`/api/resident/demands/${first.id}`)).status === 404);

    console.log("\n[3] Removing a penalty");
    const pen = r.body.penalties as Json[];
    const rm = (id: string) => `${D}/${id}/penalties/remove`;
    check("no reason -> 400", (await A.admin.post(rm(first.id), {})).status === 400);
    check("viewer -> 403", (await viewer.post(rm(first.id), { reason: "goodwill" })).status === 403);
    check("resident -> refused", [401, 403].includes((await A.f1.c.post(rm(first.id), { reason: "goodwill" })).status));
    check("signed out -> refused", [401, 403].includes((await new Client().post(rm(first.id), { reason: "goodwill" })).status));
    check("society B's admin -> 404", (await B.admin.post(rm(first.id), { reason: "goodwill" })).status === 404);
    r = await A.admin.post(rm(first.id), { reason: "Cheque was entered late", penaltyIds: [pen[0].id] });
    check("admin removes one month", r.status === 200 && r.body.removed === "50.00", r.body);
    check("the same month again -> 409", (await A.admin.post(rm(first.id), { reason: "again", penaltyIds: [pen[0].id] })).status === 409);
    r = await A.f1.c.get("/api/resident/dues");
    check("the resident owes 50 less", r.body.summary.payable === "3100.00", r.body.summary);
    r = await A.admin.post("/api/admin/payments", { flatId: A.f1.id, amount: "1050", paymentDate: today, mode: "cash" });
    check("staff record 1,050", r.status < 300, [r.status, r.body]);
    r = await A.admin.get(`${D}/${first.id}`);
    check("the oldest bill is paid with its penalty", r.body.demand.payState === "paid" && r.body.allocations[0]?.interest === "50.00", r.body.demand);
    r = await A.admin.post(rm(first.id), { reason: "goodwill" });
    check("a paid penalty -> 409 with what to do", r.status === 409 && r.body.code === "PENALTY_PAID", r.body);

    console.log("\n[4] Pages and reports");
    for (const p of ["/admin/maintenance", "/admin/settings", "/admin/reports"]) check(`${p} opens`, (await A.admin.get(p)).status === 200);
    const fy = months[3].m >= 4 ? months[3].y : months[3].y - 1;
    r = await A.admin.get(`/api/admin/reports/balance-sheet?asOf=${today}`);
    check("balance sheet tallies", r.status === 200 && !JSON.stringify(r.body).includes("does not balance"), r.body);
    r = await A.admin.get(`/api/admin/reports/income-expenditure?from=${fy}-04-01&to=${today}`);
    check("income & expenditure opens", r.status === 200, r.body);

    console.log("\n[5] Society B is untouched");
    r = await gen(B.admin, body(0));
    r = await gen(B.admin, body(1, { chargeInterest: true }));
    check("B still charges interest as before", r.status === 201 && r.body.run.latePenaltyAmount === "0.00" && r.body.run.totalAmount === "2020.00", r.body.run);
    check("asking for a penalty it does not have -> 409", (await gen(B.admin, body(2, { chargePenalty: true }))).status === 409);
    const bills = (await B.admin.get(D)).body.demands as Json[];
    check("B's bills carry no penalty", bills.length === 4 && bills.every((d) => d.penaltyAmount === "0.00"), bills.length);
    r = await A.admin.put("/api/admin/settings", settings({ type: "none" }));
    check("turning it off keeps penalties already charged", r.status === 200 && r.body.settings.latePenaltyFrom === null && (await A.f1.c.get("/api/resident/dues")).body.summary.payable === "2050.00", r.body);

    const errs = await db.execute(sql`SELECT path, message FROM app_error_events WHERE occurred_at > to_timestamp(${stamp / 1000})`);
    check("no server errors during the run", errs.rows.length === 0, errs.rows);
  } finally {
    for (const id of societyIds) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
        for (const t of ["maintenance_late_penalties", "receipts", "payment_verifications", "payment_allocations", "payments", "maintenance_demand_items", "maintenance_demands", "maintenance_billing_runs", "maintenance_heads", "journal_lines", "journal_entries", "voucher_sequences"])
          await tx.execute(sql`DELETE FROM ${sql.raw(t)} WHERE society_id = ${id}`);
      });
      await db.delete(societies).where(eq(societies.id, id));
    }
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
    await db.execute(sql`DELETE FROM login_attempts WHERE identifier LIKE ${`%${stamp}%`}`);
  }

  console.log(`\n==== ${passed} passed, ${failures.length} failed ====`);
  if (failures.length) console.log("Failures:\n - " + failures.join("\n - "));
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
