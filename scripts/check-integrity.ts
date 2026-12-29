/**
 * Financial integrity and tenant-isolation check (read-only).
 *
 *   npm run check:integrity            all societies
 *   npm run check:integrity -- <id>    one society
 *
 * Runs inside a READ ONLY transaction, so it can never change data. Exits 1 when any check finds
 * a problem (run it after deployments, restores and data migrations; see docs/deployment.md).
 */
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

export interface CheckResult {
  name: string;
  description: string;
  problems: number;
  samples: unknown[];
}

export async function runIntegrityChecks(societyId?: string): Promise<CheckResult[]> {
  const { db } = await import("../db");
  const { sql } = await import("drizzle-orm");
  const only = (col: string) => (societyId ? sql`AND ${sql.raw(col)} = ${societyId}` : sql``);

  const checks: Array<{ name: string; description: string; query: ReturnType<typeof sql> }> = [
    {
      name: "unbalanced_entries",
      description: "Every journal entry has at least two lines and equal debits and credits",
      query: sql`
        SELECT je.society_id, je.id, je.voucher_series, je.voucher_number,
               COALESCE(sum(jl.debit), 0) AS debit, COALESCE(sum(jl.credit), 0) AS credit, count(jl.id) AS lines
        FROM journal_entries je LEFT JOIN journal_lines jl ON jl.society_id = je.society_id AND jl.journal_entry_id = je.id
        WHERE true ${only("je.society_id")}
        GROUP BY je.society_id, je.id
        HAVING COALESCE(sum(jl.debit), 0) <> COALESCE(sum(jl.credit), 0) OR count(jl.id) < 2`,
    },
    {
      name: "trial_balance",
      description: "Each society's ledger totals tally (total debits = total credits) per financial year",
      query: sql`
        SELECT je.society_id, je.financial_year_id, sum(jl.debit) AS debit, sum(jl.credit) AS credit
        FROM journal_lines jl JOIN journal_entries je ON je.society_id = jl.society_id AND je.id = jl.journal_entry_id
        WHERE true ${only("je.society_id")}
        GROUP BY je.society_id, je.financial_year_id
        HAVING sum(jl.debit) <> sum(jl.credit)`,
    },
    {
      name: "line_dates",
      description: "Journal lines carry their entry's date",
      query: sql`
        SELECT jl.society_id, jl.journal_entry_id, jl.id, jl.entry_date AS line_date, je.entry_date
        FROM journal_lines jl JOIN journal_entries je ON je.society_id = jl.society_id AND je.id = jl.journal_entry_id
        WHERE jl.entry_date <> je.entry_date ${only("jl.society_id")}`,
    },
    {
      name: "entry_in_financial_year",
      description: "Each entry's date falls inside its financial year",
      query: sql`
        SELECT je.society_id, je.id, je.entry_date, fy.label, fy.start_date, fy.end_date
        FROM journal_entries je JOIN financial_years fy ON fy.society_id = je.society_id AND fy.id = je.financial_year_id
        WHERE (je.entry_date < fy.start_date OR je.entry_date > fy.end_date) ${only("je.society_id")}`,
    },
    {
      name: "duplicate_vouchers",
      description: "Voucher numbers are unique per society and series",
      query: sql`
        SELECT society_id, voucher_series, voucher_number, count(*) AS n FROM journal_entries
        WHERE voucher_number IS NOT NULL ${only("society_id")}
        GROUP BY society_id, voucher_series, voucher_number HAVING count(*) > 1`,
    },
    {
      name: "posted_demands_have_entries",
      description: "Posted maintenance demands are journalised",
      query: sql`
        SELECT society_id, id, demand_number FROM maintenance_demands
        WHERE status = 'posted' AND journal_entry_id IS NULL ${only("society_id")}`,
    },
    {
      name: "approved_payments_have_entries",
      description: "Approved resident payments are journalised and receipted",
      query: sql`
        SELECT p.society_id, p.id, p.amount, p.journal_entry_id, r.id AS receipt_id
        FROM payments p LEFT JOIN receipts r ON r.society_id = p.society_id AND r.payment_id = p.id AND r.status = 'issued'
        WHERE p.status = 'approved' AND (p.journal_entry_id IS NULL OR r.id IS NULL) ${only("p.society_id")}`,
    },
    {
      name: "receipt_amounts",
      description: "Issued receipts match their payment's amount and flat",
      query: sql`
        SELECT r.society_id, r.id, r.receipt_number, r.amount, p.amount AS payment_amount
        FROM receipts r JOIN payments p ON p.society_id = r.society_id AND p.id = r.payment_id
        WHERE r.status = 'issued' AND (r.amount <> p.amount OR r.flat_id <> p.flat_id) ${only("r.society_id")}`,
    },
    {
      name: "payment_over_allocation",
      description: "A payment's live allocations never exceed the payment (plus its full-year discount)",
      query: sql`
        SELECT p.society_id, p.id, p.amount, sum(a.allocated_amount) AS allocated
        FROM payments p JOIN payment_allocations a ON a.society_id = p.society_id AND a.payment_id = p.id AND a.reversed_at IS NULL
        WHERE true ${only("p.society_id")}
        GROUP BY p.society_id, p.id HAVING sum(a.allocated_amount) > payment_capacity(p.society_id, p.id)`,
    },
    {
      name: "overlapping_bills",
      description: "No month of a flat is covered by two live regular bills",
      query: sql`
        SELECT a.society_id, a.flat_id, a.demand_number, b.demand_number AS other
        FROM maintenance_demands a JOIN maintenance_demands b
          ON b.society_id = a.society_id AND b.flat_id = a.flat_id AND b.id > a.id
         AND b.status <> 'cancelled' AND b.demand_type = 'regular'
         AND a.billing_year * 12 + a.billing_month < b.billing_year * 12 + b.billing_month + b.period_months
         AND b.billing_year * 12 + b.billing_month < a.billing_year * 12 + a.billing_month + a.period_months
        WHERE a.status <> 'cancelled' AND a.demand_type = 'regular' ${only("a.society_id")}`,
    },
    {
      name: "year_discounts",
      description: "Full-year discounts belong to the flat that paid, are journalised, and end with their payment",
      query: sql`
        SELECT d.society_id, d.id, d.amount, p.status AS payment_status, je.status AS entry_status
        FROM maintenance_year_discounts d
        JOIN payments p ON p.society_id = d.society_id AND p.id = d.payment_id
        JOIN journal_entries je ON je.society_id = d.society_id AND je.id = d.journal_entry_id
        WHERE (p.flat_id <> d.flat_id
           OR (d.reversed_at IS NULL AND (p.status <> 'approved' OR je.status <> 'posted'))
           OR (d.reversed_at IS NOT NULL AND je.status <> 'reversed')) ${only("d.society_id")}`,
    },
    {
      name: "late_penalties",
      description: "A bill's late penalty equals its live penalty records, of the same flat, each journalised",
      query: sql`
        SELECT d.society_id, d.id, d.demand_number, d.penalty_amount, COALESCE(sum(p.amount) FILTER (WHERE p.waived_at IS NULL), 0) AS recorded
        FROM maintenance_demands d
        LEFT JOIN maintenance_late_penalties p ON p.society_id = d.society_id AND p.demand_id = d.id
        LEFT JOIN journal_entries je ON je.society_id = p.society_id AND je.id = p.journal_entry_id
        WHERE true ${only("d.society_id")}
        GROUP BY d.society_id, d.id
        HAVING d.penalty_amount <> COALESCE(sum(p.amount) FILTER (WHERE p.waived_at IS NULL), 0)
            OR bool_or(p.id IS NOT NULL AND (p.flat_id <> d.flat_id OR je.status <> 'posted'))`,
    },
    {
      name: "demand_over_collection",
      description: "A demand never collects more than its total",
      query: sql`
        SELECT d.society_id, d.id, d.demand_number, d.total_amount, sum(a.allocated_amount) AS collected
        FROM maintenance_demands d JOIN payment_allocations a ON a.society_id = d.society_id AND a.demand_id = d.id AND a.reversed_at IS NULL
        WHERE true ${only("d.society_id")}
        GROUP BY d.society_id, d.id HAVING sum(a.allocated_amount) > d.total_amount`,
    },
    {
      name: "vendor_payment_over_allocation",
      description: "A vendor payment's live allocations never exceed the payment",
      query: sql`
        SELECT v.society_id, v.id, v.payment_number, v.amount, sum(a.amount) AS allocated
        FROM vendor_payments v JOIN vendor_payment_allocations a ON a.society_id = v.society_id AND a.vendor_payment_id = v.id AND a.reversed_at IS NULL
        WHERE true ${only("v.society_id")}
        GROUP BY v.society_id, v.id HAVING sum(a.amount) > v.amount`,
    },
    {
      name: "bill_over_payment",
      description: "A bill is never paid beyond its total",
      query: sql`
        SELECT b.society_id, b.id, b.bill_number, b.total_amount, sum(a.amount) AS paid
        FROM bills b JOIN vendor_payment_allocations a ON a.society_id = b.society_id AND a.bill_id = b.id AND a.reversed_at IS NULL
        WHERE true ${only("b.society_id")}
        GROUP BY b.society_id, b.id HAVING sum(a.amount) > b.total_amount`,
    },
    {
      name: "posted_fund_transactions_have_entries",
      description: "Posted fund transactions are journalised",
      query: sql`
        SELECT society_id, id, transaction_number FROM fund_transactions
        WHERE status = 'posted' AND journal_entry_id IS NULL ${only("society_id")}`,
    },
    {
      // Structural, so it ignores the society filter: a foreign key between two tenant tables that
      // does not include society_id could join one society's row to another society's row.
      name: "tenant_scoped_foreign_keys",
      description: "Foreign keys between two society-owned tables always include society_id",
      query: sql`
        SELECT c.conname, c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
        FROM pg_constraint c
        WHERE c.contype = 'f'
          AND c.confrelid <> 'societies'::regclass
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attname = 'society_id' AND NOT a.attisdropped)
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.confrelid AND a.attname = 'society_id' AND NOT a.attisdropped)
          AND NOT EXISTS (
            SELECT 1 FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k
            WHERE a.attname = 'society_id')`,
    },
    {
      name: "complaint_tenant_links",
      description: "Complaints, their history and notifications point only at rows of the same society",
      query: sql`
        SELECT 'notification_user' AS kind, n.society_id, n.id FROM notifications n
        WHERE n.recipient_type = 'staff' AND NOT EXISTS (
          SELECT 1 FROM user_society_roles usr WHERE usr.society_id = n.society_id AND usr.user_id = n.user_id) ${only("n.society_id")}
        UNION ALL
        SELECT 'attachment_entity', a.society_id, a.id FROM attachments a
        WHERE a.entity_type = 'complaint' AND NOT EXISTS (SELECT 1 FROM complaints c WHERE c.society_id = a.society_id AND c.id = a.entity_id) ${only("a.society_id")}
        UNION ALL
        SELECT 'attachment_entity', a.society_id, a.id FROM attachments a
        WHERE a.entity_type = 'notice' AND NOT EXISTS (SELECT 1 FROM notices x WHERE x.society_id = a.society_id AND x.id = a.entity_id) ${only("a.society_id")}`,
    },
  ];

  return db.transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION READ ONLY`);
    const results: CheckResult[] = [];
    for (const c of checks) {
      const res = await tx.execute(c.query);
      results.push({ name: c.name, description: c.description, problems: res.rows.length, samples: res.rows.slice(0, 5) });
    }
    return results;
  });
}

async function main() {
  const societyId = process.argv[2];
  if (societyId && !/^[0-9a-f-]{36}$/i.test(societyId)) {
    console.error("Usage: npm run check:integrity -- [societyId]");
    process.exit(2);
  }
  const started = Date.now();
  const results = await runIntegrityChecks(societyId);
  let failed = 0;
  for (const r of results) {
    if (r.problems) failed++;
    console.log(`${r.problems ? "✗" : "✓"} ${r.name.padEnd(40)} ${r.problems ? `${r.problems} problem(s)` : "ok"}  — ${r.description}`);
    for (const s of r.samples) console.log("    ", JSON.stringify(s));
  }
  console.log(`\n${failed ? `✗ ${failed} check(s) failed` : "✓ All integrity checks passed"} (${results.length} checks, ${Date.now() - started} ms${societyId ? `, society ${societyId}` : ", all societies"})`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && /check-integrity\.ts$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error("Integrity check failed to run:", e instanceof Error ? e.message : e);
    process.exit(2);
  });
}
