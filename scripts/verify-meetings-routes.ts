/**
 * Live HTTP verification of society meetings and their reminders against a running server.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/verify-meetings-routes.ts http://localhost:3100
 *
 * Creates two throw-away societies with staff of different roles and resident flats, checks every
 * meetings route (anonymous 401, wrong account type 403, missing permission 403, the other society
 * 404) and the whole flow, and removes everything it created.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  flats,
  meetings,
  permissions,
  platformUsers,
  rolePermissions,
  societies,
  societyLimits,
  societyRoles,
  societySettings,
  userSocietyRoles,
  users,
} from "../db/schema";
import { hashPassword } from "../lib/auth/password";
import { provisionFlatPortalAccount } from "../lib/services/provisioning";
import { occurrence } from "../lib/services/meetings/schedule";
import { runIntegrityChecks } from "./check-integrity";

const BASE = process.argv[2] ?? "http://localhost:3100";
const ORIGIN = new URL(BASE).origin;
const PASSWORD = "VerifyPass123!x";
const M = "/api/admin/meetings";
const R = "/api/resident/meetings";
const UUID0 = "00000000-0000-4000-8000-000000000000";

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
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const r = await fetch(BASE + path, {
      method,
      redirect: "manual",
      headers: {
        ...(method !== "GET" ? { origin: ORIGIN } : {}),
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.jar.size ? { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
        ...extra,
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
  patch = (p: string, b: unknown = {}) => this.req("PATCH", p, b);
  async login(path: string, payload: Json) {
    const r = await this.post(path, payload);
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${r.text.slice(0, 200)}`);
    return this;
  }
}

const day = (n = 0) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const stamp = Date.now();
  const ids = { societies: [] as string[], users: [] as string[], platform: [] as string[] };

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `VM${tag}${stamp}`, name: `Verify Meetings ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    return s;
  };
  const mkStaff = async (societyId: string, tag: string, perms: string[], isSystemAdmin = false) => {
    const [u] = await db
      .insert(users)
      .values({ email: `vm_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.users.push(u.id);
    const [role] = await db.insert(societyRoles).values({ societyId, name: `${tag} role`, isSystemAdmin }).returning();
    if (perms.length) {
      const rows = await db.select({ id: permissions.id }).from(permissions).where(inArray(permissions.code, perms));
      if (rows.length !== perms.length) throw new Error("permissions missing: run npm run db:meetings");
      await db.insert(rolePermissions).values(rows.map((p) => ({ societyId, roleId: role.id, permissionId: p.id })));
    }
    await db.insert(userSocietyRoles).values({ userId: u.id, societyId, roleId: role.id, isActive: true });
    const login = () => new Client().login("/api/auth/login", { email: u.email, password: PASSWORD });
    return { id: u.id, c: await login(), login };
  };
  const mkFlat = async (s: { id: string; code: string }, flatNumber: string) => {
    const [flat] = await db.insert(flats).values({ societyId: s.id, flatNumber, status: "occupied" }).returning();
    const p = await db.transaction((tx) => provisionFlatPortalAccount(tx, { societyId: s.id, flatId: flat.id, societyCode: s.code, flatNumber }));
    return new Client().login("/api/auth/resident-login", { username: p.account.username, password: p.temporaryPassword });
  };

  try {
    const [A, B] = [await mkSociety("A"), await mkSociety("B")];
    const admin = await mkStaff(A.id, "Admin", [], true);
    const secretary = await mkStaff(A.id, "Secretary", ["meetings.manage"]);
    const viewer = await mkStaff(A.id, "Viewer", ["meetings.view"]);
    const member = await mkStaff(A.id, "Member", []);
    const clerk = await mkStaff(A.id, "Clerk", ["accounting.view"]);
    const adminB = await mkStaff(B.id, "AdminB", [], true);
    const flat = await mkFlat(A, "101");
    const flatB = await mkFlat(B, "101");
    const [pu] = await db
      .insert(platformUsers)
      .values({ email: `vm_platform_${stamp}@test.internal`, fullName: "Verify Platform", passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.platform.push(pu.id);
    const plat = await new Client().login("/api/auth/login", { email: pu.email, password: PASSWORD, accountType: "platform" });
    const anon = new Client();

    console.log("\n[1] Who may call each route");
    const manage: Array<[string, string]> = [
      ["POST", M], ["PATCH", `${M}/${UUID0}`], ["POST", `${M}/${UUID0}/status`], ["PATCH", `${M}/plans/${UUID0}`], ["GET", `${M}/staff`],
    ];
    const read: Array<[string, string]> = [["GET", M], ["GET", `${M}/${UUID0}`], ["GET", `${M}/reminders`]];
    for (const [m, p] of [...manage, ...read]) {
      const b = m === "GET" ? undefined : {};
      const got = [(await anon.req(m, p, b)).status, (await flat.req(m, p, b)).status, (await plat.req(m, p, b)).status];
      check(`${m} ${p.replace(UUID0, ":id")} anon 401 / resident 403 / platform 403`, got.join() === "401,403,403", got);
    }
    for (const [m, p] of manage) {
      const b = m === "GET" ? undefined : {};
      const got = [(await viewer.c.req(m, p, b)).status, (await clerk.c.req(m, p, b)).status];
      check(`${m} ${p.replace(UUID0, ":id")} without meetings.manage 403`, got.join() === "403,403", got);
    }
    for (const p of [R, `${R}/reminders`, `${R}/${UUID0}`]) {
      const got = [(await anon.get(p)).status, (await admin.c.get(p)).status];
      check(`GET ${p.replace(UUID0, ":id")} anon 401 / staff 403`, got.join() === "401,403", got);
    }
    let r = await admin.c.req("POST", M, {}, { origin: "https://evil.example" });
    check("a request from another website is refused (403)", r.status === 403, r.status);

    console.log("\n[2] Scheduling");
    const date = day(5);
    const base = { title: "Committee meeting", meetingDate: date, startTime: "23:30", venue: "Clubhouse", audience: "admins" };
    const repeat = { frequencyMonths: 1, repeatBy: "date" };
    for (const [name, body, status] of [
      ["missing time", { ...base, startTime: undefined }, 400],
      ["time 25:00", { ...base, startTime: "25:00" }, 400],
      ["30 February", { ...base, meetingDate: "2027-02-30" }, 400],
      ["every 2 months", { ...base, repeat: { ...repeat, frequencyMonths: 2 } }, 400],
      ["reminder 0 days before", { ...base, remindDays: 0 }, 400],
      ["unknown audience", { ...base, audience: "public" }, 400],
      ["a societyId in the body", { ...base, societyId: B.id }, 400],
      ["yesterday", { ...base, meetingDate: day(-1) }, 422],
      ["end before start", { ...base, endTime: "22:00" }, 422],
      ["chosen, but nobody chosen", { ...base, audience: "chosen", inviteeIds: [] }, 422],
      ["society B's admin as a chosen person", { ...base, audience: "chosen", inviteeIds: [adminB.id] }, 422],
    ] as Array<[string, Json, number]>) {
      r = await admin.c.post(M, body);
      check(`${name} -> ${status}`, r.status === status, [r.status, r.body]);
    }
    r = await admin.c.get(`${M}/staff`);
    check("people to choose from: A's staff only, names and roles only", r.body.staff?.length === 5 && !r.body.staff.some((s: Json) => s.id === adminB.id) && Object.keys(r.body.staff[0]).sort().join() === "id,isAdmin,name,roles", r.body);
    r = await secretary.c.post(M, { ...base, endTime: "23:45", audience: "chosen", inviteeIds: [member.id], agenda: "Lift repair", repeat });
    check("secretary schedules a monthly meeting for a chosen member -> 201", r.status === 201, r.body);
    const m1 = r.body.meeting as Json;
    r = await admin.c.post(M, { ...base, title: "General meeting", audience: "everyone", meetingDate: day(6) });
    check("admin schedules a single meeting for everyone -> 201", r.status === 201 && r.body.meeting.planId === null, r.body);
    const m2 = r.body.meeting as Json;
    r = await admin.c.post(M, { ...base, title: "Later meeting", audience: "everyone", meetingDate: day(40) });
    const m3 = r.body.meeting as Json;

    console.log("\n[3] Reminders");
    const titles = async (c: Client, p = `${M}/reminders`) => ((await c.get(p)).body.reminders as Json[])?.map((x) => x.title).join();
    check("admin is reminded of both, not of the one 40 days away", (await titles(admin.c)) === "Committee meeting,General meeting", await titles(admin.c));
    check("chosen member too", (await titles(member.c)) === "Committee meeting,General meeting");
    check("clerk: only the general meeting", (await titles(clerk.c)) === "General meeting");
    check("resident: only the general meeting", (await titles(flat, `${R}/reminders`)) === "General meeting");
    check("society B: nothing for its admin or residents", (await titles(adminB.c)) === "" && (await titles(flatB, `${R}/reminders`)) === "");
    r = await admin.c.get(`${M}/reminders`);
    check("counts the days and shows time and place", r.body.reminders[0].daysLeft === 5 && r.body.reminders[0].startTime === "23:30" && r.body.reminders[0].venue === "Clubhouse", r.body.reminders?.[0]);
    const again = await admin.login();
    const r2 = await again.get(`${M}/reminders`);
    check("shown on another device or after another login, with a new login key", r2.body.reminders?.length === 2 && r2.body.loginKey !== r.body.loginKey, [r.body.loginKey, r2.body.loginKey]);
    await admin.c.post("/api/auth/refresh");
    check("the login key stays the same while signed in", (await admin.c.get(`${M}/reminders`)).body.loginKey === r.body.loginKey);
    const bell = async (c: Client, p = "/api/admin/notifications") => ((await c.get(p)).body.notifications as Json[]).filter((n) => n.entityType === "meeting");
    let b = await bell(admin.c);
    check("admin's bell has each reminder once", b.length === 2 && b.every((n) => n.type === "meeting.reminder"), b);
    b = await bell(flat, "/api/resident/notifications");
    check("resident's bell has one, with date, time and place", b.length === 1 && /11:30 pm, Clubhouse/.test(b[0].body), b);

    console.log("\n[4] Reading and isolation");
    r = await viewer.c.get(M);
    check("viewer sees all 3 and the schedule", r.body.total === 3 && r.body.plans.length === 1 && r.body.you.canManage === false, r.body);
    r = await clerk.c.get(M);
    check("clerk sees only the 2 for everyone, without settings", r.body.total === 2 && r.body.plans.length === 0 && !("audience" in r.body.meetings[0]), r.body);
    check("clerk cannot open the committee meeting -> 404", (await clerk.c.get(`${M}/${m1.id}`)).status === 404);
    r = await member.c.get(`${M}/${m1.id}`);
    check("the chosen member can, with its agenda", r.status === 200 && r.body.meeting.agenda === "Lift repair" && !("invitees" in r.body.meeting), r.body);
    check("resident cannot open the committee meeting -> 404", (await flat.get(`${R}/${m1.id}`)).status === 404);
    check("resident opens the general meeting", (await flat.get(`${R}/${m2.id}`)).body.meeting?.title === "General meeting");
    const cross = [
      await adminB.c.get(`${M}/${m1.id}`),
      await adminB.c.patch(`${M}/${m1.id}`, { title: "Hijack" }),
      await adminB.c.post(`${M}/${m1.id}/status`, { action: "cancel" }),
      await adminB.c.patch(`${M}/plans/${m1.planId}`, { isActive: false }),
      await flatB.get(`${R}/${m2.id}`),
    ].map((x) => x.status);
    check("society B: open, change, cancel, stop, resident open -> all 404", cross.every((s) => s === 404), cross);
    r = await adminB.c.get(M);
    check("society B lists nothing", r.body.total === 0 && r.body.plans.length === 0, r.body);

    console.log("\n[5] Changing");
    r = await admin.c.patch(`${M}/${m1.id}`, { societyId: B.id });
    check("unknown field -> 400", r.status === 400, r.status);
    r = await admin.c.patch(`${M}/${m1.id}`, {});
    check("nothing to change -> 400", r.status === 400, r.status);
    r = await admin.c.patch(`${M}/${m2.id}`, { meetingDate: day(4), venue: "Garden" });
    check("admin moves the general meeting", r.status === 200 && r.body.meeting.meetingDate === day(4), r.body);
    b = await bell(flat, "/api/resident/notifications");
    check("resident is told of the change", b.some((n) => n.type === "meeting.changed" && /Garden/.test(n.body)), b);
    check("so is the clerk, but not the admin who did it", (await bell(clerk.c)).some((n) => n.type === "meeting.changed") && !(await bell(admin.c)).some((n) => n.type === "meeting.changed"));
    r = await admin.c.post(`${M}/${m3.id}/status`, { action: "cancel", reason: "Not needed" });
    check("cancel with a reason", r.status === 200 && r.body.meeting.status === "cancelled", r.body);
    check("resident is told of the cancellation", (await bell(flat, "/api/resident/notifications")).some((n) => n.type === "meeting.cancelled" && /Not needed/.test(n.body)));
    check("cancelled twice -> 409", (await admin.c.post(`${M}/${m3.id}/status`, { action: "cancel" })).status === 409);
    check("held before it starts -> 409", (await admin.c.post(`${M}/${m1.id}/status`, { action: "held" })).status === 409);

    console.log("\n[6] After the meeting");
    // Its time passes: put the monthly meeting (and the schedule it is counted from) on yesterday.
    await db.update(meetings).set({ meetingDate: day(-1), occurrenceDate: day(-1) }).where(eq(meetings.id, m1.id));
    await db.execute(sql`UPDATE meeting_plans SET anchor_date = ${day(-1)} WHERE id = ${m1.planId}`);
    const both = await Promise.all([admin.c, secretary.c, member.c, viewer.c, admin.c, secretary.c].map((c) => c.get(`${M}/reminders`)));
    check("admin and secretary are asked whether it was held; others are not", both.map((x) => x.body.toConfirm?.length).join() === "1,1,0,0,1,1", both.map((x) => x.body.toConfirm?.length));
    const next = occurrence(day(-1), 1, "date", 1);
    r = await viewer.c.get(M);
    const planned = (r.body.meetings as Json[]).filter((x) => x.planId === m1.planId && !x.started);
    check("the next month's meeting is planned once, at the usual time and place", planned.length === 1 && planned[0].meetingDate === next && planned[0].startTime === "23:30" && planned[0].venue === "Clubhouse" && planned[0].audience === "chosen", planned);
    r = await secretary.c.post(`${M}/${m1.id}/status`, { action: "held" });
    check("secretary marks it as held", r.status === 200 && r.body.meeting.status === "held", r.body);
    check("nobody is asked again", (await admin.c.get(`${M}/reminders`)).body.toConfirm.length === 0);
    r = await secretary.c.patch(`${M}/${m1.id}`, { minutes: "Lift repair approved" });
    check("secretary writes the minutes", r.status === 200, r.body);
    check("the member does not see them yet", (await member.c.get(`${M}/${m1.id}`)).body.meeting.minutes === null);
    await secretary.c.patch(`${M}/${m1.id}`, { shareMinutes: true });
    check("after sharing, the member does", (await member.c.get(`${M}/${m1.id}`)).body.meeting.minutes === "Lift repair approved");
    check("a held meeting cannot be moved -> 409", (await admin.c.patch(`${M}/${m1.id}`, { meetingDate: day(3) })).status === 409);
    r = await viewer.c.get(`${M}?scope=past`);
    check("past list has the held and the cancelled one", (r.body.meetings as Json[]).map((x) => x.status).sort().join() === "cancelled,held", r.body.meetings);

    console.log("\n[7] The schedule");
    r = await admin.c.patch(`${M}/plans/${m1.planId}`, { nextDate: day(10), frequencyMonths: 3, startTime: "18:00", endTime: null });
    check("change to every 3 months from a new date", r.status === 200, r.body);
    r = await viewer.c.get(M);
    check("its next meeting moves along", (r.body.meetings as Json[]).some((x) => x.planId === m1.planId && x.meetingDate === day(10) && x.startTime === "18:00") && r.body.plans[0].frequencyMonths === 3, r.body);
    r = await admin.c.patch(`${M}/plans/${m1.planId}`, { isActive: false });
    check("stop repeating", r.status === 200 && r.body.plan.isActive === false, r.body);

    console.log("\n[8] Pages, records, integrity");
    r = await admin.c.get("/admin/meetings");
    check("the Meetings page opens for the admin", r.status === 200 && !/Application error/.test(r.text), r.status);
    r = await clerk.c.get("/admin/meetings");
    check("and for staff without a meetings permission", r.status === 200 && !/Access denied/i.test(r.text), r.status);
    r = await flat.get("/resident");
    check("the resident portal opens", r.status === 200, r.status);
    const logs = await db.execute(sql`SELECT DISTINCT action, society_id FROM audit_logs WHERE society_id IN ${ids.societies} AND action LIKE 'meeting%'`);
    const actions = (logs.rows as Json[]).map((x) => x.action);
    for (const a of ["meeting.create", "meeting.update", "meeting.cancel", "meeting.held", "meeting_plan.update"]) check(`audit: ${a}`, actions.includes(a), actions);
    check("nothing logged against society B", (logs.rows as Json[]).every((x) => x.society_id === A.id));
    for (const s of [A, B]) check(`every integrity check passes for ${s.name}`, (await runIntegrityChecks(s.id)).every((x) => !x.problems));
    const errs = await db.execute(sql`SELECT path, message FROM app_error_events WHERE occurred_at > to_timestamp(${stamp / 1000})`);
    check("no server errors during the run", errs.rows.length === 0, errs.rows);
  } finally {
    for (const id of ids.societies) await db.delete(societies).where(eq(societies.id, id));
    if (ids.users.length) await db.delete(users).where(inArray(users.id, ids.users));
    if (ids.platform.length) await db.delete(platformUsers).where(inArray(platformUsers.id, ids.platform));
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
