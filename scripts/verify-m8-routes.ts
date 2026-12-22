/**
 * Live HTTP verification of Milestone 8 (complaints, notices, notifications, security hardening,
 * monitoring) against a running server.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/verify-m8-routes.ts http://localhost:3100
 *
 * Creates two throw-away societies (A and B) with staff of different roles and three resident flats
 * (owner, tenant, owner in B), then checks every M8 route: anonymous 401, wrong account type 403,
 * missing permission 403, and that society B (even its admin, who holds every permission) gets 404
 * for every record of society A. Also checks resident visibility rules, CSRF, security headers,
 * session rotation / reuse / logout, login throttling, monitoring and new-society provisioning.
 * Removes everything it created (database and object storage).
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import {
  flatOccupancies,
  flats,
  payments,
  permissions,
  plans,
  platformUsers,
  residents,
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
import { seedChartOfAccounts } from "../lib/services/accounting/chart-of-accounts";
import { COMPLAINT_MANAGER_PERMISSIONS, seedComplaintCategories } from "../lib/services/roles/standard";

const BASE = process.argv[2] ?? "http://localhost:3000";
const ORIGIN = new URL(BASE).origin;
const PASSWORD = "VerifyPass123!x";
const C = "/api/admin/complaints";
const N = "/api/admin/notices";
const UUID0 = "00000000-0000-4000-8000-000000000000";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
interface Res {
  status: number;
  body: Json;
  headers: Headers;
  bytes?: Uint8Array;
}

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
    console.log(`  ✗ ${name}${detail !== undefined ? "  -> " + JSON.stringify(detail).slice(0, 400) : ""}`);
  }
}

/** A fake client address per run, so throttling tests never block 127.0.0.1 for other suites. */
const RUN_OCTET = Math.floor(Math.random() * 250);
const ipOf = (n: number) => `198.51.${RUN_OCTET}.${n}`;

class Client {
  jar = new Map<string, string>();
  constructor(public ip = ipOf(1)) {}
  get cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  absorb(h: Headers) {
    for (const c of h.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      const expired = attrs.some((a) => /max-age=0/i.test(a) || /expires=thu, 01 jan 1970/i.test(a));
      if (!v || expired) this.jar.delete(k);
      else this.jar.set(k, v);
    }
  }
  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Res> {
    const isForm = body instanceof FormData;
    const r = await fetch(BASE + path, {
      method,
      headers: {
        "x-forwarded-for": this.ip,
        ...(method !== "GET" && method !== "HEAD" ? { origin: ORIGIN } : {}),
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        ...(this.jar.size ? { cookie: this.cookie } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    this.absorb(r.headers);
    const ct = r.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, body: { bytes: bytes.byteLength }, headers: r.headers, bytes };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: unknown) => this.req("POST", p, b ?? {});
  patch = (p: string, b?: unknown) => this.req("PATCH", p, b ?? {});
  del = (p: string) => this.req("DELETE", p);
  async login(path: string, payload: Json) {
    const r = await this.post(path, payload);
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${JSON.stringify(r.body)}`);
    return r;
  }
}

async function openStorage() {
  const { Files } = await import("files-sdk");
  const { neon } = await import("files-sdk/neon");
  return new Files({ adapter: neon({ bucket: process.env.STORAGE_BUCKET || "uploads" }) });
}
const enc = (s: string) => new TextEncoder().encode(s);
function upload(bytes: Uint8Array, name: string, type = "application/octet-stream") {
  const fd = new FormData();
  fd.append("file", new Blob([bytes as BlobPart], { type }), name);
  return fd;
}
const PDF = enc("%PDF-1.4\n% complaint evidence\n%%EOF");
const ist = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function main() {
  const storage = await openStorage();
  const stamp = Date.now();
  const ids: { societies: string[]; users: string[]; platformUsers: string[]; plans: string[] } = {
    societies: [],
    users: [],
    platformUsers: [],
    plans: [],
  };

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `V8${tag}${stamp}`.slice(0, 32), name: `Verify M8 ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedChartOfAccounts(s.id);
    await seedComplaintCategories(db, s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `v8_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.users.push(u.id);
    return u;
  };
  const grant = async (societyId: string, userId: string, name: string, isAdmin: boolean, perms: readonly string[]) => {
    const [role] = await db.insert(societyRoles).values({ societyId, name: `${name} ${userId.slice(0, 4)}`, isSystemAdmin: isAdmin }).returning();
    for (const code of perms) {
      const [p] = await db.select().from(permissions).where(eq(permissions.code, code)).limit(1);
      if (!p) throw new Error(`permission ${code} missing from DB (run npm run db:m8)`);
      await db.insert(rolePermissions).values({ societyId, roleId: role.id, permissionId: p.id });
    }
    await db.insert(userSocietyRoles).values({ userId, societyId, roleId: role.id, isActive: true });
  };
  const mkFlat = async (soc: { id: string; code: string }, number: string, occupancy: "primary_owner" | "tenant" | null) => {
    const [flat] = await db.insert(flats).values({ societyId: soc.id, flatNumber: number, status: "occupied" }).returning();
    if (occupancy) {
      const [res] = await db.insert(residents).values({ societyId: soc.id, fullName: `Resident ${number}` }).returning();
      await db.insert(flatOccupancies).values({ societyId: soc.id, flatId: flat.id, residentId: res.id, occupancyType: occupancy, isPrimary: true, startDate: ist(-30) });
    }
    const portal = await db.transaction((tx) =>
      provisionFlatPortalAccount(tx, { societyId: soc.id, flatId: flat.id, societyCode: soc.code, flatNumber: flat.flatNumber })
    );
    return { flat, portal };
  };

  try {
    const socA = await mkSociety("A");
    const socB = await mkSociety("B");
    const adminA = await mkUser("adminA");
    const manager = await mkUser("manager"); // Complaint Manager role
    const recorder = await mkUser("recorder"); // complaints.create only
    const worker = await mkUser("worker"); // complaints.view + resolve
    const cviewer = await mkUser("cviewer"); // complaints.view only
    const nmanager = await mkUser("nmanager"); // notices.manage
    const nviewer = await mkUser("nviewer"); // notices.view
    const accountant = await mkUser("accountant"); // no M8 permission
    const adminB = await mkUser("adminB");
    const workerB = await mkUser("workerB");
    await grant(socA.id, adminA.id, "Admin", true, []);
    await grant(socA.id, manager.id, "Complaint Manager", false, COMPLAINT_MANAGER_PERMISSIONS);
    await grant(socA.id, recorder.id, "Front desk", false, ["complaints.create"]);
    await grant(socA.id, worker.id, "Maintenance", false, ["complaints.view", "complaints.resolve"]);
    await grant(socA.id, cviewer.id, "Committee", false, ["complaints.view"]);
    await grant(socA.id, nmanager.id, "Secretary", false, ["notices.manage"]);
    await grant(socA.id, nviewer.id, "Member", false, ["notices.view"]);
    await grant(socA.id, accountant.id, "Accountant", false, ["accounting.view", "maintenance.collect"]);
    await grant(socB.id, adminB.id, "Admin", true, []);
    await grant(socB.id, workerB.id, "Maintenance", false, ["complaints.view", "complaints.resolve"]);

    const owner = await mkFlat(socA, "101", "primary_owner");
    const tenant = await mkFlat(socA, "102", "tenant");
    const ownerB = await mkFlat(socB, "101", "primary_owner");

    const [platformAdmin] = await db
      .insert(platformUsers)
      .values({ email: `v8_platform_${stamp}@test.internal`, fullName: "Verify Platform", passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.platformUsers.push(platformAdmin.id);

    const anon = new Client();
    const cA = new Client();
    const cMgr = new Client();
    const cRec = new Client();
    const cWork = new Client();
    const cCView = new Client();
    const cNMgr = new Client();
    const cNView = new Client();
    const cAcc = new Client();
    const cB = new Client();
    const cWorkB = new Client();
    const rOwner = new Client();
    const rTenant = new Client();
    const rOwnerB = new Client();
    const cPlat = new Client();
    const staffLogin = (c: Client, u: { email: string }) => c.login("/api/auth/login", { email: u.email, password: PASSWORD });
    await staffLogin(cA, adminA);
    await staffLogin(cMgr, manager);
    await staffLogin(cRec, recorder);
    await staffLogin(cWork, worker);
    await staffLogin(cCView, cviewer);
    await staffLogin(cNMgr, nmanager);
    await staffLogin(cNView, nviewer);
    await staffLogin(cAcc, accountant);
    await staffLogin(cB, adminB);
    await staffLogin(cWorkB, workerB);
    await rOwner.login("/api/auth/resident-login", { username: owner.portal.account.username, password: owner.portal.temporaryPassword });
    await rTenant.login("/api/auth/resident-login", { username: tenant.portal.account.username, password: tenant.portal.temporaryPassword });
    await rOwnerB.login("/api/auth/resident-login", { username: ownerB.portal.account.username, password: ownerB.portal.temporaryPassword });
    await cPlat.login("/api/auth/login", { email: platformAdmin.email, password: PASSWORD, accountType: "platform" });

    // ------------------------------------------------------------ 1. auth matrix
    console.log("\n[1] Every M8 staff route rejects anonymous (401), residents (403) and platform admins (403)");
    const staffRoutes: Array<[string, string]> = [
      ["GET", C], ["POST", C], ["GET", `${C}/${UUID0}`], ["PATCH", `${C}/${UUID0}`],
      ["POST", `${C}/${UUID0}/assign`], ["POST", `${C}/${UUID0}/triage`], ["POST", `${C}/${UUID0}/status`],
      ["POST", `${C}/${UUID0}/comments`], ["POST", `${C}/${UUID0}/attachments`],
      ["GET", `${C}/${UUID0}/attachments/${UUID0}`], ["DELETE", `${C}/${UUID0}/attachments/${UUID0}`],
      ["GET", `${C}/assignees`], ["GET", `${C}/categories`], ["POST", `${C}/categories`], ["PATCH", `${C}/categories/${UUID0}`],
      ["GET", N], ["POST", N], ["GET", `${N}/${UUID0}`], ["PATCH", `${N}/${UUID0}`], ["DELETE", `${N}/${UUID0}`],
      ["POST", `${N}/${UUID0}/publish`], ["POST", `${N}/${UUID0}/archive`], ["POST", `${N}/${UUID0}/attachments`],
      ["GET", `${N}/${UUID0}/attachments/${UUID0}`], ["DELETE", `${N}/${UUID0}/attachments/${UUID0}`],
      ["GET", "/api/admin/notifications"], ["POST", "/api/admin/notifications/read"],
    ];
    for (const [m, p] of staffRoutes) {
      const body = m === "POST" || m === "PATCH" ? {} : undefined;
      const a = await anon.req(m, p, body);
      const r = await rOwner.req(m, p, body);
      const pl = await cPlat.req(m, p, body);
      check(`${m} ${p.replace(/[0-9a-f-]{36}/g, ":id")} anon=401 resident=403 platform=403`, a.status === 401 && r.status === 403 && pl.status === 403, [a.status, r.status, pl.status]);
    }
    console.log("\n    Resident routes reject anonymous (401) and staff (403)");
    const residentRoutes: Array<[string, string]> = [
      ["GET", "/api/resident/complaints"], ["POST", "/api/resident/complaints"], ["GET", `/api/resident/complaints/${UUID0}`],
      ["POST", `/api/resident/complaints/${UUID0}/attachments`], ["GET", `/api/resident/complaints/${UUID0}/attachments/${UUID0}`],
      ["GET", "/api/resident/notices"], ["GET", `/api/resident/notices/${UUID0}`], ["GET", `/api/resident/notices/${UUID0}/attachments/${UUID0}`],
      ["GET", "/api/resident/notifications"], ["POST", "/api/resident/notifications/read"],
    ];
    for (const [m, p] of residentRoutes) {
      const body = m === "POST" ? {} : undefined;
      const a = await anon.req(m, p, body);
      const s = await cA.req(m, p, body);
      check(`${m} ${p.replace(/[0-9a-f-]{36}/g, ":id")} anon=401 staff=403`, a.status === 401 && s.status === 403, [a.status, s.status]);
    }
    console.log("\n    Accountant (no complaint / notice permission) is refused");
    for (const [m, p] of [["GET", C], ["POST", C], ["GET", `${C}/categories`], ["GET", N], ["POST", N]] as Array<[string, string]>) {
      const r = await cAcc.req(m, p, m === "POST" ? {} : undefined);
      check(`accountant ${m} ${p} = 403`, r.status === 403, r.status);
    }

    // ------------------------------------------------------------ 2. categories
    console.log("\n[2] Complaint categories");
    let r = await cCView.get(`${C}/categories`);
    check("viewer lists the 10 default categories", r.status === 200 && r.body.categories?.length === 10, r.body);
    const plumbing = (r.body.categories as Json[]).find((c) => c.name === "Plumbing")!;
    r = await cB.get(`${C}/categories`);
    const plumbingB = (r.body.categories as Json[]).find((c) => c.name === "Plumbing")!;
    check("society B has its own categories", r.status === 200 && plumbingB.id !== plumbing.id, r.body);
    r = await cWork.post(`${C}/categories`, { name: "Gym" });
    check("worker cannot add categories (403)", r.status === 403, r.status);
    r = await cMgr.post(`${C}/categories`, { name: "Gym", description: "Gym equipment" });
    check("manager adds a category", r.status === 201 && r.body.category?.name === "Gym", r.body);
    const gym = r.body.category as Json;
    r = await cMgr.post(`${C}/categories`, { name: "gym" });
    check("duplicate name (any case) refused (409)", r.status === 409, r.status);
    r = await cMgr.post(`${C}/categories`, { name: "X", extra: 1 });
    check("invalid body refused (400)", r.status === 400, r.status);
    r = await cB.patch(`${C}/categories/${gym.id}`, { name: "Hacked" });
    check("society B cannot edit A's category (404)", r.status === 404, r.status);
    r = await cMgr.patch(`${C}/categories/${gym.id}`, { isActive: false });
    check("manager retires a category", r.status === 200 && r.body.category?.isActive === false, r.body);
    r = await cMgr.get(`${C}/categories?active=true`);
    check("active filter hides retired", r.status === 200 && !(r.body.categories as Json[]).some((c) => c.id === gym.id), r.body.categories?.length);

    // ------------------------------------------------------------ 3. create
    console.log("\n[3] Recording complaints");
    const base = { categoryId: plumbing.id, title: "Leaking pipe in bathroom", description: "Water leaking from the ceiling pipe", flatId: owner.flat.id };
    r = await cCView.post(C, base);
    check("viewer cannot record (403)", r.status === 403, r.status);
    r = await cRec.post(C, { ...base, assignedToUserId: worker.id });
    check("recorder cannot assign while recording (403)", r.status === 403, r.status);
    r = await cRec.post(C, { ...base, categoryId: gym.id });
    check("retired category refused (422)", r.status === 422, r.status);
    r = await cRec.post(C, { ...base, categoryId: plumbingB.id });
    check("society B's category refused (404)", r.status === 404, r.status);
    r = await cRec.post(C, { ...base, flatId: ownerB.flat.id });
    check("society B's flat refused (404)", r.status === 404, r.status);
    r = await cRec.post(C, { ...base, title: "x" });
    check("short title refused (400)", r.status === 400, r.status);
    r = await cRec.post(C, { ...base, societyId: socB.id });
    check("societyId in the body refused (400, strict)", r.status === 400, r.status);
    r = await cRec.post(C, { ...base, reportedByName: "Mr Shah", reportedByPhone: "+91 98200 00000", reportedVia: "phone", priority: "high" });
    check("recorder records complaint #1", r.status === 201 && r.body.complaint?.complaintNumber === 1 && r.body.complaint?.status === "open", r.body);
    const c1 = r.body.complaint as Json;
    r = await cMgr.post(C, { ...base, flatId: tenant.flat.id, title: "Lift stuck on 3rd floor", assignedToUserId: cviewer.id });
    check("assignee without complaints.resolve refused (422)", r.status === 422 && r.body.code === "INVALID_ASSIGNEE", r.body);
    r = await cMgr.post(C, { ...base, flatId: tenant.flat.id, title: "Lift stuck on 3rd floor", assignedToUserId: workerB.id });
    check("assignee from society B refused (422)", r.status === 422, r.status);
    r = await cMgr.post(C, { ...base, flatId: tenant.flat.id, title: "Lift stuck on 3rd floor", assignedToUserId: worker.id, dueDate: ist(-1) });
    check("manager records #2 assigned to worker", r.status === 201 && r.body.complaint?.complaintNumber === 2 && r.body.complaint?.assignedToUserId === worker.id, r.body);
    const c2 = r.body.complaint as Json;
    r = await cMgr.post(C, { categoryId: plumbing.id, title: "Common area lights off", description: "Lobby lights are off since yesterday", location: "Lobby" });
    check("common-area complaint without a flat (#3)", r.status === 201 && r.body.complaint?.complaintNumber === 3 && r.body.complaint?.flatId === null, r.body);
    const c3 = r.body.complaint as Json;
    r = await cB.post(C, { categoryId: plumbingB.id, title: "B complaint", description: "Society B complaint", flatId: ownerB.flat.id });
    check("society B numbers its complaints from 1", r.status === 201 && r.body.complaint?.complaintNumber === 1, r.body);
    const cB1 = r.body.complaint as Json;
    const parallel = await Promise.all([1, 2, 3].map((i) => cMgr.post(C, { categoryId: plumbing.id, title: `Parallel ${i}`, description: "Parallel numbering" })));
    const nums = parallel.map((p) => p.body.complaint?.complaintNumber).sort();
    check("parallel complaints get distinct numbers 4,5,6", JSON.stringify(nums) === "[4,5,6]", nums);

    // ------------------------------------------------------------ 4. list / detail / isolation
    console.log("\n[4] List, detail and isolation");
    r = await cCView.get(C);
    check("list has A's 6 complaints with counts", r.status === 200 && r.body.total === 6 && r.body.counts?.open === 6 && r.body.counts?.overdue === 1, { total: r.body.total, counts: r.body.counts });
    check("list never includes B's complaint", !(r.body.complaints as Json[]).some((c) => c.id === cB1.id));
    r = await cCView.get(`${C}?q=%232`);
    check("search by #number", r.status === 200 && r.body.total === 1 && r.body.complaints[0].id === c2.id, r.body.total);
    r = await cCView.get(`${C}?q=lift`);
    check("search by text", r.status === 200 && r.body.total === 1, r.body.total);
    r = await cWork.get(`${C}?assignedTo=me`);
    check("assignedTo=me", r.status === 200 && r.body.total === 1 && r.body.complaints[0].id === c2.id, r.body.total);
    r = await cCView.get(`${C}?overdue=true`);
    check("overdue filter", r.status === 200 && r.body.total === 1 && r.body.complaints[0].overdue === true, r.body.total);
    r = await cCView.get(`${C}?flatId=${owner.flat.id}&priority=high`);
    check("flat + priority filters", r.status === 200 && r.body.total === 1 && r.body.complaints[0].flatLabel?.startsWith("101"), r.body);
    r = await cCView.get(`${C}?status=bogus`);
    check("bad status filter refused (400)", r.status === 400, r.status);
    r = await cCView.get(`${C}?pageSize=2&page=2&sort=oldest`);
    check("pagination", r.status === 200 && r.body.complaints.length === 2 && r.body.complaints[0].complaintNumber === 3, r.body.complaints?.map((c: Json) => c.complaintNumber));
    r = await cB.get(C);
    check("society B's list has only its own", r.status === 200 && r.body.total === 1 && r.body.complaints[0].id === cB1.id, r.body.total);
    r = await cB.get(`${C}?flatId=${owner.flat.id}`);
    check("society B filtering by A's flat finds nothing", r.status === 200 && r.body.total === 0, r.body.total);
    r = await cCView.get(`${C}/${c1.id}`);
    check("detail with history", r.status === 200 && r.body.complaint?.reportedByName === "Mr Shah" && r.body.history?.[0]?.event === "created" && r.body.you?.canEdit === false, r.body.you);
    r = await cCView.get(`${C}/${c2.id}`);
    check("assignment recorded in history (internal)", r.body.history?.some((e: Json) => e.event === "assigned" && e.isInternal && e.note?.includes("Verify worker")), r.body.history);
    for (const [m, p, b] of [
      ["GET", `${C}/${c1.id}`, undefined],
      ["PATCH", `${C}/${c1.id}`, { title: "Hijacked" }],
      ["POST", `${C}/${c1.id}/assign`, { assignedToUserId: adminB.id }],
      ["POST", `${C}/${c1.id}/triage`, { priority: "low" }],
      ["POST", `${C}/${c1.id}/status`, { action: "start" }],
      ["POST", `${C}/${c1.id}/comments`, { body: "from B" }],
      ["POST", `${C}/${c1.id}/attachments`, upload(PDF, "b.pdf")],
    ] as Array<[string, string, unknown]>) {
      const x = await cB.req(m, p, b);
      check(`society B admin ${m} ${p.replace(c1.id, ":A-complaint")} = 404`, x.status === 404, x.status);
    }
    r = await cWorkB.post(`${C}/${c1.id}/status`, { action: "start" });
    check("society B worker cannot work on A's complaint (404)", r.status === 404, r.status);

    // ------------------------------------------------------------ 5. edit / assign / triage / status
    console.log("\n[5] Workflow");
    r = await cRec.patch(`${C}/${c1.id}`, { location: "Bathroom", societyId: socB.id });
    check("unknown field in edit refused (400)", r.status === 400, r.status);
    r = await cRec.patch(`${C}/${c1.id}`, { location: "Bathroom" });
    check("recorder edits details", r.status === 200 && r.body.complaint?.location === "Bathroom", r.body);
    r = await cWork.patch(`${C}/${c1.id}`, { location: "x" });
    check("worker cannot edit details (403)", r.status === 403, r.status);
    r = await cRec.post(`${C}/${c1.id}/assign`, { assignedToUserId: worker.id });
    check("recorder cannot assign (403)", r.status === 403, r.status);
    r = await cMgr.get(`${C}/assignees`);
    const assigneeIds = (r.body.assignees as Json[]).map((a) => a.id);
    check("assignees: admin, manager, worker only", r.status === 200 && assigneeIds.includes(worker.id) && assigneeIds.includes(manager.id) && assigneeIds.includes(adminA.id) && !assigneeIds.includes(cviewer.id) && !assigneeIds.includes(workerB.id), r.body.assignees);
    check("assignees expose names only", (r.body.assignees as Json[]).every((a) => Object.keys(a).sort().join() === "id,name"), r.body.assignees?.[0]);
    r = await cMgr.post(`${C}/${c1.id}/assign`, { assignedToUserId: worker.id, note: "Please check today" });
    check("manager assigns #1 to worker", r.status === 200 && r.body.complaint?.assignedToUserId === worker.id, r.body);
    r = await cMgr.post(`${C}/${c1.id}/assign`, { assignedToUserId: worker.id });
    check("same assignee again refused (409)", r.status === 409, r.status);
    r = await cMgr.post(`${C}/${c1.id}/triage`, { priority: "urgent", dueDate: ist(2) });
    check("manager triages", r.status === 200 && r.body.complaint?.priority === "urgent" && r.body.complaint?.dueDate === ist(2), r.body);
    r = await cMgr.post(`${C}/${c1.id}/triage`, {});
    check("empty triage refused (400)", r.status === 400, r.status);
    r = await cRec.post(`${C}/${c1.id}/status`, { action: "start" });
    check("recorder cannot change status (403)", r.status === 403, r.status);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "close" });
    check("open → close refused (409)", r.status === 409 && r.body.code === "INVALID_STATE", r.body);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "start" });
    check("worker starts work", r.status === 200 && r.body.complaint?.status === "in_progress", r.body);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "hold" });
    check("hold without a reason refused (400)", r.status === 400 && r.body.code === "NOTE_REQUIRED", r.body);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "hold", note: "Waiting for plumber" });
    check("worker puts on hold", r.status === 200 && r.body.complaint?.status === "on_hold", r.body);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "resume" });
    check("worker resumes", r.status === 200 && r.body.complaint?.status === "in_progress", r.body);
    r = await cWork.post(`${C}/${c1.id}/comments`, { body: "Plumber says the valve needs replacing", isInternal: true });
    check("worker adds an internal comment", r.status === 201 && r.body.comment?.isInternal === true, r.body);
    r = await cWork.post(`${C}/${c1.id}/comments`, { body: "We will replace the valve tomorrow morning" });
    check("worker adds a public comment", r.status === 201 && r.body.comment?.isInternal === false, r.body);
    r = await cCView.post(`${C}/${c1.id}/comments`, { body: "view only" });
    check("view-only cannot comment (403)", r.status === 403, r.status);
    r = await cWork.post(`${C}/${c1.id}/comments`, { body: "   " });
    check("blank comment refused (400)", r.status === 400, r.status);

    // attachments
    let up = await cWork.post(`${C}/${c1.id}/attachments`, upload(PDF, "Plumber quote.pdf", "application/pdf"));
    check("worker attaches a PDF", up.status === 201 && up.body.attachment?.mimeType === "application/pdf", up.body);
    const att1 = up.body.attachment as Json;
    up = await cRec.post(`${C}/${c1.id}/attachments`, upload(PDF, "recorder.pdf"));
    check("recorder attaches a file", up.status === 201, up.status);
    const att2 = up.body.attachment as Json;
    r = await cWork.post(`${C}/${c1.id}/attachments`, upload(enc("<script>alert(1)</script>"), "x.pdf", "application/pdf"));
    check("non-document content refused (415)", r.status === 415, r.status);
    r = await cCView.post(`${C}/${c1.id}/attachments`, upload(PDF, "v.pdf"));
    check("view-only cannot attach (403)", r.status === 403, r.status);
    r = await cCView.get(`${C}/${c1.id}/attachments/${att1.id}`);
    check("viewer downloads it (sandboxed)", r.status === 200 && r.headers.get("content-type") === "application/pdf" && (r.headers.get("content-security-policy") ?? "").includes("sandbox"), r.status);
    r = await cB.get(`${C}/${c1.id}/attachments/${att1.id}`);
    check("society B cannot download A's file (404)", r.status === 404, r.status);
    r = await cCView.get(`${C}/${c2.id}/attachments/${att1.id}`);
    check("file under another complaint id 404", r.status === 404, r.status);
    r = await cWork.del(`${C}/${c1.id}/attachments/${att2.id}`);
    check("non-uploader without assign cannot delete (403)", r.status === 403, r.status);
    r = await cB.del(`${C}/${c1.id}/attachments/${att2.id}`);
    check("society B cannot delete A's file (404)", r.status === 404, r.status);
    r = await cRec.del(`${C}/${c1.id}/attachments/${att2.id}`);
    check("uploader deletes own file", r.status === 200, r.status);

    r = await cWork.post(`${C}/${c1.id}/status`, { action: "resolve", note: "" });
    check("resolve without notes refused (400)", r.status === 400, r.status);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "resolve", note: "Valve replaced, no more leak" });
    check("worker resolves", r.status === 200 && r.body.complaint?.status === "resolved" && r.body.complaint?.resolutionNotes === "Valve replaced, no more leak" && r.body.complaint?.resolvedAt, r.body);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "close" });
    check("worker closes", r.status === 200 && r.body.complaint?.status === "closed" && r.body.complaint?.closedAt, r.body);
    r = await cWork.post(`${C}/${c1.id}/comments`, { body: "late" });
    check("closed: comment refused (409)", r.status === 409, r.status);
    r = await cRec.patch(`${C}/${c1.id}`, { title: "Changed after close" });
    check("closed: edit refused (409)", r.status === 409, r.status);
    r = await cWork.post(`${C}/${c1.id}/attachments`, upload(PDF, "late.pdf"));
    check("closed: attach refused (409)", r.status === 409, r.status);
    r = await cMgr.del(`${C}/${c1.id}/attachments/${att1.id}`);
    check("closed: delete file refused (409)", r.status === 409, r.status);
    r = await cMgr.post(`${C}/${c1.id}/assign`, { assignedToUserId: manager.id });
    check("closed: reassign refused (409)", r.status === 409, r.status);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "reopen" });
    check("reopen without a reason refused (400)", r.status === 400, r.status);
    r = await cWork.post(`${C}/${c1.id}/status`, { action: "reopen", note: "Leak is back" });
    check("reopen", r.status === 200 && r.body.complaint?.status === "open" && r.body.complaint?.reopenCount === 1 && r.body.complaint?.closedAt === null, r.body);
    r = await cA.get(`${C}/${c1.id}`);
    const evs = (r.body.history as Json[]).map((e) => e.event).join(",");
    check("full history", evs === "created,edited,assigned,triaged,start,hold,resume,file_added,file_added,file_removed,resolve,close,reopen", evs);
    check("detail: comments and allowed actions", r.body.comments?.length === 2 && JSON.stringify(r.body.allowedActions) === '["start","hold","resolve"]', r.body.allowedActions);
    r = await cMgr.post(`${C}/${c3.id}/assign`, { assignedToUserId: null });
    check("unassigning an unassigned complaint refused (409)", r.status === 409, r.status);

    // DB guards
    let guard = "";
    try {
      await db.execute(sql`UPDATE complaint_events SET note = 'tampered' WHERE complaint_id = ${c1.id}`);
    } catch (e) {
      guard = String((e as { cause?: Error }).cause?.message ?? (e as Error).message);
    }
    check("database refuses to edit complaint history", guard.includes("cannot be changed"), guard);
    guard = "";
    try {
      await db.execute(sql`DELETE FROM complaint_comments WHERE complaint_id = ${c1.id}`);
    } catch (e) {
      guard = String((e as { cause?: Error }).cause?.message ?? (e as Error).message);
    }
    check("database refuses to delete comments", guard.includes("cannot be changed"), guard);
    guard = "";
    try {
      await db.execute(sql`DELETE FROM complaints WHERE id = ${c1.id}`);
    } catch (e) {
      guard = String((e as { cause?: Error }).cause?.message ?? (e as Error).message);
    }
    check("database refuses to delete complaints", guard.length > 0, guard);
    guard = "";
    try {
      await db.execute(sql`UPDATE complaints SET status = 'done' WHERE id = ${c1.id}`);
    } catch (e) {
      guard = String((e as { cause?: Error }).cause?.message ?? (e as Error).message);
    }
    check("database refuses an unknown status", guard.length > 0, guard);

    // ------------------------------------------------------------ 6. resident view of complaints
    console.log("\n[6] Resident view of complaints");
    r = await rOwner.get("/api/resident/complaints");
    check("owner sees only flat 101's complaint", r.status === 200 && r.body.complaints?.length === 1 && r.body.complaints[0].id === c1.id, r.body);
    r = await rOwner.get(`/api/resident/complaints/${c1.id}`);
    const pub = JSON.stringify(r.body);
    check("detail shows public comment and resolution notes", r.status === 200 && r.body.comments?.length === 1 && r.body.complaint?.resolutionNotes === null, r.body.complaint);
    check("no internal comment, internal events, staff names, phone or files", !pub.includes("valve needs replacing") && !pub.includes("Verify worker") && !pub.includes("98200") && !pub.includes("Plumber quote") && !(r.body.history as Json[]).some((e) => ["assigned", "triaged", "edited", "file_added"].includes(e.event)), r.body.history?.map((e: Json) => e.event));
    r = await rOwner.get(`/api/resident/complaints/${c2.id}`);
    check("owner cannot open the tenant flat's complaint (404)", r.status === 404, r.status);
    r = await rOwner.get(`/api/resident/complaints/${c3.id}`);
    check("owner cannot open a common-area complaint (404)", r.status === 404, r.status);
    r = await rOwner.get(`/api/resident/complaints/${cB1.id}`);
    check("owner cannot open society B's complaint (404)", r.status === 404, r.status);
    r = await rOwnerB.get(`/api/resident/complaints/${c1.id}`);
    check("society B resident cannot open A's complaint (404)", r.status === 404, r.status);
    r = await rTenant.get("/api/resident/complaints");
    check("tenant flat sees its own", r.status === 200 && r.body.complaints?.length === 1 && r.body.complaints[0].id === c2.id, r.body);
    await db.update(societySettings).set({ residentComplaintsVisible: false }).where(eq(societySettings.societyId, socA.id));
    r = await rOwner.get("/api/resident/complaints");
    check("hidden by the society setting (404)", r.status === 404 && r.body.code === "NOT_ENABLED", r.body);
    r = await rOwner.get(`/api/resident/complaints/${c1.id}`);
    check("detail hidden too (404)", r.status === 404, r.status);
    r = await rOwnerB.get("/api/resident/complaints");
    check("society B unaffected by A's setting", r.status === 200 && r.body.complaints?.length === 1, r.body);
    await db.update(societySettings).set({ residentComplaintsVisible: true }).where(eq(societySettings.societyId, socA.id));

    console.log("\n[6b] Residents raise complaints for staff only or for everyone");
    const cats = (await rOwner.get("/api/resident/complaints")).body.categories as Json[];
    const raise = (extra: Json) => rOwner.post("/api/resident/complaints", { categoryId: cats[0].id, title: "Raised online", description: "From the portal", ...extra });
    r = await raise({ visibility: "staff" });
    check("owner raises one for staff only (201)", r.status === 201 && r.body.complaint?.visibility === "staff", r.body);
    const priv = r.body.complaint;
    r = await raise({ visibility: "everyone" });
    check("owner raises one for everyone (201)", r.status === 201 && r.body.complaint?.visibility === "everyone", r.body);
    const open = r.body.complaint;
    r = await raise({});
    check("visibility must be chosen (400)", r.status === 400, r.status);
    r = await raise({ visibility: "staff", flatId: UUID0 });
    check("the body cannot name a flat (400)", r.status === 400, r.status);
    r = await rTenant.get("/api/resident/complaints");
    check("another flat lists only the shared one", r.status === 200 && r.body.shared?.length === 1 && r.body.shared[0].id === open.id && !JSON.stringify(r.body).includes(priv.id), r.body);
    r = await rTenant.get(`/api/resident/complaints/${priv.id}`);
    check("another flat cannot open the staff-only one (404)", r.status === 404, r.status);
    r = await rTenant.get(`/api/resident/complaints/${open.id}`);
    check("another flat opens the shared one", r.status === 200 && r.body.complaint?.mine === false, r.body);
    r = await rOwnerB.get(`/api/resident/complaints/${open.id}`);
    check("society B cannot open it (404)", r.status === 404, r.status);

    const sharp = (await import("sharp")).default;
    const big = new Uint8Array(
      await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 30 } } })
        .jpeg({ quality: 90 })
        .withExif({ IFD3: { GPSLatitudeRef: "N" } })
        .toBuffer()
    );
    const files = (id: string) => `/api/resident/complaints/${id}/attachments`;
    r = await rOwner.post(files(open.id), upload(big, "leak.jpg", "image/jpeg"));
    check("owner attaches a photo, compressed", r.status === 201 && r.body.attachment?.compressed === true && r.body.attachment.sizeBytes < big.byteLength, r.body);
    const pic = r.body.attachment as Json;
    const { PDFDocument } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    pdf.addPage().drawImage(await pdf.embedJpg(big), { x: 0, y: 0, width: 500, height: 333 });
    const scan = await pdf.save();
    r = await rOwner.post(files(priv.id), upload(scan, "scan.pdf", "application/pdf"));
    check("owner attaches a PDF, compressed", r.status === 201 && r.body.attachment?.compressed === true && r.body.attachment.sizeBytes < scan.byteLength, r.body);
    const doc = r.body.attachment as Json;
    r = await rOwner.get(`${files(priv.id)}/${doc.id}`);
    check("owner downloads the PDF", r.status === 200, r.status);
    r = await rOwner.post(files(priv.id), upload(enc("<script>alert(1)</script>"), "x.pdf", "application/pdf"));
    check("a fake PDF is refused (415)", r.status === 415, r.status);
    r = await rTenant.get(`${files(open.id)}/${pic.id}`);
    check("another flat sees the photo of a shared complaint", r.status === 200, r.status);
    r = await rTenant.get(`${files(priv.id)}/${doc.id}`);
    check("another flat cannot see a staff-only file (404)", r.status === 404, r.status);
    r = await rTenant.post(files(open.id), upload(PDF, "x.pdf"));
    check("another flat cannot attach to it (404)", r.status === 404, r.status);
    r = await rOwnerB.get(`${files(open.id)}/${pic.id}`);
    check("society B cannot see the photo (404)", r.status === 404, r.status);
    r = await cA.post(`${C}/${open.id}/attachments`, upload(PDF, "Staff quote.pdf"));
    const staffFile = r.body.attachment as Json;
    r = await rOwner.get(`/api/resident/complaints/${open.id}`);
    check("staff files stay hidden from residents", r.status === 200 && r.body.attachments?.length === 1 && !JSON.stringify(r.body).includes("Staff quote"), r.body.attachments);
    r = await rOwner.get(`${files(open.id)}/${staffFile.id}`);
    check("a staff file cannot be opened by id (404)", r.status === 404, r.status);
    r = await cA.get(`${C}/${open.id}/attachments/${pic.id}`);
    check("staff open the resident's photo", r.status === 200, r.status);
    const many = await Promise.all(Array.from({ length: 7 }, (_, i) => rOwner.post(files(priv.id), upload(PDF, `p${i}.pdf`))));
    check("at most 5 resident files, even in parallel", many.filter((x) => x.status === 201).length === 4 && many.filter((x) => x.status === 409).length === 3, many.map((x) => x.status));

    r = await cAcc.post(`${C}/${open.id}/hide`, {});
    check("hiding needs complaints.assign (403)", r.status === 403, r.status);
    r = await cA.post(`${C}/${open.id}/hide`, {});
    check("staff hide it from other residents", r.status === 200 && r.body.complaint?.visibility === "staff", r.body);
    r = await rTenant.get(`/api/resident/complaints/${open.id}`);
    check("then another flat cannot open it (404)", r.status === 404, r.status);
    r = await rTenant.get(`${files(open.id)}/${pic.id}`);
    check("nor its photo (404)", r.status === 404, r.status);

    // ------------------------------------------------------------ 7. notices
    console.log("\n[7] Notices");
    r = await cNView.post(N, { title: "Water cut", body: "Water supply off on Sunday" });
    check("notices.view cannot write (403)", r.status === 403, r.status);
    r = await cNMgr.post(N, { title: "Water cut", body: "Water supply off on Sunday", expiresOn: ist(-1) });
    check("past expiry refused (422)", r.status === 422, r.status);
    r = await cNMgr.post(N, { title: "Water cut", body: "Water supply off on Sunday 10am-2pm", category: "maintenance" });
    check("manager writes a draft", r.status === 201 && r.body.notice?.isPublished === false, r.body);
    const nAll = r.body.notice as Json;
    r = await rOwner.get(`/api/resident/notices/${nAll.id}`);
    check("residents cannot see a draft (404)", r.status === 404, r.status);
    up = await cNMgr.post(`${N}/${nAll.id}/attachments`, upload(PDF, "Schedule.pdf"));
    check("manager attaches a PDF to the draft", up.status === 201, up.body);
    const nAtt = up.body.attachment as Json;
    r = await cNView.post(`${N}/${nAll.id}/attachments`, upload(PDF, "x.pdf"));
    check("notices.view cannot attach (403)", r.status === 403, r.status);
    r = await rOwner.get(`/api/resident/notices/${nAll.id}/attachments/${nAtt.id}`);
    check("residents cannot download a draft's file (404)", r.status === 404, r.status);
    r = await cB.post(`${N}/${nAll.id}/publish`);
    check("society B cannot publish A's notice (404)", r.status === 404, r.status);
    r = await cB.get(`${N}/${nAll.id}`);
    check("society B cannot read A's notice (404)", r.status === 404, r.status);
    r = await cB.patch(`${N}/${nAll.id}`, { title: "Hijacked" });
    check("society B cannot edit A's notice (404)", r.status === 404, r.status);
    r = await cB.del(`${N}/${nAll.id}`);
    check("society B cannot delete A's notice (404)", r.status === 404, r.status);
    r = await cB.get(`${N}/${nAll.id}/attachments/${nAtt.id}`);
    check("society B cannot download A's notice file (404)", r.status === 404, r.status);
    r = await cNView.post(`${N}/${nAll.id}/publish`);
    check("notices.view cannot publish (403)", r.status === 403, r.status);
    r = await cNMgr.post(`${N}/${nAll.id}/publish`);
    check("manager publishes (both A flats notified, staff notified)", r.status === 200 && r.body.notice?.isPublished === true && r.body.notified?.residentAccounts === 2 && r.body.notified?.staff === 7, r.body);
    r = await cNMgr.post(`${N}/${nAll.id}/publish`);
    check("publishing twice refused (409)", r.status === 409, r.status);
    r = await cNMgr.del(`${N}/${nAll.id}`);
    check("published notice cannot be deleted (409)", r.status === 409, r.status);
    r = await cNMgr.patch(`${N}/${nAll.id}`, { audience: "owners" });
    check("audience locked after publishing (409)", r.status === 409 && r.body.code === "AUDIENCE_LOCKED", r.body);
    r = await cNMgr.patch(`${N}/${nAll.id}`, { title: "Water cut on Sunday", isPinned: true });
    check("published notice title can be corrected and pinned", r.status === 200 && r.body.notice?.title === "Water cut on Sunday", r.body);

    const mk = async (data: Json) => (await cNMgr.post(N, { ...data, publish: true })).body.notice as Json;
    const nOwners = await mk({ title: "AGM for owners", body: "Annual general meeting for members", audience: "owners", category: "meeting" });
    const nTenants = await mk({ title: "Tenant police verification", body: "Submit verification forms", audience: "tenants" });
    const nStaff = await mk({ title: "Staff duty roster", body: "Internal roster", audience: "staff" });
    const nExpiring = await mk({ title: "Today only", body: "Valid today", expiresOn: ist(0) });
    const nArchived = await mk({ title: "Old notice", body: "To be archived" });
    check("publish-on-create works", [nOwners, nTenants, nStaff, nExpiring, nArchived].every((n) => n?.isPublished === true), [nOwners, nTenants].map((n) => n?.isPublished));
    r = await cNView.post(`${N}/${nArchived.id}/archive`);
    check("notices.view cannot archive (403)", r.status === 403, r.status);
    r = await cNMgr.post(`${N}/${nArchived.id}/archive`);
    check("manager archives", r.status === 200 && r.body.notice?.archivedAt, r.body);
    r = await cNMgr.patch(`${N}/${nArchived.id}`, { title: "Edit archived" });
    check("archived notice cannot be edited (409)", r.status === 409, r.status);
    await db.execute(sql`UPDATE notices SET expires_on = ${ist(-1)} WHERE id = ${nExpiring.id}`);
    const draft = (await cNMgr.post(N, { title: "Draft only", body: "Not yet published" })).body.notice as Json;

    r = await rOwner.get("/api/resident/notices");
    let titles = (r.body.notices as Json[]).map((n) => n.title);
    check("owner flat: pinned first, sees 'all' + 'owners' only", r.status === 200 && JSON.stringify(titles) === JSON.stringify(["Water cut on Sunday", "AGM for owners"]), titles);
    check("owner list carries the notice file", (r.body.notices as Json[])[0].attachments?.length === 1, r.body.notices?.[0]);
    r = await rTenant.get("/api/resident/notices");
    titles = (r.body.notices as Json[]).map((n) => n.title);
    check("tenant flat: sees 'all' + 'tenants' only", r.status === 200 && JSON.stringify(titles) === JSON.stringify(["Water cut on Sunday", "Tenant police verification"]), titles);
    r = await rOwnerB.get("/api/resident/notices");
    check("society B resident sees none of A's notices", r.status === 200 && r.body.notices?.length === 0, r.body);
    for (const [who, c, n] of [
      ["tenant", rTenant, nOwners], ["owner", rOwner, nTenants], ["owner", rOwner, nStaff], ["owner", rOwner, nExpiring],
      ["owner", rOwner, nArchived], ["owner", rOwner, draft], ["B resident", rOwnerB, nAll],
    ] as Array<[string, Client, Json]>) {
      r = await c.get(`/api/resident/notices/${n.id}`);
      check(`${who} cannot open "${n.title}" (404)`, r.status === 404, r.status);
    }
    r = await rOwner.get(`/api/resident/notices/${nAll.id}/attachments/${nAtt.id}`);
    check("owner downloads the notice file", r.status === 200 && r.headers.get("content-type") === "application/pdf", r.status);
    r = await rOwnerB.get(`/api/resident/notices/${nAll.id}/attachments/${nAtt.id}`);
    check("society B resident cannot download it (404)", r.status === 404, r.status);
    r = await cNView.get(`${N}?state=published`);
    check("staff list by state", r.status === 200 && r.body.total === 5 && r.body.notices[0].isPinned === true, r.body.total);
    r = await cNView.get(`${N}?state=draft`);
    check("drafts", r.status === 200 && r.body.total === 1, r.body.total);
    r = await cNView.get(`${N}/${nAll.id}`);
    check("staff detail with permissions", r.status === 200 && r.body.notice?.publishedBy === "Verify nmanager" && r.body.you?.canEdit === false && r.body.attachments?.length === 1, r.body.you);
    r = await cB.get(N);
    check("society B's notice list is empty", r.status === 200 && r.body.total === 0, r.body.total);
    r = await cNMgr.del(`${N}/${nAll.id}/attachments/${nAtt.id}`);
    check("manager removes a file", r.status === 200, r.status);
    r = await cNMgr.del(`${N}/${draft.id}`);
    check("manager deletes a draft", r.status === 200, r.status);
    r = await cNMgr.get(`${N}/${draft.id}`);
    check("deleted draft is gone (404)", r.status === 404, r.status);

    // ------------------------------------------------------------ 8. notifications
    console.log("\n[8] Notifications");
    r = await cWork.get("/api/admin/notifications");
    const workerTypes = (r.body.notifications as Json[]).map((n) => n.type);
    check("worker was told about both assignments", r.status === 200 && workerTypes.filter((t) => t === "complaint.assigned").length === 2, workerTypes);
    check("worker got notice notifications (not staff-only exclusion)", workerTypes.includes("notice.published"), workerTypes);
    const unread = r.body.unreadCount as number;
    const first = (r.body.notifications as Json[])[0];
    r = await cB.post("/api/admin/notifications/read", { ids: [first.id] });
    check("society B cannot mark A's notification read", r.status === 200 && r.body.updated === 0, r.body);
    r = await cCView.post("/api/admin/notifications/read", { ids: [first.id] });
    check("another A user cannot mark it read", r.status === 200 && r.body.updated === 0, r.body);
    r = await cWork.post("/api/admin/notifications/read", { ids: [first.id] });
    check("worker marks one read", r.status === 200 && r.body.updated === 1, r.body);
    r = await cWork.get("/api/admin/notifications?unread=true");
    check("unread count drops", r.status === 200 && r.body.unreadCount === unread - 1, [unread, r.body.unreadCount]);
    r = await cWork.get("/api/admin/notifications?limit=2");
    check("paging cursor", r.status === 200 && r.body.notifications.length === 2 && r.body.nextBefore, r.body.nextBefore);
    r = await cWork.get(`/api/admin/notifications?before=${encodeURIComponent(r.body.nextBefore)}&limit=100`);
    check("next page", r.status === 200 && r.body.notifications.length >= 1, r.body.notifications?.length);
    r = await cWork.get("/api/admin/notifications?before=yesterday");
    check("bad cursor refused (400)", r.status === 400, r.status);
    r = await cWork.post("/api/admin/notifications/read", { all: true });
    check("mark all read", r.status === 200 && r.body.updated === unread - 1, r.body);
    r = await cWork.post("/api/admin/notifications/read", { ids: [] });
    check("empty ids refused (400)", r.status === 400, r.status);
    r = await cB.get("/api/admin/notifications");
    check("society B admin sees none of A's", r.status === 200 && !(r.body.notifications as Json[]).some((n) => [c1.id, c2.id, nAll.id].includes(n.entityId)), r.body.notifications?.length);

    r = await rOwner.get("/api/resident/notifications");
    const ownerN = r.body.notifications as Json[];
    const ownerText = JSON.stringify(ownerN);
    check("owner notified of the complaint lifecycle", ["complaint.created", "complaint.start", "complaint.hold", "complaint.resume", "complaint.comment", "complaint.resolve", "complaint.close", "complaint.reopen"].every((t) => ownerN.some((n) => n.type === t)), ownerN.map((n) => n.type));
    check("owner never told about the internal comment or assignment", !ownerText.includes("valve needs replacing") && !ownerN.some((n) => n.type === "complaint.assigned"), ownerN.map((n) => n.type));
    check("owner notified of 'all' + 'owners' notices only", ownerN.filter((n) => n.type === "notice.published").length === 4 && !ownerText.includes("Tenant police") && !ownerText.includes("Staff duty"), ownerN.filter((n) => n.type === "notice.published").map((n) => n.title));
    r = await rTenant.post("/api/resident/notifications/read", { ids: ownerN.map((n) => n.id) });
    check("tenant cannot mark the owner's notifications", r.status === 200 && r.body.updated === 0, r.body);
    r = await rOwner.post("/api/resident/notifications/read", { all: true });
    check("owner marks all read", r.status === 200 && r.body.updated === ownerN.length, r.body);
    r = await rOwnerB.get("/api/resident/notifications");
    check("society B resident has none of A's", r.status === 200 && !JSON.stringify(r.body).includes("Water cut"), r.body.notifications?.length);

    // payment decision → resident notification
    const [pay] = await db
      .insert(payments)
      .values({ societyId: socA.id, flatId: owner.flat.id, paymentMode: "upi", amount: "1500.00", paymentDate: ist(0), utrReference: `UTR${stamp}`, submittedByType: "resident", status: "pending_verification", idempotencyKey: `v8:${stamp}` })
      .returning();
    r = await cAcc.post(`/api/admin/payments/${pay.id}/verify`, { decision: "reject", notes: "UTR not found in bank statement" });
    check("accountant rejects a UTR payment", r.status === 200 && r.body.payment?.status === "rejected", r.body);
    r = await rOwner.get("/api/resident/notifications?unread=true");
    check("owner told the payment was not accepted, with the reason", r.status === 200 && r.body.notifications?.[0]?.type === "payment.rejected" && r.body.notifications[0].body === "UTR not found in bank statement", r.body.notifications?.[0]);
    r = await rTenant.get("/api/resident/notifications");
    check("tenant flat not told about the owner's payment", !(r.body.notifications as Json[]).some((n) => n.type.startsWith("payment.")), r.body.notifications?.map((n: Json) => n.type));

    // ------------------------------------------------------------ 9. CSRF, headers, request ids
    console.log("\n[9] CSRF, security headers, request ids");
    r = await cMgr.req("POST", C, { ...base, title: "CSRF attempt" }, { origin: "https://evil.example" });
    check("cross-site POST refused (403 CSRF_REJECTED)", r.status === 403 && r.body.code === "CSRF_REJECTED", r.body);
    r = await cMgr.req("POST", C, { ...base, title: "CSRF attempt" }, { origin: "", "sec-fetch-site": "cross-site" });
    check("cross-site POST without Origin refused (403)", r.status === 403, r.status);
    r = await cMgr.req("DELETE", `${N}/${nAll.id}`, undefined, { origin: "null" });
    check("opaque 'null' origin refused (403)", r.status === 403, r.status);
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM complaints WHERE society_id = ${socA.id} AND title = 'CSRF attempt'`);
    check("no complaint was created by the refused requests", Number((count.rows[0] as { n: number }).n) === 0, count.rows);
    r = await cMgr.req("GET", C, undefined, { origin: "https://evil.example" });
    check("cross-site GET still allowed (reads are not state-changing)", r.status === 200, r.status);
    r = await anon.req("POST", `/api/webhooks/razorpay/${UUID0}`, { event: "ping" }, { origin: "https://evil.example" });
    check("webhooks exempt from the origin check", r.status !== 403 || r.body.code !== "CSRF_REJECTED", r.body);
    r = await anon.get("/api/health");
    check("health: ok, no internals", r.status === 200 && r.body.status === "ok" && !JSON.stringify(r.body).match(/error|message|branch|neon\.tech|password/i), r.body);
    check("API: nosniff, DENY, no X-Powered-By, no-store on health", r.headers.get("x-content-type-options") === "nosniff" && r.headers.get("x-frame-options") === "DENY" && !r.headers.get("x-powered-by") && (r.headers.get("cache-control") ?? "").includes("no-store"), Object.fromEntries(r.headers));
    check("request id generated", /^[A-Za-z0-9-]{8,}$/.test(r.headers.get("x-request-id") ?? ""), r.headers.get("x-request-id"));
    r = await anon.req("GET", "/api/health", undefined, { "x-request-id": "verify-m8-trace-123" });
    check("valid incoming request id kept", r.headers.get("x-request-id") === "verify-m8-trace-123", r.headers.get("x-request-id"));
    r = await anon.req("GET", "/api/health", undefined, { "x-request-id": "bad id\" <script>" });
    check("invalid incoming request id replaced", r.headers.get("x-request-id") !== "bad id\" <script>", r.headers.get("x-request-id"));
    const page = await fetch(BASE + "/login");
    check("pages: frame-ancestors none + referrer policy", (page.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'") && page.headers.get("referrer-policy") === "strict-origin-when-cross-origin", Object.fromEntries(page.headers));

    // ------------------------------------------------------------ 10. sessions
    // ------------------------------------------------------------ 9b. M8 screens (server-rendered part)
    console.log("\n[9b] Complaints / notices / portal pages: permission gates and no cross-society data");
    const loadPage = async (c: Client, path: string) => {
      const res = await fetch(BASE + path, { headers: { "x-forwarded-for": c.ip, ...(c.jar.size ? { cookie: c.cookie } : {}) }, redirect: "manual" });
      c.absorb(res.headers);
      return { status: res.status, html: await res.text() };
    };
    const denied = (html: string) => /Access Denied/.test(html);
    let pg = await loadPage(cA, "/admin/complaints");
    check("admin opens /admin/complaints (200, screen rendered)", pg.status === 200 && pg.html.includes("Complaints") && !denied(pg.html), pg.status);
    check("…its flat picker has A's flats", pg.html.includes(owner.flat.id) && pg.html.includes(tenant.flat.id));
    check("…and none of society B's flats", !pg.html.includes(ownerB.flat.id));
    pg = await loadPage(cRec, "/admin/complaints");
    check("recorder (complaints.create) opens complaints with the flat picker", pg.status === 200 && !denied(pg.html) && pg.html.includes(owner.flat.id), pg.status);
    pg = await loadPage(cWork, "/admin/complaints");
    check("worker (view + resolve) opens complaints without the flat list", pg.status === 200 && !denied(pg.html) && !pg.html.includes(owner.flat.id), pg.status);
    pg = await loadPage(cCView, "/admin/complaints");
    check("viewer opens complaints", pg.status === 200 && !denied(pg.html), pg.status);
    pg = await loadPage(cAcc, "/admin/complaints");
    check("accountant (no complaint permission) is shown Access Denied", pg.status === 200 && denied(pg.html) && !pg.html.includes(owner.flat.id), pg.status);
    pg = await loadPage(cNView, "/admin/complaints");
    check("notices viewer is shown Access Denied on complaints", denied(pg.html), pg.status);
    pg = await loadPage(cB, "/admin/complaints");
    check("society B admin's complaints page has B's flat, none of A's", pg.status === 200 && pg.html.includes(ownerB.flat.id) && !pg.html.includes(owner.flat.id) && !pg.html.includes(tenant.flat.id), pg.status);
    pg = await loadPage(cNMgr, "/admin/notices");
    check("notice manager opens /admin/notices", pg.status === 200 && pg.html.includes("Notices") && !denied(pg.html), pg.status);
    pg = await loadPage(cNView, "/admin/notices");
    check("notices viewer opens /admin/notices", pg.status === 200 && !denied(pg.html), pg.status);
    pg = await loadPage(cCView, "/admin/notices");
    check("complaints viewer is shown Access Denied on notices", denied(pg.html), pg.status);
    pg = await loadPage(cAcc, "/admin/notices");
    check("accountant is shown Access Denied on notices", denied(pg.html), pg.status);
    for (const path of ["/admin/complaints", "/admin/notices"]) {
      pg = await loadPage(anon, path);
      check(`anonymous ${path}: no 5xx, no data, not the screen`, pg.status < 500 && !pg.html.includes(owner.flat.id) && !/New complaint|New notice/.test(pg.html), pg.status);
      pg = await loadPage(rOwner, path);
      check(`resident ${path}: no 5xx, no data`, pg.status < 500 && !pg.html.includes(owner.flat.id) && !/New complaint|New notice/.test(pg.html), pg.status);
    }
    pg = await loadPage(rOwner, "/resident");
    check("resident portal page renders (200)", pg.status === 200 && pg.html.length > 0, pg.status);
    pg = await loadPage(cA, "/admin");
    check("admin shell renders (200)", pg.status === 200, pg.status);

    console.log("\n[10] Sessions: rotation, reuse detection, logout, credential change");
    const s1 = new Client(ipOf(2));
    await staffLogin(s1, cviewer);
    const oldRefresh = s1.jar.get("sb_refresh")!;
    r = await s1.post("/api/auth/refresh");
    check("refresh rotates the refresh token", r.status === 200 && !!s1.jar.get("sb_refresh") && s1.jar.get("sb_refresh") !== oldRefresh, r.status);
    const replay = new Client(ipOf(2));
    replay.jar.set("sb_refresh", oldRefresh);
    r = await replay.post("/api/auth/refresh");
    check("old token within the grace window still works (two tabs)", r.status === 200, r.body);
    await db.execute(sql`UPDATE auth_sessions SET rotated_at = now() - interval '5 minutes' WHERE user_id = ${cviewer.id} AND revoked_at IS NULL`);
    const replay2 = new Client(ipOf(2));
    replay2.jar.set("sb_refresh", oldRefresh);
    r = await replay2.post("/api/auth/refresh");
    check("replayed old refresh token refused (401 SESSION_REUSE)", r.status === 401 && r.body.code === "SESSION_REUSE", r.body);
    r = await s1.get(C);
    check("the whole session is revoked after reuse (401)", r.status === 401, r.status);
    const reuseRow = await db.execute(sql`SELECT revoke_reason FROM auth_sessions WHERE user_id = ${cviewer.id} ORDER BY created_at DESC LIMIT 1`);
    check("revocation reason recorded", (reuseRow.rows[0] as { revoke_reason: string }).revoke_reason === "token_reuse", reuseRow.rows);
    r = await cCView.get(C);
    check("the user's other session is unaffected", r.status === 200, r.status);

    const s2 = new Client(ipOf(2));
    await staffLogin(s2, cviewer);
    const stolenAccess = s2.jar.get("sb_access")!;
    const stolenRefresh = s2.jar.get("sb_refresh")!;
    r = await s2.post("/api/auth/logout");
    check("logout", r.status === 200 && !s2.jar.get("sb_access"), r.status);
    const thief = new Client(ipOf(2));
    thief.jar.set("sb_access", stolenAccess);
    r = await thief.get(C);
    check("access token dies with the session (401)", r.status === 401, r.status);
    thief.jar.clear();
    thief.jar.set("sb_refresh", stolenRefresh);
    r = await thief.post("/api/auth/refresh");
    check("refresh token dies with the session (401)", r.status === 401, r.status);

    const rs = new Client(ipOf(2));
    await rs.login("/api/auth/resident-login", { username: owner.portal.account.username, password: owner.portal.temporaryPassword });
    const resAccess = rs.jar.get("sb_access")!;
    r = await rs.post("/api/auth/logout");
    const rThief = new Client(ipOf(2));
    rThief.jar.set("sb_access", resAccess);
    r = await rThief.get("/api/resident/notices");
    check("resident logout kills the access token (401)", r.status === 401, r.status);
    r = await rOwner.get("/api/resident/notices");
    check("the resident's other session still works", r.status === 200, r.status);

    const s3 = new Client(ipOf(2));
    await staffLogin(s3, cviewer);
    await db.update(users).set({ credentialVersion: sql`${users.credentialVersion} + 1` }).where(eq(users.id, cviewer.id));
    r = await s3.get(C);
    check("credential change ends existing sessions (401)", r.status === 401, r.status);
    r = await s3.post("/api/auth/refresh");
    check("…and they cannot be refreshed", r.status === 401 || r.status === 403, r.status);
    const legacy = await import("../lib/auth/tokens");
    const legacyToken = await legacy.signAccessToken({ sub: manager.id, accountType: "staff", email: manager.email, societyId: socA.id, credentialVersion: 1 } as never);
    const lc = new Client(ipOf(2));
    lc.jar.set("sb_access", legacyToken);
    r = await lc.get(C);
    check("a validly signed token without a session is refused (401)", r.status === 401, r.status);

    // ------------------------------------------------------------ 11. throttling
    console.log("\n[11] Login throttling and enumeration");
    const t = new Client(ipOf(3));
    const wrong = (email: string, c = t) => c.post("/api/auth/login", { email, password: "WrongPassword!1" });
    const unknown = await wrong(`nobody_${stamp}@test.internal`);
    const bad = await wrong(worker.email);
    check("unknown account and wrong password look the same (401, same message)", unknown.status === 401 && bad.status === 401 && unknown.body.error === bad.body.error, [unknown.body, bad.body]);
    await db.update(users).set({ status: "disabled" }).where(eq(users.id, nviewer.id));
    const disabledWrong = await wrong(nviewer.email);
    check("disabled account with a wrong password also 401 (no status leak)", disabledWrong.status === 401 && disabledWrong.body.error === bad.body.error, disabledWrong.body);
    await db.update(users).set({ status: "active" }).where(eq(users.id, nviewer.id));
    for (let i = 0; i < 3; i++) await wrong(worker.email);
    r = await wrong(worker.email);
    check("5th wrong password still 401", r.status === 401, r.status);
    r = await t.post("/api/auth/login", { email: worker.email, password: PASSWORD });
    check("6th attempt blocked even with the right password (429 + Retry-After)", r.status === 429 && r.body.code === "LOGIN_THROTTLED" && Number(r.headers.get("retry-after")) > 0, [r.status, r.headers.get("retry-after")]);
    r = await new Client(ipOf(4)).post("/api/auth/login", { email: worker.email, password: PASSWORD });
    check("the account stays blocked from another address too", r.status === 429, r.status);
    r = await t.post("/api/auth/login", { email: manager.email, password: PASSWORD });
    check("other accounts from the same address unaffected", r.status === 200, r.status);
    r = await cWork.get(C);
    check("the blocked account's existing session keeps working", r.status === 200, r.status);
    // resident throttling
    for (let i = 0; i < 5; i++) await t.post("/api/auth/resident-login", { username: tenant.portal.account.username, password: "Wrong-pass-1" });
    r = await t.post("/api/auth/resident-login", { username: tenant.portal.account.username, password: tenant.portal.temporaryPassword });
    check("resident login throttled after 5 failures (429)", r.status === 429, r.status);
    // per-IP limit
    const flood = new Client(ipOf(5));
    for (let i = 0; i < 50; i++) await wrong(`flood_${i}_${stamp}@test.internal`, flood);
    r = await flood.post("/api/auth/login", { email: manager.email, password: PASSWORD });
    check("50 failures from one address block that address (429)", r.status === 429, r.status);
    r = await new Client(ipOf(6)).post("/api/auth/login", { email: manager.email, password: PASSWORD });
    check("other addresses unaffected", r.status === 200, r.status);
    const spoof = new Client(`1.2.3.4, ${ipOf(5)}`);
    r = await spoof.post("/api/auth/login", { email: manager.email, password: PASSWORD });
    check("a forged left-most X-Forwarded-For does not bypass the block", r.status === 429, r.status);
    const recorded = await db.execute(sql`SELECT count(*)::int AS n FROM login_attempts WHERE identifier = ${worker.email} AND failure_reason = 'throttled'`);
    check("blocked attempts are recorded", Number((recorded.rows[0] as { n: number }).n) >= 2, recorded.rows);

    // ------------------------------------------------------------ 12. monitoring + provisioning
    console.log("\n[12] Platform monitoring and new-society provisioning");
    r = await cA.get("/api/platform/monitoring");
    check("society admin cannot see monitoring (403)", r.status === 403, r.status);
    r = await anon.get("/api/platform/monitoring");
    check("anonymous cannot see monitoring (401)", r.status === 401, r.status);
    r = await cPlat.get("/api/platform/monitoring?hours=1");
    check("platform admin sees monitoring", r.status === 200 && r.body.database?.ok && typeof r.body.errors?.total === "number" && r.body.logins?.throttled >= 2 && r.body.sessions?.staff >= 1 && r.body.sessions?.token_reuse >= 1, r.body);
    check("monitoring has no financial data", !/amount|balance|debit|credit/i.test(JSON.stringify({ ...r.body, errors: { ...r.body.errors, recent: [] } })), Object.keys(r.body));
    r = await cPlat.post("/api/platform/monitoring", { action: "nuke" });
    check("unknown maintenance action refused (400)", r.status === 400, r.status);
    r = await cA.post("/api/platform/monitoring", { action: "purge" });
    check("society admin cannot purge (403)", r.status === 403, r.status);
    r = await cPlat.post("/api/platform/monitoring", { action: "purge" });
    check("platform admin purges old operational data", r.status === 200 && typeof r.body.removed?.errors === "number", r.body);

    const [plan] = await db.insert(plans).values({ code: `V8P${stamp}`.slice(0, 32), name: "Verify plan", priceInr: "0.00", maxFlatsDefault: 10, maxUsersDefault: 5 }).returning();
    ids.plans.push(plan.id);
    r = await cPlat.post("/api/platform/societies", { code: `V8N${stamp}`.slice(0, 32), name: "Verify New Society", planId: plan.id });
    check("platform creates a society", r.status === 201 && r.body.society?.id, r.body);
    if (r.body.society?.id) {
      const nid = r.body.society.id as string;
      ids.societies.push(nid);
      const cats = await db.execute(sql`SELECT count(*)::int AS n FROM complaint_categories WHERE society_id = ${nid}`);
      check("new society gets the 10 default complaint categories", Number((cats.rows[0] as { n: number }).n) === 10, cats.rows);
      const role = await db
        .select({ id: societyRoles.id })
        .from(societyRoles)
        .where(and(eq(societyRoles.societyId, nid), eq(societyRoles.name, "Complaint Manager")));
      const perms = role.length
        ? await db.execute(sql`SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.society_id = ${nid} AND rp.role_id = ${role[0].id} ORDER BY p.code`)
        : { rows: [] };
      check("new society gets the Complaint Manager role with its permissions", (perms.rows as Json[]).map((x) => x.code).join() === [...COMPLAINT_MANAGER_PERMISSIONS].sort().join(), perms.rows);
    }

    // ------------------------------------------------------------ 13. audit trail
    console.log("\n[13] Audit trail");
    const logs = await db.execute(sql`SELECT DISTINCT action FROM audit_logs WHERE society_id = ${socA.id} AND (action LIKE 'complaint%' OR action LIKE 'notice%')`);
    const actions = new Set((logs.rows as Array<{ action: string }>).map((x) => x.action));
    for (const a of ["complaints.category.create", "complaints.category.update", "complaint.create", "complaint.update", "complaint.assign", "complaint.triage", "complaint.start", "complaint.hold", "complaint.resume", "complaint.resolve", "complaint.close", "complaint.reopen", "complaint.comment", "complaint.attachment.add", "complaint.attachment.remove", "notice.create", "notice.update", "notice.publish", "notice.archive", "notice.delete_draft", "notice.attachment.add", "notice.attachment.remove"]) {
      check(`audit: ${a}`, actions.has(a), [...actions]);
    }
    const leak = await db.execute(sql`SELECT count(*)::int AS n FROM audit_logs WHERE society_id = ${socB.id} AND entity_id IN (${c1.id}, ${nAll.id})`);
    check("nothing of A's was logged against B", Number((leak.rows[0] as { n: number }).n) === 0, leak.rows);
    const errs = await db.execute(sql`SELECT count(*)::int AS n FROM app_error_events WHERE occurred_at > to_timestamp(${stamp / 1000})`);
    check("no server errors were recorded during the run", Number((errs.rows[0] as { n: number }).n) === 0, errs.rows);
  } finally {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM attachments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM complaint_events WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM complaint_comments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM complaints WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM receipts WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payment_allocations WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payment_verifications WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM subscriptions WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM societies WHERE id = ${id}`);
      }
    });
    if (ids.plans.length) await db.delete(plans).where(inArray(plans.id, ids.plans));
    if (ids.users.length) await db.delete(users).where(inArray(users.id, ids.users));
    if (ids.platformUsers.length) await db.delete(platformUsers).where(inArray(platformUsers.id, ids.platformUsers));
    await db.execute(sql`DELETE FROM login_attempts WHERE identifier LIKE ${`%${stamp}%`} OR identifier LIKE ${`V8%${stamp}%`}`);
    let removed = 0;
    for (const id of ids.societies) {
      const keys: string[] = [];
      try {
        for await (const f of storage.listAll({ prefix: `societies/${id}/` })) keys.push(f.key);
      } catch {
        /* nothing stored */
      }
      if (keys.length) await storage.delete(keys);
      removed += keys.length;
    }
    console.log(`\ncleanup: removed ${removed} test file(s) from object storage`);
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

