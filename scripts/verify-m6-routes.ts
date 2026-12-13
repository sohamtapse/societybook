/**
 * Live HTTP verification of Milestone 6 (reports, exports, bank reconciliation) against a running server.
 *
 *   npm run dev            (or: npx next build && npx next start -p 3100)
 *   npx tsx scripts/verify-m6-routes.ts [baseUrl]
 *
 * Creates two throw-away societies, checks auth / RBAC / tenant isolation for every M6 route, every
 * report in every export format, and the bank reconciliation workflow end to end; then removes
 * everything it created in the database and in object storage.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, or, sql } from "drizzle-orm";
import * as XLSX from "xlsx";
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
import { postOpeningBalances } from "../lib/services/accounting/opening-balances";
import { postJournalEntry } from "../lib/services/accounting/posting";
import { todayIst } from "../lib/services/collections/common";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = "VerifyPass123!x";
const R = "/api/admin/reports";
const B = "/api/admin/bank-reconciliation";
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
  async login(path: string, payload: Json) {
    const r = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    this.cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${await r.text()}`);
  }
}

async function openStorage() {
  const { Files } = await import("files-sdk");
  const { neon } = await import("files-sdk/neon");
  return new Files({ adapter: neon({ bucket: process.env.STORAGE_BUCKET || "uploads" }) });
}

function upload(fields: Record<string, string>, bytes: Uint8Array, name = "statement.csv", type = "text/csv") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append("file", new Blob([bytes as BlobPart], { type }), name);
  return fd;
}
const enc = (s: string) => new TextEncoder().encode(s);
const head = (b?: Uint8Array, n = 5) => (b ? new TextDecoder().decode(b.slice(0, n)) : "");

async function main() {
  const storage = await openStorage();
  const stamp = Date.now();
  const today = todayIst();
  const [ty, tm] = today.split("-").map(Number);
  const fyStart = (tm >= 4 ? ty : ty - 1) - 1; // previous FY: every date is in the past
  const d = (mmdd: string) => (Number(mmdd.slice(0, 2)) >= 4 ? `${fyStart}-${mmdd}` : `${fyStart + 1}-${mmdd}`);
  const dmy = (mmdd: string) => d(mmdd).split("-").reverse().join("/");
  const ids: { societies: string[]; users: string[] } = { societies: [], users: [] };

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `V6${tag}${stamp}`.slice(0, 32), name: `Verify M6 ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedChartOfAccounts(s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `v6_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.users.push(u.id);
    return u;
  };
  const grant = async (societyId: string, userId: string, name: string, isAdmin: boolean, perms: string[]) => {
    const [role] = await db.insert(societyRoles).values({ societyId, name, isSystemAdmin: isAdmin }).returning();
    for (const code of perms) {
      const [p] = await db.select().from(permissions).where(eq(permissions.code, code)).limit(1);
      if (!p) throw new Error(`permission ${code} missing from DB (run npm run db:reporting)`);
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
    const accB = await accountsOf(socB.id);
    const adminA = await mkUser("adminA");
    const viewer = await mkUser("viewer");
    const exporter = await mkUser("exporter");
    const recon = await mkUser("recon");
    const appr = await mkUser("approver");
    const adminB = await mkUser("adminB");
    await grant(socA.id, adminA.id, "Admin", true, []);
    await grant(socA.id, viewer.id, "Committee", false, ["accounting.view"]);
    await grant(socA.id, exporter.id, "Auditor", false, ["accounting.view", "accounting.view_balance_sheet", "reports.export"]);
    await grant(socA.id, recon.id, "Accountant", false, ["bank.reconcile"]);
    await grant(socA.id, appr.id, "Treasurer", false, ["bank.reconcile_approve", "reports.export"]);
    await grant(socB.id, adminB.id, "Admin", true, []);
    const fy = await createFinancialYear({ societyId: socA.id, startYear: fyStart, userId: adminA.id });
    await createFinancialYear({ societyId: socB.id, startYear: fyStart, userId: adminB.id });
    await postOpeningBalances({ societyId: socA.id, financialYearId: fy.id, userId: adminA.id, autoBalance: true, lines: [{ accountId: acc.bank, debit: "100000.00" }] });
    const post = async (tag: string, date: string, dr: string, cr: string, amount: string, desc: string) =>
      postJournalEntry({
        societyId: socA.id,
        entryDate: date,
        description: desc,
        sourceType: "manual",
        idempotencyKey: `v6:${tag}:${stamp}`,
        createdByUserId: adminA.id,
        lines: [
          { accountId: dr, debit: amount },
          { accountId: cr, credit: amount },
        ],
      });
    await post("r1", d("04-05"), acc.bank, acc["4101"], "5000.00", "Maintenance A-101");
    await post("p1", d("04-12"), acc["5101"], acc.bank, "1200.00", "Electricity");
    const [flat] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "101", status: "occupied" }).returning();
    const portal = await db.transaction((tx) =>
      provisionFlatPortalAccount(tx, { societyId: socA.id, flatId: flat.id, societyCode: socA.code, flatNumber: flat.flatNumber })
    );

    const anon = new Client();
    const cA = new Client();
    const cView = new Client();
    const cExp = new Client();
    const cRec = new Client();
    const cAppr = new Client();
    const cB = new Client();
    const res = new Client();
    await cA.login("/api/auth/login", { email: adminA.email, password: PASSWORD });
    await cView.login("/api/auth/login", { email: viewer.email, password: PASSWORD });
    await cExp.login("/api/auth/login", { email: exporter.email, password: PASSWORD });
    await cRec.login("/api/auth/login", { email: recon.email, password: PASSWORD });
    await cAppr.login("/api/auth/login", { email: appr.email, password: PASSWORD });
    await cB.login("/api/auth/login", { email: adminB.email, password: PASSWORD });
    await res.login("/api/auth/resident-login", { username: portal.account.username, password: portal.temporaryPassword });

    // ------------------------------------------------------------ 1. auth matrix
    console.log("\n[1] Every M6 route rejects anonymous (401) and residents (403)");
    const routes: Array<[string, string]> = [
      ["GET", `${R}/trial-balance?asOf=${d("04-30")}`],
      ["GET", `${R}/bank-reconciliation?accountId=${acc.bank}&asOf=${d("04-30")}`],
      ["GET", `${B}/ledgers`], ["GET", `${B}/imports`], ["POST", `${B}/imports`], ["GET", `${B}/imports/${UUID0}`],
      ["POST", `${B}/imports/${UUID0}/discard`], ["GET", `${B}/imports/${UUID0}/file`], ["POST", `${B}/auto-match`],
      ["POST", `${B}/confirm-suggestions`], ["GET", `${B}/book-lines?accountId=${acc.bank}`], ["POST", `${B}/opening-clearance`],
      ["POST", `${B}/rows/${UUID0}/match`], ["POST", `${B}/rows/${UUID0}/adjustment`],
      ["GET", `${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}`], ["GET", `${B}/reconciliations`],
      ["POST", `${B}/reconciliations`], ["GET", `${B}/reconciliations/${UUID0}`], ["POST", `${B}/reconciliations/${UUID0}/reopen`],
    ];
    for (const [m, p] of routes) {
      const a = await anon.req(m, p, m === "POST" ? {} : undefined);
      const r = await res.req(m, p, m === "POST" ? {} : undefined);
      check(`${m} ${p.split("?")[0]} anon=401 resident=403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }

    // ------------------------------------------------------------ 2. reports RBAC + formats
    console.log("\n[2] Reports: permissions, parameters and exports");
    let r = await cView.get(`${R}/trial-balance?asOf=${d("04-30")}`);
    check("viewer: trial balance JSON 200 and balanced", r.status === 200 && r.body.data?.isBalanced === true, r.status);
    r = await cView.get(`${R}/trial-balance?asOf=${d("04-30")}&format=csv`);
    check("viewer without reports.export: CSV 403", r.status === 403, r.status);
    r = await cView.get(`${R}/balance-sheet?asOf=${d("04-30")}`);
    check("viewer without accounting.view_balance_sheet: balance sheet 403", r.status === 403, r.status);
    r = await cView.get(`${B}/ledgers`);
    check("viewer without bank permissions: bank ledgers 403", r.status === 403, r.status);
    r = await cExp.get(`${R}/no-such-report`);
    check("unknown report 404", r.status === 404, r.status);
    r = await cExp.get(`${R}/trial-balance?asOf=2025-02-30`);
    check("invalid date 400", r.status === 400, r.status);
    r = await cExp.get(`${R}/cash-book?from=${d("05-01")}&to=${d("04-01")}`);
    check("from after to rejected", r.status >= 400 && r.status < 500, r.status);
    r = await cExp.get(`${R}/trial-balance?asOf=${d("04-30")}&format=docx`);
    check("unsupported format 400", r.status === 400, r.status);

    const reportParams: Record<string, string> = {
      "cash-book": `from=${d("04-01")}&to=${d("04-30")}`,
      "bank-book": `from=${d("04-01")}&to=${d("04-30")}&accountId=${acc.bank}`,
      "general-ledger": `from=${d("04-01")}&to=${d("04-30")}&accountIds=${acc.bank},${acc["4101"]}`,
      "trial-balance": `asOf=${d("04-30")}&from=${d("04-01")}`,
      "balance-sheet": `asOf=${d("04-30")}&compareAsOf=${d("04-10")}`,
      "income-expenditure": `from=${d("04-01")}&to=${d("04-30")}`,
      receivables: `asOf=${d("04-30")}`,
      payables: `asOf=${d("04-30")}`,
    };
    for (const [key, qs] of Object.entries(reportParams)) {
      const j = await cExp.get(`${R}/${key}?${qs}`);
      check(`${key}: JSON 200`, j.status === 200 && j.body.report === key, [j.status, j.body.error]);
      const c = await cExp.get(`${R}/${key}?${qs}&format=csv`);
      const text = c.bytes ? new TextDecoder().decode(c.bytes) : "";
      check(
        `${key}: CSV with society, period and timestamp`,
        c.status === 200 && (c.headers.get("content-type") ?? "").startsWith("text/csv") && text.includes(socA.name) && /Period,/.test(text) && /Generated,.*IST/.test(text),
        [c.status, text.slice(0, 200)]
      );
      check(`${key}: CSV is an attachment with nosniff`, /attachment; filename=".+\.csv"/.test(c.headers.get("content-disposition") ?? "") && c.headers.get("x-content-type-options") === "nosniff");
      const x = await cExp.get(`${R}/${key}?${qs}&format=xlsx`);
      let xlsxOk = false;
      try {
        const wb = XLSX.read(x.bytes!, { type: "array" });
        xlsxOk = JSON.stringify(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 })).includes(socA.name);
      } catch {
        xlsxOk = false;
      }
      check(`${key}: XLSX opens and carries the society`, x.status === 200 && head(x.bytes, 2) === "PK" && xlsxOk, x.status);
      const p = await cExp.get(`${R}/${key}?${qs}&format=pdf`);
      check(`${key}: PDF`, p.status === 200 && head(p.bytes) === "%PDF-" && p.headers.get("content-type") === "application/pdf", [p.status, p.body]);
    }
    r = await cExp.get(`${R}/bank-book?from=${d("04-01")}&to=${d("04-30")}&accountId=${accB.bank}`);
    check("bank book with another society's ledger: refused", r.status === 422, r.status);
    const audits = await db.execute(sql`SELECT COUNT(*)::int AS n FROM audit_logs WHERE society_id = ${socA.id} AND action = 'report.export'`);
    check("exports are audit-logged", Number((audits.rows[0] as { n: number }).n) >= 24, audits.rows[0]);

    // ------------------------------------------------------------ 3. bank reconciliation workflow
    console.log("\n[3] Bank reconciliation workflow");
    const csv = [
      "Date,Narration,Chq/Ref No,Withdrawal,Deposit,Balance",
      `${dmy("04-06")},NEFT FROM A-101,,,"5,000.00","1,05,000.00"`,
      `${dmy("04-13")},MSEDCL ACH,,"1,200.00",,"1,03,800.00"`,
      `${dmy("04-30")},SERVICE CHARGES,,59.00,,"1,03,741.00"`,
    ].join("\n");
    r = await cRec.get(`${B}/ledgers`);
    check("reconciler: ledgers list shows the bank ledger", r.status === 200 && r.body.ledgers?.some((l: Json) => l.id === acc.bank), r.body);
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.bank, openingBalance: "100000.00", preview: "1" }, enc(csv)));
    check("preview parses 3 rows, can import, saves nothing", r.status === 200 && r.body.preview?.rows?.length === 3 && r.body.preview?.canImport === true, r.body);
    r = await cRec.get(`${B}/imports?accountId=${acc.bank}`);
    check("no import after preview", r.status === 200 && r.body.imports.length === 0, r.body);
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.cash }, enc(csv)));
    check("import onto the cash ledger: 422 NOT_A_BANK_LEDGER", r.status === 422 && r.body.code === "NOT_A_BANK_LEDGER", r.body);
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.bank }, new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0, 1, 2, 3]), "s.pdf", "application/pdf"));
    check("binary / PDF statement refused", r.status === 422, r.body);
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.bank }, new Uint8Array(5 * 1024 * 1024 + 10).fill(65)));
    check("oversized file 413", r.status === 413, r.status);
    r = await cView.post(`${B}/imports`, upload({ accountId: acc.bank }, enc(csv)));
    check("viewer cannot import (403)", r.status === 403, r.status);
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.bank, openingBalance: "100000.00", notes: "April" }, enc(csv), "april.csv"));
    check("reconciler imports (201) with suggestions", r.status === 201 && r.body.import?.rowCount === 3 && r.body.matching?.suggested === 2, r.body);
    const importId = r.body.import?.id as string;
    r = await cRec.post(`${B}/imports`, upload({ accountId: acc.bank, openingBalance: "100000.00" }, enc(csv), "again.csv"));
    check("same file again: 422", r.status === 422 && r.body.code === "INVALID_STATEMENT", r.body);
    r = await cRec.get(`${B}/imports/${importId}`);
    check("import detail lists rows and who imported", r.status === 200 && r.body.rows?.length === 3, r.body);
    const rowIds: string[] = (r.body.rows ?? []).map((x: Json) => x.id);
    r = await cAppr.get(`${B}/imports/${importId}/file`);
    check(
      "original file downloads unchanged (approver can view)",
      r.status === 200 && new TextDecoder().decode(r.bytes) === csv && /attachment/.test(r.headers.get("content-disposition") ?? ""),
      r.status
    );
    r = await cB.get(`${B}/imports/${importId}`);
    check("other society: import detail 404", r.status === 404, r.status);
    r = await cB.get(`${B}/imports/${importId}/file`);
    check("other society: file 404", r.status === 404, r.status);
    r = await cB.post(`${B}/rows/${rowIds[2]}/ignore`, { reason: "not mine" });
    check("other society: row action 404", r.status === 404, r.status);
    r = await cB.get(`${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}`);
    check("other society: statement for our ledger 404", r.status === 404, r.status);

    r = await cRec.get(`${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}`);
    check("draft statement: difference is the uncleared opening line", r.status === 200 && r.body.statement?.difference === "100000.00", r.body.statement);
    r = await cRec.post(`${B}/opening-clearance`, { accountId: acc.bank, note: "x" });
    check("opening clearance needs a real note (400)", r.status === 400, r.status);
    r = await cRec.post(`${B}/opening-clearance`, { accountId: acc.bank, note: "Opening balance as per bank" });
    check("opening clearance clears 1 line", r.status === 200 && r.body.cleared === 1, r.body);
    r = await cRec.post(`${B}/confirm-suggestions`, { accountId: acc.bank });
    check("confirm suggestions: 2 confirmed", r.status === 200 && r.body.confirmed === 2, r.body);
    r = await cRec.post(`${B}/rows/${rowIds[2]}/ignore`, {});
    check("ignore without reason 400", r.status === 400, r.status);
    r = await cRec.post(`${B}/rows/${rowIds[2]}/adjustment`, { counterAccountId: acc["5108"] });
    check("adjustment needs accounting.create_entry too (403)", r.status === 403, r.status);
    r = await cA.post(`${B}/rows/${rowIds[2]}/adjustment`, { counterAccountId: acc["5108"], narration: "SMS charges" });
    check("admin books the bank charge (201, BNK voucher)", r.status === 201 && /^BNK/.test(r.body.voucherNumber ?? ""), r.body);
    r = await cRec.post(`${B}/rows/${rowIds[2]}/bogus`, {});
    check("unknown row action 404", r.status === 404, r.status);
    r = await cRec.get(`${B}/book-lines?accountId=${acc.bank}`);
    check("no open book lines left", r.status === 200 && r.body.lines.length === 0, r.body);
    r = await cRec.get(`${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}`);
    check("statement tallies", r.status === 200 && r.body.statement?.difference === "0.00" && r.body.statement?.isReconciled === true, r.body.statement);
    r = await cRec.get(`${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}&format=pdf`);
    check("statement export needs reports.export (403)", r.status === 403, r.status);
    r = await cAppr.get(`${B}/statement?accountId=${acc.bank}&asOf=${d("04-30")}&format=pdf`);
    check("approver exports the draft statement as PDF", r.status === 200 && head(r.bytes) === "%PDF-", r.status);
    r = await cAppr.get(`${R}/bank-reconciliation?accountId=${acc.bank}&asOf=${d("04-30")}&format=xlsx`);
    check("bank reconciliation via the reports route (XLSX)", r.status === 200 && head(r.bytes, 2) === "PK", r.status);

    r = await cRec.post(`${B}/reconciliations`, { accountId: acc.bank, asOf: d("04-30") });
    check("reconciler cannot approve (403)", r.status === 403, r.status);
    r = await cAppr.post(`${B}/reconciliations`, { accountId: acc.bank, asOf: "2999-01-01" });
    check("future date refused", r.status === 422 && r.body.code === "FUTURE_DATE", r.body);
    r = await cAppr.post(`${B}/reconciliations`, { accountId: acc.bank, asOf: d("04-30"), notes: "April done" });
    check("approver approves (201), rows locked", r.status === 201 && r.body.lockedRows === 3, r.body);
    const recId = r.body.reconciliation?.id as string;
    r = await cRec.post(`${B}/rows/${rowIds[0]}/unmatch`);
    check("locked row cannot be unmatched (409)", r.status === 409 && r.body.code === "ROW_LOCKED", r.body);
    r = await cRec.post(`${B}/imports/${importId}/discard`, { reason: "mistake" });
    check("reconciled import cannot be discarded (409)", r.status === 409, r.body);
    r = await cRec.get(`${B}/reconciliations?accountId=${acc.bank}`);
    check("history shows who approved", r.status === 200 && r.body.reconciliations?.[0]?.approvedBy === "Verify approver", r.body);
    r = await cAppr.get(`${B}/reconciliations/${recId}?format=pdf`);
    check("approved reconciliation exports as PDF", r.status === 200 && head(r.bytes) === "%PDF-", r.status);
    r = await cAppr.get(`${B}/reconciliations/${recId}?format=csv`);
    check("approved reconciliation CSV shows approver", r.status === 200 && new TextDecoder().decode(r.bytes).includes("approved by Verify approver"), r.status);
    r = await cB.get(`${B}/reconciliations/${recId}`);
    check("other society: reconciliation 404", r.status === 404, r.status);
    r = await cRec.post(`${B}/reconciliations/${recId}/reopen`, { reason: "check" });
    check("reconciler cannot reopen (403)", r.status === 403, r.status);
    r = await cAppr.post(`${B}/reconciliations/${recId}/reopen`, { reason: "Recheck charges" });
    check("approver reopens; rows unlocked", r.status === 200 && r.body.unlockedRows === 3, r.body);
    r = await cRec.post(`${B}/rows/${rowIds[1]}/unmatch`);
    check("after reopen the row can be unmatched", r.status === 200, r.body);
    r = await cRec.post(`${B}/auto-match`, { accountId: acc.bank });
    check("auto-match re-suggests it", r.status === 200 && r.body.suggested === 1, r.body);
    r = await cRec.post(`${B}/rows/${rowIds[1]}/dismiss`);
    check("dismiss the suggestion", r.status === 200, r.body);
    const lines = await cRec.get(`${B}/book-lines?accountId=${acc.bank}`);
    r = await cRec.post(`${B}/rows/${rowIds[1]}/match`, { journalLineIds: lines.body.lines.map((l: Json) => l.journalLineId) });
    check("manual match", r.status === 200, r.body);
    r = await cAppr.post(`${B}/reconciliations`, { accountId: acc.bank, asOf: d("04-30") });
    check("re-approval after reopen", r.status === 201, r.body);

    const bad = await db.execute(sql`
      SELECT (SELECT COUNT(*) FROM journal_entries WHERE society_id = ${socA.id} AND source_type = 'bank_adjustment')::int AS adj,
             (SELECT COUNT(*) FROM audit_logs WHERE society_id = ${socA.id} AND action LIKE 'bank.%')::int AS audit`);
    const row = bad.rows[0] as { adj: number; audit: number };
    check("only the one explicit adjustment created a journal entry", row.adj === 1, row);
    check("bank actions are audit-logged", row.audit >= 10, row);
  } finally {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM bank_statement_matches WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM bank_statement_transactions WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM bank_reconciliations WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM bank_statement_imports WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
      }
    });
    if (ids.societies.length) await db.delete(societies).where(or(...ids.societies.map((i) => eq(societies.id, i))));
    if (ids.users.length) await db.delete(users).where(or(...ids.users.map((i) => eq(users.id, i))));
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
