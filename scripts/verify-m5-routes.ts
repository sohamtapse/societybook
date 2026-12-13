/**
 * Live HTTP verification of Milestone 5 (expenses, vendor payments, funds) against a running dev server.
 *
 *   npm run dev
 *   npx tsx scripts/verify-m5-routes.ts [baseUrl]
 *
 * Creates two throw-away societies, exercises auth / RBAC / tenant isolation, bill workflow, maker-checker,
 * documents (upload, sniffing, download, removal), vendor payments, funds and reports, checks ledger
 * invariants, then removes everything it created in the database and in object storage.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, or, sql } from "drizzle-orm";
import sharp from "sharp";
import { db } from "../db";
import {
  chartOfAccounts,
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
import { seedChartOfAccounts } from "../lib/services/accounting/chart-of-accounts";
import { createFinancialYear } from "../lib/services/accounting/financial-years";
import { todayIst } from "../lib/services/collections/common";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = "VerifyPass123!x";
const E = "/api/admin/expenses";
const F = "/api/admin/funds";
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

class Client {
  cookie = "";
  async req(method: string, path: string, body?: unknown): Promise<Res> {
    const isForm = body instanceof FormData;
    const r = await fetch(BASE + path, {
      method,
      headers: {
        ...(body !== undefined && !isForm ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
      },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
    });
    const ct = r.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers };
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, body: { bytes: bytes.byteLength }, headers: r.headers, bytes };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: unknown) => this.req("POST", p, b ?? {});
  patch = (p: string, b: unknown) => this.req("PATCH", p, b);
  put = (p: string, b: unknown) => this.req("PUT", p, b);
  del = (p: string) => this.req("DELETE", p);
  async login(path: string, payload: Json) {
    const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    this.cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${await r.text()}`);
  }
}

/** files-sdk is ESM-only: load it with import() (scripts run as CommonJS). Same bucket as lib/storage.ts. */
async function openStorage() {
  const { Files } = await import("files-sdk");
  const { neon } = await import("files-sdk/neon");
  return new Files({ adapter: neon({ bucket: process.env.STORAGE_BUCKET || "uploads" }) });
}

const PDF = new TextEncoder().encode("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
function form(bytes: Uint8Array, name: string, type: string) {
  const fd = new FormData();
  fd.append("file", new Blob([bytes as BlobPart], { type }), name);
  return fd;
}

async function main() {
  const storage = await openStorage();
  const listFiles = async (prefix: string) => {
    const keys: string[] = [];
    for await (const f of storage.listAll({ prefix })) keys.push(f.key);
    return keys;
  };
  const stamp = Date.now();
  const today = todayIst();
  const [ty, tm] = today.split("-").map(Number);
  const fyStart = tm >= 4 ? ty : ty - 1;
  const ids: { societies: string[]; users: string[] } = { societies: [], users: [] };

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `V5${tag}${stamp}`.slice(0, 32), name: `Verify M5 ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedChartOfAccounts(s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `v5_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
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
  const accountsOf = async (societyId: string) => {
    const rows = await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.societyId, societyId));
    const out: Record<string, string> = {};
    for (const r of rows) {
      out[r.code] = r.id;
      if (r.systemKey) out[r.systemKey] = r.id;
    }
    return out;
  };

  try {
    const socA = await mkSociety("A");
    const socB = await mkSociety("B");
    const acc = await accountsOf(socA.id);
    const adminA = await mkUser("adminA");
    const viewer = await mkUser("viewer");
    const clerk = await mkUser("clerk");
    const approver = await mkUser("approver");
    const payer = await mkUser("payer");
    const adminB = await mkUser("adminB");
    await grant(socA.id, adminA.id, "Admin", true, []);
    await grant(socA.id, viewer.id, "Auditor", false, ["expenses.view", "funds.view"]);
    await grant(socA.id, clerk.id, "Clerk", false, ["expenses.view", "expenses.create"]);
    await grant(socA.id, approver.id, "Treasurer", false, ["expenses.view", "expenses.approve", "funds.view", "funds.manage"]);
    await grant(socA.id, payer.id, "Cashier", false, ["expenses.view", "expenses.pay"]);
    await grant(socB.id, adminB.id, "Admin", true, []);
    await createFinancialYear({ societyId: socA.id, startYear: fyStart, userId: adminA.id });
    await createFinancialYear({ societyId: socB.id, startYear: fyStart, userId: adminB.id });
    const [flat] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "101", status: "occupied" }).returning();
    const portal = await db.transaction((tx) =>
      provisionFlatPortalAccount(tx, { societyId: socA.id, flatId: flat.id, societyCode: socA.code, flatNumber: flat.flatNumber })
    );

    const anon = new Client();
    const cA = new Client();
    const cView = new Client();
    const cClerk = new Client();
    const cAppr = new Client();
    const cPay = new Client();
    const cB = new Client();
    const res = new Client();
    await cA.login("/api/auth/login", { email: adminA.email, password: PASSWORD });
    await cView.login("/api/auth/login", { email: viewer.email, password: PASSWORD });
    await cClerk.login("/api/auth/login", { email: clerk.email, password: PASSWORD });
    await cAppr.login("/api/auth/login", { email: approver.email, password: PASSWORD });
    await cPay.login("/api/auth/login", { email: payer.email, password: PASSWORD });
    await cB.login("/api/auth/login", { email: adminB.email, password: PASSWORD });
    await res.login("/api/auth/resident-login", { username: portal.account.username, password: portal.temporaryPassword });

    // ------------------------------------------------------------ 1. auth matrix
    console.log("\n[1] Every M5 route rejects anonymous (401) and residents (403)");
    const routes: Array<[string, string]> = [
      ["GET", `${E}/vendors`], ["POST", `${E}/vendors`], ["GET", `${E}/vendors/${UUID0}`], ["PATCH", `${E}/vendors/${UUID0}`],
      ["GET", `${E}/bills`], ["POST", `${E}/bills`], ["GET", `${E}/bills/${UUID0}`], ["PATCH", `${E}/bills/${UUID0}`],
      ["DELETE", `${E}/bills/${UUID0}`], ["POST", `${E}/bills/${UUID0}/submit`], ["POST", `${E}/bills/${UUID0}/approve`],
      ["POST", `${E}/bills/${UUID0}/reject`], ["POST", `${E}/bills/${UUID0}/cancel`], ["POST", `${E}/bills/${UUID0}/attachments`],
      ["GET", `${E}/bills/${UUID0}/attachments/${UUID0}`], ["DELETE", `${E}/bills/${UUID0}/attachments/${UUID0}`],
      ["GET", `${E}/payments`], ["POST", `${E}/payments`], ["GET", `${E}/payments/${UUID0}`],
      ["POST", `${E}/payments/${UUID0}/allocate`], ["POST", `${E}/payments/${UUID0}/reverse`],
      ["GET", `${E}/summary`], ["GET", `${E}/aging`],
      ["GET", F], ["POST", F], ["GET", `${F}/transactions`], ["POST", `${F}/transactions`],
      ["POST", `${F}/transactions/${UUID0}/reverse`], ["GET", `${F}/${UUID0}/statement`],
    ];
    for (const [m, p] of routes) {
      const body = m === "GET" || m === "DELETE" ? undefined : {};
      const a = await anon.req(m, p, body);
      const r = await res.req(m, p, body);
      check(`${m.padEnd(6)} ${p.replaceAll(UUID0, ":id")} anon 401 / resident 403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }

    // ------------------------------------------------------------ 2. vendors
    console.log("\n[2] Vendors");
    let r = await cClerk.post(`${E}/vendors`, { code: "elec", name: "Raju Electricals", gstin: "27abcde1234f1z5", defaultAccountId: acc["5101"], bankIfsc: "hdfc0001234" });
    check("clerk creates vendor (201) normalised", r.status === 201 && r.body.vendor.code === "ELEC" && r.body.vendor.gstin === "27ABCDE1234F1Z5", r.body);
    const vElec = r.body.vendor?.id as string;
    r = await cClerk.post(`${E}/vendors`, { code: "ELEC", name: "dup" });
    check("duplicate code -> 409", r.status === 409, r);
    r = await cClerk.post(`${E}/vendors`, { code: "BAD", name: "x", gstin: "123" });
    check("bad GSTIN -> 400", r.status === 400 && /GSTIN/.test(r.body.error), r.body);
    r = await cClerk.post(`${E}/vendors`, { code: "bad code!", name: "x" });
    check("invalid code fails schema -> 400", r.status === 400, r.status);
    r = await cView.post(`${E}/vendors`, { code: "V2", name: "x" });
    check("viewer cannot create vendor -> 403", r.status === 403, r.status);
    r = await cClerk.post(`${E}/vendors`, { code: "SEC", name: "Shield Security" });
    const vSec = r.body.vendor.id as string;
    r = await cClerk.patch(`${E}/vendors/${vSec}`, { phone: "9800000000", upiId: "shield@okicici" });
    check("clerk updates vendor", r.status === 200 && r.body.vendor.phone === "9800000000", r.body);
    r = await cView.get(`${E}/vendors`);
    check("viewer lists vendors with balances", r.status === 200 && r.body.vendors.length === 2 && "ledgerBalance" in r.body.vendors[0], r.body);
    r = await cB.post(`${E}/vendors`, { code: "BV", name: "Beta Vendor" });
    const vB = r.body.vendor.id as string;

    // ------------------------------------------------------------ 3. bills + workflow + RBAC
    console.log("\n[3] Bills, approval workflow and RBAC");
    r = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vElec, billDate: today, amount: "abc" });
    check("non-numeric amount -> 400", r.status === 400, r.body);
    r = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vB, billDate: today, amount: "10" });
    check("other society's vendor -> 422", r.status === 422 && r.body.code === "VENDOR_NOT_FOUND", r.body);
    r = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vElec, billNumber: "INV-1", billDate: today, dueDate: today, amount: "4000.00", taxAmount: "720.00", description: "Wiring" });
    check("clerk enters a draft bill (201, vendor default account, total)", r.status === 201 && r.body.bill.status === "draft" && r.body.bill.totalAmount === "4720.00" && r.body.bill.expenseAccountId === acc["5101"], r.body);
    const bill1 = r.body.bill.id as string;
    const key = `verify-${stamp}`;
    const k1 = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vSec, expenseAccountId: acc["5103"], billDate: today, amount: "9000", idempotencyKey: key });
    const k2 = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vSec, expenseAccountId: acc["5103"], billDate: today, amount: "9000", idempotencyKey: key });
    check("idempotency key: retry returns the same bill (201 then 200)", k1.status === 201 && k2.status === 200 && k2.body.replay && k1.body.bill.id === k2.body.bill.id, [k1.status, k2.status]);
    const bill2 = k1.body.bill.id as string;
    r = await cClerk.post(`${E}/bills/${bill1}/approve`);
    check("clerk cannot approve -> 403", r.status === 403, r.status);
    r = await cPay.post(`${E}/bills/${bill1}/submit`);
    check("cashier cannot submit -> 403", r.status === 403, r.status);
    r = await cClerk.post(`${E}/bills/${bill1}/submit`);
    check("clerk submits", r.status === 200 && r.body.bill.status === "pending_approval", r.body);
    r = await cAppr.post(`${E}/bills/${bill1}/reject`, { reason: "no" });
    check("reject needs a proper reason -> 400", r.status === 400, r.status);
    r = await cAppr.post(`${E}/bills/${bill1}/reject`, { reason: "Attach the invoice" });
    check("treasurer rejects", r.status === 200 && r.body.bill.status === "rejected", r.body);
    r = await cClerk.patch(`${E}/bills/${bill1}`, { amount: "4100.00" });
    check("clerk edits rejected bill -> draft, total recomputed", r.status === 200 && r.body.bill.status === "draft" && r.body.bill.totalAmount === "4820.00", r.body);

    // documents
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(PDF, "invoice 1.pdf", "application/pdf"));
    check("upload PDF (201)", r.status === 201 && r.body.attachment.mimeType === "application/pdf", r.body);
    const att1 = r.body.attachment?.id as string;
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(new TextEncoder().encode("<html><script>x</script>"), "evil.pdf", "application/pdf"));
    check("HTML disguised as PDF -> 415", r.status === 415, r);
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(new Uint8Array(0), "empty.pdf", "application/pdf"));
    check("empty file -> 400", r.status === 400, r.status);
    r = await cView.get(`${E}/bills/${bill1}/attachments/${att1}`);
    check("viewer downloads the PDF (sniffed type, nosniff)", r.status === 200 && r.headers.get("content-type") === "application/pdf" && r.headers.get("x-content-type-options") === "nosniff" && r.body.bytes === PDF.byteLength, [r.status, r.headers.get("content-type")]);
    r = await cB.get(`${E}/bills/${bill1}/attachments/${att1}`);
    check("other society cannot download -> 404", r.status === 404, r.status);
    check("file stored under the society's folder", (await listFiles(`societies/${socA.id}/bills/${bill1}/`)).length === 1);

    // photos are compressed on upload (WebP, long edge 1600 px); PDFs stay as uploaded
    const raw = Buffer.alloc(3000 * 2000 * 3);
    for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;
    const photo = new Uint8Array(await sharp(raw, { raw: { width: 3000, height: 2000, channels: 3 } }).jpeg({ quality: 92 }).toBuffer());
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(photo, "IMG_2041.jpg", "image/jpeg"));
    const pa = r.body.attachment ?? {};
    check(
      "photo upload compressed to WebP and smaller",
      r.status === 201 && pa.mimeType === "image/webp" && pa.compressed === true && pa.sizeBytes < photo.byteLength && pa.fileName === "IMG_2041.webp",
      [r.status, pa.mimeType, pa.sizeBytes, photo.byteLength]
    );
    r = await cView.get(`${E}/bills/${bill1}/attachments/${pa.id}`);
    const dims = r.bytes ? await sharp(r.bytes).metadata() : null;
    check(
      "compressed photo downloads as WebP, 1600 px wide",
      r.status === 200 && r.headers.get("content-type") === "image/webp" && dims?.width === 1600 && dims?.height === 1067,
      [r.status, r.headers.get("content-type"), dims?.width, dims?.height]
    );
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(500).fill(3)]), "broken.jpg", "image/jpeg"));
    check("corrupt photo -> 415", r.status === 415, r.status);
    const bigPdf = new Uint8Array(5 * 1024 * 1024 + 100);
    bigPdf.set(PDF);
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(bigPdf, "big.pdf", "application/pdf"));
    check("PDF over 5 MB -> 413", r.status === 413, r.status);
    r = await cClerk.del(`${E}/bills/${bill1}/attachments/${pa.id}`);
    check("remove the photo again (draft bill)", r.status === 200 || r.status === 204, r.status);

    // tenant isolation
    r = await cB.get(`${E}/bills/${bill1}`);
    check("other society GET bill -> 404", r.status === 404, r.status);
    r = await cB.post(`${E}/bills/${bill1}/approve`);
    check("other society approve -> 404", r.status === 404, r.status);
    r = await cB.get(`${E}/bills`);
    check("other society sees no bills", r.status === 200 && r.body.bills.length === 0, r.body);
    r = await cB.get(`${E}/vendors/${vElec}`);
    check("other society GET vendor -> 404", r.status === 404, r.status);

    // maker-checker through settings
    const cur = (await cA.get("/api/admin/settings")).body.settings;
    const settingsBody = {
      financialYearStartMonth: cur.financialYearStartMonth, financialYearStartDay: cur.financialYearStartDay,
      overdueInterestRateAnnual: cur.overdueInterestRateAnnual, receiptPrefix: cur.receiptPrefix,
      voucherPrefix: cur.voucherPrefix, residentComplaintsVisible: cur.residentComplaintsVisible,
    };
    r = await cA.put("/api/admin/settings", { ...settingsBody, expenseMakerChecker: true });
    check("admin turns on maker-checker", r.status === 200 && r.body.settings.expenseMakerChecker === true, r.body);
    const own = await cA.post(`${E}/bills`, { billType: "direct_expense", expenseAccountId: acc["5105"], billDate: today, amount: "500", paymentMode: "cash" });
    r = await cA.post(`${E}/bills/${own.body.bill.id}/approve`);
    check("maker-checker: admin cannot approve own bill -> 403 MAKER_CHECKER", r.status === 403 && r.body.code === "MAKER_CHECKER", r.body);
    r = await cA.put("/api/admin/settings", settingsBody);
    check("settings PUT without the flag keeps it on", r.status === 200 && r.body.settings.expenseMakerChecker === true, r.body.settings);
    r = await cAppr.post(`${E}/bills/${own.body.bill.id}/approve`);
    check("another user approves the direct expense -> paid", r.status === 200 && r.body.bill.status === "paid", r.body);
    await cA.put("/api/admin/settings", { ...settingsBody, expenseMakerChecker: false });

    r = await cAppr.post(`${E}/bills/${bill1}/approve`, { postingDate: "2999-01-01" });
    check("future posting date -> 400", r.status === 400, r.body);
    r = await cAppr.post(`${E}/bills/${bill1}/approve`);
    check("treasurer approves vendor bill (EXP number, journal)", r.status === 200 && r.body.bill.status === "approved" && /^EXP\/\d{4}-\d{2}\/00002$/.test(r.body.bill.referenceNumber) && !!r.body.journalEntryId, r.body);
    r = await cAppr.post(`${E}/bills/${bill1}/approve`);
    check("approving again is a harmless replay", r.status === 200 && r.body.replay === true, r.body);
    r = await cAppr.post(`${E}/bills/${bill2}/approve`);
    check("approve second bill", r.status === 200, r.body);
    r = await cClerk.patch(`${E}/bills/${bill1}`, { amount: "1" });
    check("posted bill cannot be edited -> 409", r.status === 409, r.body);
    r = await cClerk.del(`${E}/bills/${bill1}`);
    check("posted bill cannot be deleted -> 409", r.status === 409, r.body);
    r = await cClerk.del(`${E}/bills/${bill1}/attachments/${att1}`);
    check("documents of a posted bill are kept -> 409", r.status === 409, r.body);
    r = await cClerk.post(`${E}/bills/${bill1}/attachments`, form(PDF, "delivery note.pdf", "application/pdf"));
    check("documents can still be added to a posted bill", r.status === 201, r.body);
    r = await cView.get(`${E}/bills/${bill1}`);
    check("bill detail has journals and 2 documents", r.status === 200 && r.body.journals.length === 1 && r.body.attachments.length === 2, r.body);

    // draft deletion removes stored files
    const draft = await cClerk.post(`${E}/bills`, { billType: "vendor_bill", vendorId: vSec, expenseAccountId: acc["5103"], billDate: today, amount: "10" });
    const dAtt = await cClerk.post(`${E}/bills/${draft.body.bill.id}/attachments`, form(PDF, "x.pdf", "application/pdf"));
    r = await cClerk.del(`${E}/bills/${draft.body.bill.id}/attachments/${dAtt.body.attachment.id}`);
    check("draft document can be removed", r.status === 200, r.body);
    await cClerk.post(`${E}/bills/${draft.body.bill.id}/attachments`, form(PDF, "y.pdf", "application/pdf"));
    r = await cClerk.del(`${E}/bills/${draft.body.bill.id}`);
    check("draft bill deleted", r.status === 200, r.body);
    check("its stored files are gone", (await listFiles(`societies/${socA.id}/bills/${draft.body.bill.id}/`)).length === 0);

    // ------------------------------------------------------------ 4. vendor payments
    console.log("\n[4] Vendor payments");
    r = await cClerk.post(`${E}/payments`, { vendorId: vElec, amount: "100", paymentDate: today, paymentMode: "cash" });
    check("clerk cannot pay -> 403", r.status === 403, r.status);
    r = await cPay.post(`${E}/payments`, { vendorId: vElec, amount: "1000", paymentDate: today, paymentMode: "cheque" });
    check("cheque without number -> 400", r.status === 400 && r.body.code === "REFERENCE_REQUIRED", r.body);
    r = await cPay.post(`${E}/payments`, { vendorId: vElec, amount: "3000.00", paymentDate: today, paymentMode: "bank_transfer", reference: "UTR123" });
    check("cashier pays ELEC (201, VP number, auto-allocated)", r.status === 201 && /^VP\//.test(r.body.payment.paymentNumber) && r.body.detail.allocations.length === 1 && r.body.detail.allocations[0].amount === "3000.00", r.body);
    const pay1 = r.body.payment.id as string;
    r = await cView.get(`${E}/bills/${bill1}`);
    check("bill now partially paid with 1820.00 outstanding", r.body.bill.status === "partially_paid" && r.body.bill.outstanding === "1820.00", r.body.bill);
    r = await cPay.post(`${E}/payments`, { vendorId: vSec, amount: "10000.00", paymentDate: today, paymentMode: "upi", reference: "UPI9", allocations: [{ billId: bill2, amount: "9000.00" }] });
    check("explicit split leaves 1000.00 advance", r.status === 201 && r.body.detail.payment.unallocatedAmount === "1000.00", r.body);
    const pay2 = r.body.payment.id as string;
    r = await cPay.post(`${E}/payments/${pay2}/allocate`);
    check("nothing open to allocate the advance to -> 409", r.status === 409, r.body);
    r = await cPay.post(`${E}/payments/${pay1}/reverse`, { reason: "Cheque bounced" });
    check("cashier cannot reverse -> 403", r.status === 403, r.status);
    r = await cAppr.post(`${E}/bills/${bill1}/cancel`, { reason: "Duplicate entry" });
    check("bill with payments cannot be cancelled -> 409", r.status === 409 && r.body.code === "BILL_HAS_PAYMENTS", r.body);
    r = await cAppr.post(`${E}/payments/${pay1}/reverse`, { reason: "Transfer returned by bank" });
    check("treasurer reverses payment", r.status === 200 && r.body.payment.status === "reversed", r.body);
    r = await cView.get(`${E}/bills/${bill1}`);
    check("bill re-opened (approved)", r.body.bill.status === "approved" && r.body.bill.outstanding === "4820.00", r.body.bill);
    r = await cB.get(`${E}/payments/${pay2}`);
    check("other society GET payment -> 404", r.status === 404, r.status);
    r = await cView.get(`${E}/payments?status=posted`);
    check("payments list filtered by status", r.status === 200 && r.body.payments.every((p: Json) => p.status === "posted"), r.body);
    r = await cView.get(`${E}/bills?status=bogus`);
    check("invalid status filter -> 400", r.status === 400, r.status);
    r = await cView.get(`${E}/payments?from=31-12-2026`);
    check("invalid date filter -> 400", r.status === 400, r.status);
    r = await cView.get(`${E}/vendors/${vSec}`);
    check("vendor detail: ledger balance −1000.00 (advance) and its ledger", r.status === 200 && r.body.balance.ledgerBalance === "-1000.00" && r.body.ledger.lines.length >= 2, r.body.balance);

    // ------------------------------------------------------------ 5. funds
    console.log("\n[5] Funds");
    r = await cView.post(F, { code: "SINK", name: "Sinking Fund", fundType: "sinking", controlAccountId: acc.sinking_fund });
    check("viewer cannot create fund -> 403", r.status === 403, r.status);
    r = await cAppr.post(F, { code: "SINK", name: "Sinking Fund", fundType: "sinking", controlAccountId: acc.sinking_fund });
    check("treasurer creates fund", r.status === 201, r.body);
    const fund = r.body.fund.id as string;
    r = await cAppr.post(`${F}/transactions`, { transactionType: "utilization", fundId: fund, amount: "1", transactionDate: today, counterAccountId: acc.bank, description: "x" });
    check("empty fund cannot be used -> 422", r.status === 422 && r.body.code === "INSUFFICIENT_FUND_BALANCE", r.body);
    r = await cAppr.post(`${F}/transactions`, { transactionType: "contribution", fundId: fund, amount: "50000.00", transactionDate: today, counterAccountId: acc.bank, description: "Sinking fund deposit" });
    check("contribution posted (FT number)", r.status === 201 && /^FT\//.test(r.body.transaction.transactionNumber), r.body);
    const ft1 = r.body.transaction.id as string;
    r = await cAppr.post(`${F}/transactions`, { transactionType: "utilization", fundId: fund, amount: "12000.00", transactionDate: today, counterAccountId: acc.bank, description: "Waterproofing" });
    check("utilization posted", r.status === 201, r.body);
    r = await cView.get(F);
    check("fund balance 38000.00", r.status === 200 && r.body.funds[0].balance === "38000.00", r.body);
    r = await cView.get(`${F}/${fund}/statement`);
    check("statement: in 50000, out 12000, closing 38000", r.status === 200 && r.body.totalInflow === "50000.00" && r.body.totalOutflow === "12000.00" && r.body.closingBalance === "38000.00", r.body);
    r = await cView.post(`${F}/transactions/${ft1}/reverse`, { reason: "wrong" });
    check("viewer cannot reverse -> 403", r.status === 403, r.status);
    r = await cAppr.post(`${F}/transactions/${ft1}/reverse`, { reason: "Deposit was for repairs fund" });
    check("reversing a used contribution is refused -> 422", r.status === 422 && r.body.code === "INSUFFICIENT_FUND_BALANCE", r.body);
    r = await cB.get(`${F}/${fund}/statement`);
    check("other society statement -> 404", r.status === 404, r.status);
    r = await cView.get(`${F}/transactions?type=contribution`);
    check("transactions filter by type", r.status === 200 && r.body.transactions.length === 1, r.body);

    // ------------------------------------------------------------ 6. reports + integrity
    console.log("\n[6] Reports and ledger integrity");
    r = await cView.get(`${E}/summary`);
    check("summary: payables 4820.00, vendor advances 1000.00", r.status === 200 && r.body.payables === "4820.00" && r.body.vendorAdvances === "1000.00", r.body);
    r = await cView.get(`${E}/aging`);
    check("aging: total 4820.00 across buckets", r.status === 200 && r.body.total === "4820.00" && r.body.buckets.length === 5, r.body);
    r = await cA.get(`/api/admin/accounting/trial-balance?asOf=${today}`);
    check("trial balance is balanced", r.status === 200 && r.body.isBalanced === true, r.body.totals);
    const unbalanced = await db.execute(sql`
      SELECT journal_entry_id FROM journal_lines WHERE society_id = ${socA.id}
      GROUP BY journal_entry_id HAVING SUM(debit) <> SUM(credit)`);
    check("no unbalanced journal entry", unbalanced.rows.length === 0);
    r = await cB.get(`/api/admin/accounting/trial-balance?asOf=${today}`);
    check("society B's books untouched by A", r.status === 200 && r.body.rows.length === 0, r.body.rows);
  } finally {
    // ------------------------------------------------------------------ cleanup
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM vendor_payment_allocations WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM vendor_payments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM fund_transactions WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM attachments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM bills WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
      }
    });
    if (ids.societies.length) await db.delete(societies).where(or(...ids.societies.map((i) => eq(societies.id, i))));
    if (ids.users.length) await db.delete(users).where(or(...ids.users.map((i) => eq(users.id, i))));
    let removed = 0;
    for (const id of ids.societies) {
      const keys = await listFiles(`societies/${id}/`).catch(() => [] as string[]);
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
