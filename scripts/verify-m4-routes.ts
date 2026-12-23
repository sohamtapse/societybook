/**
 * Live HTTP verification of Milestone 4 (maintenance & collections) against a running dev server.
 *
 *   RAZORPAY_API_BASE=http://127.0.0.1:4599 npm run dev      # dev server talks to the mock below
 *   npx tsx scripts/verify-m4-routes.ts [baseUrl]
 *
 * Creates two throw-away societies, exercises auth/RBAC/tenant isolation, billing, allocation,
 * advances, interest, reversal, cancellation, uploads, Razorpay (via a local mock API) and the
 * DB safeguards, checks ledger invariants, then removes everything it created in the database
 * and in object storage.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { createHmac, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  flats,
  permissions,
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
import { runIntegrityChecks } from "./check-integrity";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = "VerifyPass123!x";
const MOCK_PORT = 4599;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
interface Res {
  status: number;
  body: Json;
  headers: Headers;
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

class Client {
  cookie = "";
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const isForm = body instanceof FormData;
    const r = await fetch(BASE + path, {
      method,
      headers: {
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    const ct = r.headers.get("content-type") ?? "";
    let json: Json = {};
    if (ct.includes("application/json")) {
      json = await r.json().catch(() => ({}));
    } else {
      json = { bytes: (await r.arrayBuffer()).byteLength };
    }
    return { status: r.status, body: json, headers: r.headers };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.req("POST", p, b ?? {}, h);
  patch = (p: string, b: unknown) => this.req("PATCH", p, b);
  put = (p: string, b: unknown) => this.req("PUT", p, b);
  del = (p: string) => this.req("DELETE", p);
  async login(path: string, payload: Json) {
    const r = await fetch(BASE + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    this.cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${await r.text()}`);
  }
}

// ------------------------------------------------------------------------------- mock Razorpay
const RZP = { keyId: "rzp_test_VerifyKeyA1", keySecret: "verify_key_secret_A_123", webhookSecret: "verify_webhook_secret_A_456" };
const mock = {
  orders: new Map<string, { id: string; amount: number; currency: string; status: string; notes: Json }>(),
  payments: new Map<string, { id: string; order_id: string; amount: number; currency: string; status: string; error_description?: string }>(),
  calls: [] as string[],
};
function startMock() {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const send = (status: number, j: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(j));
    };
    const auth = req.headers.authorization ?? "";
    const expected = "Basic " + Buffer.from(`${RZP.keyId}:${RZP.keySecret}`).toString("base64");
    mock.calls.push(`${req.method} ${req.url}`);
    if (auth !== expected) return send(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
    const url = new URL(req.url ?? "/", "http://x");
    const p = url.pathname;
    if (req.method === "GET" && p === "/v1/orders") return send(200, { entity: "collection", count: 0, items: [] });
    if (req.method === "POST" && p === "/v1/orders") {
      const id = "order_" + randomUUID().replace(/-/g, "").slice(0, 14);
      const o = { id, amount: body.amount, currency: body.currency, status: "created", notes: body.notes };
      mock.orders.set(id, o);
      return send(200, o);
    }
    let m = p.match(/^\/v1\/payments\/([^/]+)$/);
    if (req.method === "GET" && m) {
      const pay = mock.payments.get(m[1]);
      return pay ? send(200, pay) : send(400, { error: { description: "The id provided does not exist" } });
    }
    m = p.match(/^\/v1\/payments\/([^/]+)\/capture$/);
    if (req.method === "POST" && m) {
      const pay = mock.payments.get(m[1]);
      if (!pay) return send(400, { error: { description: "no such payment" } });
      if (pay.status !== "authorized") return send(400, { error: { description: "payment not authorized" } });
      pay.status = "captured";
      return send(200, pay);
    }
    m = p.match(/^\/v1\/orders\/([^/]+)\/payments$/);
    if (req.method === "GET" && m) {
      return send(200, { items: [...mock.payments.values()].filter((x) => x.order_id === m![1]) });
    }
    send(404, { error: { description: "not mocked" } });
  });
  return new Promise<ReturnType<typeof createServer>>((resolve) => server.listen(MOCK_PORT, "127.0.0.1", () => resolve(server)));
}
function customerPays(orderId: string, status: "authorized" | "captured" | "failed" = "authorized") {
  const o = mock.orders.get(orderId)!;
  const id = "pay_" + randomUUID().replace(/-/g, "").slice(0, 14);
  mock.payments.set(id, {
    id,
    order_id: orderId,
    amount: o.amount,
    currency: "INR",
    status,
    ...(status === "failed" ? { error_description: "Payment declined by bank" } : {}),
  });
  return id;
}
const hmac = (secret: string, s: string) => createHmac("sha256", secret).update(s).digest("hex");

async function webhook(societyId: string, payload: Json, opts: { eventId?: string; secret?: string; badSig?: boolean } = {}) {
  const raw = JSON.stringify(payload);
  const sig = opts.badSig ? "0".repeat(64) : hmac(opts.secret ?? RZP.webhookSecret, raw);
  const r = await fetch(`${BASE}/api/webhooks/razorpay/${societyId}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": sig, ...(opts.eventId ? { "x-razorpay-event-id": opts.eventId } : {}) },
    body: raw,
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Json };
}

// 1x1 transparent PNG
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);
const pngFile = (name = "qr.png") => new File([PNG], name, { type: "image/png" });

const M = "/api/admin/maintenance";
const P = "/api/admin/payments";
const S = "/api/admin/payment-settings";
const A = "/api/admin/accounting";
const UUID0 = "00000000-0000-4000-8000-000000000000";

/** files-sdk is ESM-only: load it with import() (scripts run as CommonJS). Same bucket as lib/storage.ts. */
async function openStorage() {
  const { Files } = await import("files-sdk");
  const { neon } = await import("files-sdk/neon");
  return new Files({ adapter: neon({ bucket: process.env.STORAGE_BUCKET || "uploads" }) });
}

async function main() {
  const storage = await openStorage();
  const deleteSocietyFiles = async (societyId: string) => {
    const keys: string[] = [];
    for await (const f of storage.listAll({ prefix: `societies/${societyId}/` })) keys.push(f.key);
    if (keys.length) await storage.delete(keys);
    return keys.length;
  };
  const stamp = Date.now();
  const ids: { societies: string[]; users: string[] } = { societies: [], users: [] };
  const server = await startMock();

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `V4${tag}${stamp}`.slice(0, 32), name: `Verify M4 ${tag}`, status: "active" }).returning();
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id, overdueInterestRateAnnual: "12.00" });
    ids.societies.push(s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `v4_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.users.push(u.id);
    return u;
  };
  const grant = async (societyId: string, userId: string, name: string, isAdmin: boolean, perms: string[]) => {
    const [role] = await db.insert(societyRoles).values({ societyId, name, isSystemAdmin: isAdmin }).returning();
    for (const code of perms) {
      const [p] = await db.select().from(permissions).where(eq(permissions.code, code)).limit(1);
      if (!p) throw new Error(`permission ${code} missing from DB`);
      await db.insert(rolePermissions).values({ societyId, roleId: role.id, permissionId: p.id });
    }
    await db.insert(userSocietyRoles).values({ userId, societyId, roleId: role.id, isActive: true });
  };

  try {
    const socA = await mkSociety("A");
    const socB = await mkSociety("B");
    const adminA = await mkUser("adminA");
    const viewerA = await mkUser("viewerA");
    const collectorA = await mkUser("collectorA");
    const adminB = await mkUser("adminB");
    await grant(socA.id, adminA.id, "Admin", true, []);
    await grant(socA.id, viewerA.id, "Viewer", false, ["maintenance.view_all"]);
    await grant(socA.id, collectorA.id, "Collector", false, ["maintenance.view_all", "maintenance.collect"]);
    await grant(socB.id, adminB.id, "Admin", true, []);

    const [f1] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "101", areaSqFt: "1000.00", status: "occupied" }).returning();
    const [f2] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "102", areaSqFt: "800.00", status: "occupied" }).returning();
    const [f3] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "103", status: "occupied" }).returning();
    const [fb] = await db.insert(flats).values({ societyId: socB.id, flatNumber: "B1", areaSqFt: "500.00", status: "occupied" }).returning();
    const portal = (s: typeof socA, f: typeof f1) =>
      db.transaction((tx) => provisionFlatPortalAccount(tx, { societyId: s.id, flatId: f.id, societyCode: s.code, flatNumber: f.flatNumber }));
    const p1 = await portal(socA, f1);
    const p2 = await portal(socA, f2);
    const pb = await portal(socB, fb);

    const anon = new Client();
    const cA = new Client();
    const cViewer = new Client();
    const cColl = new Client();
    const cB = new Client();
    const r1 = new Client();
    const r2 = new Client();
    const rB = new Client();
    await cA.login("/api/auth/login", { email: adminA.email, password: PASSWORD });
    await cViewer.login("/api/auth/login", { email: viewerA.email, password: PASSWORD });
    await cColl.login("/api/auth/login", { email: collectorA.email, password: PASSWORD });
    await cB.login("/api/auth/login", { email: adminB.email, password: PASSWORD });
    await r1.login("/api/auth/resident-login", { username: p1.account.username, password: p1.temporaryPassword });
    await r2.login("/api/auth/resident-login", { username: p2.account.username, password: p2.temporaryPassword });
    await rB.login("/api/auth/resident-login", { username: pb.account.username, password: pb.temporaryPassword });

    // ------------------------------------------------------------ 1. auth matrix
    console.log("\n[1] Auth: admin routes reject anonymous (401) and residents (403); resident routes reject staff (403)");
    const adminRoutes: Array<[string, string]> = [
      ["GET", `${M}/heads`], ["POST", `${M}/heads`], ["PATCH", `${M}/heads/${UUID0}`],
      ["GET", `${M}/demands`], ["POST", `${M}/demands`], ["POST", `${M}/demands/preview`],
      ["GET", `${M}/demands/${UUID0}`], ["POST", `${M}/demands/${UUID0}/cancel`],
      ["GET", `${M}/runs`], ["GET", `${M}/outstanding`], ["POST", `${M}/apply-advances`],
      ["GET", `${M}/year-offers`], ["POST", `${M}/year-offers`], ["PATCH", `${M}/year-offers/${UUID0}`], ["DELETE", `${M}/year-offers/${UUID0}`],
      ["GET", P], ["POST", P], ["GET", `${P}/${UUID0}`], ["POST", `${P}/${UUID0}/verify`],
      ["POST", `${P}/${UUID0}/reverse`], ["POST", `${P}/${UUID0}/sync`],
      ["GET", "/api/admin/receipts"], ["GET", `/api/admin/receipts/${UUID0}`],
      ["GET", S], ["POST", `${S}/bank-accounts`], ["PATCH", `${S}/bank-accounts/${UUID0}`],
      ["POST", `${S}/methods`], ["PATCH", `${S}/methods/${UUID0}`], ["DELETE", `${S}/methods/${UUID0}`],
      ["GET", `${S}/methods/${UUID0}/qr`], ["GET", `${S}/razorpay`], ["PUT", `${S}/razorpay`],
      ["PATCH", `${S}/razorpay`], ["DELETE", `${S}/razorpay`], ["POST", `${S}/razorpay/test`],
    ];
    for (const [m, p] of adminRoutes) {
      const a = await anon.req(m, p, m === "GET" || m === "DELETE" ? undefined : {});
      const r = await r1.req(m, p, m === "GET" || m === "DELETE" ? undefined : {});
      check(`${m.padEnd(6)} ${p.replace(UUID0, ":id")} anon 401 / resident 403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }
    const residentRoutes: Array<[string, string]> = [
      ["GET", "/api/resident/dues"], ["GET", "/api/resident/payment-options"], ["GET", "/api/resident/payments"],
      ["POST", "/api/resident/payments"],
      ["GET", `/api/resident/payment-methods/${UUID0}/qr`], ["POST", "/api/resident/payments/razorpay/order"],
      ["POST", "/api/resident/payments/razorpay/verify"], ["GET", `/api/resident/receipts/${UUID0}`],
      ["GET", `/api/resident/demands/${UUID0}`],
    ];
    for (const [m, p] of residentRoutes) {
      const a = await anon.req(m, p, m === "GET" ? undefined : {});
      const s = await cA.req(m, p, m === "GET" ? undefined : {});
      check(`${m.padEnd(6)} ${p.replace(UUID0, ":id")} anon 401 / staff 403`, a.status === 401 && s.status === 403, [a.status, s.status]);
    }

    // ------------------------------------------------------------ 2. accounting prerequisites
    console.log("\n[2] Accounting prerequisite");
    const noSetup = await cA.get(`${M}/outstanding`);
    check("outstanding before accounting setup -> 422 ACCOUNTING_NOT_SET_UP", noSetup.status === 422 && noSetup.body.code === "ACCOUNTING_NOT_SET_UP", noSetup.body);
    check("setup A", (await cA.post(`${A}/setup`, { startYear: 2026 })).status === 201);
    check("setup B", (await cB.post(`${A}/setup`, { startYear: 2026 })).status === 201);
    const accounts: Json[] = (await cA.get(`${A}/accounts`)).body.accounts;
    const acct = (key: string) => accounts.find((a) => a.systemKey === key)!.id as string;

    // ------------------------------------------------------------ 3. heads
    console.log("\n[3] Maintenance heads");
    const h1 = await cA.post(`${M}/heads`, { code: "maint", name: "Maintenance charges", calculationMethod: "fixed_per_flat", defaultRate: "2000" });
    check("create fixed head -> 201 (code upper-cased, credits Maintenance Income)", h1.status === 201 && h1.body.head.code === "MAINT" && h1.body.head.incomeAccountId === acct("maintenance_income"), h1.body);
    const h2 = await cA.post(`${M}/heads`, { code: "SQFT", name: "Service charges", calculationMethod: "per_sqft", defaultRate: "1.50", displayOrder: 2 });
    check("create per-sqft head -> 201", h2.status === 201, h2.body);
    check("duplicate code -> 409", (await cA.post(`${M}/heads`, { code: "MAINT", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "1" })).status === 409);
    check("negative rate -> 400", (await cA.post(`${M}/heads`, { code: "NEG", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "-1" })).status === 400);
    check("3 dp rate -> 400", (await cA.post(`${M}/heads`, { code: "DP", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "1.234" })).status === 400);
    check("viewer cannot create head -> 403", (await cViewer.post(`${M}/heads`, { code: "V", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "1" })).status === 403);
    check("head on expense account -> 422", (await cA.post(`${M}/heads`, { code: "EXP", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "1", accountId: accounts.find((a) => a.code === "5101")!.id })).status === 422);
    check("head on fund account without fund -> 422 FUND_REQUIRED", (await cA.post(`${M}/heads`, { code: "SF0", name: "x", calculationMethod: "fixed_per_flat", defaultRate: "1", accountId: acct("sinking_fund") })).body.code === "FUND_REQUIRED");
    const fund = await cA.post(`${A}/funds`, { code: "SINK", name: "Sinking Fund", fundType: "sinking", controlAccountId: acct("sinking_fund") });
    check("create sinking fund", fund.status === 201, fund.body);
    const fundId = fund.body.fund.id;
    const h3 = await cA.post(`${M}/heads`, { code: "SF", name: "Sinking fund contribution", calculationMethod: "fixed_per_flat", defaultRate: "500", fundId, displayOrder: 3 });
    check("fund head credits the fund's account with fund dimension", h3.status === 201 && h3.body.head.incomeAccountId === acct("sinking_fund") && h3.body.head.fundId === fundId, h3.body);
    const tmp = await cA.post(`${M}/heads`, { code: "TMP", name: "Temp", calculationMethod: "fixed_per_flat", defaultRate: "10" });
    check("deactivate head via PATCH", (await cA.patch(`${M}/heads/${tmp.body.head.id}`, { isActive: false })).body.head?.isActive === false);
    check("B cannot patch A's head -> 404", (await cB.patch(`${M}/heads/${h1.body.head.id}`, { name: "hack" })).status === 404);
    check("heads list (viewer) has 4", (await cViewer.get(`${M}/heads`)).body.heads?.length === 4);

    // ------------------------------------------------------------ 4. bill preview + generation
    console.log("\n[4] Bill generation (Nov 2026)");
    const nov = { billingYear: 2026, billingMonth: 11, billDate: "2026-11-01", dueDate: "2026-11-15" };
    const prev = await cA.post(`${M}/demands/preview`, nov);
    const pb1 = prev.body.plan;
    check("preview: 2 bills, flat without area skipped", prev.status === 200 && pb1.bills.length === 2 && pb1.skipped.length === 1 && pb1.skipped[0].flatId === f3.id, prev.body);
    const pf1 = pb1.bills.find((b: Json) => b.flatId === f1.id);
    const pf2 = pb1.bills.find((b: Json) => b.flatId === f2.id);
    check("F1 = 2000 + 1.50×1000 + 500 = 4000.00", pf1?.principal === "4000.00" && pf1.items.length === 3, pf1);
    check("F2 = 2000 + 1.50×800 + 500 = 3700.00", pf2?.principal === "3700.00", pf2);
    check("preview total 7700.00 and writes nothing", pb1.totals.total === "7700.00" && (await cA.get(`${M}/demands`)).body.demands.length === 0);
    check("generate without Idempotency-Key -> 400", (await cA.post(`${M}/demands`, nov)).status === 400);
    check("viewer cannot generate -> 403", (await cViewer.post(`${M}/demands`, nov, { "Idempotency-Key": "x" })).status === 403);
    check("due before bill date -> 400", (await cA.post(`${M}/demands`, { ...nov, dueDate: "2026-10-01" }, { "Idempotency-Key": "bad" })).status === 400);
    const genKey = `gen-nov-${stamp}`;
    const gen = await cA.post(`${M}/demands`, nov, { "Idempotency-Key": genKey });
    check("generate -> 201, 2 demands, total 7700.00", gen.status === 201 && gen.body.run.demandCount === 2 && gen.body.run.totalAmount === "7700.00", gen.body);
    const replay = await cA.post(`${M}/demands`, nov, { "Idempotency-Key": genKey });
    check("same key again -> 200 replay, same run", replay.status === 200 && replay.body.replay === true && replay.body.run.id === gen.body.run.id, replay.body);
    const again = await cA.post(`${M}/demands`, nov, { "Idempotency-Key": `gen-nov2-${stamp}` });
    check("same month, new key -> 422 nothing to bill (already billed)", again.status === 422 && again.body.code === "NOTHING_TO_BILL", again.body);
    const demands: Json[] = (await cA.get(`${M}/demands?billingYear=2026&billingMonth=11`)).body.demands;
    const dNovF1 = demands.find((d) => d.flatId === f1.id)!;
    const dNovF2 = demands.find((d) => d.flatId === f2.id)!;
    check("demand numbers MB/2026-27/00001..2, unpaid", /^MB\/2026-27\/0000[12]$/.test(dNovF1.demandNumber) && dNovF1.payState === "unpaid" && dNovF1.overdue === true, dNovF1);
    const det = await cA.get(`${M}/demands/${dNovF1.id}`);
    check("demand detail has 3 items", det.body.items?.length === 3, det.body);
    const tb1 = await cA.get(`${A}/trial-balance?asOf=2027-03-31`);
    check("trial balance balanced after billing", tb1.body.isBalanced === true);
    const sinkRow = tb1.body.rows.find((r: Json) => r.accountId === acct("sinking_fund"));
    check("sinking fund credited 1000.00 (2 × 500)", sinkRow?.closingCredit === "1000.00", sinkRow);
    const runs = await cA.get(`${M}/runs`);
    check("runs list has the run", runs.body.runs?.length === 1);

    // ------------------------------------------------------------ 5. payment settings + resident options
    console.log("\n[5] Payment collection settings (UPI / bank)");
    check("bad IFSC -> 400", (await cA.post(`${S}/bank-accounts`, { bankName: "HDFC", accountName: "Soc", accountNumber: "50100123456789", ifscCode: "HDFC123" })).status === 400);
    const bank = await cA.post(`${S}/bank-accounts`, { bankName: "HDFC Bank", branchName: "Baner", accountName: "Verify Society CHS", accountNumber: "50100123456789", ifscCode: "hdfc0001234", isPrimary: true });
    check("bank account created (IFSC upper-cased, masked)", bank.status === 201 && bank.body.account.ifscCode === "HDFC0001234" && bank.body.account.accountNumberMasked === "XXXX6789", bank.body);
    check("viewer cannot add bank -> 403", (await cViewer.post(`${S}/bank-accounts`, {})).status === 403);
    const mBank = await cA.post(`${S}/methods`, { methodType: "bank_transfer", label: "NEFT / IMPS", bankAccountId: bank.body.account.id });
    check("bank_transfer method created", mBank.status === 201, mBank.body);
    check("upi method with neither UPI ID nor QR -> 400", (await cA.post(`${S}/methods`, { methodType: "upi_qr", label: "UPI" })).status === 400);
    check("upi method with bad UPI ID -> 400", (await cA.post(`${S}/methods`, { methodType: "upi_qr", label: "UPI", upiId: "not-a-vpa" })).status === 400);
    const fd = new FormData();
    fd.set("methodType", "upi_qr");
    fd.set("label", "Scan & pay");
    fd.set("upiId", "verifysociety@okhdfcbank");
    fd.set("payeeName", "Verify Society CHS");
    fd.set("qr", pngFile());
    const mUpi = await cA.post(`${S}/methods`, fd);
    check("upi method with QR image (multipart) -> 201", mUpi.status === 201 && !!mUpi.body.method.qrImageObjectKey, mUpi.body);
    const fake = new FormData();
    fake.set("methodType", "upi_qr");
    fake.set("label", "Fake");
    fake.set("upiId", "x@ybl");
    fake.set("qr", new File([Buffer.from("<script>alert(1)</script>")], "qr.png", { type: "image/png" }));
    check("non-image disguised as PNG -> 415", (await cA.post(`${S}/methods`, fake)).status === 415);
    // exactly one QR file per method: replacing deletes the old file, removing deletes it too
    const qrKey1 = mUpi.body.method.qrImageObjectKey as string;
    const rep = new FormData();
    rep.set("qr", pngFile("qr2.png"));
    const mRep = await cA.req("PATCH", `${S}/methods/${mUpi.body.method.id}`, rep);
    const qrKey2 = mRep.body.method?.qrImageObjectKey as string;
    check("replace QR -> new file stored, old file deleted", mRep.status === 200 && !!qrKey2 && qrKey2 !== qrKey1 && (await storage.exists(qrKey2)) && !(await storage.exists(qrKey1)), [mRep.status, qrKey1, qrKey2]);
    const tmpForm = new FormData();
    tmpForm.set("methodType", "upi_qr");
    tmpForm.set("label", "Temp UPI");
    tmpForm.set("qr", pngFile("tmpForm.png"));
    const mTmp = await cA.post(`${S}/methods`, tmpForm);
    const tmpKey = mTmp.body.method?.qrImageObjectKey as string;
    const delTmp = await cA.req("DELETE", `${S}/methods/${mTmp.body.method?.id}`);
    check("delete unused method -> its QR file deleted", mTmp.status === 201 && delTmp.body.outcome === "deleted" && !(await storage.exists(tmpKey)), [mTmp.status, delTmp.body]);
    const settings = await cA.get(S);
    check("settings: 2 methods, 1 bank, razorpay not configured", settings.body.methods?.length === 2 && settings.body.bankAccounts?.length === 1 && settings.body.razorpay?.configured === false, settings.body);
    const opts = await r1.get("/api/resident/payment-options");
    check("resident sees 2 methods incl. full account no., razorpay disabled", opts.body.methods?.length === 2 && opts.body.methods.some((m: Json) => m.bankAccount?.accountNumber === "50100123456789") && opts.body.razorpay.enabled === false, opts.body);
    const qr = await r1.get(`/api/resident/payment-methods/${mUpi.body.method.id}/qr`);
    check("resident fetches QR -> image/png, nosniff", qr.status === 200 && qr.headers.get("content-type") === "image/png" && qr.headers.get("x-content-type-options") === "nosniff", [qr.status, qr.headers.get("content-type")]);
    check("other society's resident cannot fetch A's QR -> 404", (await rB.get(`/api/resident/payment-methods/${mUpi.body.method.id}/qr`)).status === 404);
    check("resident B sees no methods of A", (await rB.get("/api/resident/payment-options")).body.methods?.length === 0);

    // ------------------------------------------------------------ 6. resident dues + submissions
    console.log("\n[6] Resident dues + UTR submission");
    const dues1 = await r1.get("/api/resident/dues");
    check("resident F1 dues: payable 4000.00, 1 bill, overdue", dues1.body.summary?.payable === "4000.00" && dues1.body.demands?.length === 1 && dues1.body.summary.overdue === "4000.00", dues1.body.summary);
    check("resident F2 sees only own flat", (await r2.get("/api/resident/dues")).body.flat?.id === f2.id);
    check("resident cannot read another flat's demand -> 404", (await r2.get(`/api/resident/demands/${dNovF1.id}`)).status === 404);
    check("resident reads own demand", (await r1.get(`/api/resident/demands/${dNovF1.id}`)).status === 200);
    const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    check("future payment date -> 400", (await r1.post("/api/resident/payments", { amount: "100", paymentDate: "2099-01-01", mode: "upi", utrReference: "UTR000111" })).status === 400);
    check("bad UTR -> 400", (await r1.post("/api/resident/payments", { amount: "100", paymentDate: today, mode: "upi", utrReference: "x" })).status === 400);
    check("zero amount -> 400", (await r1.post("/api/resident/payments", { amount: "0", paymentDate: today, mode: "upi", utrReference: "UTR000111" })).status === 400);
    check("method of wrong type -> 422", (await r1.post("/api/resident/payments", { amount: "100", paymentDate: today, mode: "upi", utrReference: "UTR000111", paymentMethodId: mBank.body.method.id })).status === 422);
    // Payment proof uploads were removed (the UTR is the evidence): a file upload is refused, not stored.
    const subForm = new FormData();
    subForm.set("amount", "1500");
    subForm.set("paymentDate", today);
    subForm.set("mode", "upi");
    subForm.set("utrReference", "UTR4000999988");
    subForm.set("proof", pngFile("proof.png"));
    check("multipart upload with a proof file -> 415 (no files accepted)", (await r1.post("/api/resident/payments", subForm)).status === 415);
    const idemKey = `sub-${stamp}`;
    const sub1 = await r1.post("/api/resident/payments", { amount: "1500", paymentDate: today, mode: "upi", paymentMethodId: mUpi.body.method.id, utrReference: "utr 4000 1111 22" }, { "Idempotency-Key": idemKey });
    check("resident submits UPI 1500 + UTR -> 201 pending_verification", sub1.status === 201 && sub1.body.payment.status === "pending_verification" && sub1.body.payment.utrReference === "UTR4000111122", sub1.body);
    const pay1 = sub1.body.payment.id;
    const subReplay = await r1.post("/api/resident/payments", { amount: "1500", paymentDate: today, mode: "upi", utrReference: "UTR4000111122" }, { "Idempotency-Key": idemKey });
    check("same Idempotency-Key -> 200 replay, same payment", subReplay.status === 200 && subReplay.body.payment.id === pay1, subReplay.body);
    const dupUtr = await r2.post("/api/resident/payments", { amount: "10", paymentDate: today, mode: "upi", utrReference: "UTR4000111122" });
    check("same UTR again (any flat) -> 409 DUPLICATE_UTR", dupUtr.status === 409 && dupUtr.body.code === "DUPLICATE_UTR", dupUtr.body);
    check("resident cannot verify own payment -> 403", (await r1.post(`${P}/${pay1}/verify`, { decision: "approve" })).status === 403);
    check("proof routes are gone -> 404", (await r1.get(`/api/resident/payments/${pay1}/proof`)).status === 404 && (await cA.get(`${P}/${pay1}/proof`)).status === 404);
    check("resident dues unchanged while pending (unverified ≠ collected)", (await r1.get("/api/resident/dues")).body.summary.payable === "4000.00");

    // ------------------------------------------------------------ 7. verification
    console.log("\n[7] Staff verification");
    const pending = await cViewer.get(`${P}?status=pending_verification`);
    check("viewer lists pending (1)", pending.body.payments?.length === 1 && !("hasProof" in pending.body.payments[0]), pending.body);
    check("viewer cannot approve -> 403", (await cViewer.post(`${P}/${pay1}/verify`, { decision: "approve" })).status === 403);
    check("B cannot approve A's payment -> 404", (await cB.post(`${P}/${pay1}/verify`, { decision: "approve" })).status === 404);
    check("B cannot read A's payment -> 404", (await cB.get(`${P}/${pay1}`)).status === 404);
    const ap = await cColl.post(`${P}/${pay1}/verify`, { decision: "approve", notes: "Matched in bank statement" });
    check("collector approves -> receipt REC/2026-27/00001 + RV voucher", ap.status === 200 && ap.body.receipt?.receiptNumber === "REC/2026-27/00001" && /^RV\//.test(ap.body.voucherNumber) && ap.body.allocated === "1500.00" && ap.body.advance === "0.00", ap.body);
    check("approve twice -> 409", (await cColl.post(`${P}/${pay1}/verify`, { decision: "approve" })).status === 409);
    const pd = await cA.get(`${P}/${pay1}`);
    check("payment detail: 1 allocation to Nov bill, 1 verification", pd.body.allocations?.length === 1 && pd.body.allocations[0].demandId === dNovF1.id && pd.body.verifications?.length === 1, pd.body);
    const d1 = (await cA.get(`${M}/demands/${dNovF1.id}`)).body.demand;
    check("Nov F1 bill partially paid, balance 2500.00", d1.payState === "partially_paid" && d1.balance === "2500.00", d1);
    check("resident payable now 2500.00", (await r1.get("/api/resident/dues")).body.summary.payable === "2500.00");

    // ------------------------------------------------------------ 8. staff-recorded cash with excess => advance
    console.log("\n[8] Staff cash payment with excess (advance)");
    check("cheque without number -> 400", (await cColl.post(P, { flatId: f2.id, amount: "10", paymentDate: today, mode: "cheque" })).status === 400);
    check("UPI without UTR -> 400", (await cColl.post(P, { flatId: f2.id, amount: "10", paymentDate: today, mode: "upi" })).status === 400);
    check("viewer cannot record -> 403", (await cViewer.post(P, { flatId: f2.id, amount: "10", paymentDate: today, mode: "cash" })).status === 403);
    check("B cannot record against A's flat -> 404", (await cB.post(P, { flatId: f2.id, amount: "10", paymentDate: today, mode: "cash" })).status === 404);
    const cashKey = `cash-${stamp}`;
    const cash = await cColl.post(P, { flatId: f2.id, amount: "5000", paymentDate: "2026-11-20", mode: "cash", remarks: "Paid at office" }, { "Idempotency-Key": cashKey });
    check("cash 5000 for F2 (bill 3700) -> approved, advance 1300.00, receipt 00002", cash.status === 201 && cash.body.payment.status === "approved" && cash.body.advance === "1300.00" && cash.body.receipt.receiptNumber === "REC/2026-27/00002", cash.body);
    const cashReplay = await cColl.post(P, { flatId: f2.id, amount: "5000", paymentDate: "2026-11-20", mode: "cash" }, { "Idempotency-Key": cashKey });
    check("double-click (same key) -> replay, no second receipt", cashReplay.status === 200 && cashReplay.body.replay === true && cashReplay.body.payment.id === cash.body.payment.id);
    const cashId = cash.body.payment.id;
    let out = await cA.get(`${M}/outstanding`);
    const row = (fid: string) => out.body.rows.find((r: Json) => r.flatId === fid);
    check("outstanding: F1 2500 due, F2 net -1300 (advance)", row(f1.id).net === "2500.00" && row(f2.id).advance === "1300.00" && row(f2.id).net === "-1300.00", [row(f1.id), row(f2.id)]);
    check("cash debited Cash in Hand", (await cA.get(`${A}/trial-balance?asOf=2027-03-31`)).body.rows.find((r: Json) => r.accountId === acct("cash"))?.closingDebit === "5000.00");

    // ------------------------------------------------------------ 9. December: interest + advance auto-application
    console.log("\n[9] December bills: interest on overdue + advance applied automatically");
    const dec = { billingYear: 2026, billingMonth: 12, billDate: "2026-12-01", dueDate: "2026-12-15", chargeInterest: true };
    const decPrev = (await cA.post(`${M}/demands/preview`, dec)).body.plan;
    const decF1 = decPrev.bills.find((b: Json) => b.flatId === f1.id);
    check("F1 interest = 2500 overdue × 12% / 12 = 25.00", decF1?.overduePrincipal === "2500.00" && decF1.interest === "25.00" && decF1.total === "4025.00", decF1);
    check("F2 has no overdue => no interest", decPrev.bills.find((b: Json) => b.flatId === f2.id)?.interest === "0.00");
    const decGen = await cA.post(`${M}/demands`, dec, { "Idempotency-Key": `gen-dec-${stamp}` });
    check("generate Dec -> 201, advance 1300.00 applied", decGen.status === 201 && decGen.body.advancesApplied === "1300.00", decGen.body);
    const decDemands: Json[] = (await cA.get(`${M}/demands?billingYear=2026&billingMonth=12`)).body.demands;
    const dDecF1 = decDemands.find((d) => d.flatId === f1.id)!;
    const dDecF2 = decDemands.find((d) => d.flatId === f2.id)!;
    check("Dec F2 partially paid by advance: balance 2400.00", dDecF2.payState === "partially_paid" && dDecF2.balance === "2400.00", dDecF2);
    out = await cA.get(`${M}/outstanding`);
    check("F2 advance consumed (0.00), net 2400.00", row(f2.id).advance === "0.00" && row(f2.id).net === "2400.00", row(f2.id));
    check("F1 net = 2500 + 4025 = 6525.00 (incl. 25 interest)", row(f1.id).net === "6525.00" && row(f1.id).interestDue === "25.00", row(f1.id));

    // ------------------------------------------------------------ 10. explicit allocation (interest first)
    console.log("\n[10] Explicit allocation to a chosen bill");
    const sub2 = await r1.post("/api/resident/payments", { amount: "1000", paymentDate: today, mode: "bank_transfer", paymentMethodId: mBank.body.method.id, utrReference: "HDFCN52026120900001" });
    check("resident submits bank transfer 1000", sub2.status === 201);
    check("allocation larger than payment -> 422", (await cColl.post(`${P}/${sub2.body.payment.id}/verify`, { decision: "approve", allocations: [{ demandId: dDecF1.id, amount: "2000" }] })).status === 422);
    check("allocation to another flat's bill -> 422", (await cColl.post(`${P}/${sub2.body.payment.id}/verify`, { decision: "approve", allocations: [{ demandId: dDecF2.id, amount: "100" }] })).status === 422);
    const ap2 = await cColl.post(`${P}/${sub2.body.payment.id}/verify`, { decision: "approve", allocations: [{ demandId: dDecF1.id, amount: "1000" }] });
    check("approve with allocation to Dec bill -> ok", ap2.status === 200 && ap2.body.allocated === "1000.00", ap2.body);
    const pd2 = (await cA.get(`${P}/${sub2.body.payment.id}`)).body.allocations[0];
    check("interest settled first: 25.00 interest + 975.00 principal", pd2.interest === "25.00" && pd2.principal === "975.00" && pd2.demandId === dDecF1.id, pd2);
    check("Nov F1 bill untouched (still 2500 due)", (await cA.get(`${M}/demands/${dNovF1.id}`)).body.demand.balance === "2500.00");

    // ------------------------------------------------------------ 11. rejection
    console.log("\n[11] Rejection");
    const sub3 = await r1.post("/api/resident/payments", { amount: "300", paymentDate: today, mode: "upi", utrReference: "REJECTME0001" });
    check("reject without reason -> 400", (await cColl.post(`${P}/${sub3.body.payment.id}/verify`, { decision: "reject" })).status === 400);
    const rej = await cColl.post(`${P}/${sub3.body.payment.id}/verify`, { decision: "reject", notes: "UTR not found in bank statement" });
    check("reject with reason -> rejected, no receipt", rej.body.payment?.status === "rejected" && rej.body.receipt === null, rej.body);
    check("resident can re-submit a rejected UTR -> 201", (await r1.post("/api/resident/payments", { amount: "300", paymentDate: today, mode: "upi", utrReference: "REJECTME0001" })).status === 201);
    const resPays = (await r1.get("/api/resident/dues")).body.payments;
    check("resident sees rejection reason", resPays.some((p: Json) => p.status === "rejected" && p.failureReason === "UTR not found in bank statement"));

    // ------------------------------------------------------------ 12. reversal (bounced / wrong entry)
    console.log("\n[12] Payment reversal");
    check("collector (no accounting.approve_entry) cannot reverse -> 403", (await cColl.post(`${P}/${cashId}/reverse`, { reason: "wrong flat" })).status === 403);
    check("reverse a pending payment -> 409", (await cA.post(`${P}/${(await r2.post("/api/resident/payments", { amount: "50", paymentDate: today, mode: "upi", utrReference: "PENDREV0001" })).body.payment.id}/reverse`, { reason: "x x x" })).status === 409);
    const rev = await cA.post(`${P}/${cashId}/reverse`, { reason: "Entered against wrong flat" });
    check("reverse cash payment -> 2 reversal entries (payment + advance application)", rev.status === 200 && rev.body.reversalEntryIds?.length === 2 && rev.body.payment.status === "reversed", rev.body);
    check("reverse again -> 409", (await cA.post(`${P}/${cashId}/reverse`, { reason: "again" })).status === 409);
    out = await cA.get(`${M}/outstanding`);
    check("F2 back to 3700 + 3700 = 7400.00 owed, no advance", row(f2.id).net === "7400.00" && row(f2.id).advance === "0.00", row(f2.id));
    const rcpts = await cA.get("/api/admin/receipts");
    check("receipt of reversed payment is cancelled (kept, not deleted)", rcpts.body.receipts.some((r: Json) => r.paymentId === cashId && r.status === "cancelled"), rcpts.body);
    check("Dec F2 bill unpaid again", (await cA.get(`${M}/demands/${dDecF2.id}`)).body.demand.payState === "unpaid");

    // ------------------------------------------------------------ 13. bill cancellation
    console.log("\n[13] Bill cancellation");
    check("cancel bill with payments allocated -> 409", (await cA.post(`${M}/demands/${dNovF1.id}/cancel`, { reason: "duplicate bill" })).status === 409);
    check("viewer cannot cancel -> 403", (await cViewer.post(`${M}/demands/${dNovF2.id}/cancel`, { reason: "duplicate bill" })).status === 403);
    const cancel = await cA.post(`${M}/demands/${dNovF2.id}/cancel`, { reason: "Raised in error" });
    check("cancel unpaid bill -> correction voucher", cancel.status === 200 && cancel.body.demand.status === "cancelled" && /^MD\//.test(cancel.body.voucherNumber), cancel.body);
    check("cancel twice -> 409", (await cA.post(`${M}/demands/${dNovF2.id}/cancel`, { reason: "again" })).status === 409);
    out = await cA.get(`${M}/outstanding`);
    check("F2 now owes only Dec (3700.00)", row(f2.id).net === "3700.00", row(f2.id));
    const tbSink = (await cA.get(`${A}/trial-balance?asOf=2027-03-31`)).body.rows.find((r: Json) => r.accountId === acct("sinking_fund"));
    check("sinking fund contribution of cancelled bill reversed (1500.00 = 2000 − 500)", tbSink?.closingCredit === "1500.00", tbSink);
    const rebill = await cA.post(`${M}/demands`, { ...nov, flatIds: [f2.id] }, { "Idempotency-Key": `rebill-${stamp}` });
    check("cancelled month can be re-billed for that flat", rebill.status === 201 && rebill.body.run.demandCount === 1, rebill.body);

    // ------------------------------------------------------------ 14. Razorpay (society's own keys)
    console.log("\n[14] Razorpay: settings, checkout, webhooks");
    check("first save without secrets -> 400", (await cA.put(`${S}/razorpay`, { keyId: RZP.keyId })).status === 400);
    check("bad key format -> 400", (await cA.put(`${S}/razorpay`, { keyId: "pk_live_123456", keySecret: "x".repeat(10), webhookSecret: "y".repeat(10) })).status === 400);
    check("viewer cannot configure -> 403", (await cViewer.put(`${S}/razorpay`, { keyId: RZP.keyId })).status === 403);
    const save = await cA.put(`${S}/razorpay`, RZP);
    check("save keys -> masked status, test mode, webhook URL for this society", save.status === 200 && save.body.razorpay.mode === "test" && save.body.razorpay.webhookUrl.endsWith(`/api/webhooks/razorpay/${socA.id}`), save.body);
    const rzpGet = await cA.get(`${S}/razorpay`);
    const dump = JSON.stringify(rzpGet.body) + JSON.stringify(await cA.get(S)) + JSON.stringify(await r1.get("/api/resident/payment-options"));
    check("secrets never returned by any API", !dump.includes(RZP.keySecret) && !dump.includes(RZP.webhookSecret));
    const [stored] = (await db.execute(sql`SELECT key_secret_encrypted, webhook_secret_encrypted FROM society_payment_gateways WHERE society_id = ${socA.id}`)).rows as Json[];
    check("secrets encrypted at rest (v1:… AES-GCM, not plaintext)", stored.key_secret_encrypted.startsWith("v1:") && !stored.key_secret_encrypted.includes(RZP.keySecret));
    check("update without secrets keeps them (test connection ok)", (await cA.put(`${S}/razorpay`, { keyId: RZP.keyId })).status === 200 && (await cA.post(`${S}/razorpay/test`)).body.ok === true);
    const ro = await r1.get("/api/resident/payment-options");
    check("resident sees Razorpay enabled with public key id only", ro.body.razorpay.enabled === true && ro.body.razorpay.keyId === RZP.keyId);
    check("resident B: Razorpay not enabled (other society)", (await rB.get("/api/resident/payment-options")).body.razorpay.enabled === false);
    check("B order -> 409 gateway disabled", (await rB.post("/api/resident/payments/razorpay/order", { amount: "100" })).status === 409);

    // checkout + client verify (authorized => we capture)
    const o1 = await r1.post("/api/resident/payments/razorpay/order", { amount: "2000" });
    check("order created with society A keys, amount in paise", o1.status === 201 && o1.body.checkout.amountPaise === 200000 && o1.body.checkout.keyId === RZP.keyId && mock.orders.has(o1.body.checkout.orderId), o1.body);
    const ord1 = o1.body.checkout.orderId;
    const rp1 = customerPays(ord1, "authorized");
    check("bad checkout signature -> 400", (await r1.post("/api/resident/payments/razorpay/verify", { razorpay_order_id: ord1, razorpay_payment_id: rp1, razorpay_signature: "a".repeat(64) })).status === 400);
    check("another flat cannot verify this order -> 404", (await r2.post("/api/resident/payments/razorpay/verify", { razorpay_order_id: ord1, razorpay_payment_id: rp1, razorpay_signature: hmac(RZP.keySecret, `${ord1}|${rp1}`) })).status === 404);
    const v1 = await r1.post("/api/resident/payments/razorpay/verify", { razorpay_order_id: ord1, razorpay_payment_id: rp1, razorpay_signature: hmac(RZP.keySecret, `${ord1}|${rp1}`) });
    check("valid signature -> captured + approved + receipt", v1.status === 200 && v1.body.confirmed === true && /^REC\//.test(v1.body.receiptNumber), v1.body);
    check("we captured the authorized payment at Razorpay", mock.calls.some((c) => c === `POST /v1/payments/${rp1}/capture`));
    const v1b = await r1.post("/api/resident/payments/razorpay/verify", { razorpay_order_id: ord1, razorpay_payment_id: rp1, razorpay_signature: hmac(RZP.keySecret, `${ord1}|${rp1}`) });
    check("verify replay -> same receipt, nothing posted twice", v1b.body.receiptNumber === v1.body.receiptNumber, v1b.body);

    // webhook path
    const o2 = await r1.post("/api/resident/payments/razorpay/order", { amount: "500.50" });
    const ord2 = o2.body.checkout.orderId;
    const rp2 = customerPays(ord2, "captured");
    const capturedEvt = { event: "payment.captured", payload: { payment: { entity: mock.payments.get(rp2) } } };
    check("webhook bad signature -> 401", (await webhook(socA.id, capturedEvt, { badSig: true })).status === 401);
    check("webhook signed with another secret -> 401", (await webhook(socA.id, capturedEvt, { secret: "someone_elses_secret" })).status === 401);
    check("webhook to a society without Razorpay -> 404", (await webhook(socB.id, capturedEvt)).status === 404);
    check("webhook to invalid id -> 404", (await fetch(`${BASE}/api/webhooks/razorpay/not-a-uuid`, { method: "POST", body: "{}" })).status === 404);
    const w1 = await webhook(socA.id, capturedEvt, { eventId: `evt_${stamp}_1` });
    check("payment.captured webhook -> processed + receipt", w1.status === 200 && /^REC\//.test(w1.body.receiptNumber) && w1.body.replay === false, w1.body);
    const w1dup = await webhook(socA.id, capturedEvt, { eventId: `evt_${stamp}_1` });
    check("same event id redelivered -> duplicate, ignored", w1dup.status === 200 && w1dup.body.duplicate === true, w1dup.body);
    const w1b = await webhook(socA.id, { event: "order.paid", payload: { payment: { entity: mock.payments.get(rp2) }, order: { entity: mock.orders.get(ord2) } } }, { eventId: `evt_${stamp}_2` });
    check("order.paid for the same payment -> replay (no 2nd receipt)", w1b.status === 200 && w1b.body.replay === true && w1b.body.receiptNumber === w1.body.receiptNumber, w1b.body);
    const tampered = { event: "payment.captured", payload: { payment: { entity: { ...mock.payments.get(rp2)!, id: "pay_other0000001", amount: 1 } } } };
    const wt = await webhook(socA.id, tampered, { eventId: `evt_${stamp}_3` });
    check("second capture on a settled order -> flagged, not posted", wt.status === 200 && wt.body.ok === false, wt.body);
    const wUnknown = await webhook(socA.id, { event: "payment.captured", payload: { payment: { entity: { id: "pay_zzz", order_id: "order_unknown01", amount: 100, currency: "INR", status: "captured" } } } }, { eventId: `evt_${stamp}_4` });
    check("capture for an order we never created -> ignored", wUnknown.status === 200 && wUnknown.body.ignored === true, wUnknown.body);
    const o3 = await r1.post("/api/resident/payments/razorpay/order", { amount: "100" });
    const rp3 = customerPays(o3.body.checkout.orderId, "failed");
    const wf = await webhook(socA.id, { event: "payment.failed", payload: { payment: { entity: mock.payments.get(rp3) } } }, { eventId: `evt_${stamp}_5` });
    const p3 = (await cA.get(`${P}/${o3.body.checkout.paymentId}`)).body.payment;
    check("payment.failed -> payment failed with reason", wf.status === 200 && p3.status === "failed" && p3.failureReason === "Payment declined by bank", p3);
    const o4 = await r1.post("/api/resident/payments/razorpay/order", { amount: "250" });
    customerPays(o4.body.checkout.orderId, "captured");
    check("verify-route on a non-gateway payment -> 409", (await cA.post(`${P}/${pay1}/sync`)).status === 409);
    check("manual approve of an online payment -> 409", (await cColl.post(`${P}/${o4.body.checkout.paymentId}/verify`, { decision: "approve" })).status === 409);
    const sync = await cColl.post(`${P}/${o4.body.checkout.paymentId}/sync`);
    check("staff 'check with gateway' confirms a missed capture", sync.status === 200 && sync.body.confirmed === true, sync.body);
    const evts = await cA.get(`${S}/razorpay`);
    check("webhook events logged for troubleshooting", evts.body.events?.length >= 5);
    check("disable Razorpay -> resident no longer offered", (await cA.patch(`${S}/razorpay`, { isActive: false })).status === 200 && (await r1.get("/api/resident/payment-options")).body.razorpay.enabled === false);
    check("order while disabled -> 409", (await r1.post("/api/resident/payments/razorpay/order", { amount: "100" })).status === 409);

    // ------------------------------------------------------------ 15. receipts
    console.log("\n[15] Receipts");
    const rl = await cA.get("/api/admin/receipts");
    const firstReceipt = rl.body.receipts.find((r: Json) => r.receiptNumber === "REC/2026-27/00001");
    const rc = await cA.get(`/api/admin/receipts/${firstReceipt.id}`);
    check("receipt detail: words, society, flat, allocation", rc.body.receipt?.amountInWords === "Rupees One Thousand Five Hundred Only" && rc.body.society?.name && rc.body.allocations?.length === 1, rc.body);
    check("resident gets own receipt", (await r1.get(`/api/resident/receipts/${firstReceipt.id}`)).status === 200);
    check("other flat cannot get it -> 404", (await r2.get(`/api/resident/receipts/${firstReceipt.id}`)).status === 404);
    check("other society admin cannot get it -> 404", (await cB.get(`/api/admin/receipts/${firstReceipt.id}`)).status === 404);
    const numbers = rl.body.receipts.map((r: Json) => r.receiptNumber);
    check("receipt numbers unique", new Set(numbers).size === numbers.length);

    // ------------------------------------------------------------ 16. apply-advances endpoint
    console.log("\n[16] Advances endpoint");
    const adv = await cColl.post(P, { flatId: f3.id, amount: "999", paymentDate: today, mode: "cash" });
    check("payment for a flat with no dues -> whole amount is advance", adv.body.advance === "999.00", adv.body);
    const aa = await cA.post(`${M}/apply-advances`, {});
    check("apply-advances runs (nothing billable for F3)", aa.status === 200 && aa.body.applied === "0.00", aa.body);

    // ------------------------------------------------------------ 17. DB safeguards
    console.log("\n[17] Database safeguards");
    const rejects = async (q: ReturnType<typeof sql>) => {
      try {
        await db.execute(q);
        return false;
      } catch (e) {
        let cur: unknown = e;
        for (let i = 0; i < 5 && cur; i++) {
          if (String((cur as Error).message).includes("ACCOUNTING:")) return true;
          cur = (cur as { cause?: unknown }).cause;
        }
        return false;
      }
    };
    check("DELETE approved payment rejected", await rejects(sql`DELETE FROM payments WHERE id = ${pay1}`));
    check("UPDATE approved payment amount rejected", await rejects(sql`UPDATE payments SET amount = 1 WHERE id = ${pay1}`));
    check("UPDATE allocation amount rejected", await rejects(sql`UPDATE payment_allocations SET allocated_amount = 1, principal_amount = 1, interest_amount = 0 WHERE payment_id = ${pay1}`));
    check("DELETE allocation rejected", await rejects(sql`DELETE FROM payment_allocations WHERE payment_id = ${pay1}`));
    check("DELETE receipt rejected", await rejects(sql`DELETE FROM receipts WHERE payment_id = ${pay1}`));
    check("UPDATE posted demand amount rejected", await rejects(sql`UPDATE maintenance_demands SET principal_amount = 1, total_amount = 1 WHERE id = ${dNovF1.id}`));
    check("DELETE demand rejected", await rejects(sql`DELETE FROM maintenance_demands WHERE id = ${dNovF1.id}`));
    check("UPDATE demand item rejected", await rejects(sql`UPDATE maintenance_demand_items SET amount = 1 WHERE demand_id = ${dNovF1.id}`));
    const overAlloc = await (async () => {
      try {
        await db.transaction(async (tx) => {
          await tx.execute(sql`INSERT INTO payment_allocations (society_id, payment_id, demand_id, allocated_amount, principal_amount, interest_amount) VALUES (${socA.id}, ${pay1}, ${dNovF1.id}, 999999, 999999, 0)`);
        });
        return false;
      } catch (e) {
        return String((e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message).includes("over-allocated");
      }
    })();
    check("over-allocation rejected at COMMIT", overAlloc);

    // ------------------------------------------------------------ 17b. extra (supplementary) bills
    console.log("\n[17b] Extra bills for a month already billed");
    const pgErr = async (q: ReturnType<typeof sql>) => {
      try {
        await db.transaction(async (tx) => {
          await tx.execute(q);
        });
        return "";
      } catch (e) {
        const out: string[] = [];
        let cur: unknown = e;
        for (let i = 0; i < 6 && cur; i++) {
          const c = cur as { message?: string; code?: string; constraint?: string };
          out.push(`${c.code ?? ""} ${c.constraint ?? ""} ${c.message ?? ""}`);
          cur = (cur as { cause?: unknown }).cause;
        }
        return out.join(" | ");
      }
    };
    const elec = await cA.post(`${M}/heads`, { code: "ELEC", name: "Electricity share", calculationMethod: "fixed_per_flat", defaultRate: "100" });
    check("create the ELEC head", elec.status === 201, elec.body);
    const elecId = elec.body.head.id;
    const decExtra = { billingYear: 2026, billingMonth: 12, billDate: "2026-12-20", dueDate: "2026-12-31", billType: "supplementary", headIds: [elecId], reason: "Common-area electricity, December" };
    let x = await cA.post(`${M}/demands/preview`, { ...decExtra, reason: "" });
    check("extra bill without a reason -> 400 REASON_REQUIRED", x.status === 400 && x.body.code === "REASON_REQUIRED", x.body);
    x = await cA.post(`${M}/demands/preview`, { ...decExtra, headIds: undefined });
    check("extra bill without chosen heads -> 400 HEADS_REQUIRED", x.status === 400 && x.body.code === "HEADS_REQUIRED", x.body);
    x = await cA.post(`${M}/demands/preview`, { ...decExtra, chargeInterest: true });
    check("extra bill with interest -> 400 NO_INTEREST_ON_EXTRA", x.status === 400 && x.body.code === "NO_INTEREST_ON_EXTRA", x.body);
    x = await cA.post(`${M}/demands/preview`, decExtra);
    const xPlan = x.body.plan;
    const xF1 = xPlan?.bills.find((b: Json) => b.flatId === f1.id);
    check("preview: all 3 flats get the extra bill, none skipped", x.status === 200 && xPlan.bills.length === 3 && xPlan.skipped.length === 0 && xPlan.billType === "supplementary", x.body);
    check("preview lists F1's existing December bill", xF1?.existingBills.includes(dDecF1.demandNumber) && xF1.items.length === 1 && xF1.total === "100.00" && xF1.interest === "0.00", xF1);
    check("preview writes nothing", (await cA.get(`${M}/demands?billingYear=2026&billingMonth=12`)).body.demands.length === decDemands.length);
    check("viewer cannot generate an extra bill -> 403", (await cViewer.post(`${M}/demands`, decExtra, { "Idempotency-Key": `x-viewer-${stamp}` })).status === 403);
    x = await cB.post(`${M}/demands/preview`, decExtra);
    check("society B cannot use A's head -> 422 (its own heads only)", x.status === 422 && ["INVALID_HEAD", "NO_HEADS"].includes(x.body.code), x.body);
    x = await cB.post(`${M}/demands/preview`, { ...decExtra, headIds: undefined, flatIds: [f1.id] });
    check("society B without heads -> 400 (nothing of A is billed)", x.status === 400, x.body);
    const xKey = `extra-dec-${stamp}`;
    const xGen = await cA.post(`${M}/demands`, decExtra, { "Idempotency-Key": xKey });
    check("generate extra -> 201, 3 bills, 300.00, run type supplementary", xGen.status === 201 && xGen.body.run.demandCount === 3 && xGen.body.run.totalAmount === "300.00" && xGen.body.run.runType === "supplementary", xGen.body);
    const xReplay = await cA.post(`${M}/demands`, decExtra, { "Idempotency-Key": xKey });
    check("same key again -> 200 replay, nothing new", xReplay.status === 200 && xReplay.body.replay === true && xReplay.body.run.id === xGen.body.run.id, xReplay.body);
    x = await cA.post(`${M}/demands`, { billingYear: 2026, billingMonth: 12, billDate: "2026-12-20", dueDate: "2026-12-31" }, { "Idempotency-Key": xKey });
    check("same key for a regular run -> 409 IDEMPOTENCY_CONFLICT", x.status === 409 && x.body.code === "IDEMPOTENCY_CONFLICT", x.body);
    const decAll: Json[] = (await cA.get(`${M}/demands?billingYear=2026&billingMonth=12`)).body.demands;
    const f1Dec = decAll.filter((d) => d.flatId === f1.id && d.status === "posted");
    const xBillF1 = f1Dec.find((d) => d.billType === "supplementary");
    check("F1 now has its regular and its extra December bill", f1Dec.length === 2 && f1Dec.some((d) => d.billType === "regular") && !!xBillF1, f1Dec);
    check("the extra bill carries its reason, no interest, its own number", xBillF1?.extraReason === decExtra.reason && xBillF1.interestAmount === "0.00" && xBillF1.demandNumber !== dDecF1.demandNumber, xBillF1);
    x = await cA.post(`${M}/demands`, { billingYear: 2026, billingMonth: 12, billDate: "2026-12-20", dueDate: "2026-12-31", flatIds: [f1.id] }, { "Idempotency-Key": `reg-again-${stamp}` });
    check("a second REGULAR December bill for F1 is still refused", x.status === 422 && x.body.code === "NOTHING_TO_BILL", x.body);
    x = await cA.post(`${M}/demands`, { billingYear: 2026, billingMonth: 12, billDate: "2026-12-20", dueDate: "2026-12-31", flatIds: [f3.id], headIds: [h1.body.head.id] }, { "Idempotency-Key": `reg-f3-${stamp}` });
    check("an extra bill does not block the month's regular bill (F3)", x.status === 201 && x.body.run.demandCount === 1 && x.body.run.runType === "regular", x.body);
    const rDues = await r1.get("/api/resident/dues");
    const rx = rDues.body.demands?.find((d: Json) => d.id === xBillF1?.id);
    check("resident sees the extra bill with its reason", rDues.status === 200 && rx?.billType === "supplementary" && rx.extraReason === decExtra.reason, rx ?? rDues.body);
    check("resident of F2 does not see F1's extra bill", !(await r2.get("/api/resident/dues")).body.demands?.some((d: Json) => d.id === xBillF1?.id));
    check("B's resident sees none of A's bills", !JSON.stringify((await rB.get("/api/resident/dues")).body).includes(xBillF1?.id ?? "none"));
    const xBillF2 = decAll.find((d) => d.flatId === f2.id && d.billType === "supplementary")!;
    const xCancel = await cA.post(`${M}/demands/${xBillF2.id}/cancel`, { reason: "Charged by mistake", cancelDate: "2026-12-20" });
    check("an extra bill can be cancelled like any bill", xCancel.status === 200 && xCancel.body.demand.status === "cancelled", xCancel.body);
    let err = await pgErr(sql`UPDATE maintenance_demands SET demand_type = 'regular' WHERE id = ${xBillF1!.id}`);
    check("DB: a bill's type cannot be changed after posting", err.includes("ACCOUNTING:"), err);
    err = await pgErr(sql`UPDATE maintenance_demands SET extra_reason = 'changed' WHERE id = ${xBillF1!.id}`);
    check("DB: an extra bill's reason cannot be changed", err.includes("ACCOUNTING:"), err);
    err = await pgErr(sql`UPDATE maintenance_demands SET billing_month = 1, billing_year = 2027 WHERE id = ${xBillF1!.id}`);
    check("DB: a bill's month cannot be changed", err.includes("ACCOUNTING:"), err);
    const copy = (type: string, reason: string | null, interest = "0") => sql`
      INSERT INTO maintenance_demands (society_id, flat_id, financial_year_id, demand_number, billing_month, billing_year, bill_date, due_date,
        principal_amount, interest_amount, total_amount, status, demand_type, extra_reason)
      SELECT society_id, flat_id, financial_year_id, demand_number || '-T', billing_month, billing_year, bill_date, due_date,
        principal_amount, ${interest}::numeric, principal_amount + ${interest}::numeric, 'posted', ${type}, ${reason}
      FROM maintenance_demands WHERE id = ${dDecF1.id}`;
    err = await pgErr(copy("regular", null));
    check("DB: a second live regular bill for the same flat and month is refused", err.includes("maintenance_demands_regular_month_uq"), err);
    err = await pgErr(copy("supplementary", null));
    check("DB: an extra bill without a reason is refused", err.includes("maintenance_demands_extra_chk"), err);
    err = await pgErr(copy("supplementary", "Some reason", "5"));
    check("DB: an extra bill with interest is refused", err.includes("maintenance_demands_extra_chk"), err);
    err = await pgErr(copy("other", "Some reason"));
    check("DB: unknown bill type is refused", err.includes("maintenance_demands_type_chk"), err);

    // ------------------------------------------------------------ 17c. unit types (1BHK / 2BHK / Shop)
    console.log("\n[17c] Unit types and billing per unit type");
    const UT = `${M}/unit-types`;
    for (const [m, p] of [
      ["GET", UT], ["POST", UT], ["PATCH", `${UT}/${UUID0}`], ["DELETE", `${UT}/${UUID0}`], ["POST", `${UT}/assign`],
    ] as Array<[string, string]>) {
      const a = await anon.req(m, p, m === "GET" || m === "DELETE" ? undefined : {});
      const r = await r1.req(m, p, m === "GET" || m === "DELETE" ? undefined : {});
      check(`${m.padEnd(6)} ${p.replace(UUID0, ":id")} anon 401 / resident 403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }
    check("viewer can list unit types", (await cViewer.get(UT)).status === 200);
    check("viewer cannot add a unit type -> 403", (await cViewer.post(UT, { code: "V", name: "V", usage: "residential" })).status === 403);
    check("viewer cannot assign unit types -> 403", (await cViewer.post(`${UT}/assign`, { flatIds: [f1.id], unitTypeId: null })).status === 403);
    let u = await cA.post(UT, { code: "2bhk", name: "2 BHK", usage: "residential" });
    check("admin adds 2BHK (code upper-cased)", u.status === 201 && u.body.unitType.code === "2BHK", u.body);
    const t2 = u.body.unitType.id as string;
    u = await cA.post(UT, { code: "SHOP-S", name: "Shop - Small", usage: "commercial" });
    check("admin adds Shop - Small (commercial)", u.status === 201 && u.body.unitType.usage === "commercial", u.body);
    const tShop = u.body.unitType.id as string;
    check("duplicate code -> 409", (await cA.post(UT, { code: "2BHK", name: "again", usage: "residential" })).status === 409);
    check("bad code -> 400", (await cA.post(UT, { code: "2 BHK!", name: "x", usage: "residential" })).status === 400);
    check("unknown usage -> 400", (await cA.post(UT, { code: "X1", name: "x", usage: "industrial" })).status === 400);
    u = await cB.post(UT, { code: "2BHK", name: "B 2BHK", usage: "residential" });
    check("society B may use the same code", u.status === 201, u.body);
    const tB = u.body.unitType.id as string;
    let lst = await cB.get(UT);
    check("B lists only its own types and units", lst.body.unitTypes.length === 1 && lst.body.units.every((x: Json) => x.id === fb.id), lst.body);
    check("B cannot edit A's type -> 404", (await cB.patch(`${UT}/${t2}`, { name: "hijack" })).status === 404);
    check("B cannot delete A's type -> 404", (await cB.del(`${UT}/${t2}`)).status === 404);
    u = await cB.post(`${UT}/assign`, { flatIds: [f1.id], unitTypeId: tB });
    check("B cannot set a type on A's unit -> 422", u.status === 422 && u.body.code === "INVALID_FLAT", u.body);
    u = await cB.post(`${UT}/assign`, { flatIds: [fb.id], unitTypeId: t2 });
    check("B cannot use A's type -> 404", u.status === 404, u.body);
    u = await cA.post(`${UT}/assign`, { flatIds: [f1.id], unitTypeId: t2 });
    check("A sets 2BHK on flat 101", u.status === 200 && u.body.updated === 1, u.body);
    u = await cA.post(`${UT}/assign`, { flatIds: [f2.id], unitTypeId: tShop });
    check("A sets Shop - Small on 102", u.status === 200 && u.body.updated === 1, u.body);
    u = await cA.post(`${UT}/assign`, { flatIds: [f1.id, fb.id], unitTypeId: tShop });
    check("a list with another society's unit is refused as a whole -> 422", u.status === 422, u.body);
    lst = await cA.get(UT);
    const unitOf = (id: string) => lst.body.units.find((x: Json) => x.id === id);
    check("101 is still 2BHK (nothing half-applied)", unitOf(f1.id)?.unitTypeId === t2, unitOf(f1.id));
    check("unit counts per type", lst.body.unitTypes.find((x: Json) => x.id === t2).unitCount === 1 && lst.body.unitTypes.find((x: Json) => x.id === tShop).unitCount === 1, lst.body.unitTypes);
    const fl = await cA.get("/api/admin/flats");
    const fl2 = fl.body.flats?.find((x: Json) => x.id === f2.id);
    check("flats list shows the type; a shop is commercial", fl.status === 200 && fl2?.unitTypeName === "Shop - Small" && fl2?.flatType === "commercial", fl2);

    let hd = await cA.post(`${M}/heads`, {
      code: "UMAINT", name: "Maintenance by type", calculationMethod: "per_unit_type", defaultRate: "0",
      typeRates: [{ unitTypeId: t2, rate: "2500" }, { unitTypeId: tShop, rate: "4000" }],
    });
    check("head charged per unit type, with rates", hd.status === 201 && hd.body.head.calculationMethod === "per_unit_type", hd.body);
    const uHead = hd.body.head.id as string;
    const headsNow = await cA.get(`${M}/heads`);
    const uh = headsNow.body.heads.find((h: Json) => h.id === uHead);
    check("heads list returns the per-type rates", uh?.typeRates?.length === 2 && uh.typeRates.some((r: Json) => r.unitTypeId === tShop && r.rate === "4000.00"), uh);
    hd = await cA.patch(`${M}/heads/${uHead}`, { typeRates: [{ unitTypeId: t2, rate: "-1" }] });
    check("negative rate -> 400 INVALID_RATE", hd.status === 400 && hd.body.code === "INVALID_RATE", hd.body);
    hd = await cA.patch(`${M}/heads/${uHead}`, { typeRates: [{ unitTypeId: tB, rate: "1" }] });
    check("another society's type in rates -> 422", hd.status === 422 && hd.body.code === "INVALID_UNIT_TYPE", hd.body);
    hd = await cA.post(`${M}/heads`, { code: "UBAD", name: "x", calculationMethod: "per_bhk", defaultRate: "0" });
    check("unknown calculation method -> 400", hd.status === 400, hd.body);
    check("B cannot change A's head -> 404", (await cB.patch(`${M}/heads/${uHead}`, { typeRates: [] })).status === 404);

    const byType = { billingYear: 2026, billingMonth: 12, billDate: "2026-12-20", dueDate: "2026-12-31", billType: "supplementary", headIds: [uHead], reason: "Maintenance by unit type", flatIds: [f1.id, f2.id, f3.id] };
    let pv = await cA.post(`${M}/demands/preview`, byType);
    const utB1 = pv.body.plan?.bills.find((b: Json) => b.flatId === f1.id);
    const utB2 = pv.body.plan?.bills.find((b: Json) => b.flatId === f2.id);
    check("preview: 2BHK billed 2,500 and shop 4,000", pv.status === 200 && utB1?.total === "2500.00" && utB2?.total === "4000.00" && utB1.unitTypeName === "2 BHK", pv.body);
    const sk3 = pv.body.plan?.skipped.find((s: Json) => s.flatId === f3.id);
    check("preview: a unit without a type is skipped with the reason", sk3?.reason === 'Unit type is not set (needed for "Maintenance by type")', pv.body.plan?.skipped);
    hd = await cA.patch(`${M}/heads/${uHead}`, { typeRates: [{ unitTypeId: t2, rate: "2500" }, { unitTypeId: tShop, rate: null }] });
    check("a type can be set to 'not charged'", hd.status === 200, hd.body);
    pv = await cA.post(`${M}/demands/preview`, { ...byType, flatIds: [f2.id] });
    check("a shop with 'not charged' gets nothing to bill", pv.status === 200 && pv.body.plan.bills.length === 0 && /Nothing to bill/.test(pv.body.plan.skipped[0]?.reason ?? ""), pv.body.plan);
    hd = await cA.patch(`${M}/heads/${uHead}`, { typeRates: [{ unitTypeId: t2, rate: "2500" }, { unitTypeId: tShop, rate: "4000" }] });
    const utGen = await cA.post(`${M}/demands`, byType, { "Idempotency-Key": `bytype-${stamp}` });
    check("generate bills by unit type", utGen.status === 201 || utGen.status === 200, utGen.body);
    const byTypeBills = (await cA.get(`${M}/demands?billingYear=2026&billingMonth=12&flatId=${f1.id}`)).body.demands as Json[];
    const typeBill = byTypeBills.find((d) => d.extraReason === "Maintenance by unit type");
    const utDet = typeBill ? await cA.get(`${M}/demands/${typeBill.id}`) : { status: 0, body: {} as Json };
    const line = utDet.body.items?.[0];
    check("bill detail keeps how the line was worked out", utDet.status === 200 && line?.calculationMethod === "per_unit_type" && line.rate === "2500.00" && line.unitTypeName === "2 BHK", utDet.body.items);
    u = await cA.post(`${UT}/assign`, { flatIds: [f1.id], unitTypeId: tShop });
    const utDet2 = await cA.get(`${M}/demands/${typeBill?.id}`);
    check("changing the unit's type later does not change the issued bill", utDet2.body.demand?.totalAmount === "2500.00" && utDet2.body.items?.[0]?.unitTypeName === "2 BHK", utDet2.body);
    await cA.post(`${UT}/assign`, { flatIds: [f1.id], unitTypeId: t2 });
    check("B cannot open A's bill", (await cB.get(`${M}/demands/${typeBill?.id}`)).status === 404);

    check("a type in use cannot be deleted -> 409 IN_USE", (await cA.del(`${UT}/${t2}`)).body.code === "IN_USE");
    u = await cA.post(UT, { code: "TMP", name: "Temporary", usage: "residential" });
    check("an unused type can be deleted", (await cA.del(`${UT}/${u.body.unitType.id}`)).status === 200);
    u = await cA.patch(`${UT}/${tShop}`, { isActive: false });
    check("a type can be made inactive", u.status === 200 && u.body.unitType.isActive === false, u.body);
    u = await cA.post(`${UT}/assign`, { flatIds: [f3.id], unitTypeId: tShop });
    check("an inactive type cannot be given to units -> 422", u.status === 422 && u.body.code === "INACTIVE", u.body);
    await cA.patch(`${UT}/${tShop}`, { isActive: true });

    let imp = await cA.post("/api/admin/flats/import", { rows: [{ flatNumber: `IMP${String(stamp).slice(-4)}`, unitType: "NOPE" }] });
    check("flats import: unknown unit type -> 400 naming the row", imp.status === 400 && /unit type "NOPE"/.test(imp.body.error ?? ""), imp.body);
    imp = await cA.post("/api/admin/flats/import", { rows: [{ flatNumber: `IMP${String(stamp).slice(-4)}`, unitType: "shop - small" }] });
    check("flats import: unit type matched by name (any case)", imp.status === 200 || imp.status === 201, imp.body);
    const impFlat = (await cA.get(UT)).body.units.find((x: Json) => String(x.label).startsWith(`IMP${String(stamp).slice(-4)}`));
    check("imported unit has the type", impFlat?.unitTypeId === tShop, impFlat);
    const nf = await cA.post("/api/admin/flats", { flatNumber: `N${String(stamp).slice(-4)}`, unitTypeId: tB });
    check("adding a flat with another society's type -> 400", nf.status === 400, nf.body);

    err = await pgErr(sql`UPDATE flats SET unit_type_id = ${tB} WHERE id = ${f1.id}`);
    check("DB: a unit cannot point at another society's type", err.includes("flats_unit_type_fk"), err);
    err = await pgErr(sql`DELETE FROM unit_types WHERE id = ${t2}`);
    check("DB: a type in use cannot be deleted", err.includes("flats_unit_type_fk"), err);
    err = await pgErr(sql`INSERT INTO maintenance_head_rates (society_id, head_id, unit_type_id, is_applicable, rate) VALUES (${socA.id}, ${uHead}, ${t2}, true, NULL)`);
    check("DB: an applicable rate needs an amount", err.includes("maintenance_head_rates_rate_chk") || err.includes("maintenance_head_rates_head_type_uq"), err);
    err = await pgErr(sql`UPDATE maintenance_demand_items SET rate = 1 WHERE demand_id = ${typeBill?.id ?? UUID0}`);
    check("DB: bill lines (with their rate) stay immutable", typeBill ? err.includes("immutable") : false, err);

    console.log("\n[17d] Special amount for a single unit");
    const SA = `${M}/special-amounts`;
    for (const [m, p] of [["GET", SA], ["PUT", SA], ["DELETE", `${SA}/${UUID0}`]] as Array<[string, string]>) {
      const a = await anon.req(m, p, m === "PUT" ? {} : undefined);
      const r = await r1.req(m, p, m === "PUT" ? {} : undefined);
      check(`${m.padEnd(6)} ${p.replace(UUID0, ":id")} anon 401 / resident 403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }
    check("viewer can list special amounts", (await cViewer.get(SA)).status === 200);
    const saBody = { headId: uHead, flatId: f1.id, amount: "2200", reason: "Committee resolution 7" };
    check("viewer cannot set a special amount -> 403", (await cViewer.put(SA, saBody)).status === 403);
    let sa = await cA.put(SA, { ...saBody, reason: "x" });
    check("reason too short -> 400", sa.status === 400, sa.body);
    sa = await cA.put(SA, { ...saBody, amount: "-5" });
    check("negative amount -> 400", sa.status === 400 && sa.body.code === "INVALID_AMOUNT", sa.body);
    sa = await cA.put(SA, { ...saBody, flatId: fb.id });
    check("another society's unit -> 422 INVALID_FLAT", sa.status === 422 && sa.body.code === "INVALID_FLAT", sa.body);
    sa = await cB.put(SA, { ...saBody, flatId: fb.id });
    check("B cannot use A's head -> 422 INVALID_HEAD", sa.status === 422 && sa.body.code === "INVALID_HEAD", sa.body);
    sa = await cA.put(SA, saBody);
    check("admin sets 101's special amount -> 201", sa.status === 201 && sa.body.override.amount === "2200.00", sa.body);
    const saId = sa.body.override?.id as string;
    sa = await cA.put(SA, { ...saBody, amount: "2100" });
    check("setting it again replaces it -> 200, same id", sa.status === 200 && sa.body.override.id === saId && sa.body.override.amount === "2100.00", sa.body);
    sa = await cA.put(SA, { headId: uHead, flatId: f3.id, amount: "1000", reason: "No type yet; committee fixed 1000" });
    check("special amount for a unit without a type", sa.status === 201, sa.body);
    const saF3 = sa.body.override?.id as string;
    let saList = await cA.get(SA);
    const sa101 = saList.body.overrides?.find((o: Json) => o.id === saId);
    check("list shows the normal amount next to the special one", saList.status === 200 && sa101?.normalAmount === "2500.00" && sa101?.amount === "2100.00" && sa101?.reason === "Committee resolution 7", sa101);
    check("list offers units and heads", saList.body.units?.some((x: Json) => x.id === f1.id) && saList.body.heads?.some((x: Json) => x.id === uHead), Object.keys(saList.body));
    saList = await cB.get(SA);
    check("B sees none of A's special amounts or units", saList.status === 200 && saList.body.overrides.length === 0 && saList.body.units.every((x: Json) => x.id === fb.id), saList.body);
    check("B cannot remove A's special amount -> 404", (await cB.del(`${SA}/${saId}`)).status === 404);

    const saRun = { ...byType, reason: "Special amounts check", flatIds: [f1.id, f2.id, f3.id] };
    pv = await cA.post(`${M}/demands/preview`, saRun);
    const pv1 = pv.body.plan?.bills.find((b: Json) => b.flatId === f1.id);
    const pv3 = pv.body.plan?.bills.find((b: Json) => b.flatId === f3.id);
    const pv2 = pv.body.plan?.bills.find((b: Json) => b.flatId === f2.id);
    check("preview: 101 billed its special 2,100 (marked special)", pv1?.total === "2100.00" && pv1.items[0]?.method === "unit_override", pv1);
    check("preview: the unit without a type is billed its special 1,000", pv3?.total === "1000.00", pv.body.plan);
    check("preview: other units keep the normal amount", pv2?.total === "4000.00", pv2);
    const saGen = await cA.post(`${M}/demands`, saRun, { "Idempotency-Key": `special-${stamp}` });
    check("generate with special amounts", saGen.status === 201 || saGen.status === 200, saGen.body);
    const saBill = ((await cA.get(`${M}/demands?billingYear=2026&billingMonth=12&flatId=${f1.id}`)).body.demands as Json[]).find((d) => d.extraReason === "Special amounts check");
    let saDet = await cA.get(`${M}/demands/${saBill?.id}`);
    check("bill line records the special amount", saDet.status === 200 && saDet.body.items?.[0]?.calculationMethod === "unit_override" && saDet.body.items[0].amount === "2100.00", saDet.body.items);
    check("removing the special amount -> 200", (await cA.del(`${SA}/${saId}`)).status === 200);
    check("removing it twice -> 404", (await cA.del(`${SA}/${saId}`)).status === 404);
    saDet = await cA.get(`${M}/demands/${saBill?.id}`);
    check("the issued bill is unchanged after removal", saDet.body.demand?.totalAmount === "2100.00", saDet.body.demand);
    pv = await cA.post(`${M}/demands/preview`, { ...saRun, flatIds: [f1.id] });
    check("after removal 101 is back to the normal 2,500", pv.body.plan?.bills[0]?.total === "2500.00", pv.body.plan);
    await cA.del(`${SA}/${saF3}`);
    const saAudit = (await db.execute(sql`SELECT action FROM audit_logs WHERE society_id = ${socA.id} AND entity_type = 'maintenance_unit_override'`)).rows.map((r) => (r as Json).action);
    check("set / changed / removed are audit-logged", ["maintenance.special_amount_set", "maintenance.special_amount_changed", "maintenance.special_amount_removed"].every((a) => saAudit.includes(a)), saAudit);
    err = await pgErr(sql`INSERT INTO maintenance_unit_overrides (society_id, head_id, flat_id, amount, reason) VALUES (${socA.id}, ${uHead}, ${fb.id}, 5, 'cross society')`);
    check("DB: a special amount cannot point at another society's unit", err.includes("maintenance_unit_overrides_flat_fk"), err);
    err = await pgErr(sql`INSERT INTO maintenance_unit_overrides (society_id, head_id, flat_id, amount, reason) VALUES (${socA.id}, ${uHead}, ${f1.id}, -1, 'negative')`);
    check("DB: a special amount cannot be negative", err.includes("maintenance_unit_overrides_amount_chk"), err);

    // ------------------------------------------------------------ 17c. frequency, paying ahead, full-year discount
    console.log("\n[17c] Billing frequency, paying ahead and the full-year discount (own society C)");
    const YO = `${M}/year-offers`;
    const socC = await mkSociety("C");
    const adminC = await mkUser("adminC");
    const viewerC = await mkUser("viewerC");
    await grant(socC.id, adminC.id, "Admin", true, []);
    await grant(socC.id, viewerC.id, "Viewer", false, ["maintenance.view_all"]);
    const [c1] = await db.insert(flats).values({ societyId: socC.id, flatNumber: "C1", status: "occupied" }).returning();
    const [c2] = await db.insert(flats).values({ societyId: socC.id, flatNumber: "C2", status: "occupied" }).returning();
    const pc1 = await portal(socC, c1);
    const pc2 = await portal(socC, c2);
    const cC = new Client();
    const cViewC = new Client();
    const rC1 = new Client();
    const rC2 = new Client();
    await cC.login("/api/auth/login", { email: adminC.email, password: PASSWORD });
    await cViewC.login("/api/auth/login", { email: viewerC.email, password: PASSWORD });
    await rC1.login("/api/auth/resident-login", { username: pc1.account.username, password: pc1.temporaryPassword });
    await rC2.login("/api/auth/resident-login", { username: pc2.account.username, password: pc2.temporaryPassword });
    check("setup C", (await cC.post(`${A}/setup`, { startYear: 2026 })).status === 201);
    await cC.post(`${M}/heads`, { code: "M", name: "Maintenance", calculationMethod: "fixed_per_flat", defaultRate: "3000" });
    const water = await cC.post(`${M}/heads`, { code: "W", name: "Water", calculationMethod: "fixed_per_flat", defaultRate: "200", payAhead: false });
    check("a head can be left out of paying ahead", water.status === 201 && water.body.head.payAhead === false && water.body.head.yearDiscount === true, water.body);

    const setFreq = (cl: Client, m: unknown) => cl.put("/api/admin/settings", { billingFrequencyMonths: m });
    check("viewer cannot change the billing frequency -> 403", (await setFreq(cViewC, 3)).status === 403);
    check("a frequency of 2 months -> 400", (await setFreq(cC, 2)).status === 400);
    let yr = await setFreq(cC, 3);
    check("admin sets quarterly billing", yr.status === 200 && yr.body.settings.billingFrequencyMonths === 3, yr.body);
    check("society A is still monthly", (await cA.get("/api/admin/settings")).body.settings.billingFrequencyMonths === 1);
    const qRun = { billingYear: 2026, billingMonth: 10, billDate: "2026-10-01", dueDate: "2026-10-15" };
    yr = await cC.post(`${M}/demands/preview`, qRun);
    check("quarterly preview covers Oct-Dec at three months' charges", yr.status === 200 && yr.body.plan.periodMonths === 3 && yr.body.plan.bills.length === 2 && yr.body.plan.bills[0].total === "9600.00", yr.body);
    yr = await cC.post(`${M}/demands/preview`, { ...qRun, billingMonth: 11 });
    check("a quarter cannot start in November -> 422", yr.status === 422 && yr.body.code === "INVALID_PERIOD", yr.body);

    const offerBody = { startYear: 2026, lastPaymentDate: "2027-03-31", discountType: "percent", value: "5" };
    check("viewer can see the offers", (await cViewC.get(YO)).status === 200);
    check("viewer cannot add one -> 403", (await cViewC.post(YO, offerBody)).status === 403);
    check("over 100% -> 400", (await cC.post(YO, { ...offerBody, value: "101" })).status === 400);
    check("a societyId in the body is refused -> 400", (await cC.post(YO, { ...offerBody, societyId: socA.id })).status === 400);
    yr = await cC.post(YO, offerBody);
    check("admin adds a 5% offer -> 201", yr.status === 201 && yr.body.offer.societyId === socC.id, yr.body);
    const offerId = yr.body.offer?.id as string;
    check("a second offer for the year -> 409", (await cC.post(YO, offerBody)).status === 409);
    check("A sees none of C's offers", (await cA.get(YO)).body.offers?.length === 0);
    check("A cannot change C's offer -> 404", (await cA.patch(`${YO}/${offerId}`, { value: "50" })).status === 404);
    check("A cannot delete C's offer -> 404", (await cA.del(`${YO}/${offerId}`)).status === 404);
    check("viewer cannot change or delete it -> 403", (await cViewC.patch(`${YO}/${offerId}`, { value: "50" })).status === 403 && (await cViewC.del(`${YO}/${offerId}`)).status === 403);

    let rd = (await rC1.get("/api/resident/dues")).body.payAhead;
    check("resident: 3 months = 9,000 (water left out), year = 34,200 after 1,800 discount", rd?.options?.[0]?.months === 3 && rd.options[0].amount === "9000.00" && rd.yearOffer?.discount === "1800.00" && rd.yearOffer.amount === "34200.00", rd);
    check("resident of society A is offered no discount", (await r1.get("/api/resident/dues")).body.payAhead?.yearOffer === null);
    check("A cannot read C's flat dues -> 404", (await cA.get(`${M}/flats/${c1.id}/dues`)).status === 404);

    yr = await cC.post(P, { flatId: c1.id, amount: "34200", paymentDate: "2026-12-01", mode: "cash" });
    check("cash for the year at the office earns the discount", yr.status === 201 && yr.body.yearDiscount === "1800.00", yr.body);
    const yPay = yr.body.payment?.id as string;
    const yReceipt = yr.body.receipt?.id as string;
    rd = (await rC1.get("/api/resident/dues")).body;
    check("C1 has 36,000 in advance and sees its discount", rd.summary?.advance === "36000.00" && rd.payAhead.discounts.length === 1 && rd.payAhead.yearOffer === null, rd.payAhead);
    rd = (await rC2.get("/api/resident/dues")).body;
    check("C2 (same society) got nothing from C1's payment", rd.summary?.advance === "0.00" && rd.payAhead.discounts.length === 0 && rd.payAhead.yearOffer !== null, rd.payAhead);
    const print = async (cl: Client) => {
      const r = await fetch(`${BASE}/print/receipt/${yReceipt}?portal=resident`, { headers: { cookie: cl.cookie } });
      return await r.text();
    };
    check("C1's printed receipt shows the discount", (await print(rC1)).includes("Full-year discount for"));
    check("C2 cannot open C1's receipt", !(await print(rC2)).includes("Full-year discount for") && (await rC2.get(`/api/resident/receipts/${yReceipt}`)).status === 404);

    await cC.put(`${S}/razorpay`, RZP);
    const yo = await rC2.post("/api/resident/payments/razorpay/order", { amount: "34200" });
    const yOrd = yo.body.checkout?.orderId as string;
    const yRp = customerPays(yOrd);
    yr = await rC2.post("/api/resident/payments/razorpay/verify", { razorpay_order_id: yOrd, razorpay_payment_id: yRp, razorpay_signature: hmac(RZP.keySecret, `${yOrd}|${yRp}`) });
    rd = (await rC2.get("/api/resident/dues")).body;
    check("online payment for the year earns it too", yr.body.confirmed === true && rd.summary?.advance === "36000.00" && rd.payAhead.discounts.length === 1, [yr.body, rd.payAhead]);

    yr = await cC.post(`${M}/demands`, qRun, { "Idempotency-Key": `quarter-${stamp}` });
    check("quarterly bills are made at full amount and paid from the advance", yr.status === 201 && yr.body.run?.totalAmount === "19200.00" && yr.body.advancesApplied === "19200.00", yr.body);
    yr = await setFreq(cC, 12);
    check("changing to yearly in mid-year -> 409", yr.status === 409 && yr.body.code === "PERIOD_NOT_COMPLETE", yr.body);
    const [dRow] = (await db.execute(sql`SELECT journal_entry_id AS je FROM maintenance_year_discounts WHERE payment_id = ${yPay}`)).rows as Json[];
    yr = await cC.post(`${A}/journals/${dRow.je}/reverse`, { reason: "direct", reversalDate: "2026-12-02" });
    check("the discount entry cannot be reversed on its own -> 409", yr.status === 409 && yr.body.code === "USE_PAYMENT_REVERSAL", yr.body);
    yr = await cC.post(`${P}/${yPay}/reverse`, { reason: "Cash was counterfeit" });
    rd = (await rC1.get("/api/resident/dues")).body;
    check("reversing the payment takes the discount back; the bill is due again", yr.status === 200 && rd.summary?.net === "9600.00" && rd.summary.advance === "0.00" && rd.payAhead.discounts.length === 0, [yr.body, rd.summary]);
    rd = (await rC2.get("/api/resident/dues")).body;
    check("C2's discount is untouched", rd.payAhead.discounts.length === 1 && rd.summary.advance === "26400.00", rd.summary);
    check("an offer already used cannot be deleted -> 409", (await cC.del(`${YO}/${offerId}`)).status === 409);
    check("it can be turned off", (await cC.patch(`${YO}/${offerId}`, { isActive: false })).status === 200 && (await rC1.get("/api/resident/dues")).body.payAhead.yearOffer === null);
    const yAudit = (await db.execute(sql`SELECT action FROM audit_logs WHERE society_id = ${socC.id} AND entity_type = 'maintenance_year_offer'`)).rows.map((r) => (r as Json).action);
    check("offer changes are audit-logged", ["maintenance.year_offer_created", "maintenance.year_offer_updated"].every((a) => yAudit.includes(a)), yAudit);
    const integ = (await runIntegrityChecks(socC.id)).filter((x) => x.problems > 0);
    check("every integrity check passes for C", integ.length === 0, integ);

    // ------------------------------------------------------------ 18. invariants
    console.log("\n[18] Ledger invariants");
    const tbEnd = await cA.get(`${A}/trial-balance?asOf=2027-03-31`);
    check("trial balance balanced", tbEnd.body.isBalanced === true);
    const rec = await cA.get(`${A}/reconciliation?asOf=2027-03-31`);
    check("control accounts reconcile with flat-wise balances (receivables, advances, funds)", rec.status === 200 && rec.body.control?.rows?.length > 0 && rec.body.control.allReconciled === true, rec.body.control);
    check("ledger integrity check passes", rec.body.integrity?.ok === true, rec.body.integrity);
    out = await cA.get(`${M}/outstanding`);
    const tbRow = (k: string) => tbEnd.body.rows.find((r: Json) => r.accountId === acct(k));
    const recvDr = (k: string) => Number(tbRow(k)?.closingDebit ?? 0) - Number(tbRow(k)?.closingCredit ?? 0);
    check(
      "outstanding totals tie to control accounts",
      Number(out.body.totals.maintenanceDue) === recvDr("maintenance_receivable") &&
        Number(out.body.totals.interestDue) === recvDr("interest_receivable") &&
        Number(out.body.totals.advance) === -recvDr("member_advances"),
      [out.body.totals, recvDr("maintenance_receivable"), recvDr("interest_receivable"), recvDr("member_advances")]
    );
    const [inv] = (
      await db.execute(sql`
        SELECT
          (SELECT COALESCE(SUM(p.amount - COALESCE(a.s, 0)), 0) FROM payments p
             LEFT JOIN (SELECT payment_id, SUM(allocated_amount) s FROM payment_allocations WHERE society_id = ${socA.id} AND reversed_at IS NULL GROUP BY payment_id) a ON a.payment_id = p.id
             WHERE p.society_id = ${socA.id} AND p.status = 'approved')::text AS unallocated,
          (SELECT COALESCE(SUM(credit) - SUM(debit), 0) FROM journal_lines WHERE society_id = ${socA.id} AND account_id = ${acct("member_advances")})::text AS advances,
          (SELECT COALESCE(SUM(principal_amount + interest_amount), 0) FROM maintenance_demands WHERE society_id = ${socA.id} AND status = 'posted')::text AS billed,
          (SELECT COALESCE(SUM(allocated_amount), 0) FROM payment_allocations WHERE society_id = ${socA.id} AND reversed_at IS NULL AND demand_id IS NOT NULL)::text AS allocated
      `)
    ).rows as Json[];
    check("Σ unallocated approved payments = Member Advances ledger balance", Number(inv.unallocated) === Number(inv.advances), inv);
    check(
      "Σ (billed − allocated) on live bills = receivables in ledger",
      Number(inv.billed) - Number(inv.allocated) === recvDr("maintenance_receivable") + recvDr("interest_receivable"),
      [inv, recvDr("maintenance_receivable") + recvDr("interest_receivable")]
    );
    const tbB = await cB.get(`${A}/trial-balance?asOf=2027-03-31`);
    check("society B's books untouched by A", tbB.body.rows.length === 0, tbB.body.rows);
    check("B's outstanding lists only B's flat", (await cB.get(`${M}/outstanding`)).body.rows.every((r: Json) => r.flatId === fb.id));
  } finally {
    server.close();
    // ------------------------------------------------------------------ cleanup
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM maintenance_year_discounts WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM receipts WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payment_verifications WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payment_allocations WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM payments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM maintenance_demand_items WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM maintenance_demands WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM maintenance_billing_runs WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM maintenance_heads WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
      }
    });
    if (ids.societies.length) await db.delete(societies).where(or(...ids.societies.map((i) => eq(societies.id, i))));
    if (ids.users.length) await db.delete(users).where(or(...ids.users.map((i) => eq(users.id, i))));
    let removedFiles = 0;
    for (const id of ids.societies) removedFiles += await deleteSocietyFiles(id).catch(() => 0);
    console.log(`
cleanup: removed ${removedFiles} test file(s) from object storage`);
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
