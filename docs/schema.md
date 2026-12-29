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
| `chart_of_accounts` | Society-specific CoA with control flags | `society_id`, `code`, `account_type`, `requires_flat`, `requires_vendor`, `requires_fund`, `cash_bank_type` (cash / bank / null) |
| `society_funds` | Sinking, Repairs, Reserve, and custom funds | `society_id`, `code`, `fund_type`, `control_account_id` |
| `vendors` | Suppliers and service providers | `society_id`, `code`, `name`, `gstin`, `pan` |
| `journal_entries` | Immutable posted journal headers | `society_id`, `financial_year_id`, `voucher_series`, `voucher_number`, `idempotency_key` (unique per society) |
| `journal_lines` | Balanced debit/credit lines + dimensions | `debit >= 0`, `credit >= 0`, never both > 0, composite FKs for `flat_id`, `vendor_id`, `fund_id` |
| `fund_transactions` | Fund contributions, utilizations, transfers | `society_id`, `fund_id`, `transaction_type`, `amount > 0`, `journal_entry_id` |
| `bills` | Vendor expense bills | `society_id`, `vendor_id`, `expense_account_id`, `bill_number`, `total_amount > 0`, `status` |
| `bank_statement_imports` | Imported CSV/Excel bank statements (kept as evidence; discarded, never deleted) | `society_id`, `account_id` (bank ledger), `file_sha256`, `statement_from_date`, `statement_to_date`, `opening_balance`, `closing_balance`, `status` (active / discarded), `imported_by_user_id` |
| `bank_statement_transactions` | Immutable statement rows | `society_id`, `import_id`, `account_id`, `row_number`, one of `debit` / `credit` > 0, `match_status` (unmatched / suggested / ambiguous / matched / ignored), `ignore_reason`, `reconciliation_id` (lock) |
| `bank_statement_matches` | Statement row ↔ journal line links (suggested or confirmed) | `statement_transaction_id` (null for start-point clearances), `journal_line_id`, `amount`, `status`, `method` (auto / manual / adjustment / opening), `confirmed_by_user_id`, `removed_at` |
| `bank_reconciliations` | Approved reconciliation snapshots | `society_id`, `account_id`, `as_of_date`, `statement_closing_balance`, `book_closing_balance`, `reconciling_difference` (= 0), `report` (jsonb), `status` (approved / reopened), `approved_by_user_id`, `reopen_reason` |
| `year_closings` | Year-end closing & carry-forward records (one `completed` per year; reopened closings are kept as history) | `society_id`, `financial_year_id`, `status` completed/reopened, `closing_journal_entry_id`, `next_financial_year_id`, `checks_json`, `acknowledgements_json`, `summary_json`, `carry_forward_json`, reopen fields |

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
| `attachments` | Operations | Object Storage references for bills, audit documents (`category`), proofs, complaints, notices |
| `notices` | Operations | Society-wide notices and announcements |
| `audit_logs` | Audit | Society-scoped sensitive action audit trail |
| `audit_sessions` | Audit | One audit of one financial year: type, auditor (name, firm, optional registered user), status in_progress → submitted → closed |
| `audit_observations` | Audit | Numbered auditor findings: severity, optional voucher (same society), rectification response, auditor verification |
| `audit_observation_events` | Audit | Append-only history of every observation change |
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
- Billing run → per-flat `maintenance_demands` + items (items snapshot the credited account/fund). One journal per ≤150 flats: Dr Maintenance Receivable / Dr Interest Receivable (flat) — Cr each head's income or fund account (fund dimension) / Cr Interest on Overdue Dues. Idempotent on the run's `Idempotency-Key`; one live *regular* bill per flat per month (partial unique index `maintenance_demands_regular_month_uq`).
- Extra (supplementary) bills: a run with `billType: "supplementary"` bills one-off charges for a month that may already have its regular bill (e.g. an electricity share). Rules, enforced in the service and the database: the heads are chosen explicitly, a reason (3–500 characters) is required and printed on the bill (`maintenance_demands.extra_reason`), no interest is ever charged on them (`maintenance_demands_extra_chk`), and they never block the month's regular bill. The preview lists each flat's existing bills for that month. `demand_type`, `extra_reason`, `billing_month` and `billing_year` are immutable after posting (`trg_demands_guard`). Runs record `run_type`. They are paid, receipted, cancelled and reported like any other bill.
- **Billing by unit type (1BHK / 2BHK / Shop).** Each society defines its own `unit_types` (code, name, usage `residential` | `commercial`, active flag) under Maintenance → Unit types. Each unit (`flats.unit_type_id`) gets a type there in bulk, in the Add flat form, or through the import's "Unit Type" column (matched by code or name). A charge head can be charged `per_unit_type` (next to `fixed_per_flat` and `per_sqft`). Its amounts live in `maintenance_head_rates`, one row per head and type:
  - a row with an amount: units of that type are charged that amount;
  - `is_applicable = false`: not charged for that type (e.g. a signboard charge only for shops);
  - no row: rate not set. The billing run **skips** such units, and units with no type, with the reason in the preview. It never bills ₹0 by mistake.
  - Every bill line keeps how it was worked out (`maintenance_demand_items.calculation_method`, `rate`, `quantity` = area for per-sq-ft lines, `unit_type_name`), so later rate or type changes never alter an issued bill. Bill lines stay immutable.
  - `flats.flat_type` follows the type's usage (triggers `flats_unit_type_usage`, `unit_types_usage_sync`).
  - A type in use cannot be deleted (app check plus `flats_unit_type_fk`, NO ACTION so that deleting a whole society still cascades); make it inactive instead.
  - Composite foreign keys keep types, rates and units inside one society.
  - Routes: `GET|POST /api/admin/maintenance/unit-types`, `PATCH|DELETE …/unit-types/{id}`, `POST …/unit-types/assign`. Viewing needs `maintenance.view_all`; changes need `maintenance.configure`. Heads accept `typeRates: [{unitTypeId, rate | null}]`, which replaces the head's whole list.
  - Each bill keeps the unit's usage when billed (`maintenance_demands.unit_usage`, immutable; NULL on bills issued before it was recorded, which then use the unit's current `flat_type`).
  - Reports split by residential / commercial (`lib/services/reports/unit-usage.ts`), shown only when the society has commercial amounts. Income & Expenditure: under each income ledger, "of which: Residential (flats)" / "Commercial (shops)" lines from the bill lines and bill interest, counted on the date of the journal that billed them (+), cancelled them (−), or reversed either. Anything else in the ledger (manual journals, ...) is "of which: Other entries", so the parts always add up to the ledger. Balance Sheet: flat-wise ledgers (member dues, advances) split by each unit's current type, from the flat dimension. The lines are informational: they never change totals.
  - Special amount for a single unit (`maintenance_unit_overrides`: head, unit, amount, required reason; one per head and unit; Maintenance → Special amounts; `PUT/GET /api/admin/maintenance/special-amounts`, `DELETE …/[overrideId]`, audit-logged). Billing uses it in place of the head's normal amount, whatever the head's method; 0 = the head is not charged to that unit. It also lets a unit be billed when its normal amount cannot be worked out (no type, no rate, no area). The bill line records `calculation_method = 'unit_override'`; issued bills never change. The normal amount shown next to it comes from the same calculation billing uses (`lib/services/collections/head-amount.ts`).
  - Clearing a unit's type sets it back to residential (unless `flat_type` is set in the same update), so a former shop does not keep counting as commercial.
- **Billing frequency** (`society_settings.billing_frequency_months`: 1, 3, 6 or 12; Settings → Maintenance Billing). One frequency per society; periods count from the financial-year start month. A regular bill covers its whole period: monthly rate × `maintenance_demands.period_months`, one due date. No month of a flat can be in two live regular bills (exclusion constraint `maintenance_demands_no_overlap`), and the frequency changes only where a new period starts (`PERIOD_NOT_COMPLETE` otherwise). Extra bills always cover one month. Logic: `period.ts`, `billing-frequency.ts`, `flat-charge.ts` in `lib/services/collections`.
- **Paying ahead** (`pay-ahead.ts`) stores nothing: "paid up to" and the 3 / 6 / 12-month amounts are worked out from the ledger, the bills and the current charge heads. The money is an ordinary payment held in Member Advances. Heads with `maintenance_heads.pay_ahead = false` (e.g. water) are left out.
- **Full-year discount** (optional; `maintenance_year_offers`, one per society and year; `year-discount.ts`; Maintenance → Full-year discount). Percent, fixed amount or months free, on heads with `year_discount = true`. A flat earns it when money dated on or before `last_payment_date` covers all its dues and every month to the year's end, less the discount. Bills stay at full amount: Dr Discount allowed to members / Cr Member Advances (flat), source `year_discount`. Members who paid before the year began get it with the year's first bill. `maintenance_year_discounts` ties it to the payment that earned it; reversing that payment, or an earlier one it relied on, takes it back. A payment may settle its amount plus its live discount (`payment_capacity()`). Routes: `GET|POST /api/admin/maintenance/year-offers`, `PATCH|DELETE …/{offerId}`.
- Interest (opt-in per run): simple monthly interest on *unpaid principal* of bills past due at the new bill date, rate from `society_settings.overdue_interest_rate_annual` (or the run's override). Never interest on interest. With billing periods longer than a month, every month late since the flat's previous bill is charged (`late-interest.ts`). Review the policy with the society's auditor.
- **Late penalty** (optional; `society_settings.late_penalty_type` `none` | `fixed` | `percent`, `late_penalty_value`, `late_penalty_max`, `late_penalty_from`; Settings → Late Penalty; `late-penalty.ts`). While on, it replaces late interest (`PENALTY_REPLACES_INTEREST`). For each month a regular bill stays unpaid past its due date, a fixed amount, or a percentage of its unpaid principal, is added **to that bill**: January, February and March at ₹1,000 with ₹50 a month, all unpaid when March is billed, are 1,100 + 1,050 + 1,000.
  - Charged by the run that makes the flat's next regular bill (`chargePenalty`, with `penaltyKey` = the terms shown in the preview; changed terms → `PENALTY_CHANGED`). Months counted are those after the flat's previous regular bill up to the new bill's first month, each checked on the bill date's day of that month, so quarterly bills and missed months count every late month once. A run made without the penalty leaves its months uncharged for good.
  - Never for dates before `late_penalty_from` (the day it was turned on), never on interest or an earlier penalty, never on extra bills, and never above `late_penalty_max` per bill.
  - One row per bill and month in `maintenance_late_penalties` (unique; terms kept; never deleted). A trigger keeps `maintenance_demands.penalty_amount`, which is part of `interest_amount` and `total_amount`, equal to the live rows. So dues, allocation (penalty before maintenance, oldest bill first) and Razorpay need no special case. API views return `interestAmount` without the penalty and `penaltyAmount` apart.
  - Journal: Dr Interest Receivable (flat, one line per bill) / Cr Interest on Overdue Dues, source `maintenance_demand`, key `late-penalty:<run>:<part>`. The run keeps its sum in `late_penalty_amount` (not in `total_amount`).
  - Removing one: `POST /api/admin/maintenance/demands/{id}/penalties/remove` `{reason, penaltyIds?}` (`maintenance.generate`), with a correction entry. The month is not charged again. A penalty already paid cannot be removed until its payment is reversed (`PENALTY_PAID`). Cancelling a bill takes its penalties with it.
  - Receipts show the penalty as it stood when the receipt was issued.
  - Tests: `tests/late-penalty.test.ts`, `scripts/verify-penalty-routes.ts`.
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
- Documents: at most 10 per bill, type checked from the file's bytes. Documents cannot be removed once the bill is posted.
  - PDFs up to 5 MB, stored exactly as uploaded.
  - Photos (PNG/JPEG/WebP) up to 15 MB are compressed on upload with `sharp` (Apache-2.0). Each photo is turned upright from the camera's rotation, resized to fit 1600 px on its long edge (never enlarged), and saved as WebP at quality 80. EXIF metadata, including GPS location, is dropped. The original is kept only when re-encoding would not make the file smaller; otherwise the full-resolution original is not stored.
  - Images that cannot be decoded, or that claim more than 60 megapixels (decompression bombs), are refused with 415. The audit log records the original size and type next to the stored size.

**Vendor payments** (`vendor-payments.ts`): `PV/<FY>/n`, Dr Sundry Creditors (vendor) — Cr Cash/Bank, document `VP/<FY>/n`. Settles bills oldest due date first, or a chosen split; any remainder stays as an advance, which can be applied later. Cheque and bank transfer need a cheque number / UTR. Requests are idempotent. Reversal posts a mirror entry, releases the allocations and re-opens the bills. Bill paid status is derived from live allocations, never stored separately.

**Funds** (`funds.ts`): a contribution is Dr counter — Cr fund ledger; a utilization is Dr fund — Cr counter; a transfer is Dr source fund — Cr target fund. Each is `FND/<FY>/n` with document `FT/<FY>/n`. A fund's balance is the balance of its control ledger for that fund, computed from journal lines. Utilizations, transfers and reversals cannot take a fund below zero. The fund statement shows opening balance, every movement including bills charged to the fund, a running balance and the closing balance.

**Reports:** expense by category (from the ledger, so cancelled bills net to zero), payables aging (not due / 1–30 / 31–60 / 61–90 / 90+ days), and the overview numbers.

**Permissions:** `expenses.view`, `expenses.create` (vendors, bills, documents), `expenses.approve` (approve/reject/cancel bills, reverse vendor payments), `expenses.pay` (vendor payments, applying advances), `funds.view`, `funds.manage` (funds, fund movements and their reversals).

**UI:** `/admin/expenses` (sidebar "Expenses & Funds"): Overview · Bills & expenses · Vendor payments · Vendors · Funds. Tabs and buttons follow the permissions above.

**Tests:** `tests/milestone5.test.ts` (service tests on the database) and `scripts/verify-m5-routes.ts` (live HTTP checks: RBAC, tenant isolation, workflow, documents, ledger invariants; cleans up after itself).

**Deferred:** recurring expenses (listed under the brief's expense features, but not in the M5 milestone list) are not built. There are no templates that create monthly bills such as security or lift AMC automatically. Expense categories are the chart of accounts' expense ledgers.

---

## Milestone 6 — Reporting & bank reconciliation notes

**Deploy order:** previous milestones → `npm run db:reporting` → deploy code. `db/sql/reporting_schema.sql` is idempotent. It adds `chart_of_accounts.cash_bank_type` (backfilled: Cash in Hand = cash, Bank Account and its sibling bank ledgers = bank), reshapes the three bank tables, adds `bank_statement_matches`, guard triggers and the permissions `bank.reconcile` and `bank.reconcile_approve` (also in `scripts/seed.ts`). `next.config.ts` keeps `pdfmake` / `pdfkit` out of the server bundle (`serverExternalPackages`), because pdfkit reads its font metrics from disk.

**Reports** (`lib/services/reports/statements.ts`). All are computed from posted journal lines (status posted or reversed; a reversal is its own entry), never from operational tables:
- Cash book / bank book: every ledger marked cash or bank. Shows the opening balance, receipts (Dr), payments (Cr), the other side of each voucher, the cheque / UTR reference and a running balance.
- General ledger: opening balance, lines with a running Dr/Cr balance, totals and closing balance. Capped at 20,000 lines, with a `truncated` flag.
- Trial balance: the M3 service, optionally with a period.
- Balance sheet: grouped by the chart hierarchy, optionally against a comparative date. The income & expenditure surplus is shown as brought forward plus current year, and the result reports whether it balances.
- Income & expenditure: for a period, optionally with a comparative period.
- Receivables: flat-wise dues less advances, with the owner. Payments still **pending verification** are shown in their own column and are **not** deducted. The result reports whether it agrees with the control ledgers.
- Payables: vendor-wise ledger balance with unpaid-bill ageing as on any past date. The result reports whether it agrees with the control ledgers.

**Exports** (`lib/services/reports/export.ts`, `documents.ts`): `GET /api/admin/reports/{cash-book|bank-book|general-ledger|trial-balance|balance-sheet|income-expenditure|receivables|payables|bank-reconciliation}?format=json|csv|xlsx|pdf`.
- Every file states the society name, code, registration number and address, the report title, period, filters, generation time (IST) and who generated it.
- CSV is UTF-8 with a BOM. Text cells that a spreadsheet would evaluate (`= + - @`) are prefixed with `'`.
- XLSX keeps money as numeric cells formatted `#,##0.00`.
- PDF is made with pdfmake (MIT) using the built-in Helvetica fonts, with network and file access blocked. It has page numbers and repeated table headers, and uses landscape for wide tables. Helvetica cannot print ₹, so amounts are labelled "Rs.".
- Permissions: `accounting.view`. The balance sheet and income & expenditure need `accounting.view_balance_sheet`. Every file format also needs `reports.export`, and each export is audit-logged.
- **Tally layout.** The balance sheet, income & expenditure and cash / bank book are two-sided ("T", Tally horizontal form): a `ReportSection` with `sides: [left, right]`, each with its own columns, rows and total.
  - Balance sheet: Assets | Liabilities & Funds. The Income & Expenditure account (brought forward plus the year) is on the liabilities side (right). If the books do not balance, a "Difference in books" line goes on the short side so both totals agree, and the warning note stays.
  - Income & expenditure: Expenditure | Income. The surplus is the balancing line on the expenditure side; a deficit goes on the income side.
  - Cash / bank book: Receipts ("To …", starting with the opening balance) | Payments ("By …", ending with the closing balance). An overdrawn balance moves to the other side.
  - Screen, PDF and Excel draw the two sides next to each other, with the totals on one line. CSV lists the left side, then the right.
  - Every other report keeps its columns but uses the same look: group headings, indented ledgers, subtotal and total rules. The trial balance is grouped as Assets / Liabilities / Capital, Funds & Reserves / Income / Expenditure, with a subtotal on each group heading.
- **Zero ledgers.** The balance sheet, income & expenditure and trial balance reports list every active postable ledger of the chart, with 0.00 when unused (`includeZero` on `balanceSheet`, `incomeAndExpenditure` and `trialBalance`). Without the flag, as in the accounting screen's trial balance and the year-end checks, ledgers with no balance and no movement are still left out.

**Bank reconciliation** (`lib/services/bank/*`, routes under `/api/admin/bank-reconciliation`):
1. *Import* a CSV / XLSX / XLS statement (≤ 5 MB, ≤ 5,000 rows); `preview=1` only parses and checks it.
   - The parser finds the header row (Date / Narration / Ref / Withdrawal / Deposit / Balance, or Amount + Dr/Cr). It reads dd/mm/yyyy, dd-MMM-yy, ISO dates and Excel serial dates, and amounts with Indian grouping, Rs/INR, brackets or a Cr/Dr suffix. It skips opening, total and footer lines and reverses newest-first files.
   - The running balance is checked row by row.
   - Refused: the same file twice (SHA-256), and a period that overlaps an active import of the ledger. A gap from the previous import's closing balance gives a warning.
   - The original file is kept in object storage. Rows are immutable. **No accounting entry is created by an import.**
2. *Suggest* matches. Book lines on the same ledger, same direction (bank credit = book debit) and same amount, dated 60 days before to 10 days after the bank date, are scored by cheque/UTR match (leading zeros ignored) and date gap.
   - One best candidate makes the row *suggested*; ties make it *ambiguous*.
   - Suggestions clear nothing.
3. *Review* (`bank.reconcile`):
   - Confirm a suggestion, or bulk-accept rows that have exactly one suggestion.
   - Match a row to one or more book lines whose total equals the row amount.
   - Dismiss suggestions, unmatch a row, or exclude a row with a reason (for example a cheque return pair).
   - Book a bank-only item (charges, interest) through the posting engine, which also needs `accounting.create_entry`. Withdrawal: Dr chosen ledger / Cr bank. Deposit: Dr bank / Cr chosen ledger. Voucher series `BNK`, source `bank_adjustment`, idempotent per statement row.
4. *Starting point*: book entries dated before the first imported statement that are already in its opening balance are cleared explicitly. Entries listed as "keep open" (for example unpresented cheques) stay open, and so do entries that already have a suggestion. This is only possible before the ledger's first approval.
5. *Reconciliation statement* as of a date: book balance − deposits not yet credited + payments not yet debited + bank credits not in books − bank debits not in books ± excluded rows = adjusted balance, compared with the statement balance (from the import covering the date, or entered).
   - An entry and its reversal that are both uncleared cancel out and are not listed.
   - "Cleared as of D" means matched to a statement row dated on or before D, so items that straddle a month-end show correctly.
6. *Approve* (`bank.reconcile_approve`) needs all of the following: a nil difference, no pending suggested or ambiguous rows up to the date, a date that is not in the future and is later than the last approval, and a known statement balance.
   - It stores a snapshot and locks the matched and excluded rows up to that date. Triggers refuse any change to locked rows or matches, and any change to start-point clearances after approval.
   - An import with reconciled rows cannot be discarded.
   - Only the latest approval can be *reopened*, with a reason. History records who prepared, approved and reopened.

**Data-integrity triggers** (`reporting_schema.sql`):
- Statement rows: immutable, cannot be deleted, frozen while reconciled.
- Matches: a confirmed match is never deleted; direction, amount, ledger and posted status are checked on insert. A deferred trigger checks that confirmed matches sum to the row amount, and a book line can be live-matched only once.
- Reconciliations: no delete; approved → reopened is the only change allowed.
- Imports: no delete; a discarded import cannot change.

**Compatibility:**
- M3: accounts gain `cashBankType` in the create/update APIs. The system cash and bank ledgers keep their type, and a bank ledger with imports cannot change type.
- `AccountingError` accepts optional `details`.
- `SOURCE_TYPES` gains `bank_adjustment`.
- The `xlsx` dependency moved from npm 0.18.5 (unfixed advisories GHSA-4r6h-8v6p-xvw6 and GHSA-5pgg-2g8v-p4x9) to the official SheetJS 0.20.3 tarball. The M2 flats import and template were re-verified.
- `npm audit --omit=dev` still reports `cross-spawn` (critical, transitive via `files-sdk` → `@modelcontextprotocol/sdk`). It was there before M6 and is left unchanged.

**Tests:** `tests/milestone6.test.ts` covers parser units, export renderers and an end-to-end reconciliation across two months. It also ties the trial balance, balance sheet, income & expenditure, general ledger, bank book and receivables / payables to each other, and checks the trigger guards and tenant isolation. `scripts/verify-m6-routes.ts` makes live HTTP checks of auth, RBAC, tenant isolation, every report in every format and the bank workflow, then cleans up after itself.

**Deferred:**
- PDF bank statements are not parsed (CSV/Excel only, as the brief specifies).
- Auto-matching suggests one-to-one matches only. Split deposits (one bank row ↔ several book entries) are matched manually.
- A reconciliation is prepared and approved in one step by a user with `bank.reconcile_approve`; there is no separate maker-checker.
- (The reports and bank reconciliation UI was built after this note, at `/admin/reports`.)

---

## Milestone 7 — Year closing and audit notes

**Deploy order:** previous milestones → `npm run db:audit` → deploy code. `db/sql/audit_schema.sql` is idempotent. It adds the year-closing and audit columns, `audit_observation_events`, `attachments.category`, the guard triggers below, the permissions `accounting.close_year`, `audit.view`, `audit.manage`, `audit.observe` and `audit.rectify` (also in `scripts/seed.ts`), and a **Read-only Auditor** role in every existing society. That role is given its permissions only if it has none yet, so an admin's later changes are kept. New societies get the role from `lib/services/roles/standard.ts`.

**How carry-forward works.** The ledger is cumulative: every report adds journal lines from the first entry. So the balance-sheet balances at the end of a year *are* the next year's opening balances, and no opening entry is posted for the new year (it would count them twice). Closing a year (`lib/services/closing/year-closing.ts`, `accounting.close_year`):
1. Takes the society's year lock, then row-locks the year and its periods. Postings into that year (the posting trigger reads those rows `FOR SHARE`) wait and are then refused, so nothing slips in mid-closing.
2. Runs the year-end checks, all as on the last day of the year.
   - **Blocking:** earlier years closed, trial balance agrees, every voucher balances, flat / vendor / fund sub-ledgers agree with their control ledgers (receivables and payables schedules included), income and expense ledgers with a balance are active ledgers, General Reserve exists, the fund register agrees with the books, and the next year has no hand-entered opening entry while this year has balances.
   - **Warnings, to acknowledge with a reason (≥ 3 characters):** a bank ledger without an approved reconciliation dated exactly on the year end; member payments of the year still pending verification; bills of the year not approved; a balance left in Opening Balance Adjustment; a fund that is overdrawn or over-invested.
   - **For the record:** the result of the year, periods to be locked, open audit observations.
3. Posts the closing voucher (series `YC`, source `year_closing`, dated on the last day). Every income and expense balance, kept per flat / vendor / fund, is brought to nil against General Reserve / Accumulated Surplus. A closing with more than 400 lines is split into parts. The closing surplus must equal the income & expenditure surplus to the paisa, or nothing is committed.
4. Locks every period, creates the next year if needed (it becomes current if the closed one was), stores a snapshot of all balances carried forward, and marks the year `closed`.

**Reports and closing entries.** A closing entry takes effect *after* the day it is dated. The trial balance and balance sheet as on the year-end date still show the year's income and expenditure; on any later date they show them inside General Reserve. Income & expenditure and expense-by-category never count closing entries or their reversals (`excludeClosingFrom` in `lib/services/reports/common.ts`).

**Next year's opening balances** (`GET /api/admin/year-closing/{fy}/opening-balances`) are read from the ledger and compared, ledger by ledger and flat / vendor / fund by flat / vendor / fund, with the snapshot taken at closing (`matchesCarryForward`). `postOpeningBalances` refuses a year whose previous year was closed with balances (`OPENING_CARRIED_FORWARD`).

**Reopening** (latest closed year only, reason required): the closing voucher is reversed (dated the same day), the period locks go back exactly to how they were before closing, the year is `open` again and the closing record stays as history, marked `reopened`. Nothing is ever deleted or reset. A year can be closed again after a reopen.

**Database guards:**
- A year becomes `closed` or leaves `closed` only inside the closing service (`app.fy_close` / `app.fy_reopen`). A closed year cannot be deleted or have its dates changed.
- Periods of a closed year cannot be unlocked, and period dates never change.
- Year-closing records cannot be deleted; the only change allowed is completed → reopened.
- Observation history cannot be changed or deleted.
- An observation can reference only a voucher of its own society (composite foreign key).

**Period locking:** `POST /api/admin/accounting/periods/lock-through` locks every open period up to a period number (month-end close). The existing lock route accepts an optional unlock `reason`, which is audit-logged.

**Audit module** (`lib/services/audit/*`, routes under `/api/admin/audit`):
- *Sessions* (`audit.manage`): one audit of one financial year (statutory / internal / concurrent / special), with the auditor's name and firm. The audit can optionally name a registered auditor, who must be active staff of the **same** society holding `audit.observe`. When one is named, only that user can raise, edit or verify observations or submit the audit, and an admin cannot act for them. Status runs in_progress → submitted (auditor) → closed (`audit.manage`); reopening needs a reason.
- *Observations*: numbered 1, 2, 3… per audit, with severity, category, reference, optional voucher and due date. Flow: open → (society responds, `audit.rectify`) in_review → (auditor) rectified, or returned to open with remarks. Every step is written to `audit_observation_events`.
- *Documents*: the final report, management letter, working papers and other files go on the audit (`audit.manage` or the auditor); rectification evidence goes on an observation (`audit.rectify`). Accepted: PDF, photos (compressed like bill photos), .xlsx, .docx and CSV, each checked from the file's content. Macro-enabled files and legacy .xls / .doc are refused. Limit 10 MB (photos 15 MB), 50 per item. Office files and CSV are served as downloads. Everything is frozen once the audit is closed.
- *Read-only auditor access*: the Read-only Auditor role has `accounting.view`, `accounting.view_balance_sheet`, `reports.export`, `expenses.view`, `funds.view`, `maintenance.view_all`, `flats.view`, `audit.view` and `audit.observe`, and no permission that creates or changes a transaction. `audit.view` also opens the bank reconciliation views and statement (read-only GET routes).

**New reports** (`/api/admin/reports/…`, all formats):
- `fund-schedule`: fund-wise statement with opening, additions, utilised, closing, invested and uninvested.
- `year-closing`: result of the year, every check with its acknowledgement, the closing vouchers, the balances carried forward and the closing history. For an open year it is a pre-closing check report.
- `audit-observations`: observations with their rectification status.

The auditor's other schedules (trial balance, ledger, receivables / payables, bank reconciliation) are the existing reports.

**Tenant isolation:**
- Every query is scoped by the session's society.
- Every referenced id (year, period, audit, observation, voucher, document, auditor user) is looked up inside that society first, so a foreign id gives 404.
- Composite `(society_id, id)` foreign keys make cross-society rows impossible at the database level.
- `tests/milestone7.test.ts` (19 tests) and `scripts/verify-m7-routes.ts` (126 live HTTP checks) cover this with two societies. Even society B's admin, who holds every permission, gets 404 for every record of society A. Residents get 403 and anonymous callers 401 on every M7 route.

**UI:** `/admin/year-end` (sidebar "Year Closing & Audit"), three tabs shown by permission:
- *Year closing*: the years with their status; for an open year the checks, a reason box for each warning, notes and "Close FY" (with confirmation). The closing history shows the result, vouchers, acknowledgements, the checks at closing and the balances carried forward. From there you can verify the next year's opening balances against the carry-forward, reopen (with a reason) and export the year-closing report.
- *Audits & observations*: the audit list (with observation counts and the observations export), new / edit audit (registered auditor picked from the society's `audit.observe` users), and the audit page. The audit page has submit / close / reopen, audit documents (upload by category, download, remove), observations (raise, edit, respond, accept or return, history) and rectification evidence on each observation. Each button appears only for the role that may use it.
- *Auditor schedules*: for a chosen year, view or export the trial balance, balance sheet, income & expenditure, member dues, creditors, fund-wise statement, general ledger, year-closing report and audit observations, plus the year's approved bank reconciliations.
- Accounting & Ledgers → Overview: "Lock up to…" locks every open period up to a month. Unlocking a period now asks for a reason.

**Deferred:**
- Year closing has no maker-checker step: one user with `accounting.close_year` runs the checks and closes.
- A prior-year bill or payment cannot be cancelled once its year is closed (its reversal would be dated in the closed year). Post a correcting entry in the open year instead.
- `audit_logs` are purged by `purgeExpiredAuditLogs` after 2 days. This is a deliberate setting (confirmed in Milestone 8, see `docs/deployment.md` section 8). The permanent trail for closing and audit is in `year_closings`, `audit_observation_events` and the journal itself.

---

## Milestone 8: complaints, notices, notifications, security and operations

**Deploy order:** previous milestones → `npm run db:m8` → `npx tsx scripts/seed.ts` → deploy code. Everyone signs in once more after this deploy (sessions are now tracked). `db/sql/m8_schema.sql` is idempotent. It:
- adds the tables below and the permissions `complaints.view`, `complaints.create`, `notices.view` and `notices.manage` (also in `scripts/seed.ts`);
- gives every society 10 default complaint categories and a **Complaint Manager** role (only if they have none yet);
- replaces the subscription-billing foreign keys with composite `(society_id, id)` keys, after first checking that no existing row crosses societies.

New societies get the categories and the role from `lib/services/roles/standard.ts`.

| Table | Purpose | Key columns & constraints |
| --- | --- | --- |
| `complaint_categories` | Per-society categories | `name` unique per society (case-insensitive), `is_active`, `sort_order`; never deleted, only retired |
| `complaints` (extended) | Helpdesk tickets | `complaint_number` (1, 2, 3... per society, partial unique), `category_id` → categories `(society_id, id)`, `flat_id` (optional: common-area complaints have none), `status` ∈ open / in_progress / on_hold / resolved / closed, `priority` ∈ low / medium / high / urgent, `reported_via` (`portal` = raised by a resident), `visibility` ∈ staff / everyone, `due_date`, `resolution_notes`, `reopen_count`; cannot be deleted |
| `complaint_events` | Append-only history | `event`, `from_status`, `to_status`, `note`, `is_internal`, `actor_user_id`; cannot be changed or deleted |
| `complaint_comments` (existing) | Comments | `is_internal`; append-only like the history |
| `notices` (extended) | Society notices | `audience` ∈ all / owners / tenants / staff, `category`, `is_pinned`, `expires_on`, `published_at`, `archived_at`; published ⇒ `published_at` set |
| `notifications` | In-app notifications | `recipient_type` staff (`user_id`) or resident (`portal_account_id` → `flat_portal_accounts (society_id, id)`), `type`, `title`, `body`, `entity_type`, `entity_id`, `read_at` |
| `auth_sessions` | Staff and platform refresh sessions | `refresh_token_hash` and `previous_token_hash` (SHA-256 only), `rotated_at`, `credential_version`, `expires_at`, `revoked_at`, `revoke_reason`; staff sessions carry `society_id` |
| `resident_sessions` (extended) | Resident refresh sessions | same rotation columns |
| `app_error_events` | Server errors | `request_id`, `source`, `method`, `path`, `route`, `error_name`, scrubbed `message`, `society_id`; purged after 30 days |
| `attachments` (existing) | Files | now also `entity_type` complaint (max 10 each) and notice (max 5 each), photos and PDFs compressed on upload (`lib/services/documents/compress-pdf.ts`; signed, protected or damaged PDFs are stored as uploaded), stored under `societies/{societyId}/complaints|notices/{id}/` |

**Complaints** (`lib/services/complaints/complaints.ts`, routes under `/api/admin/complaints`):
- Permissions:
  - `complaints.view`: read.
  - `complaints.create`: record a complaint for a flat or the common area, and edit its details.
  - `complaints.assign`: assign or reassign, set priority and due date, manage categories.
  - `complaints.resolve`: change status.
  - Comments and files need any of create / assign / resolve.
- Status flow (`hold`, `resolve` and `reopen` need a note):
  - `start`: open → in_progress
  - `hold`: open or in_progress → on_hold
  - `resume`: on_hold → in_progress
  - `resolve`: any active state → resolved
  - `close`: resolved → closed
  - `reopen`: resolved or closed → open
- A closed complaint is frozen: no edits, comments, files or reassignment until reopened.
- The assignee must be active staff of the same society holding `complaints.resolve`, or a system admin.
- The assignee, the person who recorded the complaint and the flat (when residents may see complaints) are notified. Every action is audit-logged.
- Residents (`/api/resident/complaints`) see their own flat's complaints only while the society setting `resident_complaints_visible` is on, with public comments and public history only: no internal notes, staff names, phone numbers or staff files. They also see complaints other flats raised for everyone, with that flat's number.
- Residents raise complaints with `POST /api/resident/complaints` (`visibility`: `staff` or `everyone`; the flat comes from the session; at most 10 per flat in 24 hours). They can attach up to 5 photos / PDFs to their own open complaint (`/api/resident/complaints/[id]/attachments`, stored with `category` = `resident`); whoever may read the complaint sees those files, while staff files stay staff-only. Staff who can assign or resolve are notified, and every other flat too when it is for everyone. Its flat and origin (`reported_via` = `portal`) cannot be changed.
- `POST /api/admin/complaints/[id]/hide` (`complaints.assign`) makes a complaint raised for everyone visible to staff and its own flat only, and removes the other flats' notifications of it. Staff cannot widen visibility.

**Notices** (`lib/services/notices/notices.ts`, `/api/admin/notices`, `/api/resident/notices`):
- `notices.manage` writes, publishes, archives and attaches files; `notices.view` reads.
- Life cycle: draft → published → archived. Only a never-published draft can be deleted, and the audience is fixed once published.
- Publishing notifies every active staff member and the matching flats.
- A resident sees published, unarchived, unexpired notices for everyone, or for owners / tenants when their flat has such an occupancy active today. Pinned notices come first.

**Notifications** (`/api/admin/notifications`, `/api/resident/notifications`, `…/read`): each person lists and marks only their own. Staff notifications go only to active members of the society; flat notifications only to active portal accounts of flats in that society. A payment approval or rejection notifies the flat.

**Security** (details in `docs/security-review.md`):
- server-side sessions with refresh-token rotation and reuse detection
- login throttling (5 per account, 50 per address, 15 minutes)
- CSRF origin check in `proxy.ts`
- security headers in `next.config.ts`
- request ids on every response

**Operations** (details in `docs/deployment.md`):
- `GET /api/platform/monitoring`
- `npm run maintenance` (daily purge)
- `npm run check:integrity` (read-only ledger and tenant-link checks)
- `scripts/load-test.ts`

**Tests:**
- `tests/milestone8.test.ts` (23 tests)
- `scripts/verify-m8-routes.ts` (295 live HTTP checks: every route, every role, two societies, residents, CSRF, sessions, throttling, monitoring, and the permission gates of the new screens)
- `scripts/load-test.ts` (26 checks with 40 simultaneous users)

**Screens:**
- `/admin/complaints`: list with status counts, filters, search and paging; record / edit; assign, priority and due date; status actions (a note is required to hold, resolve or reopen); comments with staff-only internal notes; files; history. A Categories tab (managed with complaints.assign).
- `/admin/notices`: drafts, publish (with confirmation), edit (audience locked after publishing), archive, delete draft, files.
- Notification bell in the admin top bar and the resident portal header (polls every 3 minutes while the tab is visible); a click opens the complaint or notice.
- Resident portal tabs: Dues & payments, Notices, Complaints (the Complaints tab is hidden when the society turns resident complaint visibility off).

**Deferred:**
- email / SMS notifications

---

## Society meetings

**Deploy order:** Milestone 8 → `npm run db:meetings` → `npx tsx scripts/seed.ts` → deploy code. `db/sql/meetings_schema.sql` is idempotent and only adds: three tables, `notifications.dedupe_key`, and the permissions `meetings.view` and `meetings.manage`.

| Table | Purpose | Key columns & constraints |
| --- | --- | --- |
| `meeting_plans` | A repeating schedule | `frequency_months` ∈ 1 / 3 / 6 / 12, `repeat_by` ∈ date / weekday, `anchor_date` (the repetition is counted from it), `start_time`, `end_time`, `venue`, `remind_days` (1 to 60, default 7), `is_active` |
| `meetings` | One meeting | `plan_id` → plans `(society_id, id)`, null for a single meeting; `occurrence_date` (the schedule's date) and `meeting_date` (when it is held); `audience` ∈ admins / chosen / staff / everyone; `status` ∈ scheduled / held / cancelled; `agenda`, `minutes`, `share_minutes`; unique `(society_id, plan_id, occurrence_date)` |
| `meeting_invitees` | Staff chosen for a meeting | → meetings `(society_id, id)`, users |
| `notifications` (extended) | In-app notifications | `dedupe_key`: a given key reaches each person once |

**Rules** (`lib/services/meetings/meetings.ts`; date rules in `schedule.ts`):
- Society admins are always reminded. The audience adds chosen staff, all staff, or all staff and residents.
- A reminder shows from `remind_days` before the meeting until it starts (until the end of that day for those who do not manage meetings), on every page, and once in the person's notification bell. Closing it hides it until the next day, the next login or a change of date or time. In-app only: no email, SMS or WhatsApp.
- There is no background job. When anyone of the society opens the app, each active schedule without a coming meeting gets its next one: same time and place as the schedule, same people as its previous meeting. Months nobody opened the app are skipped.
- Same weekday means the first to fourth weekday of the month; a date after the 28th means the last one. Same date uses the month's last day when the month is shorter.
- Moving one meeting does not shift the later ones. Changing the schedule changes its next meeting too. Stopping it keeps the meeting already planned.
- After the start time, those with `meetings.manage` are asked whether it was held. Minutes can be written once it was, and stay with those who see all meetings until shared.
- A change of date, time or place, or a cancellation, notifies everyone the meeting is for, except the person who made it.
- Without `meetings.view` or `meetings.manage`, staff see only the meetings they are reminded of; residents only those for everyone.

**Routes:** `/api/admin/meetings` (list, create), `/[id]` (read, change), `/[id]/status` (held / cancel / reopen), `/plans/[id]`, `/staff`, `/reminders`; `/api/resident/meetings`, `/[id]`, `/reminders`. **Screens:** `/admin/meetings`, the reminder on every admin page and in the resident portal, and meetings in the portal's Notices tab.

**Tests:** `tests/meetings.test.ts` (27), `scripts/verify-meetings-routes.ts` (82 live HTTP checks).

---

## Staff, roles and settings permissions

`staff.manage` (add staff, reset passwords), `staff.manage_roles` (create roles, change their permissions), `buildings.create` (buildings and wings) and `society.manage_settings` can be given to any role. Run `npx tsx scripts/seed.ts` to add them to an existing database. The limits on the first two are in `lib/auth/staff-guard.ts`: nobody hands out, changes or takes over more than they hold, and a person who also belongs to another society cannot have their password reset here. Tests: `scripts/verify-staff-routes.ts` (49 live checks).
