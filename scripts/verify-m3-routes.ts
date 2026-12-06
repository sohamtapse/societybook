/**
 * Live HTTP verification of every Milestone 3 accounting route against a running dev server.
 *   npx tsx scripts/verify-m3-routes.ts [baseUrl]
 * Creates two throw-away societies + users, exercises auth, RBAC, tenant isolation,
 * validation and the happy paths of each route, then removes everything it created.
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) {
  process.loadEnvFile(".env.local");
}

import { eq, or, sql } from "drizzle-orm";
import { db } from "../db";
import {
  societies,
  societyLimits,
  societySettings,
  societyRoles,
  userSocietyRoles,
  users,
  flats,
  permissions,
  rolePermissions,
} from "../db/schema";
import { hashPassword } from "../lib/auth/password";
import { provisionFlatPortalAccount } from "../lib/services/provisioning";

const BASE = process.argv[2] ?? "http://localhost:3000";
const PASSWORD = "VerifyPass123!x";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
interface Res {
  status: number;
  body: Json;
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
    console.log(`  ✗ ${name}${detail !== undefined ? "  -> " + JSON.stringify(detail).slice(0, 300) : ""}`);
  }
}

class Client {
  cookie = "";
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
    const r = await fetch(BASE + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json: Json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: r.status, body: json };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.req("POST", p, b ?? {}, h);
  patch = (p: string, b: unknown) => this.req("PATCH", p, b);

  async login(path: string, payload: Json) {
    const r = await fetch(BASE + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const setCookies = r.headers.getSetCookie();
    this.cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    if (r.status !== 200) throw new Error(`login failed ${r.status}: ${await r.text()}`);
  }
}

const A = "/api/admin/accounting";
const UUID0 = "00000000-0000-4000-8000-000000000000";

async function main() {
  const stamp = Date.now();
  const ids: { societies: string[]; users: string[] } = { societies: [], users: [] };

  // ------------------------------------------------------------------ fixtures
  const mkSociety = async (tag: string) => {
    const [s] = await db
      .insert(societies)
      .values({ code: `V3${tag}_${stamp}`, name: `Verify ${tag}`, status: "active" })
      .returning();
    await db.insert(societyLimits).values({ societyId: s.id, maxFlats: 50, maxUsers: 20 });
    await db.insert(societySettings).values({ societyId: s.id });
    ids.societies.push(s.id);
    return s;
  };
  const mkUser = async (tag: string) => {
    const [u] = await db
      .insert(users)
      .values({
        email: `v3_${tag.toLowerCase()}_${stamp}@test.internal`,
        fullName: `Verify ${tag}`,
        passwordHash: await hashPassword(PASSWORD),
        status: "active",
      })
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

  const socA = await mkSociety("A");
  const socB = await mkSociety("B");
  const adminA = await mkUser("adminA");
  const viewerA = await mkUser("viewerA");
  const adminB = await mkUser("adminB");
  await grant(socA.id, adminA.id, "Admin", true, []);
  await grant(socA.id, viewerA.id, "Viewer", false, ["accounting.view"]);
  await grant(socB.id, adminB.id, "Admin", true, []);

  const [flatA] = await db.insert(flats).values({ societyId: socA.id, flatNumber: "A-101", status: "occupied" }).returning();
  const [flatB] = await db.insert(flats).values({ societyId: socB.id, flatNumber: "B-101", status: "occupied" }).returning();
  const portal = await db.transaction((tx) =>
    provisionFlatPortalAccount(tx, {
      societyId: socA.id,
      flatId: flatA.id,
      societyCode: socA.code,
      flatNumber: "A-101",
    })
  );

  try {
    const anon = new Client();
    const cA = new Client();
    const cViewer = new Client();
    const cB = new Client();
    const cRes = new Client();
    await cA.login("/api/auth/login", { email: adminA.email, password: PASSWORD });
    await cViewer.login("/api/auth/login", { email: viewerA.email, password: PASSWORD });
    await cB.login("/api/auth/login", { email: adminB.email, password: PASSWORD });
    await cRes.login("/api/auth/resident-login", {
      username: portal.account.username,
      password: portal.temporaryPassword,
    });

    // ------------------------------------------------------------ 1. authentication matrix
    console.log("\n[1] Authentication: every route rejects anonymous callers (401) and residents (403)");
    const every: Array<[string, string]> = [
      ["POST", `${A}/setup`],
      ["GET", `${A}/accounts`],
      ["POST", `${A}/accounts`],
      ["PATCH", `${A}/accounts/${UUID0}`],
      ["GET", `${A}/financial-years`],
      ["POST", `${A}/financial-years`],
      ["PATCH", `${A}/financial-years/${UUID0}`],
      ["POST", `${A}/periods/${UUID0}/lock`],
      ["GET", `${A}/journals`],
      ["POST", `${A}/journals`],
      ["GET", `${A}/journals/${UUID0}`],
      ["POST", `${A}/journals/${UUID0}/reverse`],
      ["GET", `${A}/trial-balance?asOf=2027-03-31`],
      ["GET", `${A}/ledger?accountId=${UUID0}&to=2027-03-31`],
      ["GET", `${A}/balances?dimension=flat&asOf=2027-03-31`],
      ["GET", `${A}/reconciliation?asOf=2027-03-31`],
      ["GET", `${A}/opening-balances?financialYearId=${UUID0}`],
      ["POST", `${A}/opening-balances`],
      ["GET", `${A}/vendors`],
      ["POST", `${A}/vendors`],
      ["GET", `${A}/funds`],
      ["POST", `${A}/funds`],
    ];
    for (const [m, p] of every) {
      const a = await anon.req(m, p, m === "GET" ? undefined : {});
      check(`anon  ${m.padEnd(5)} ${p.replace(UUID0, ":id").split("?")[0]} -> 401`, a.status === 401, a);
      const r = await cRes.req(m, p, m === "GET" ? undefined : {});
      check(`resident ${m.padEnd(5)} ${p.replace(UUID0, ":id").split("?")[0]} -> 403`, r.status === 403, r);
    }

    // ------------------------------------------------------------ 2. RBAC
    console.log("\n[2] RBAC: view-only staff can read but not write");
    check("viewer GET accounts (no CoA yet) -> 200", (await cViewer.get(`${A}/accounts`)).status === 200);
    for (const [m, p] of every.filter(([m]) => m !== "GET")) {
      const r = await cViewer.req(m, p, {});
      check(`viewer ${m.padEnd(5)} ${p.replace(UUID0, ":id")} -> 403`, r.status === 403, r);
    }

    // ------------------------------------------------------------ 3. setup
    console.log("\n[3] Setup, chart of accounts, financial years");
    const setup = await cA.post(`${A}/setup`, { startYear: 2026 });
    check("POST setup -> 201 with seeded CoA + FY 2026-27", setup.status === 201 && setup.body.chartOfAccounts?.created > 20 && setup.body.financialYear?.label === "2026-27", setup);
    const setup2 = await cA.post(`${A}/setup`, { startYear: 2026 });
    check("POST setup again is idempotent (created 0, no 2nd FY)", setup2.status === 201 && setup2.body.chartOfAccounts.created === 0 && setup2.body.financialYear === null, setup2.body);
    check("POST setup with bad year -> 400", (await cA.post(`${A}/setup`, { startYear: 1800 })).status === 400);

    const accList = await cA.get(`${A}/accounts`);
    check("GET accounts -> 200 and has accounts", accList.status === 200 && accList.body.accounts.length > 20);
    const byKey = (k: string) => accList.body.accounts.find((a: Json) => a.systemKey === k)?.id as string;
    const bank = byKey("bank");
    const income = byKey("maintenance_income");
    const receivable = byKey("maintenance_receivable");
    const creditors = byKey("sundry_creditors");
    const sinking = byKey("sinking_fund");
    const expense = accList.body.accounts.find((a: Json) => a.code === "5101").id;
    const groupAcc = accList.body.accounts.find((a: Json) => a.code === "1000").id;

    const newAcc = await cA.post(`${A}/accounts`, { code: "5300", name: "Lift AMC", accountType: "expense", parentAccountId: accList.body.accounts.find((a: Json) => a.code === "5000").id });
    check("POST accounts -> 201", newAcc.status === 201 && newAcc.body.account.code === "5300", newAcc);
    check("POST accounts duplicate code -> 409", (await cA.post(`${A}/accounts`, { code: "5300", name: "dup", accountType: "expense" })).status === 409);
    check("POST accounts invalid type -> 400", (await cA.post(`${A}/accounts`, { code: "5301", name: "x", accountType: "nonsense" })).status === 400);
    check("POST accounts type mismatch with parent -> 422", (await cA.post(`${A}/accounts`, { code: "5302", name: "x", accountType: "income", parentAccountId: groupAcc })).status === 422);
    const patched = await cA.patch(`${A}/accounts/${newAcc.body.account.id}`, { name: "Lift AMC Charges" });
    check("PATCH account rename -> 200", patched.status === 200 && patched.body.account.name === "Lift AMC Charges", patched);
    check("PATCH system account deactivate -> 422", (await cA.patch(`${A}/accounts/${receivable}`, { isActive: false })).status === 422);
    check("PATCH empty body -> 400", (await cA.patch(`${A}/accounts/${newAcc.body.account.id}`, {})).status === 400);
    check("PATCH bad uuid -> 400", (await cA.patch(`${A}/accounts/not-a-uuid`, { name: "x" })).status === 400);
    check("PATCH unknown account -> 404", (await cA.patch(`${A}/accounts/${UUID0}`, { name: "x" })).status === 404);
    check("viewer GET accounts after seed -> 200", (await cViewer.get(`${A}/accounts`)).status === 200);

    const fys = await cA.get(`${A}/financial-years`);
    check("GET financial-years -> 1 year w/ 12 periods", fys.status === 200 && fys.body.financialYears.length === 1 && fys.body.financialYears[0].periods.length === 12, fys.body);
    const fyId = fys.body.financialYears[0].id as string;
    const periods = fys.body.financialYears[0].periods as Json[];
    check("POST financial-years overlap -> 409", (await cA.post(`${A}/financial-years`, { startYear: 2026 })).status === 409);
    const fy2 = await cA.post(`${A}/financial-years`, { startYear: 2027 });
    check("POST financial-years next year -> 201", fy2.status === 201 && fy2.body.financialYear.label === "2027-28", fy2.body);
    check("PATCH financial-year set current -> 200", (await cA.patch(`${A}/financial-years/${fy2.body.financialYear.id}`, { isCurrent: true })).status === 200);
    check("PATCH financial-year back to first -> 200", (await cA.patch(`${A}/financial-years/${fyId}`, { isCurrent: true })).status === 200);
    check("PATCH financial-year unknown -> 404", (await cA.patch(`${A}/financial-years/${UUID0}`, { isCurrent: true })).status === 404);
    check("PATCH financial-year bad body -> 400", (await cA.patch(`${A}/financial-years/${fyId}`, { isCurrent: false })).status === 400);

    // ------------------------------------------------------------ 4. vendors / funds
    console.log("\n[4] Vendors and funds (subledger dimensions)");
    const vendor = await cA.post(`${A}/vendors`, { code: "elec1", name: "Raju Electricals", gstin: "27ABCDE1234F1Z5" });
    check("POST vendors -> 201 (code upper-cased)", vendor.status === 201 && vendor.body.vendor.code === "ELEC1", vendor);
    check("POST vendors duplicate -> 409", (await cA.post(`${A}/vendors`, { code: "ELEC1", name: "dup" })).status === 409);
    check("POST vendors bad code -> 400", (await cA.post(`${A}/vendors`, { code: "bad code!", name: "x" })).status === 400);
    check("GET vendors -> 1 vendor", (await cA.get(`${A}/vendors`)).body.vendors?.length === 1);
    check("tenant B sees no vendors of A", (await cB.get(`${A}/vendors`)).body.vendors?.length === 0);

    const fund = await cA.post(`${A}/funds`, { code: "sink", name: "Sinking Fund", fundType: "sinking", controlAccountId: sinking });
    check("POST funds -> 201", fund.status === 201 && fund.body.fund.code === "SINK", fund);
    check("POST funds with non-fund account -> 422", (await cA.post(`${A}/funds`, { code: "BAD", name: "x", fundType: "other", controlAccountId: bank })).status === 422);
    check("POST funds with unknown account -> 422", (await cA.post(`${A}/funds`, { code: "BAD2", name: "x", fundType: "other", controlAccountId: UUID0 })).status === 422);
    check("POST funds invalid fundType -> 400", (await cA.post(`${A}/funds`, { code: "BAD3", name: "x", fundType: "weird", controlAccountId: sinking })).status === 400);
    check("GET funds -> 1 fund", (await cA.get(`${A}/funds`)).body.funds?.length === 1);

    // ------------------------------------------------------------ 5. journals
    console.log("\n[5] Journals: post, idempotency, validation, tenant isolation, reversal");
    const idem = `verify-${stamp}`;
    const demand = {
      entryDate: "2026-07-01",
      description: "July maintenance A-101",
      lines: [
        { accountId: receivable, debit: "3000.00", flatId: flatA.id },
        { accountId: income, credit: "3000.00" },
      ],
    };
    const j1 = await cA.post(`${A}/journals`, demand, { "idempotency-key": idem });
    check("POST journals -> 201 with voucher", j1.status === 201 && /^JV\/2026-27\/\d{5}$/.test(j1.body.entry?.voucherNumber), j1);
    check("journal society is the session's society (not client-chosen)", j1.body.entry?.societyId === socA.id);
    const j1b = await cA.post(`${A}/journals`, demand, { "idempotency-key": idem });
    check("POST journals same Idempotency-Key -> 200 replay, same entry", j1b.status === 200 && j1b.body.idempotentReplay === true && j1b.body.entry.id === j1.body.entry.id, j1b);
    const j1c = await cA.post(`${A}/journals`, { ...demand, lines: [{ ...demand.lines[0], debit: "3001.00" }, { ...demand.lines[1], credit: "3001.00" }] }, { "idempotency-key": idem });
    check("POST journals same key, different content -> 409", j1c.status === 409 && j1c.body.code === "IDEMPOTENCY_CONFLICT", j1c);

    const spoof = await cA.post(`${A}/journals`, { ...demand, societyId: socB.id, description: "spoof attempt" });
    check("POST journals ignores client societyId", spoof.status === 201 && spoof.body.entry.societyId === socA.id, spoof);

    check("POST journals unbalanced -> 422", (await cA.post(`${A}/journals`, { ...demand, lines: [demand.lines[0], { accountId: income, credit: "2999.99" }] })).status === 422);
    check("POST journals missing flat dimension -> 422", (await cA.post(`${A}/journals`, { ...demand, lines: [{ accountId: receivable, debit: "10" }, { accountId: income, credit: "10" }] })).status === 422);
    check("POST journals 3 decimals -> 400", (await cA.post(`${A}/journals`, { ...demand, lines: [{ accountId: bank, debit: "1.001" }, { accountId: income, credit: "1.001" }] })).status === 400);
    check("POST journals single line -> 400", (await cA.post(`${A}/journals`, { ...demand, lines: [demand.lines[0]] })).status === 400);
    check("POST journals bad date -> 400", (await cA.post(`${A}/journals`, { ...demand, entryDate: "2026-13-45" })).status === 400);
    check("POST journals date outside any FY -> 422", (await cA.post(`${A}/journals`, { ...demand, entryDate: "2040-01-01" })).status === 422);
    check("POST journals group account -> 422", (await cA.post(`${A}/journals`, { ...demand, lines: [{ accountId: groupAcc, debit: "5" }, { accountId: bank, credit: "5" }] })).status === 422);
    check("POST journals malformed JSON -> 400", (await cA.req("POST", `${A}/journals`, undefined, { "content-type": "application/json" })).status === 400);
    check("POST journals other society's flat -> 422", (await cA.post(`${A}/journals`, { ...demand, lines: [{ accountId: receivable, debit: "5", flatId: flatB.id }, { accountId: income, credit: "5" }] })).status === 422);

    // vendor + fund dimension postings
    const bill = await cA.post(`${A}/journals`, {
      entryDate: "2026-07-06",
      description: "Electrician bill",
      lines: [
        { accountId: expense, debit: "5000.00" },
        { accountId: creditors, credit: "5000.00", vendorId: vendor.body.vendor.id },
      ],
    });
    check("POST journals vendor-dimension -> 201", bill.status === 201, bill);
    const contribution = await cA.post(`${A}/journals`, {
      entryDate: "2026-07-21",
      description: "Sinking contribution",
      lines: [
        { accountId: bank, debit: "800.00" },
        { accountId: sinking, credit: "800.00", fundId: fund.body.fund.id },
      ],
    });
    check("POST journals fund-dimension -> 201", contribution.status === 201, contribution);

    const list = await cA.get(`${A}/journals?from=2026-07-01&to=2026-07-31&withLines=true&limit=2`);
    check("GET journals filtered/paged -> 200", list.status === 200 && list.body.entries.length === 2 && list.body.total >= 4 && list.body.entries[0].lines?.length >= 2, list.body.total);
    check("GET journals bad date -> 400", (await cA.get(`${A}/journals?from=nope`)).status === 400);
    check("GET journals bad status -> 400", (await cA.get(`${A}/journals?status=weird`)).status === 400);
    check("viewer GET journals -> 200", (await cViewer.get(`${A}/journals`)).status === 200);
    check("viewer POST journals -> 403", (await cViewer.post(`${A}/journals`, demand)).status === 403);

    const one = await cA.get(`${A}/journals/${j1.body.entry.id}`);
    check("GET journals/:id -> 200 with lines", one.status === 200 && one.body.entry.lines.length === 2, one);
    check("GET journals/:id of another society -> 404", (await cB.get(`${A}/journals/${j1.body.entry.id}`)).status === 404);
    check("GET journals/:id unknown -> 404", (await cA.get(`${A}/journals/${UUID0}`)).status === 404);
    check("GET journals/:id bad uuid -> 400", (await cA.get(`${A}/journals/xyz`)).status === 400);

    // reversal
    check("reverse without reason -> 400", (await cA.post(`${A}/journals/${j1.body.entry.id}/reverse`, {})).status === 400);
    check("reverse by viewer -> 403", (await cViewer.post(`${A}/journals/${j1.body.entry.id}/reverse`, { reason: "nope nope" })).status === 403);
    check("reverse by other society -> 404", (await cB.post(`${A}/journals/${j1.body.entry.id}/reverse`, { reason: "hostile" })).status === 404);
    check("reverse before original date -> 422", (await cA.post(`${A}/journals/${j1.body.entry.id}/reverse`, { reason: "too early", reversalDate: "2026-06-01" })).status === 422);
    const rev = await cA.post(`${A}/journals/${j1.body.entry.id}/reverse`, { reason: "posted in error", reversalDate: "2026-07-02" });
    check("POST reverse -> 201 mirror entry", rev.status === 201 && rev.body.reversal.sourceType === "reversal" && rev.body.reversal.lines[0].credit === "3000.00" && rev.body.reversal.lines[0].flatId === flatA.id, rev);
    check("reverse again -> 409", (await cA.post(`${A}/journals/${j1.body.entry.id}/reverse`, { reason: "second try" })).status === 409);
    check("reverse the reversal -> 422", (await cA.post(`${A}/journals/${rev.body.reversal?.id}/reverse`, { reason: "undo it" })).status === 422);
    check("original now status=reversed", (await cA.get(`${A}/journals/${j1.body.entry.id}`)).body.entry.status === "reversed");

    // ------------------------------------------------------------ 6. period locks
    console.log("\n[6] Period locking");
    const aug = periods.find((p) => p.periodNumber === 5)!;
    check("lock period by viewer -> 403", (await cViewer.post(`${A}/periods/${aug.id}/lock`, { locked: true })).status === 403);
    check("lock period by other society -> 404", (await cB.post(`${A}/periods/${aug.id}/lock`, { locked: true })).status === 404);
    check("lock period bad body -> 400", (await cA.post(`${A}/periods/${aug.id}/lock`, { locked: "yes" })).status === 400);
    const lock = await cA.post(`${A}/periods/${aug.id}/lock`, { locked: true });
    check("lock period -> 200", lock.status === 200 && lock.body.period.isLocked === true, lock);
    const augEntry = { entryDate: "2026-08-10", description: "aug", lines: [{ accountId: bank, debit: "10" }, { accountId: income, credit: "10" }] };
    const blocked = await cA.post(`${A}/journals`, augEntry);
    check("posting into locked period -> 422 PERIOD_LOCKED", blocked.status === 422 && blocked.body.code === "PERIOD_LOCKED", blocked);
    check("unlock period -> 200", (await cA.post(`${A}/periods/${aug.id}/lock`, { locked: false })).body.period?.isLocked === false);
    check("posting after unlock -> 201", (await cA.post(`${A}/journals`, augEntry)).status === 201);

    // ------------------------------------------------------------ 7. reports
    console.log("\n[7] Reports derived from journal lines");
    const tb = await cA.get(`${A}/trial-balance?asOf=2027-03-31`);
    check("GET trial-balance -> 200 and balanced", tb.status === 200 && tb.body.isBalanced === true && tb.body.rows.length > 0, tb.body.totals);
    check("GET trial-balance period split -> 200", (await cA.get(`${A}/trial-balance?asOf=2027-03-31&from=2026-07-01`)).body.isBalanced === true);
    check("GET trial-balance missing asOf -> 400", (await cA.get(`${A}/trial-balance`)).status === 400);
    check("GET trial-balance bad date -> 400", (await cA.get(`${A}/trial-balance?asOf=2027-02-31`)).status === 400);
    check("tenant B trial-balance is empty (no leakage)", (await cB.get(`${A}/trial-balance?asOf=2027-03-31`)).body.rows?.length === 0);

    const gl = await cA.get(`${A}/ledger?accountId=${bank}&to=2027-03-31`);
    check("GET ledger (general ledger by account) -> 200", gl.status === 200 && gl.body.lines.length >= 2, gl.body);
    const fl = await cA.get(`${A}/ledger?flatId=${flatA.id}&accountId=${receivable}&to=2027-03-31`);
    check("GET ledger (flat ledger) nets to 3000 after reversal+spoof", fl.status === 200 && fl.body.closing?.amount === "3000.00" && fl.body.closing?.side === "Dr", fl.body.closing);
    const vl = await cA.get(`${A}/ledger?vendorId=${vendor.body.vendor.id}&to=2027-03-31`);
    check("GET ledger (vendor ledger) = 5000 Cr", vl.body.closing?.amount === "5000.00" && vl.body.closing?.side === "Cr", vl.body.closing);
    const fnl = await cA.get(`${A}/ledger?fundId=${fund.body.fund.id}&to=2027-03-31`);
    check("GET ledger (fund ledger) = 800 Cr", fnl.body.closing?.amount === "800.00" && fnl.body.closing?.side === "Cr", fnl.body.closing);
    check("GET ledger without any filter -> 400", (await cA.get(`${A}/ledger?to=2027-03-31`)).status === 400);
    check("GET ledger missing 'to' -> 400", (await cA.get(`${A}/ledger?accountId=${bank}`)).status === 400);
    check("GET ledger other society's account -> empty", (await cB.get(`${A}/ledger?accountId=${bank}&to=2027-03-31`)).body.lines?.length === 0);

    const bal = await cA.get(`${A}/balances?dimension=flat&asOf=2027-03-31&accountId=${receivable}`);
    check("GET balances flat-wise outstanding", bal.status === 200 && bal.body.rows.find((r: Json) => r.id === flatA.id)?.balance === "3000.00", bal.body.rows);
    check("GET balances vendor-wise", (await cA.get(`${A}/balances?dimension=vendor&asOf=2027-03-31`)).body.rows?.[0]?.balance === "5000.00");
    check("GET balances fund-wise", (await cA.get(`${A}/balances?dimension=fund&asOf=2027-03-31`)).body.rows?.[0]?.balance === "800.00");
    check("GET balances invalid dimension -> 400", (await cA.get(`${A}/balances?dimension=resident&asOf=2027-03-31`)).status === 400);
    check("GET balances other society -> empty", (await cB.get(`${A}/balances?dimension=flat&asOf=2027-03-31`)).body.rows?.length === 0);

    const rec = await cA.get(`${A}/reconciliation?asOf=2027-03-31`);
    check("GET reconciliation -> all control accounts reconciled + integrity ok", rec.status === 200 && rec.body.control.allReconciled === true && rec.body.integrity.ok === true, rec.body);
    check("GET reconciliation missing asOf -> 400", (await cA.get(`${A}/reconciliation`)).status === 400);

    // ------------------------------------------------------------ 8. opening balances (society B, fresh)
    console.log("\n[8] Opening balances");
    await cB.post(`${A}/setup`, { startYear: 2026 });
    const bFy = (await cB.get(`${A}/financial-years`)).body.financialYears[0].id as string;
    const bAccts = (await cB.get(`${A}/accounts`)).body.accounts as Json[];
    const bBank = bAccts.find((a) => a.systemKey === "bank")?.id as string;
    check("opening: nothing yet", (await cB.get(`${A}/opening-balances?financialYearId=${bFy}`)).body.entries?.length === 0);
    check("opening: bad uuid -> 400", (await cB.get(`${A}/opening-balances?financialYearId=zzz`)).status === 400);
    check("opening: unbalanced without autoBalance -> 422", (await cB.post(`${A}/opening-balances`, { financialYearId: bFy, lines: [{ accountId: bBank, debit: "100.00" }], flatDues: [{ flatId: flatB.id, amount: "40.00" }] })).status === 422);
    check("opening: A's flat in B -> 422", (await cB.post(`${A}/opening-balances`, { financialYearId: bFy, flatDues: [{ flatId: flatA.id, amount: "40.00" }], autoBalance: true })).status === 422);
    check("opening: A's FY id from B -> 404", (await cB.post(`${A}/opening-balances`, { financialYearId: fyId, flatDues: [{ flatId: flatB.id, amount: "40.00" }], autoBalance: true })).status === 404);
    const ob = await cB.post(`${A}/opening-balances`, { financialYearId: bFy, lines: [{ accountId: bBank, debit: "10000.00" }], flatDues: [{ flatId: flatB.id, amount: "2500.00" }], autoBalance: true });
    check("POST opening-balances -> 201 with adjustment", ob.status === 201 && ob.body.adjustment === "12500.00 Cr" && ob.body.entry.entryDate === "2026-04-01", ob);
    check("POST opening-balances again -> 409", (await cB.post(`${A}/opening-balances`, { financialYearId: bFy, flatDues: [{ flatId: flatB.id, amount: "1.00" }], autoBalance: true })).status === 409);
    check("GET opening-balances -> 1 entry", (await cB.get(`${A}/opening-balances?financialYearId=${bFy}`)).body.entries?.length === 1);
    check("opening flat-wise due visible in balances", (await cB.get(`${A}/balances?dimension=flat&asOf=2026-04-01`)).body.rows?.[0]?.balance === "2500.00");
    check("A cannot see B's opening entry", (await cA.get(`${A}/opening-balances?financialYearId=${bFy}`)).body.entries?.length === 0);
    check("opening by viewer -> 403", (await cViewer.post(`${A}/opening-balances`, { financialYearId: fyId })).status === 403);

    // society A's ledger must still be untouched by B's activity
    const tbA = await cA.get(`${A}/trial-balance?asOf=2027-03-31`);
    check("A's TB unaffected by B's postings", !tbA.body.rows.some((r: Json) => r.accountId === bBank));
  } finally {
    // ------------------------------------------------------------------ cleanup
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.allow_ledger_purge', 'on', true)`);
      for (const id of ids.societies) {
        await tx.execute(sql`DELETE FROM journal_lines WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM journal_entries WHERE society_id = ${id}`);
        await tx.execute(sql`DELETE FROM voucher_sequences WHERE society_id = ${id}`);
      }
    });
    if (ids.societies.length) {
      await db.delete(societies).where(or(...ids.societies.map((i) => eq(societies.id, i))));
    }
    if (ids.users.length) {
      await db.delete(users).where(or(...ids.users.map((i) => eq(users.id, i))));
    }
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
