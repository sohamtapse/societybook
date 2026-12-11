# SocietyBook Database Schema Reference

This document describes the PostgreSQL / Drizzle ORM schema for **SocietyBook**, hosted on **Neon Lakebase Postgres**.

All schema definitions live under [`db/schema/`](../db/schema/index.ts).

---

## Multi-Tenant Isolation Rules

1. **Tenant Key (`society_id`)**: Every society-owned table includes a non-null `society_id` referencing `societies(id)`.
2. **Composite Unique Constraints**: Parent tables define `UNIQUE (society_id, id)`.
3. **Composite Foreign Keys**: Child tables reference `(society_id, parent_id) -> parent(society_id, id)` so PostgreSQL physically rejects cross-society references (e.g., a Society A payment or journal line cannot reference a Society B flat, vendor, or fund).
4. **Tenant-First Indexes**: Indexes on society-owned tables start with `society_id`.
5. **Financial Precision**: All monetary amounts use `NUMERIC(14, 2)` (never floating point).

---

## 1. Platform Module (`db/schema/platform.ts`)

SaaS operator portal, societies, subscription plans, and platform billing (completely separate from society maintenance payments).

```mermaid
erDiagram
    platform_users ||--o{ platform_user_roles : has
    platform_roles ||--o{ platform_user_roles : assigned_to
    societies ||--|| society_limits : has
    societies ||--o{ subscriptions : subscribes
    plans ||--o{ subscriptions : defines
    subscriptions ||--o{ subscription_invoices : generates
    subscription_invoices ||--o{ subscription_payments : paid_by
```

| Table | Purpose | Key Columns & Constraints |
| --- | --- | --- |
| `platform_users` | SaaS Super Admin / operator accounts | `id`, `email` (unique), `password_hash`, `status`, `credential_version` |
| `platform_roles` | Platform-level roles | `id`, `code` (unique), `name` |
| `platform_user_roles` | Maps `platform_users` to `platform_roles` | `platform_user_id`, `platform_role_id` (unique pair) |
| `plans` | SaaS subscription tiers | `id`, `code` (unique), `billing_cycle`, `price_inr` (>= 0), `max_flats_default`, `max_users_default` |
| `societies` | Tenant societies | `id`, `code` (unique, e.g. `GREENVALLEY`), `name`, `registration_number`, `status` |
| `society_limits` | Enforced flat & user quotas per society | `society_id` (unique), `max_flats` (> 0), `max_users` (> 0) |
| `subscriptions` | Active/past society subscriptions | `society_id`, `plan_id`, `status`, `starts_at`, `expires_at` |
| `subscription_invoices` | SaaS billing invoices | `society_id`, `subscription_id`, `invoice_number` (unique), `total_inr`, `status` |
| `subscription_payments` | SaaS gateway payment records | `society_id`, `invoice_id`, `idempotency_key` (unique), `amount_inr` (> 0) |
| `subscription_webhooks` | Verified payment gateway webhooks | `gateway_name`, `event_id` (unique pair), `signature_verified` |
| `platform_audit_logs` | SaaS operator audit trail | `platform_user_id`, `society_id`, `action`, `entity_type`, `entity_id` |

---

## 2. Authentication & Authorization Module (`db/schema/auth.ts`)

Society Admin/Staff dynamic RBAC and Resident Flat Portal accounts.

```mermaid
erDiagram
    users ||--o{ user_society_roles : holds
    societies ||--o{ society_roles : defines
    society_roles ||--o{ user_society_roles : granted_via
    society_roles ||--o{ role_permissions : has
    permissions ||--o{ role_permissions : mapped_to
    flats ||--o| flat_portal_accounts : has_login
    flat_portal_accounts ||--o{ resident_sessions : opens
    flat_portal_accounts ||--o{ credential_reset_logs : audited_by
```

| Table | Purpose | Key Columns & Constraints |
| --- | --- | --- |
| `users` | Society Admin & Staff identities | `id`, `email` (unique), `password_hash`, `status`, `credential_version` |
| `permissions` | Global permission catalog | `id`, `code` (unique, e.g. `accounting.view`), `module` |
| `society_roles` | Per-society custom roles | `society_id`, `name` (unique per society), `is_system_admin` |
| `role_permissions` | Permissions assigned to a `society_role` | `society_id`, `role_id`, `permission_id` |
| `user_society_roles` | Scopes a user's role to a specific society | `user_id`, `society_id`, `role_id` (unique triple) |
| `flat_portal_accounts` | One portal login per flat (e.g. `GREENVALLEY-A101`) | `society_id`, `flat_id` (unique per society), `username` (globally unique), `password_hash`, `credential_version` |
| `resident_sessions` | Hashed refresh token sessions for residents | `society_id`, `flat_portal_account_id`, `refresh_token_hash`, `revoked_at` |
| `credential_reset_logs` | Audit log for resident credential provisioning/resets | `society_id`, `flat_portal_account_id`, `reset_by_user_id`, `action` |
| `login_attempts` | Rate-limiting / lockout tracking | `account_type`, `identifier`, `succeeded`, `attempted_at` |

---

## 3. Society & Residents Module (`db/schema/society.ts`)

Physical structure, resident profiles, historical occupancies, and society-owned payment channels.

| Table | Purpose | Key Columns & Constraints |
| --- | --- | --- |
| `society_settings` | Financial year, interest, and prefix config | `society_id` (unique), `financial_year_start_month` (default `4`), `overdue_interest_rate_annual` |
| `buildings` | Society buildings | `society_id`, `code` (unique per society), `name` |
| `wings` | Wings within a building | `society_id`, `building_id`, `code` (composite FK to `buildings`) |
| `flats` | Units/flats | `society_id`, `building_id`, `wing_id`, `flat_number`, `area_sq_ft`, `status` |
| `residents` | Owner/tenant profiles (separate from logins) | `society_id`, `full_name`, `email`, `phone`, `is_active` |
| `flat_occupancies` | Historical & multi-owner occupancy records | `society_id`, `flat_id`, `resident_id`, `occupancy_type`, `start_date`, `end_date` |
| `society_bank_accounts` | Society's own bank accounts | `society_id`, `bank_name`, `account_number_masked`, `ifsc_code` |
| `society_payment_methods` | Society's own UPI ID / QR / bank transfer details | `society_id`, `method_type`, `upi_id`, `qr_image_object_key`, `bank_account_id` |

---

## 4. Accounting Engine Module (`db/schema/accounting.ts`)

Double-entry general ledger with **subledger dimensions** (`flat_id`, `vendor_id`, `fund_id`) on `journal_lines`.

```mermaid
erDiagram
    financial_years ||--o{ accounting_periods : contains
    financial_years ||--o{ journal_entries : scopes
    accounting_periods ||--o{ journal_entries : scopes
    journal_entries ||--|{ journal_lines : contains
    chart_of_accounts ||--o{ journal_lines : classifies
    flats ||--o{ journal_lines : flat_subledger
    vendors ||--o{ journal_lines : vendor_subledger
    society_funds ||--o{ journal_lines : fund_subledger
```

| Table | Purpose | Key Columns & Constraints |
| --- | --- | --- |
| `financial_years` | Fiscal years (default Apr 1 – Mar 31) | `society_id`, `label` (unique per society), `start_date < end_date`, `status` |
| `accounting_periods` | Monthly periods with lock flag | `society_id`, `financial_year_id`, `period_number`, `is_locked` |
| `chart_of_accounts` | Society-specific CoA with control flags | `society_id`, `code`, `account_type`, `requires_flat`, `requires_vendor`, `requires_fund` |
| `society_funds` | Sinking, Repairs, Reserve, and custom funds | `society_id`, `code`, `fund_type`, `control_account_id` |
| `vendors` | Suppliers and service providers | `society_id`, `code`, `name`, `gstin`, `pan` |
| `journal_entries` | Immutable posted journal headers | `society_id`, `financial_year_id`, `voucher_series`, `voucher_number`, `idempotency_key` (unique per society) |
| `journal_lines` | Balanced debit/credit lines + dimensions | `debit >= 0`, `credit >= 0`, never both > 0, composite FKs for `flat_id`, `vendor_id`, `fund_id` |
| `fund_transactions` | Fund contributions, utilizations, transfers | `society_id`, `fund_id`, `transaction_type`, `amount > 0`, `journal_entry_id` |
| `bills` | Vendor expense bills | `society_id`, `vendor_id`, `expense_account_id`, `bill_number`, `total_amount > 0`, `status` |
| `bank_statement_imports` | Imported CSV/Excel bank statements | `society_id`, `bank_account_id`, `statement_from_date`, `statement_to_date` |
| `bank_statement_transactions` | Individual statement rows for matching | `society_id`, `import_id`, `match_status`, `matched_journal_entry_id` |
| `bank_reconciliations` | Book vs statement reconciliation records | `society_id`, `bank_account_id`, `statement_closing_balance`, `book_closing_balance`, `status` |
| `year_closings` | Year-end closing & carry-forward records | `society_id`, `financial_year_id` (unique), `closing_journal_entry_id`, `opening_balance_journal_entry_id` |

---

## 5. Maintenance & Society Payments Module (`db/schema/maintenance.ts`)

Monthly maintenance billing and resident-to-society payment verification workflow.

| Table | Purpose | Key Columns & Constraints |
| --- | --- | --- |
| `maintenance_heads` | Configurable charge heads | `society_id`, `code`, `calculation_method`, `default_rate`, `income_account_id` |
| `maintenance_demands` | Monthly flat-wise maintenance bills | `society_id`, `flat_id`, `demand_number`, `total_amount`, `status`, `journal_entry_id` |
| `maintenance_demand_items` | Line items per demand | `society_id`, `demand_id`, `head_id`, `amount >= 0` |
| `payments` | Resident/staff payment submissions | `society_id`, `flat_id`, `payment_mode`, `amount > 0`, `utr_reference`, `status` (`pending_verification` by default) |
| `payment_verifications` | Staff approval/rejection records | `society_id`, `payment_id`, `decision`, `verified_by_user_id` |
| `payment_allocations` | Allocates verified payment to demands | `society_id`, `payment_id`, `demand_id`, `allocated_amount > 0` |
| `receipts` | Sequential receipts issued after approval | `society_id`, `financial_year_id`, `payment_id` (unique), `receipt_series`, `receipt_number` |
| `payment_adjustments` | Credit/debit adjustments | `society_id`, `flat_id`, `adjustment_type`, `amount > 0`, `journal_entry_id` |

---

## 6. Operations & Audit Modules (`db/schema/operations.ts`, `db/schema/audit.ts`)

| Table | Module | Purpose |
| --- | --- | --- |
| `complaints` | Operations | Society/flat complaints, priority, status, assignment |
| `complaint_comments` | Operations | Internal and public comments on complaints |
| `attachments` | Operations | Object Storage (`assets` bucket) references for bills, proofs, complaints, notices |
| `notices` | Operations | Society-wide notices and announcements |
| `audit_logs` | Audit | Society-scoped sensitive action audit trail |
| `audit_sessions` | Audit | Statutory/internal auditor review sessions |
| `audit_observations` | Audit | Auditor findings and rectification tracking |
| `report_snapshots` | Audit | Optional saved financial report snapshots |


---

## Milestone 3 — Accounting engine notes

**Source of truth:** `journal_lines`. Trial balance, ledgers, flat/vendor/fund balances and reconciliation are all computed from it (`lib/services/accounting/reports.ts`); no balance tables exist.

**Additions**
- `chart_of_accounts.system_key` — stable key for well-known accounts (`maintenance_receivable`, `sundry_creditors`, `member_advances`, `bank`, …) so later modules post to the right account.
- `voucher_sequences` — row-locked counter per (society, FY, series); voucher format `JV/2026-27/00001`.
- Constraints: one current FY per society, one reversal per entry, `status` / `account_type` CHECKs, composite parent FK on the chart of accounts.

**DB safeguards** (`db/sql/accounting_safeguards.sql`, apply with `npm run db:accounting-safeguards`; idempotent). Triggers enforce even for writes that bypass the service: immutable entries/lines, balanced entries with ≥2 lines (deferred to COMMIT), required flat/vendor/fund dimensions, no group/inactive accounts, no posting into locked periods / closed years / out-of-period dates. Test-only escape hatch: `SET LOCAL app.allow_ledger_purge = 'on'` allows DELETE (never set it in app code).

**Posting rules** (`lib/services/accounting/posting.ts`): `postJournalEntry(input, tx?)` is the only way to create entries; pass `tx` to join a caller's transaction. Idempotent on `(society, idempotencyKey)` (same key + same content → replay, different content → 409). Reversal = mirror entry (same dimensions) + original marked `reversed`; a reversal cannot be reversed.

**Permissions:** `accounting.view` (reads), `accounting.create_entry` (manual journals), `accounting.approve_entry` (reversals, period lock/unlock), `accounting.manage_setup` (new: CoA, financial years, opening balances, vendors, funds).

**Deferred / not in M3 (documented, not silent):** maker-checker approval workflow (statuses `draft`/`pending_approval` exist but no policy flag yet), balance sheet / income & expenditure / cash & bank books (Milestone 6), financial-year closing (Milestone 7), vendor bills & fund transactions UI (Milestone 5). The default chart of accounts and fund classification are a starting template and need accountant/auditor review.

## Milestone 4 — Maintenance & collections notes

**Deploy order (every environment):** `npm run db:accounting-safeguards` → `npm run db:collections` → set `PAYMENT_SECRETS_KEY` → deploy code.
`db/sql/collections_schema.sql` is idempotent; it adds `society_payment_gateways`, `payment_gateway_events`, `maintenance_billing_runs`, the new columns, partial unique indexes and the append-only triggers.

**Money flow (all through `postJournalEntry`; journal lines stay the only source of truth):**
- Billing run → per-flat `maintenance_demands` + items (items snapshot the credited account/fund). One journal per ≤150 flats: Dr Maintenance Receivable / Dr Interest Receivable (flat) — Cr each head's income or fund account (fund dimension) / Cr Interest on Overdue Dues. Idempotent on the run's `Idempotency-Key`; one live bill per flat per month (partial unique index).
- Interest (opt-in per run): simple monthly interest on *unpaid principal* of bills past due at the new bill date, rate from `society_settings.overdue_interest_rate_annual` (or the run's override). Never interest on interest. Review the policy with the society's auditor.
- Payment confirmed (staff approval, Razorpay capture) → `confirmPaymentInTx`: oldest dues first, interest before principal (or staff-chosen allocations) → Dr Cash/Bank — Cr Interest Receivable / Maintenance Receivable / Member Advances (excess), receipt `REC/<FY>/<n>`, allocations — one transaction, journal key `payment:<id>`.
- Advances are applied to new bills automatically during a run (and via `POST /api/admin/maintenance/apply-advances`): Dr Member Advances — Cr Receivables, `advance_adjustment` journal per payment.
- Reversal mirrors the payment journal *and* every advance-application journal it funded, marks allocations reversed, cancels the receipt. Bill cancellation posts a correcting entry; bills with live allocations cannot be cancelled.
- Paid / partially-paid status of a bill is never stored: it is derived from active allocations.

**Invariants checked by `scripts/verify-m4-routes.ts`:** Σ unallocated approved payments = Member Advances balance; Σ (billed − allocated) on live bills = receivables; flat-wise totals = control accounts; trial balance balanced.

**Razorpay (optional, per society, zero platform liability):** keys entered by the Society Admin, `key_secret`/`webhook_secret` AES-256-GCM encrypted with `PAYMENT_SECRETS_KEY` (write-only; never returned). Orders use only the session society's keys. Webhook URL per society: `/api/webhooks/razorpay/<societyId>` (events `payment.captured`, `order.paid`, `payment.failed`), HMAC-verified with that society's secret, de-duplicated by `x-razorpay-event-id`. Rotating `PAYMENT_SECRETS_KEY` makes saved keys unreadable — societies must re-enter them.

**Offline methods:** UPI QR image / UPI ID and bank details (`society_payment_methods`, `society_bank_accounts`). Resident UTR submissions are `pending_verification` until staff approve; a UTR can be live only once per society. QR images and proofs go to object storage; type is decided by magic bytes.

**Permissions:** `maintenance.view_all` (read), `maintenance.generate` (bills, cancel, apply advances), `maintenance.collect` (record/approve/reject, gateway sync), `maintenance.configure` (heads, payment settings), `accounting.approve_entry` (payment reversal).

## Milestone 5 — Expenses, vendor payments & funds notes

**Deploy order:** `npm run db:accounting-safeguards` → `npm run db:collections` → `npm run db:expenses` → deploy code.
`db/sql/expenses_schema.sql` is idempotent. It extends `vendors` (bank / UPI details, default expense ledger), `bills` and `fund_transactions`, adds `vendor_payments` and `vendor_payment_allocations`, `society_settings.expense_maker_checker`, guard triggers and the six M5 permissions. `npx tsx scripts/check-schema-drift.ts` compares the Drizzle schema with the live database.

**Bills** (`lib/services/expenses/bills.ts`), two kinds:
- *Vendor bill* (pay later): draft → pending_approval → approved → partially_paid / paid. Approval posts `PUR/<FY>/n`: Dr expense ledger (fund dimension when a fund ledger is charged) — Cr Sundry Creditors (vendor).
- *Paid expense*: approval posts `EXP/<FY>/n`: Dr expense — Cr Cash/Bank (with a vendor it is routed through Sundry Creditors, 4 lines) → status `paid`.
- Nothing is posted before approval. Drafts and rejected bills can be edited or deleted; editing returns the bill to draft. A posted bill can only be cancelled (reversal entry, reason required) and only once no live payment allocation remains. Each approved bill gets a reference number `EXP/<FY>/n`. A vendor's invoice number is unique per vendor, case-insensitive, ignoring cancelled bills.
- Charging a fund ledger checks that the fund holds enough money at approval.
- Maker-checker (Settings → Expense Approval Policy, off by default): when on, the person who entered a bill cannot approve it.
- Documents: PDF/PNG/JPEG/WebP up to 5 MB, at most 10 per bill, type checked from the file's bytes. Documents cannot be removed once the bill is posted.

**Vendor payments** (`vendor-payments.ts`): `PV/<FY>/n`, Dr Sundry Creditors (vendor) — Cr Cash/Bank, document `VP/<FY>/n`. Settles bills oldest due date first, or a chosen split; any remainder stays as an advance, which can be applied later. Cheque and bank transfer need a cheque number / UTR. Requests are idempotent. Reversal posts a mirror entry, releases the allocations and re-opens the bills. Bill paid status is derived from live allocations, never stored separately.

**Funds** (`funds.ts`): a contribution is Dr counter — Cr fund ledger; a utilization is Dr fund — Cr counter; a transfer is Dr source fund — Cr target fund. Each is `FND/<FY>/n` with document `FT/<FY>/n`. A fund's balance is the balance of its control ledger for that fund, computed from journal lines. Utilizations, transfers and reversals cannot take a fund below zero. The fund statement shows opening balance, every movement including bills charged to the fund, a running balance and the closing balance.

**Reports:** expense by category (from the ledger, so cancelled bills net to zero), payables aging (not due / 1–30 / 31–60 / 61–90 / 90+ days), and the overview numbers.

**Permissions:** `expenses.view`, `expenses.create` (vendors, bills, documents), `expenses.approve` (approve/reject/cancel bills, reverse vendor payments), `expenses.pay` (vendor payments, applying advances), `funds.view`, `funds.manage` (funds, fund movements and their reversals).

**UI:** `/admin/expenses` (sidebar "Expenses & Funds"): Overview · Bills & expenses · Vendor payments · Vendors · Funds. Tabs and buttons follow the permissions above.

**Tests:** `tests/milestone5.test.ts` (service tests on the database) and `scripts/verify-m5-routes.ts` (live HTTP checks: RBAC, tenant isolation, workflow, documents, ledger invariants; cleans up after itself).

**Deferred:** recurring expenses (listed under the brief's expense features, but not in the M5 milestone list) are not built. There are no templates that create monthly bills such as security or lift AMC automatically. Expense categories are the chart of accounts' expense ledgers.
