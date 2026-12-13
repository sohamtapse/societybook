/**
 * Live HTTP verification of Milestone 7 (year closing, period locks, audit module) against a running server.
 *
 *   npx next build && npx next start -p 3100
 *   npx tsx scripts/verify-m7-routes.ts http://localhost:3100
 *
 * Creates two throw-away societies with their own staff, auditors and a resident, then checks for
 * every M7 route: anonymous 401, resident 403, permission 403, and that society B (even its admin,
 * who holds every permission) gets 404 for every record of society A, by id, in lists and in reports.
 * Runs the year-closing and audit workflows end to end over HTTP; then removes everything it created
 * (database and object storage).
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, inArray, sql } from "drizzle-orm";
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
import { AUDITOR_PERMISSIONS } from "../lib/services/roles/standard";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = "VerifyPass123!x";
const YC = "/api/admin/year-closing";
const AU = "/api/admin/audit";
const R = "/api/admin/reports";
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
  patch = (p: string, b?: unknown) => this.req("PATCH", p, b ?? {});
  del = (p: string) => this.req("DELETE", p);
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
const enc = (s: string) => new TextEncoder().encode(s);
function upload(fields: Record<string, string>, bytes: Uint8Array, name: string, type = "application/octet-stream") {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append("file", new Blob([bytes as BlobPart], { type }), name);
  return fd;
}
const PDF = enc("%PDF-1.4\n% audit report\n%%EOF");

async function main() {
  const storage = await openStorage();
  const stamp = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const [ty, tm] = today.split("-").map(Number);
  const fy2Start = (tm >= 4 ? ty : ty - 1) - 1;
  const fy1Start = fy2Start - 1;
  const d1 = (mmdd: string) => (Number(mmdd.slice(0, 2)) >= 4 ? `${fy1Start}-${mmdd}` : `${fy1Start + 1}-${mmdd}`);
  const ids: { societies: string[]; users: string[] } = { societies: [], users: [] };

  const mkSociety = async (tag: string) => {
    const [s] = await db.insert(societies).values({ code: `V7${tag}${stamp}`.slice(0, 32), name: `Verify M7 ${tag}`, status: "active" }).returning();
    ids.societies.push(s.id);
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    await seedChartOfAccounts(s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({ email: `v7_${tag.toLowerCase()}_${stamp}@test.internal`, fullName: `Verify ${tag}`, passwordHash: await hashPassword(PASSWORD), status: "active" })
      .returning();
    ids.users.push(u.id);
    return u;
  };
  const grant = async (societyId: string, userId: string, name: string, isAdmin: boolean, perms: readonly string[]) => {
    const [role] = await db.insert(societyRoles).values({ societyId, name: `${name} ${userId.slice(0, 4)}`, isSystemAdmin: isAdmin }).returning();
    for (const code of perms) {
      const [p] = await db.select().from(permissions).where(eq(permissions.code, code)).limit(1);
      if (!p) throw new Error(`permission ${code} missing from DB (run npm run db:audit)`);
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
    const closer = await mkUser("closer");
    const viewer = await mkUser("viewer");
    const auditor = await mkUser("auditor");
    const auditor2 = await mkUser("auditor2");
    const treas = await mkUser("treasurer");
    const adminB = await mkUser("adminB");
    const auditorB = await mkUser("auditorB");
    await grant(socA.id, adminA.id, "Admin", true, []);
    await grant(socA.id, closer.id, "Treasurer", false, ["accounting.view", "accounting.close_year", "accounting.approve_entry"]);
    await grant(socA.id, viewer.id, "Committee", false, ["accounting.view"]);
    await grant(socA.id, auditor.id, "Read-only Auditor", false, AUDITOR_PERMISSIONS);
    await grant(socA.id, auditor2.id, "Read-only Auditor", false, AUDITOR_PERMISSIONS);
    await grant(socA.id, treas.id, "Secretary", false, ["audit.view", "audit.rectify"]);
    await grant(socB.id, adminB.id, "Admin", true, []);
    await grant(socB.id, auditorB.id, "Read-only Auditor", false, AUDITOR_PERMISSIONS);

    const fy1 = await createFinancialYear({ societyId: socA.id, startYear: fy1Start, userId: adminA.id });
    const fy1B = await createFinancialYear({ societyId: socB.id, startYear: fy1Start, userId: adminB.id });
    await postOpeningBalances({
      societyId: socA.id,
      financialYearId: fy1.id,
      userId: adminA.id,
      lines: [
        { accountId: acc.bank, debit: "50000.00" },
        { accountId: acc.share_capital, credit: "50000.00" },
      ],
    });
    const post = (soc: string, tag: string, date: string, dr: string, cr: string, amount: string, desc: string) =>
      postJournalEntry({
        societyId: soc,
        entryDate: date,
        description: desc,
        sourceType: "manual",
        idempotencyKey: `v7:${tag}:${stamp}`,
        createdByUserId: adminA.id,
        lines: [
          { accountId: dr, debit: amount },
          { accountId: cr, credit: amount },
        ],
      });
    const jeA = (await post(socA.id, "a1", d1("05-05"), acc.bank, acc["4101"], "6000.00", "Maintenance")).entry;
    await post(socA.id, "a2", d1("06-12"), acc["5101"], acc.bank, "1500.00", "Electricity");
    const jeB = (await post(socB.id, "b1", d1("05-05"), accB.bank, accB["4101"], "999.00", "B maintenance")).entry;
    const [flat] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "101", status: "occupied" }).returning();
    const portal = await db.transaction((tx) =>
      provisionFlatPortalAccount(tx, { societyId: socA.id, flatId: flat.id, societyCode: socA.code, flatNumber: flat.flatNumber })
    );

    const anon = new Client();
    const cA = new Client();
    const cClose = new Client();
    const cView = new Client();
    const cAud = new Client();
    const cAud2 = new Client();
    const cTreas = new Client();
    const cB = new Client();
    const cAudB = new Client();
    const res = new Client();
    await cA.login("/api/auth/login", { email: adminA.email, password: PASSWORD });
    await cClose.login("/api/auth/login", { email: closer.email, password: PASSWORD });
    await cView.login("/api/auth/login", { email: viewer.email, password: PASSWORD });
    await cAud.login("/api/auth/login", { email: auditor.email, password: PASSWORD });
    await cAud2.login("/api/auth/login", { email: auditor2.email, password: PASSWORD });
    await cTreas.login("/api/auth/login", { email: treas.email, password: PASSWORD });
    await cB.login("/api/auth/login", { email: adminB.email, password: PASSWORD });
    await cAudB.login("/api/auth/login", { email: auditorB.email, password: PASSWORD });
    await res.login("/api/auth/resident-login", { username: portal.account.username, password: portal.temporaryPassword });

    // ------------------------------------------------------------ 1. auth matrix
    console.log("\n[1] Every M7 route rejects anonymous (401) and residents (403)");
    const routes: Array<[string, string]> = [
      ["GET", YC], ["GET", `${YC}/${fy1.id}`], ["GET", `${YC}/${fy1.id}/checks`], ["POST", `${YC}/${fy1.id}/close`],
      ["POST", `${YC}/${fy1.id}/reopen`], ["GET", `${YC}/${fy1.id}/opening-balances`],
      ["POST", "/api/admin/accounting/periods/lock-through"],
      ["GET", `${AU}/sessions`], ["POST", `${AU}/sessions`], ["GET", `${AU}/sessions/${UUID0}`], ["PATCH", `${AU}/sessions/${UUID0}`],
      ["POST", `${AU}/sessions/${UUID0}/status`], ["POST", `${AU}/sessions/${UUID0}/observations`],
      ["POST", `${AU}/sessions/${UUID0}/documents`], ["GET", `${AU}/observations/${UUID0}`], ["PATCH", `${AU}/observations/${UUID0}`],
      ["POST", `${AU}/observations/${UUID0}/respond`], ["POST", `${AU}/observations/${UUID0}/verify`],
      ["GET", `${AU}/documents/${UUID0}`], ["DELETE", `${AU}/documents/${UUID0}`], ["GET", `${AU}/auditors`],
      ["GET", `${R}/year-closing?financialYearId=${fy1.id}`], ["GET", `${R}/fund-schedule?from=${d1("04-01")}&to=${d1("03-31")}`],
      ["GET", `${R}/audit-observations`],
    ];
    for (const [m, p] of routes) {
      const body = m === "POST" || m === "PATCH" ? {} : undefined;
      const a = await anon.req(m, p, body);
      const r = await res.req(m, p, body);
      check(`${m} ${p.split("?")[0].replace(/[0-9a-f-]{36}/g, ":id")} anon=401 resident=403`, a.status === 401 && r.status === 403, [a.status, r.status]);
    }

    // ------------------------------------------------------------ 2. periods
    console.log("\n[2] Period locks");
    let r = await cView.post("/api/admin/accounting/periods/lock-through", { financialYearId: fy1.id, throughPeriodNumber: 2 });
    check("viewer cannot lock periods (403)", r.status === 403, r.status);
    r = await cB.post("/api/admin/accounting/periods/lock-through", { financialYearId: fy1.id, throughPeriodNumber: 2 });
    check("society B cannot lock A's year (404)", r.status === 404, r.status);
    r = await cClose.post("/api/admin/accounting/periods/lock-through", { financialYearId: fy1.id, throughPeriodNumber: 2 });
    check("treasurer locks April-May", r.status === 200 && r.body.lockedCount === 2, r.body);
    r = await cA.post("/api/admin/accounting/journals", {
      entryDate: d1("04-20"),
      description: "into locked April",
      lines: [
        { accountId: acc["5101"], debit: "1" },
        { accountId: acc.cash, credit: "1" },
      ],
    });
    check("posting into a locked period: 422", r.status === 422, r.body);
    const periods = await db.execute(sql`SELECT id, period_number FROM accounting_periods WHERE financial_year_id = ${fy1.id} ORDER BY period_number`);
    const may = String((periods.rows[1] as { id: string }).id);
    r = await cB.post(`/api/admin/accounting/periods/${may}/lock`, { locked: false });
    check("society B cannot unlock A's period (404)", r.status === 404, r.status);
    r = await cClose.post(`/api/admin/accounting/periods/${may}/lock`, { locked: false, reason: "Late bills" });
    check("unlock with a reason", r.status === 200 && r.body.period?.isLocked === false, r.body);
    const unlockLog = await db.execute(sql`SELECT metadata_json FROM audit_logs WHERE society_id = ${socA.id} AND action = 'accounting.period.unlock'`);
    check("unlock reason is in the audit log", JSON.stringify(unlockLog.rows).includes("Late bills"), unlockLog.rows);

    // ------------------------------------------------------------ 3. year closing
    console.log("\n[3] Year closing");
    r = await cView.get(YC);
    check("viewer sees the year list", r.status === 200 && r.body.financialYears?.length === 1, r.body);
    r = await cAud.get(`${YC}/${fy1.id}/checks`);
    check("auditor runs the checks (read-only)", r.status === 200 && r.body.canClose === true, r.body);
    check("bank reconciliation needs an acknowledgement", JSON.stringify(r.body.acknowledgementsRequired) === '["bank_reconciliation"]', r.body.acknowledgementsRequired);
    r = await cView.post(`${YC}/${fy1.id}/close`, { acknowledgements: { bank_reconciliation: "Statement awaited" } });
    check("viewer cannot close (403)", r.status === 403, r.status);
    r = await cAud.post(`${YC}/${fy1.id}/close`, { acknowledgements: { bank_reconciliation: "Statement awaited" } });
    check("auditor cannot close (403)", r.status === 403, r.status);
    r = await cB.get(`${YC}/${fy1.id}`);
    check("society B: A's year detail 404", r.status === 404, r.status);
    r = await cB.get(`${YC}/${fy1.id}/checks`);
    check("society B: A's year checks 404", r.status === 404, r.status);
    r = await cB.post(`${YC}/${fy1.id}/close`, { acknowledgements: { bank_reconciliation: "Statement awaited" } });
    check("society B admin cannot close A's year (404)", r.status === 404, r.status);
    r = await cB.get(YC);
    check("society B's list has only its own year", r.status === 200 && r.body.financialYears.length === 1 && r.body.financialYears[0].id === fy1B.id, r.body);
    r = await cClose.post(`${YC}/${fy1.id}/close`, {});
    check("close without acknowledgement: 422", r.status === 422 && r.body.code === "ACKNOWLEDGEMENT_REQUIRED", r.body);
    r = await cClose.post(`${YC}/${fy1.id}/close`, { acknowledgements: { unknown_check: "x" } });
    check("unknown acknowledgement key: 400", r.status === 400, r.status);
    r = await cClose.post(`${YC}/not-a-uuid/close`, {});
    check("malformed id: 400", r.status === 400, r.status);
    r = await cClose.post(`${YC}/${fy1.id}/close`, { acknowledgements: { bank_reconciliation: "Statement awaited from bank" }, notes: "AGM approved" });
    check("treasurer closes the year", r.status === 200 && r.body.summary?.surplus === "4500.00", r.body);
    const fy2Id = r.body.nextFinancialYear?.id as string;
    check("next year created", !!fy2Id && r.body.nextFinancialYear.created === true, r.body.nextFinancialYear);
    r = await cA.post("/api/admin/accounting/journals", {
      entryDate: d1("08-20"),
      description: "into closed year",
      lines: [
        { accountId: acc["5101"], debit: "1" },
        { accountId: acc.cash, credit: "1" },
      ],
    });
    check("posting into the closed year: 422", r.status === 422, r.body);
    r = await cClose.post(`/api/admin/accounting/periods/${may}/lock`, { locked: false });
    check("periods of a closed year cannot be unlocked: 422", r.status === 422, r.body);
    r = await cA.get(`${YC}/${fy2Id}/opening-balances`);
    check("next year's opening balances match the carry-forward", r.status === 200 && r.body.matchesCarryForward === true && r.body.source === "carried_forward", r.body);
    r = await cB.get(`${YC}/${fy2Id}/opening-balances`);
    check("society B: A's opening balances 404", r.status === 404, r.status);
    r = await cA.post("/api/admin/accounting/opening-balances", {
      financialYearId: fy2Id,
      lines: [
        { accountId: acc.bank, debit: "1" },
        { accountId: acc.share_capital, credit: "1" },
      ],
    });
    check("hand-entered opening balances refused (409)", r.status === 409, r.body);
    r = await cB.post(`${YC}/${fy1.id}/reopen`, { reason: "not mine" });
    check("society B cannot reopen A's year (404)", r.status === 404, r.status);
    r = await cClose.post(`${YC}/${fy1.id}/reopen`, { reason: "x" });
    check("reopen needs a reason (400)", r.status === 400, r.status);
    r = await cClose.post(`${YC}/${fy1.id}/reopen`, { reason: "Auditor's adjustment" });
    check("reopen", r.status === 200 && r.body.reversals?.length === 1, r.body);
    r = await cClose.post(`${YC}/${fy1.id}/close`, { acknowledgements: { bank_reconciliation: "Statement awaited from bank" } });
    check("close again", r.status === 200, r.body);
    r = await cA.get(`${YC}/${fy1.id}`);
    check("detail has both closings", r.status === 200 && r.body.closings?.length === 2, r.body.closings?.map((c: Json) => c.status));

    // ------------------------------------------------------------ 4. reports
    console.log("\n[4] Reports for auditors and isolation");
    r = await cAud.get(`${R}/year-closing?financialYearId=${fy1.id}`);
    check("auditor: year-closing report", r.status === 200 && r.body.data?.closed === true, r.status);
    r = await cAud.get(`${R}/year-closing?financialYearId=${fy1.id}&format=pdf`);
    check("auditor: year-closing PDF", r.status === 200 && new TextDecoder().decode(r.bytes?.slice(0, 5)) === "%PDF-", r.status);
    r = await cAud.get(`${R}/year-closing?financialYearId=${fy1.id}&format=xlsx`);
    check("auditor: year-closing Excel", r.status === 200 && (r.headers.get("content-type") ?? "").includes("spreadsheet"), r.status);
    r = await cB.get(`${R}/year-closing?financialYearId=${fy1.id}`);
    check("society B: A's year-closing report 404", r.status === 404, r.status);
    r = await cAud.get(`${R}/trial-balance?asOf=${d1("03-31")}`);
    check("auditor: trial balance", r.status === 200 && r.body.data?.isBalanced === true, r.status);
    r = await cAud.get(`${R}/bank-reconciliation?accountId=${acc.bank}&asOf=${d1("03-31")}`);
    check("auditor: bank reconciliation statement (audit.view)", r.status === 200, r.status);
    r = await cAud.get("/api/admin/bank-reconciliation/reconciliations");
    check("auditor: reconciliation history (audit.view)", r.status === 200, r.status);
    r = await cAud.get(`${R}/bank-reconciliation?accountId=${accB.bank}&asOf=${d1("03-31")}`);
    check("auditor: B's bank ledger rejected", r.status === 404 || r.status === 422, [r.status, r.body]);
    r = await cAud.get(`${R}/fund-schedule?from=${d1("04-01")}&to=${d1("03-31")}`);
    check("auditor: fund schedule", r.status === 200, r.status);
    r = await cAud.get(`${R}/receivables?asOf=${d1("03-31")}`);
    check("auditor: outstanding schedule", r.status === 200, r.status);
    r = await cAud.get(`${R}/payables?asOf=${d1("03-31")}`);
    check("auditor: payables schedule", r.status === 200, r.status);
    r = await cB.get(`${R}/trial-balance?asOf=${d1("03-31")}`);
    check("society B trial balance shows only B", r.status === 200 && JSON.stringify(r.body.data.rows).includes("999.00") && !JSON.stringify(r.body.data.rows).includes("6000.00"), r.body.data?.rows);

    // ------------------------------------------------------------ 5. auditor is read-only elsewhere
    console.log("\n[5] The auditor cannot change anything outside the audit module");
    const writes: Array<[string, string, Json]> = [
      ["POST", "/api/admin/accounting/journals", { entryDate: d1("08-01"), description: "x", lines: [] }],
      ["POST", `/api/admin/accounting/periods/${may}/lock`, { locked: true }],
      ["POST", "/api/admin/accounting/periods/lock-through", { financialYearId: fy1.id, throughPeriodNumber: 1 }],
      ["POST", `${YC}/${fy2Id}/close`, {}],
      ["POST", `${YC}/${fy1.id}/reopen`, { reason: "auditor reopen" }],
      ["POST", "/api/admin/accounting/opening-balances", {}],
      ["POST", "/api/admin/expenses/bills", {}],
      ["POST", "/api/admin/funds/transactions", {}],
      ["POST", "/api/admin/bank-reconciliation/auto-match", {}],
      ["POST", "/api/admin/bank-reconciliation/reconciliations", {}],
      ["POST", `${AU}/sessions`, {}],
      ["POST", "/api/admin/accounting/financial-years", { startYear: 2030 }],
    ];
    for (const [m, p, b] of writes) {
      r = await cAud.req(m, p, b);
      check(`auditor ${m} ${p.replace(/[0-9a-f-]{36}/g, ":id")} → 403`, r.status === 403, r.status);
    }

    // ------------------------------------------------------------ 6. audit module
    console.log("\n[6] Audit sessions, observations, documents");
    r = await cA.get(`${AU}/auditors`);
    const candIds = (r.body.auditors ?? []).map((a: Json) => a.id);
    check("auditor candidates: A's auditors only", r.status === 200 && candIds.includes(auditor.id) && candIds.includes(auditor2.id) && !candIds.includes(auditorB.id), r.body);
    r = await cB.get(`${AU}/auditors`);
    check("B's candidates exclude A's auditors", r.status === 200 && !(r.body.auditors ?? []).some((a: Json) => a.id === auditor.id), r.body);
    r = await cA.post(`${AU}/sessions`, { financialYearId: fy1.id, auditorName: "CA B", auditorUserId: auditorB.id });
    check("B's auditor cannot be assigned to A (422)", r.status === 422, r.body);
    r = await cA.post(`${AU}/sessions`, { financialYearId: fy1B.id, auditorName: "CA X" });
    check("audit of B's year from A (404)", r.status === 404, r.status);
    r = await cA.post(`${AU}/sessions`, { financialYearId: fy1.id, auditType: "statutory", auditorName: "CA R. Kulkarni", auditorUserId: auditor.id });
    check("admin creates the audit", r.status === 201, r.body);
    const sid = r.body.session?.id as string;
    r = await cB.get(`${AU}/sessions/${sid}`);
    check("society B: A's audit 404", r.status === 404, r.status);
    r = await cB.patch(`${AU}/sessions/${sid}`, { auditorName: "hijack" });
    check("society B: edit A's audit 404", r.status === 404, r.status);
    r = await cB.post(`${AU}/sessions/${sid}/status`, { action: "close" });
    check("society B: change A's audit status 404", r.status === 404, r.status);
    r = await cB.get(`${AU}/sessions`);
    check("society B's audit list is empty", r.status === 200 && r.body.sessions?.length === 0, r.body);
    r = await cAudB.post(`${AU}/sessions/${sid}/observations`, { title: "Leak", description: "cross tenant" });
    check("B's auditor cannot observe on A's audit (404)", r.status === 404, r.status);
    r = await cAud2.post(`${AU}/sessions/${sid}/observations`, { title: "Not mine", description: "unassigned auditor" });
    check("unassigned auditor cannot observe (403)", r.status === 403, r.status);
    r = await cA.post(`${AU}/sessions/${sid}/observations`, { title: "Admin", description: "admin is not the auditor" });
    check("admin cannot observe for the named auditor (403)", r.status === 403, r.status);
    r = await cAud.post(`${AU}/sessions/${sid}/observations`, { title: "Wrong voucher", description: "points to B", journalEntryId: jeB.id });
    check("observation on B's voucher (404)", r.status === 404, r.status);
    r = await cAud.post(`${AU}/sessions/${sid}/observations`, {
      title: "Electricity bill without approval",
      description: "No committee approval on record",
      severity: "high",
      journalEntryId: jeA.id,
    });
    check("auditor raises an observation", r.status === 201 && r.body.observation?.observationNumber === 1, r.body);
    const oid = r.body.observation?.id as string;
    r = await cB.get(`${AU}/observations/${oid}`);
    check("society B: A's observation 404", r.status === 404, r.status);
    r = await cB.post(`${AU}/observations/${oid}/respond`, { response: "fake" });
    check("society B admin cannot respond (404)", r.status === 404, r.status);
    r = await cAudB.post(`${AU}/observations/${oid}/verify`, { decision: "accept" });
    check("B's auditor cannot verify A's observation (404)", r.status === 404, r.status);
    r = await cView.post(`${AU}/observations/${oid}/respond`, { response: "fake" });
    check("viewer cannot respond (403)", r.status === 403, r.status);
    r = await cTreas.post(`${AU}/observations/${oid}/respond`, { response: "Approval minuted on 12 June" });
    check("secretary responds", r.status === 200 && r.body.observation?.rectificationStatus === "in_review", r.body);
    const ev = await cTreas.post(`${AU}/sessions/${sid}/documents`, upload({ category: "rectification_evidence", observationId: oid }, PDF, "minutes.pdf"));
    check("secretary uploads evidence", ev.status === 201, ev.body);
    r = await cAud.post(`${AU}/observations/${oid}/verify`, { decision: "accept" });
    check("auditor accepts", r.status === 200 && r.body.observation?.rectificationStatus === "rectified", r.body);
    r = await cAud.get(`${AU}/observations/${oid}`);
    check("history", r.status === 200 && r.body.events?.map((e: Json) => e.event).join(",") === "raised,responded,accepted", r.body.events);

    const up = await cAud.post(`${AU}/sessions/${sid}/documents`, upload({ category: "final_report" }, PDF, "Final report.pdf"));
    check("auditor uploads the final report", up.status === 201, up.body);
    const docId = up.body.document?.id as string;
    r = await cAud.post(`${AU}/sessions/${sid}/documents`, upload({ category: "other" }, enc("MZ\x90\x00 binary"), "evil.pdf"));
    check("non-document content refused (415)", r.status === 415, r.status);
    r = await cAudB.post(`${AU}/sessions/${sid}/documents`, upload({ category: "working_paper" }, PDF, "x.pdf"));
    check("B's auditor cannot upload to A's audit (404)", r.status === 404, r.status);
    r = await cTreas.get(`${AU}/documents/${docId}`);
    check("A's staff download it", r.status === 200 && r.headers.get("content-type") === "application/pdf", r.status);
    r = await cB.get(`${AU}/documents/${docId}`);
    check("society B: A's document 404", r.status === 404, r.status);
    r = await cB.del(`${AU}/documents/${docId}`);
    check("society B cannot delete A's document (404)", r.status === 404, r.status);
    r = await cTreas.del(`${AU}/documents/${docId}`);
    check("non-uploader without audit.manage cannot delete (403)", r.status === 403, r.status);
    r = await cB.get(`${R}/audit-observations?sessionId=${sid}`);
    check("society B: observations report has none of A's", r.status === 200 && r.body.data?.rows?.length === 0, r.body.data);
    r = await cAud.get(`${R}/audit-observations?financialYearId=${fy1.id}&format=pdf`);
    check("auditor: observations report PDF", r.status === 200 && new TextDecoder().decode(r.bytes?.slice(0, 5)) === "%PDF-", r.status);

    r = await cAud.post(`${AU}/sessions/${sid}/status`, { action: "close" });
    check("auditor cannot close the audit (403)", r.status === 403, r.status);
    r = await cAud.post(`${AU}/sessions/${sid}/status`, { action: "submit" });
    check("auditor submits", r.status === 200 && r.body.session?.status === "submitted", r.body);
    r = await cA.post(`${AU}/sessions/${sid}/status`, { action: "close" });
    check("admin closes the audit", r.status === 200 && r.body.session?.status === "closed", r.body);
    r = await cA.post(`${AU}/sessions/${sid}/documents`, upload({ category: "other" }, PDF, "late.pdf"));
    check("closed audit: upload refused (409)", r.status === 409, r.status);
    r = await cA.del(`${AU}/documents/${docId}`);
    check("closed audit: delete refused (409)", r.status === 409, r.status);
    r = await cA.get(`${AU}/sessions/${sid}`);
    check("audit detail", r.status === 200 && r.body.observations?.length === 1 && r.body.documents?.length === 1, r.body);

    const logs = await db.execute(sql`
      SELECT action FROM audit_logs WHERE society_id = ${socA.id} AND (action LIKE 'audit.%' OR action LIKE 'accounting.year.%')`);
    const actions = new Set((logs.rows as Array<{ action: string }>).map((x) => x.action));
    for (const a of ["accounting.year.close", "accounting.year.reopen", "audit.session.create", "audit.observation.raise", "audit.observation.respond", "audit.observation.accept", "audit.document.upload", "audit.session.submit", "audit.session.close"]) {
      check(`audit trail: ${a}`, actions.has(a), [...actions]);
    }
    const leak = await db.execute(sql`SELECT COUNT(*)::int AS n FROM audit_logs WHERE society_id = ${socB.id} AND action LIKE 'audit.%'`);
    check("nothing of A's audit was logged against B", Number((leak.rows[0] as { n: number }).n) === 0, leak.rows);
  } finally {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM audit_observation_events WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM audit_observations WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM audit_sessions WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM attachments WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM year_closings WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM societies WHERE id = ${id}`);
      }
    });
    if (ids.users.length) await db.delete(users).where(inArray(users.id, ids.users));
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
