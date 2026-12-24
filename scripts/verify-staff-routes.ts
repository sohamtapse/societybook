/**
 * Live HTTP verification of staff and role management, the settings permissions, the resident
 * complaints switch and expired subscriptions.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/verify-staff-routes.ts http://localhost:3100
 *
 * Tries every way in which someone who may manage staff or roles could get more access than they
 * hold, inside their society or in another one. Uses its own throw-away societies and removes them.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  flats,
  permissions,
  plans,
  rolePermissions,
  societies,
  societyLimits,
  societyRoles,
  societySettings,
  subscriptions,
  userSocietyRoles,
  users,
} from "../db/schema";
import { hashPassword } from "../lib/auth/password";
import { provisionFlatPortalAccount } from "../lib/services/provisioning";
import { seedComplaintCategories } from "../lib/services/roles/standard";
import { reconcileExpiredSubscriptions } from "../lib/subscriptions";

const BASE = process.argv[2] ?? "http://localhost:3100";
const ORIGIN = new URL(BASE).origin;
const PASSWORD = "VerifyPass123!x";
const NEW_PERMISSIONS = ["buildings.create", "society.manage_settings", "staff.manage", "staff.manage_roles"];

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
  const ids = { societies: [] as string[], users: [] as string[], plans: [] as string[] };
  const mail = (tag: string) => `vs_${tag.toLowerCase()}_${stamp}@test.internal`;

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `VS${tag}${stamp}`, name: `Verify Staff ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 30 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedComplaintCategories(db, s.id);
    return s;
  };
  const catalog = await db.select({ id: permissions.id, code: permissions.code }).from(permissions);
  const permId = (code: string) => {
    const p = catalog.find((x) => x.code === code);
    if (!p) throw new Error(`permission ${code} is missing: run npx tsx scripts/seed.ts`);
    return p.id;
  };
  const mkRole = async (societyId: string, name: string, perms: string[], isSystemAdmin = false) => {
    const [r] = await db.insert(societyRoles).values({ societyId, name, isSystemAdmin }).returning();
    if (perms.length) await db.insert(rolePermissions).values(perms.map((p) => ({ societyId, roleId: r.id, permissionId: permId(p) })));
    return r;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db.insert(users).values({ email: mail(tag), fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" }).returning();
    ids.users.push(u.id);
    return u;
  };
  const join = (userId: string, societyId: string, roleId: string) => db.insert(userSocietyRoles).values({ userId, societyId, roleId, isActive: true });
  const login = async (email: string, password = PASSWORD, societyId?: string) => {
    const c = new Client();
    const r = await c.post("/api/auth/login", { email, password, ...(societyId ? { societyId } : {}) });
    return { c, status: r.status };
  };
  const mkStaff = async (societyId: string, tag: string, perms: string[], isAdmin = false) => {
    const role = await mkRole(societyId, `${tag} role`, perms, isAdmin);
    const u = await mkUser(tag);
    await join(u.id, societyId, role.id);
    return { ...u, role, c: (await login(u.email)).c };
  };

  try {
    const [A, B] = [await mkSociety("A"), await mkSociety("B")];
    const admin = await mkStaff(A.id, "Admin", [], true);
    const hr = await mkStaff(A.id, "HR", ["staff.manage", "notices.view"]);
    const roler = await mkStaff(A.id, "Roler", ["staff.manage_roles", "notices.view"]);
    const setter = await mkStaff(A.id, "Setter", ["society.manage_settings"]);
    const builder = await mkStaff(A.id, "Builder", ["buildings.create"]);
    const treasurer = await mkStaff(A.id, "Treasurer", ["accounting.view", "notices.view"]);
    const reader = await mkStaff(A.id, "Reader", ["notices.view"]);
    const adminB = await mkStaff(B.id, "AdminB", [], true);
    const S = "/api/admin/staff";
    const reset = (id: string) => `${S}/${id}/reset-password`;
    const perms = (id: string) => `/api/admin/roles/${id}/permissions`;
    const codesOf = async (roleId: string) =>
      (await db.select({ c: permissions.code }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(eq(rolePermissions.roleId, roleId)))
        .map((x) => x.c)
        .sort()
        .join();

    console.log("\n[1] The four permissions exist and can be given to a role");
    let r = await admin.c.get(perms(reader.role.id));
    const codes = (r.body.permissions as Json[]).map((p) => p.code);
    check("all four are in the list", NEW_PERMISSIONS.every((c) => codes.includes(c)), codes);
    const spare = await mkRole(A.id, "Spare", []);
    r = await admin.c.put(perms(spare.id), { permissionIds: NEW_PERMISSIONS.map(permId) });
    check("admin gives them to a role", r.status === 200 && (await codesOf(spare.id)) === NEW_PERMISSIONS.join(), r.body);
    r = await admin.c.put(perms(spare.id), { permissionIds: [] });
    check("and takes them away", r.status === 200 && (await codesOf(spare.id)) === "", r.body);
    r = await admin.c.put(perms(spare.id), { permissionIds: ["00000000-0000-4000-8000-000000000000"] });
    check("unknown permission -> 400", r.status === 400, r.status);

    console.log("\n[2] Each permission opens its own job, and nothing else");
    const bld = (n: string) => ({ name: `Tower ${n}`, code: `T${n}` });
    check("buildings.create adds a building", (r = await builder.c.post("/api/admin/buildings", bld("1"))).status < 300, r.body);
    r = await builder.c.get("/admin/buildings");
    check("and opens the Buildings page with its buttons", r.status === 200 && r.text.includes("Add Building") && !/Access Denied/i.test(r.text), r.status);
    check("without it -> 403", (await hr.c.post("/api/admin/buildings", bld("2"))).status === 403);
    const [set] = await db.select().from(societySettings).where(eq(societySettings.societyId, A.id));
    const settings = (over: Json = {}) => ({
      financialYearStartMonth: set.financialYearStartMonth, financialYearStartDay: set.financialYearStartDay, receiptPrefix: set.receiptPrefix,
      voucherPrefix: set.voucherPrefix, overdueInterestRateAnnual: set.overdueInterestRateAnnual, expenseMakerChecker: set.expenseMakerChecker,
      billingFrequencyMonths: set.billingFrequencyMonths, residentComplaintsVisible: true, ...over,
    });
    check("society.manage_settings saves the settings", (r = await setter.c.put("/api/admin/settings", settings())).status === 200, r.body);
    check("without it -> 403", (await hr.c.put("/api/admin/settings", settings())).status === 403);
    r = await hr.c.post(S, { email: mail("new1"), fullName: "New One", roleId: reader.role.id });
    check("staff.manage adds a staff user with a role within its own permissions", r.status === 201, r.body);
    if (r.body.user) ids.users.push(r.body.user.id);
    r = await hr.c.post(reset(reader.id), { newPassword: "Another1234!" });
    check("and resets that kind of user's password", r.status === 200 && (await login(reader.email, "Another1234!")).status === 200, r.body);
    check("and its own", (await hr.c.post(reset(hr.id), { newPassword: PASSWORD })).status === 200);
    hr.c = (await login(hr.email)).c;
    r = await roler.c.post("/api/admin/roles", { name: "Helper" });
    check("staff.manage_roles creates a role", r.status === 201, r.body);
    const helper = r.body.role as Json;
    r = await roler.c.put(perms(helper.id), { permissionIds: [permId("notices.view")] });
    check("and gives it a permission it has itself", r.status === 200 && (await codesOf(helper.id)) === "notices.view", r.body);
    check("staff.manage cannot create roles, manage_roles cannot add staff", (await hr.c.post("/api/admin/roles", { name: "X1" })).status === 403 && (await roler.c.post(S, { email: mail("x"), fullName: "X Y", roleId: reader.role.id })).status === 403);

    console.log("\n[3] No way up");
    const refused = async (name: string, p: Promise<{ status: number; body: Json }>) => {
      const x = await p;
      check(`${name} -> 403`, x.status === 403, [x.status, x.body]);
    };
    await refused("staff manager adds a new Society Admin", hr.c.post(S, { email: mail("evil"), fullName: "Evil", roleId: admin.role.id }));
    await refused("staff manager adds someone with accounting access it lacks", hr.c.post(S, { email: mail("evil"), fullName: "Evil", roleId: treasurer.role.id }));
    check("no account was created by that", (await db.$count(users, eq(users.email, mail("evil")))) === 0);
    await refused("staff manager resets the admin's password", hr.c.post(reset(admin.id), { newPassword: "Stolen1234!" }));
    await refused("staff manager resets the treasurer's password", hr.c.post(reset(treasurer.id), { newPassword: "Stolen1234!" }));
    check("both can still sign in with their own password", (await login(admin.email)).status === 200 && (await login(treasurer.email)).status === 200);
    await refused("role manager gives its own role every permission", roler.c.put(perms(roler.role.id), { permissionIds: catalog.map((p) => p.id) }));
    await refused("role manager gives its own role one more permission", roler.c.put(perms(roler.role.id), { permissionIds: ["staff.manage_roles", "notices.view", "staff.manage"].map(permId) }));
    await refused("role manager takes accounting away from the treasurer", roler.c.put(perms(treasurer.role.id), { permissionIds: [permId("notices.view")] }));
    await refused("role manager changes the admin role", roler.c.put(perms(admin.role.id), { permissionIds: [] }));
    check("roles are unchanged", (await codesOf(roler.role.id)) === "notices.view,staff.manage_roles" && (await codesOf(treasurer.role.id)) === "accounting.view,notices.view");
    r = await roler.c.put(perms(treasurer.role.id), { permissionIds: [permId("accounting.view")] });
    check("it may still change only the part it has (notices.view off, accounting kept)", r.status === 200 && (await codesOf(treasurer.role.id)) === "accounting.view", r.body);
    check("admin may do all of it", (await admin.c.post(reset(treasurer.id), { newPassword: PASSWORD })).status === 200 && (await admin.c.put(perms(treasurer.role.id), { permissionIds: [permId("accounting.view"), permId("notices.view")] })).status === 200);

    console.log("\n[4] Between societies");
    r = await admin.c.post(S, { email: adminB.email, fullName: "Verify AdminB", roleId: reader.role.id });
    check("A's admin can add someone who works for B (one login, two societies)", r.status === 201 && !r.body.temporaryPassword, r.body);
    await refused("but cannot reset that person's password", admin.c.post(reset(adminB.id), { newPassword: "Stolen1234!" }));
    check("the new password does not open B; the old one still does", (await login(adminB.email, "Stolen1234!", B.id)).status === 401 && (await login(adminB.email, PASSWORD, B.id)).status === 200);
    check("A cannot reset a password of B's other staff -> 404", (await adminB.c.post(reset(treasurer.id))).status === 404);
    check("A's role cannot be read or changed from B -> 404", (await adminB.c.get(perms(reader.role.id))).status === 404 && (await adminB.c.put(perms(reader.role.id), { permissionIds: [] })).status === 404);
    check("B cannot use A's role for its staff -> 404", (await adminB.c.post(S, { email: mail("cross"), fullName: "Cross", roleId: reader.role.id })).status === 404);

    console.log("\n[5] The resident complaints switch");
    const [flat] = await db.insert(flats).values({ societyId: A.id, flatNumber: "101", status: "occupied" }).returning();
    const portal = await db.transaction((tx) => provisionFlatPortalAccount(tx, { societyId: A.id, flatId: flat.id, societyCode: A.code, flatNumber: "101" }));
    const res = new Client();
    await res.post("/api/auth/resident-login", { username: portal.account.username, password: portal.temporaryPassword });
    r = await res.get("/api/resident/complaints");
    check("on: the resident has the complaints tab", r.status === 200, r.body);
    check("switch off", (await admin.c.put("/api/admin/settings", settings({ residentComplaintsVisible: false }))).status === 200);
    r = await res.get("/api/resident/complaints");
    check("off: the resident no longer sees complaints", r.status === 404 && r.body.code === "NOT_ENABLED", [r.status, r.body]);
    const [cat] = (await admin.c.get("/api/admin/complaints/categories")).body.categories as Json[];
    r = await res.post("/api/resident/complaints", { categoryId: cat.id, title: "Water leak", description: "Leaking pipe", visibility: "staff" });
    check("and cannot send one", r.status === 404 && r.body.code === "NOT_ENABLED", [r.status, r.body]);
    const [bSet] = await db.select().from(societySettings).where(eq(societySettings.societyId, B.id));
    check("society B's switch is untouched", bSet.residentComplaintsVisible === true);
    await admin.c.put("/api/admin/settings", settings());
    check("on again", (await res.get("/api/resident/complaints")).status === 200);

    console.log("\n[6] Expired subscriptions");
    const [plan] = await db.insert(plans).values({ code: `VSP${stamp}`, name: "Verify plan", priceInr: "0.00", maxFlatsDefault: 10, maxUsersDefault: 5 }).returning();
    ids.plans.push(plan.id);
    const day = (n: number) => new Date(Date.now() + n * 86_400_000);
    const sub = (societyId: string, ends: number, status = "active") =>
      db.insert(subscriptions).values({ societyId, planId: plan.id, status, startsAt: day(-400), expiresAt: day(ends) });
    const [C, D, E] = [await mkSociety("C"), await mkSociety("D"), await mkSociety("E")];
    await sub(A.id, -1); // ended yesterday
    await sub(B.id, 30); // running
    await sub(C.id, -5); // ended, but renewed with a second one
    await sub(C.id, 300);
    await sub(D.id, -5); // ended, society already archived
    await db.update(societies).set({ status: "archived" }).where(eq(societies.id, D.id));
    const five = [A.id, B.id, C.id, D.id, E.id]; // E has no subscription
    const first = await reconcileExpiredSubscriptions(five);
    check("only the society whose period ended is suspended", first.suspended.map((s) => s.code).join() === A.code, first);
    const state = async (id: string) => (await db.select({ s: societies.status }).from(societies).where(eq(societies.id, id)))[0].s;
    check("the others are as before", [await state(B.id), await state(C.id), await state(D.id), await state(E.id)].join() === "active,active,archived,active");
    check("a second run does nothing", (await reconcileExpiredSubscriptions(five)).suspended.length === 0);
    r = await admin.c.get(S);
    check("its staff are locked out", r.status === 403 && /suspended/i.test(r.body.error), r.body);
    check("and its residents", (await res.get("/api/resident/dues")).status === 403);
    check("society B works on", (await adminB.c.get(S)).status === 200);
    const log = await db.execute(sql`SELECT action FROM platform_audit_logs WHERE society_id = ${A.id}`);
    check("the suspension is recorded", (log.rows as Json[]).some((x) => x.action === "society.suspend_expired"), log.rows);
    await db.update(subscriptions).set({ expiresAt: day(30), status: "active" }).where(and(eq(subscriptions.societyId, A.id)));
    await db.update(societies).set({ status: "active" }).where(eq(societies.id, A.id));
    check("after extending, everything is there again", (await admin.c.get(S)).body.staff?.length === 9, (await admin.c.get(S)).body.staff?.length);

    const errs = await db.execute(sql`SELECT path, message FROM app_error_events WHERE occurred_at > to_timestamp(${stamp / 1000})`);
    check("no server errors during the run", errs.rows.length === 0, errs.rows);
  } finally {
    const all = await db.select({ id: users.id }).from(users).where(sql`${users.email} LIKE ${`vs\\_%\\_${stamp}@test.internal`}`);
    for (const id of ids.societies) {
      await db.delete(subscriptions).where(eq(subscriptions.societyId, id));
      await db.execute(sql`DELETE FROM platform_audit_logs WHERE society_id = ${id}`);
      await db.delete(societies).where(eq(societies.id, id));
    }
    if (ids.plans.length) await db.delete(plans).where(inArray(plans.id, ids.plans));
    if (all.length) await db.delete(users).where(inArray(users.id, all.map((u) => u.id)));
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
