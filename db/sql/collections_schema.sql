-- ============================================================================
-- Milestone 4: maintenance & collections — schema additions + safeguards.
-- Idempotent: safe to run repeatedly (npm run db:collections).
-- Mirrors db/schema/maintenance.ts + db/schema/society.ts. Run AFTER
-- npm run db:accounting-safeguards (it relies on the M3 ledger safeguards).
-- ============================================================================

-- ---- per-society Razorpay credentials (secrets encrypted by the app) --------
CREATE TABLE IF NOT EXISTS society_payment_gateways (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  provider varchar(32) NOT NULL DEFAULT 'razorpay',
  key_id varchar(64) NOT NULL,
  key_secret_encrypted text NOT NULL,
  webhook_secret_encrypted text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT society_payment_gateways_provider_chk CHECK (provider IN ('razorpay'))
);
CREATE UNIQUE INDEX IF NOT EXISTS society_payment_gateways_society_provider_uq
  ON society_payment_gateways (society_id, provider);

-- ---- webhook / callback event log (dedupe + audit) ---------------------------
CREATE TABLE IF NOT EXISTS payment_gateway_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  provider varchar(32) NOT NULL DEFAULT 'razorpay',
  event_id varchar(128) NOT NULL,
  event_type varchar(64) NOT NULL,
  gateway_order_id varchar(64),
  gateway_payment_id varchar(64),
  payload jsonb,
  processing_status varchar(32) NOT NULL DEFAULT 'received',
  error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  CONSTRAINT payment_gateway_events_status_chk
    CHECK (processing_status IN ('received','processed','ignored','error'))
);
CREATE UNIQUE INDEX IF NOT EXISTS payment_gateway_events_event_uq
  ON payment_gateway_events (society_id, provider, event_id);

-- ---- bank accounts: full number is needed so residents can pay into it ------
ALTER TABLE society_bank_accounts ADD COLUMN IF NOT EXISTS account_number varchar(34);
ALTER TABLE society_bank_accounts ADD COLUMN IF NOT EXISTS account_type varchar(16) NOT NULL DEFAULT 'savings';
ALTER TABLE society_bank_accounts ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ---- payment methods shown to residents --------------------------------------
ALTER TABLE society_payment_methods ADD COLUMN IF NOT EXISTS display_order integer NOT NULL DEFAULT 0;
ALTER TABLE society_payment_methods ADD COLUMN IF NOT EXISTS payee_name varchar(255);
ALTER TABLE society_payment_methods ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ---- maintenance heads -------------------------------------------------------
ALTER TABLE maintenance_heads ADD COLUMN IF NOT EXISTS fund_id uuid;
ALTER TABLE maintenance_heads ADD COLUMN IF NOT EXISTS display_order integer NOT NULL DEFAULT 0;
ALTER TABLE maintenance_heads ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- ---- billing runs (one per "generate bills for a month" action) -------------
CREATE TABLE IF NOT EXISTS maintenance_billing_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  financial_year_id uuid NOT NULL,
  billing_year integer NOT NULL,
  billing_month integer NOT NULL,
  bill_date date NOT NULL,
  due_date date NOT NULL,
  interest_rate_annual numeric(6,2) NOT NULL DEFAULT 0,
  demand_count integer NOT NULL DEFAULT 0,
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  idempotency_key varchar(128) NOT NULL,
  notes text,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_billing_runs_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT maintenance_billing_runs_fy_fk FOREIGN KEY (society_id, financial_year_id)
    REFERENCES financial_years (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_billing_runs_month_chk CHECK (billing_month BETWEEN 1 AND 12),
  CONSTRAINT maintenance_billing_runs_dates_chk CHECK (due_date >= bill_date)
);
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_billing_runs_idem_uq
  ON maintenance_billing_runs (society_id, idempotency_key);

-- ---- demands -----------------------------------------------------------------
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS billing_run_id uuid;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS cancelled_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS cancellation_journal_entry_id uuid;

-- ---- demand items snapshot the credited account/fund (heads may change later) -
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS fund_id uuid;

-- ---- payments ----------------------------------------------------------------
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gateway_order_id varchar(64);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS gateway_payment_id varchar(64);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS idempotency_key varchar(128);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS deposit_account_id uuid;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS cheque_number varchar(32);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS failure_reason text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS reversal_reason text;

-- ---- allocations: interest/principal split, opening dues, advances ----------
ALTER TABLE payment_allocations ALTER COLUMN demand_id DROP NOT NULL;
ALTER TABLE payment_allocations ADD COLUMN IF NOT EXISTS principal_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payment_allocations ADD COLUMN IF NOT EXISTS interest_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payment_allocations ADD COLUMN IF NOT EXISTS allocation_type varchar(16) NOT NULL DEFAULT 'payment';
ALTER TABLE payment_allocations ADD COLUMN IF NOT EXISTS journal_entry_id uuid;
ALTER TABLE payment_allocations ADD COLUMN IF NOT EXISTS reversed_at timestamptz;

-- ---- receipts ----------------------------------------------------------------
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'issued';
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;

-- ---- constraints (guarded so the script stays re-runnable) -------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'society_bank_accounts_type_chk') THEN
    ALTER TABLE society_bank_accounts ADD CONSTRAINT society_bank_accounts_type_chk
      CHECK (account_type IN ('savings','current'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'society_payment_methods_type_chk') THEN
    ALTER TABLE society_payment_methods ADD CONSTRAINT society_payment_methods_type_chk
      CHECK (method_type IN ('upi_qr','bank_transfer'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'society_payment_methods_content_chk') THEN
    ALTER TABLE society_payment_methods ADD CONSTRAINT society_payment_methods_content_chk
      CHECK ((method_type = 'upi_qr' AND (upi_id IS NOT NULL OR qr_image_object_key IS NOT NULL))
          OR (method_type = 'bank_transfer' AND bank_account_id IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_heads_method_chk') THEN
    ALTER TABLE maintenance_heads ADD CONSTRAINT maintenance_heads_method_chk
      CHECK (calculation_method IN ('fixed_per_flat','per_sqft'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_heads_fund_fk') THEN
    ALTER TABLE maintenance_heads ADD CONSTRAINT maintenance_heads_fund_fk
      FOREIGN KEY (society_id, fund_id) REFERENCES society_funds (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_run_fk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_run_fk
      FOREIGN KEY (society_id, billing_run_id) REFERENCES maintenance_billing_runs (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_cancel_journal_fk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_cancel_journal_fk
      FOREIGN KEY (society_id, cancellation_journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_status_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_status_chk
      CHECK (status IN ('posted','cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_month_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_month_chk
      CHECK (billing_month BETWEEN 1 AND 12 AND due_date >= bill_date);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_total_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_total_chk
      CHECK (total_amount = principal_amount + interest_amount);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demand_items_account_fk') THEN
    ALTER TABLE maintenance_demand_items ADD CONSTRAINT maintenance_demand_items_account_fk
      FOREIGN KEY (society_id, account_id) REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demand_items_fund_fk') THEN
    ALTER TABLE maintenance_demand_items ADD CONSTRAINT maintenance_demand_items_fund_fk
      FOREIGN KEY (society_id, fund_id) REFERENCES society_funds (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_status_chk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_status_chk
      CHECK (status IN ('initiated','pending_verification','approved','rejected','failed','reversed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_mode_chk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_mode_chk
      CHECK (payment_mode IN ('razorpay','upi','bank_transfer','cash','cheque'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_submitter_chk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_submitter_chk
      CHECK (submitted_by_type IN ('resident','staff'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_approved_journal_chk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_approved_journal_chk
      CHECK (status NOT IN ('approved','reversed') OR journal_entry_id IS NOT NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_deposit_account_fk') THEN
    ALTER TABLE payments ADD CONSTRAINT payments_deposit_account_fk
      FOREIGN KEY (society_id, deposit_account_id) REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_allocations_type_chk') THEN
    ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocations_type_chk
      CHECK (allocation_type IN ('payment','advance'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_allocations_split_chk') THEN
    ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocations_split_chk
      CHECK (principal_amount >= 0 AND interest_amount >= 0
             AND principal_amount + interest_amount = allocated_amount);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payment_allocations_journal_fk') THEN
    ALTER TABLE payment_allocations ADD CONSTRAINT payment_allocations_journal_fk
      FOREIGN KEY (society_id, journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'receipts_status_chk') THEN
    ALTER TABLE receipts ADD CONSTRAINT receipts_status_chk CHECK (status IN ('issued','cancelled'));
  END IF;
END $$;

-- Extra (supplementary) bills: one-off charges raised for a month that already has its regular
-- bill (e.g. an electricity share or a repair). They always carry a reason and never carry interest.
ALTER TABLE maintenance_billing_runs ADD COLUMN IF NOT EXISTS run_type varchar(16) NOT NULL DEFAULT 'regular';
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS demand_type varchar(16) NOT NULL DEFAULT 'regular';
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS extra_reason text;
-- Residential or commercial when billed (from the unit type), for the income split in reports.
-- NULL on bills issued before this was recorded: reports then use the unit's current flat_type.
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS unit_usage varchar(16);
ALTER TABLE maintenance_demands DROP CONSTRAINT IF EXISTS maintenance_demands_usage_chk;
ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_usage_chk
  CHECK (unit_usage IS NULL OR unit_usage IN ('residential','commercial'));
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_billing_runs_type_chk') THEN
    ALTER TABLE maintenance_billing_runs ADD CONSTRAINT maintenance_billing_runs_type_chk
      CHECK (run_type IN ('regular','supplementary'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_type_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_type_chk
      CHECK (demand_type IN ('regular','supplementary'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_extra_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_extra_chk
      CHECK (demand_type = 'regular'
             OR (extra_reason IS NOT NULL AND length(btrim(extra_reason)) >= 3 AND interest_amount = 0));
  END IF;
END $$;

-- One live REGULAR bill per flat per month (a cancelled bill can be re-issued). Extra bills are
-- not limited by this rule.
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_demands_regular_month_uq
  ON maintenance_demands (society_id, flat_id, billing_year, billing_month)
  WHERE status <> 'cancelled' AND demand_type = 'regular';
DROP INDEX IF EXISTS maintenance_demands_flat_month_uq;
CREATE INDEX IF NOT EXISTS maintenance_demands_society_period_idx
  ON maintenance_demands (society_id, billing_year, billing_month);

-- Gateway / client-retry de-duplication.
CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_order_uq
  ON payments (society_id, gateway_order_id) WHERE gateway_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_payment_uq
  ON payments (society_id, gateway_payment_id) WHERE gateway_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_uq
  ON payments (society_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
-- The same UTR cannot be pending/approved twice in a society (re-submission after rejection is fine).
CREATE UNIQUE INDEX IF NOT EXISTS payments_live_utr_uq
  ON payments (society_id, upper(utr_reference))
  WHERE utr_reference IS NOT NULL AND status IN ('pending_verification','approved');

CREATE INDEX IF NOT EXISTS payment_allocations_society_demand_idx
  ON payment_allocations (society_id, demand_id);

-- ============================================================================
-- Safeguards: approved money records are append-only.
-- ============================================================================

-- payments: cannot be deleted once approved/reversed; financial fields frozen after approval.
CREATE OR REPLACE FUNCTION trg_payments_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('approved','reversed') OR OLD.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNTING: approved payments cannot be deleted; reverse them instead';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('approved','reversed') THEN
    IF NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.flat_id IS DISTINCT FROM OLD.flat_id
       OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
       OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
       OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
       OR NEW.deposit_account_id IS DISTINCT FROM OLD.deposit_account_id
       OR NEW.society_id IS DISTINCT FROM OLD.society_id THEN
      RAISE EXCEPTION 'ACCOUNTING: an approved payment is immutable; reverse it instead';
    END IF;
    IF OLD.status = 'reversed' AND NEW.status <> 'reversed' THEN
      RAISE EXCEPTION 'ACCOUNTING: a reversed payment cannot change status';
    END IF;
    IF OLD.status = 'approved' AND NEW.status NOT IN ('approved','reversed') THEN
      RAISE EXCEPTION 'ACCOUNTING: an approved payment can only be reversed';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS payments_guard ON payments;
CREATE TRIGGER payments_guard BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION trg_payments_guard();

-- payment_allocations: never deleted; the only allowed change is marking them reversed.
CREATE OR REPLACE FUNCTION trg_allocations_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: payment allocations cannot be deleted';
  END IF;
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.demand_id IS DISTINCT FROM OLD.demand_id
     OR NEW.allocated_amount IS DISTINCT FROM OLD.allocated_amount
     OR NEW.principal_amount IS DISTINCT FROM OLD.principal_amount
     OR NEW.interest_amount IS DISTINCT FROM OLD.interest_amount
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
     OR NEW.society_id IS DISTINCT FROM OLD.society_id
     OR (OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at) THEN
    RAISE EXCEPTION 'ACCOUNTING: payment allocations are immutable (only reversal is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS payment_allocations_guard ON payment_allocations;
CREATE TRIGGER payment_allocations_guard BEFORE UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION trg_allocations_guard();

-- Over-allocation guard, checked at COMMIT: a payment cannot allocate more than its amount
-- (plus the full-year discount it earned: payment_capacity, defined below) and a
-- demand cannot receive more principal/interest than it billed.
CREATE OR REPLACE FUNCTION trg_allocations_limits() RETURNS trigger AS $$
DECLARE
  p_amount numeric; p_alloc numeric;
  d RECORD; d_p numeric; d_i numeric;
BEGIN
  p_amount := payment_capacity(NEW.society_id, NEW.payment_id);
  SELECT COALESCE(SUM(allocated_amount), 0) INTO p_alloc FROM payment_allocations
    WHERE society_id = NEW.society_id AND payment_id = NEW.payment_id AND reversed_at IS NULL;
  IF p_alloc > p_amount THEN
    RAISE EXCEPTION 'ACCOUNTING: payment over-allocated (% > %)', p_alloc, p_amount;
  END IF;
  IF NEW.demand_id IS NOT NULL THEN
    SELECT principal_amount, interest_amount, status INTO d FROM maintenance_demands
      WHERE society_id = NEW.society_id AND id = NEW.demand_id;
    SELECT COALESCE(SUM(principal_amount), 0), COALESCE(SUM(interest_amount), 0) INTO d_p, d_i
      FROM payment_allocations
      WHERE society_id = NEW.society_id AND demand_id = NEW.demand_id AND reversed_at IS NULL;
    IF d_p > d.principal_amount OR d_i > d.interest_amount THEN
      RAISE EXCEPTION 'ACCOUNTING: demand over-allocated';
    END IF;
    IF d.status = 'cancelled' AND (d_p > 0 OR d_i > 0) THEN
      RAISE EXCEPTION 'ACCOUNTING: cannot allocate to a cancelled demand';
    END IF;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS payment_allocations_limits ON payment_allocations;
CREATE CONSTRAINT TRIGGER payment_allocations_limits
  AFTER INSERT OR UPDATE ON payment_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_allocations_limits();

-- receipts: never deleted; only issued -> cancelled.
CREATE OR REPLACE FUNCTION trg_receipts_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: receipts cannot be deleted; cancel them instead';
  END IF;
  IF NEW.receipt_number IS DISTINCT FROM OLD.receipt_number
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.flat_id IS DISTINCT FROM OLD.flat_id
     OR NEW.receipt_date IS DISTINCT FROM OLD.receipt_date
     OR (OLD.status = 'cancelled' AND NEW.status <> 'cancelled') THEN
    RAISE EXCEPTION 'ACCOUNTING: receipts are immutable (only cancellation is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS receipts_guard ON receipts;
CREATE TRIGGER receipts_guard BEFORE UPDATE OR DELETE ON receipts
  FOR EACH ROW EXECUTE FUNCTION trg_receipts_guard();

-- demands: posted bills are never deleted and their amounts never change; only cancellation, and
-- the late penalty: penalty_amount (part of interest_amount) always equals the bill's live rows in
-- maintenance_late_penalties, whose trigger keeps it up to date.
CREATE OR REPLACE FUNCTION trg_demands_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: maintenance demands cannot be deleted; cancel them instead';
  END IF;
  IF NEW.penalty_amount IS DISTINCT FROM OLD.penalty_amount THEN
    IF OLD.status <> 'posted' OR NEW.status <> 'posted' THEN
      RAISE EXCEPTION 'ACCOUNTING: the late penalty of a cancelled bill cannot change';
    END IF;
    IF NEW.penalty_amount IS DISTINCT FROM (
         SELECT COALESCE(SUM(p.amount), 0) FROM maintenance_late_penalties p
         WHERE p.society_id = NEW.society_id AND p.demand_id = NEW.id AND p.waived_at IS NULL) THEN
      RAISE EXCEPTION 'ACCOUNTING: a posted demand is immutable (its late penalty must match the penalty records)';
    END IF;
    IF NEW.interest_amount < (
         SELECT COALESCE(SUM(a.interest_amount), 0) FROM payment_allocations a
         WHERE a.society_id = NEW.society_id AND a.demand_id = NEW.id AND a.reversed_at IS NULL) THEN
      RAISE EXCEPTION 'ACCOUNTING: a late penalty that is already paid cannot be removed';
    END IF;
  END IF;
  IF NEW.principal_amount IS DISTINCT FROM OLD.principal_amount
     OR NEW.interest_amount - NEW.penalty_amount IS DISTINCT FROM OLD.interest_amount - OLD.penalty_amount
     OR NEW.total_amount - NEW.penalty_amount IS DISTINCT FROM OLD.total_amount - OLD.penalty_amount
     OR NEW.flat_id IS DISTINCT FROM OLD.flat_id
     OR NEW.demand_number IS DISTINCT FROM OLD.demand_number
     OR NEW.bill_date IS DISTINCT FROM OLD.bill_date
     OR NEW.billing_year IS DISTINCT FROM OLD.billing_year
     OR NEW.billing_month IS DISTINCT FROM OLD.billing_month
     OR NEW.period_months IS DISTINCT FROM OLD.period_months
     OR NEW.demand_type IS DISTINCT FROM OLD.demand_type
     OR NEW.extra_reason IS DISTINCT FROM OLD.extra_reason
     OR NEW.unit_usage IS DISTINCT FROM OLD.unit_usage
     OR (OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id)
     OR (OLD.status = 'cancelled' AND NEW.status <> 'cancelled') THEN
    RAISE EXCEPTION 'ACCOUNTING: a posted demand is immutable (only cancellation is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_demands_guard ON maintenance_demands;
CREATE TRIGGER maintenance_demands_guard BEFORE UPDATE OR DELETE ON maintenance_demands
  FOR EACH ROW EXECUTE FUNCTION trg_demands_guard();

-- demand items: immutable once written.
CREATE OR REPLACE FUNCTION trg_demand_items_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ACCOUNTING: maintenance demand items are immutable';
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_demand_items_guard ON maintenance_demand_items;
CREATE TRIGGER maintenance_demand_items_guard BEFORE UPDATE OR DELETE ON maintenance_demand_items
  FOR EACH ROW EXECUTE FUNCTION trg_demand_items_guard();

-- ============================================================================
-- Unit types (1BHK, 2BHK, Shop - Small, ...) and charging by unit type.
-- Each society defines its own types; each type is residential or commercial.
-- A head with calculation_method 'per_unit_type' takes its amount from
-- maintenance_head_rates: one row per (head, type). A row with is_applicable =
-- false means "not charged for this type"; no row means "rate not set" and the
-- billing run skips such units with a reason (never a silent zero).
-- ============================================================================
CREATE TABLE IF NOT EXISTS unit_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  code varchar(32) NOT NULL,
  name varchar(64) NOT NULL,
  usage varchar(16) NOT NULL DEFAULT 'residential',
  display_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unit_types_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT unit_types_society_code_uq UNIQUE (society_id, code),
  CONSTRAINT unit_types_usage_chk CHECK (usage IN ('residential','commercial')),
  CONSTRAINT unit_types_name_chk CHECK (length(btrim(name)) >= 1)
);

ALTER TABLE flats ADD COLUMN IF NOT EXISTS unit_type_id uuid;
-- NO ACTION (checked at the end of the statement), not RESTRICT: deleting a whole society removes
-- its flats and unit types in one cascade. A type still used by a unit cannot be deleted on its own.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flats_unit_type_fk' AND confdeltype <> 'a') THEN
    ALTER TABLE flats DROP CONSTRAINT flats_unit_type_fk;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'flats_unit_type_fk') THEN
    ALTER TABLE flats ADD CONSTRAINT flats_unit_type_fk
      FOREIGN KEY (society_id, unit_type_id) REFERENCES unit_types (society_id, id) ON DELETE NO ACTION;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS flats_society_unit_type_idx ON flats (society_id, unit_type_id);

CREATE TABLE IF NOT EXISTS maintenance_head_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  head_id uuid NOT NULL,
  unit_type_id uuid NOT NULL,
  is_applicable boolean NOT NULL DEFAULT true,
  rate numeric(14,2),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_head_rates_head_fk FOREIGN KEY (society_id, head_id)
    REFERENCES maintenance_heads (society_id, id) ON DELETE CASCADE,
  CONSTRAINT maintenance_head_rates_type_fk FOREIGN KEY (society_id, unit_type_id)
    REFERENCES unit_types (society_id, id) ON DELETE CASCADE,
  CONSTRAINT maintenance_head_rates_head_type_uq UNIQUE (head_id, unit_type_id),
  CONSTRAINT maintenance_head_rates_rate_chk CHECK (
    (is_applicable AND rate IS NOT NULL AND rate >= 0) OR (NOT is_applicable AND rate IS NULL))
);
CREATE INDEX IF NOT EXISTS maintenance_head_rates_society_head_idx ON maintenance_head_rates (society_id, head_id);

ALTER TABLE maintenance_heads DROP CONSTRAINT IF EXISTS maintenance_heads_method_chk;
ALTER TABLE maintenance_heads ADD CONSTRAINT maintenance_heads_method_chk
  CHECK (calculation_method IN ('fixed_per_flat','per_sqft','per_unit_type'));

-- How each bill line was worked out, kept with the bill so later rate or type changes never
-- alter what an issued bill shows (NULL on lines billed before this was recorded).
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS calculation_method varchar(32);
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS rate numeric(14,2);
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS quantity numeric(10,2);
ALTER TABLE maintenance_demand_items ADD COLUMN IF NOT EXISTS unit_type_name varchar(64);

-- flats.flat_type (residential | commercial) follows the unit type's usage. When the type is
-- cleared (and flat_type is not set in the same update), the unit goes back to residential, so a
-- unit that is no longer a shop type does not keep counting as commercial.
CREATE OR REPLACE FUNCTION trg_flats_unit_type_usage() RETURNS trigger AS $$
BEGIN
  IF NEW.unit_type_id IS NOT NULL THEN
    SELECT usage INTO NEW.flat_type FROM unit_types WHERE society_id = NEW.society_id AND id = NEW.unit_type_id;
  ELSIF TG_OP = 'UPDATE' AND OLD.unit_type_id IS NOT NULL AND NEW.flat_type IS NOT DISTINCT FROM OLD.flat_type THEN
    NEW.flat_type := 'residential';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS flats_unit_type_usage ON flats;
CREATE TRIGGER flats_unit_type_usage BEFORE INSERT OR UPDATE OF unit_type_id, flat_type ON flats
  FOR EACH ROW EXECUTE FUNCTION trg_flats_unit_type_usage();

CREATE OR REPLACE FUNCTION trg_unit_types_usage_sync() RETURNS trigger AS $$
BEGIN
  IF NEW.usage IS DISTINCT FROM OLD.usage THEN
    UPDATE flats SET flat_type = NEW.usage, updated_at = now()
    WHERE society_id = NEW.society_id AND unit_type_id = NEW.id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS unit_types_usage_sync ON unit_types;
CREATE TRIGGER unit_types_usage_sync AFTER UPDATE OF usage ON unit_types
  FOR EACH ROW EXECUTE FUNCTION trg_unit_types_usage_sync();

-- Special amount for one unit on one charge head (a committee decision), used by billing in place
-- of the head's normal amount. amount 0 = the head is not charged to that unit. A reason is required.
CREATE TABLE IF NOT EXISTS maintenance_unit_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  head_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL,
  reason text NOT NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_unit_overrides_head_fk FOREIGN KEY (society_id, head_id)
    REFERENCES maintenance_heads (society_id, id) ON DELETE CASCADE,
  CONSTRAINT maintenance_unit_overrides_flat_fk FOREIGN KEY (society_id, flat_id)
    REFERENCES flats (society_id, id) ON DELETE CASCADE,
  CONSTRAINT maintenance_unit_overrides_head_flat_uq UNIQUE (head_id, flat_id),
  CONSTRAINT maintenance_unit_overrides_amount_chk CHECK (amount >= 0),
  CONSTRAINT maintenance_unit_overrides_reason_chk CHECK (length(btrim(reason)) BETWEEN 3 AND 500)
);
CREATE INDEX IF NOT EXISTS maintenance_unit_overrides_society_idx ON maintenance_unit_overrides (society_id, flat_id);

-- ============================================================================
-- Billing frequency: a society bills every 1, 3, 6 or 12 months. A regular bill covers
-- period_months whole months starting at (billing_year, billing_month); every bill issued before
-- this existed covers one month (the default), so monthly societies are unaffected.
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS billing_frequency_months integer NOT NULL DEFAULT 1;
ALTER TABLE maintenance_billing_runs ADD COLUMN IF NOT EXISTS period_months integer NOT NULL DEFAULT 1;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS period_months integer NOT NULL DEFAULT 1;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'society_settings_billing_frequency_chk') THEN
    ALTER TABLE society_settings ADD CONSTRAINT society_settings_billing_frequency_chk
      CHECK (billing_frequency_months IN (1, 3, 6, 12));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_billing_runs_period_chk') THEN
    ALTER TABLE maintenance_billing_runs ADD CONSTRAINT maintenance_billing_runs_period_chk
      CHECK (period_months IN (1, 3, 6, 12) AND (run_type = 'regular' OR period_months = 1));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_period_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_period_chk
      CHECK (period_months IN (1, 3, 6, 12) AND (demand_type = 'regular' OR period_months = 1));
  END IF;
  -- No month of a flat is ever covered by two live regular bills, whatever their lengths.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_no_overlap') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_no_overlap
      EXCLUDE USING gist (
        society_id WITH =,
        flat_id WITH =,
        int4range(billing_year * 12 + billing_month, billing_year * 12 + billing_month + period_months) WITH &&
      ) WHERE (status <> 'cancelled' AND demand_type = 'regular');
  END IF;
END $$;

-- ============================================================================
-- Paying ahead, and the optional full-year discount.
-- pay_ahead: the head is part of the amount members pay ahead (untick for variable charges such as
-- metered water). year_discount: the full-year discount is worked out on this head too.
-- ============================================================================
ALTER TABLE maintenance_heads ADD COLUMN IF NOT EXISTS pay_ahead boolean NOT NULL DEFAULT true;
ALTER TABLE maintenance_heads ADD COLUMN IF NOT EXISTS year_discount boolean NOT NULL DEFAULT true;

-- One offer per society and year (12 months from starts_on). No row = no discount (the default).
CREATE TABLE IF NOT EXISTS maintenance_year_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  starts_on date NOT NULL,
  last_payment_date date NOT NULL,
  discount_type varchar(16) NOT NULL,
  value numeric(14,2) NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_year_offers_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT maintenance_year_offers_society_year_uq UNIQUE (society_id, starts_on),
  CONSTRAINT maintenance_year_offers_type_chk CHECK (discount_type IN ('percent','fixed','months_free')),
  CONSTRAINT maintenance_year_offers_value_chk CHECK (
    value > 0 AND (discount_type <> 'percent' OR value <= 100)
    AND (discount_type <> 'months_free' OR (value <= 11 AND value = trunc(value)))),
  CONSTRAINT maintenance_year_offers_dates_chk CHECK (
    EXTRACT(DAY FROM starts_on) = 1 AND last_payment_date >= starts_on
    AND last_payment_date < (starts_on + interval '1 year'))
);

-- A discount given: an extra credit in the flat's advance, tied to the payment that earned it.
-- Its terms are kept with it, so later changes to the offer never alter it.
CREATE TABLE IF NOT EXISTS maintenance_year_discounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  offer_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  discount_type varchar(16) NOT NULL,
  value numeric(14,2) NOT NULL,
  eligible_amount numeric(14,2) NOT NULL,
  amount numeric(14,2) NOT NULL,
  journal_entry_id uuid NOT NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversal_journal_entry_id uuid,
  CONSTRAINT maintenance_year_discounts_offer_fk FOREIGN KEY (society_id, offer_id)
    REFERENCES maintenance_year_offers (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_year_discounts_flat_fk FOREIGN KEY (society_id, flat_id)
    REFERENCES flats (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_year_discounts_payment_fk FOREIGN KEY (society_id, payment_id)
    REFERENCES payments (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_year_discounts_journal_fk FOREIGN KEY (society_id, journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_year_discounts_reversal_fk FOREIGN KEY (society_id, reversal_journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_year_discounts_amount_chk CHECK (amount > 0 AND amount <= eligible_amount),
  CONSTRAINT maintenance_year_discounts_reversal_chk CHECK ((reversed_at IS NULL) = (reversal_journal_entry_id IS NULL))
);
-- One live discount per flat and year.
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_year_discounts_live_uq
  ON maintenance_year_discounts (society_id, offer_id, flat_id) WHERE reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS maintenance_year_discounts_payment_idx ON maintenance_year_discounts (society_id, payment_id);
CREATE INDEX IF NOT EXISTS maintenance_year_discounts_flat_idx ON maintenance_year_discounts (society_id, flat_id);

CREATE OR REPLACE FUNCTION trg_year_discounts_guard() RETURNS trigger AS $$
DECLARE p_flat uuid;
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: a full-year discount cannot be deleted; reverse the payment instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT flat_id INTO p_flat FROM payments WHERE society_id = NEW.society_id AND id = NEW.payment_id;
    IF p_flat IS DISTINCT FROM NEW.flat_id THEN
      RAISE EXCEPTION 'ACCOUNTING: a full-year discount must be for the flat that paid';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.reversed_at IS NOT NULL
     OR NEW.society_id IS DISTINCT FROM OLD.society_id OR NEW.offer_id IS DISTINCT FROM OLD.offer_id
     OR NEW.flat_id IS DISTINCT FROM OLD.flat_id OR NEW.payment_id IS DISTINCT FROM OLD.payment_id
     OR NEW.discount_type IS DISTINCT FROM OLD.discount_type OR NEW.value IS DISTINCT FROM OLD.value
     OR NEW.eligible_amount IS DISTINCT FROM OLD.eligible_amount OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNTING: a full-year discount is immutable (only reversal is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_year_discounts_guard ON maintenance_year_discounts;
CREATE TRIGGER maintenance_year_discounts_guard BEFORE INSERT OR UPDATE OR DELETE ON maintenance_year_discounts
  FOR EACH ROW EXECUTE FUNCTION trg_year_discounts_guard();

-- What a payment can settle: its amount plus the live full-year discount it earned.
CREATE OR REPLACE FUNCTION payment_capacity(p_society uuid, p_payment uuid) RETURNS numeric AS $$
  SELECT p.amount + COALESCE((SELECT SUM(y.amount) FROM maintenance_year_discounts y
                              WHERE y.society_id = p.society_id AND y.payment_id = p.id AND y.reversed_at IS NULL), 0)
  FROM payments p WHERE p.society_id = p_society AND p.id = p_payment
$$ LANGUAGE sql STABLE;

-- Checked at COMMIT: a discount taken back must not leave its payment over-allocated.
CREATE OR REPLACE FUNCTION trg_year_discounts_limits() RETURNS trigger AS $$
BEGIN
  IF (SELECT COALESCE(SUM(allocated_amount), 0) FROM payment_allocations
      WHERE society_id = NEW.society_id AND payment_id = NEW.payment_id AND reversed_at IS NULL)
     > payment_capacity(NEW.society_id, NEW.payment_id) THEN
    RAISE EXCEPTION 'ACCOUNTING: payment over-allocated after the full-year discount changed';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_year_discounts_limits ON maintenance_year_discounts;
CREATE CONSTRAINT TRIGGER maintenance_year_discounts_limits
  AFTER INSERT OR UPDATE ON maintenance_year_discounts
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_year_discounts_limits();

-- ============================================================================
-- Late penalty: an amount (or a percentage of the unpaid maintenance) added to a regular bill for
-- each month it stays unpaid past its due date. Off by default. While it is on it replaces late
-- interest. It is charged only for dates on or after late_penalty_from (the day it was turned on).
-- ============================================================================
ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS late_penalty_type varchar(16) NOT NULL DEFAULT 'none';
ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS late_penalty_value numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS late_penalty_max numeric(14,2);
ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS late_penalty_from date;
ALTER TABLE maintenance_billing_runs ADD COLUMN IF NOT EXISTS late_penalty_amount numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE maintenance_demands ADD COLUMN IF NOT EXISTS penalty_amount numeric(14,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'society_settings_late_penalty_chk') THEN
    ALTER TABLE society_settings ADD CONSTRAINT society_settings_late_penalty_chk CHECK (
      late_penalty_type IN ('none','fixed','percent')
      AND (late_penalty_type = 'none' OR (late_penalty_value > 0 AND late_penalty_from IS NOT NULL))
      AND (late_penalty_type <> 'percent' OR late_penalty_value <= 100)
      AND (late_penalty_max IS NULL OR late_penalty_max > 0));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_demands_penalty_chk') THEN
    ALTER TABLE maintenance_demands ADD CONSTRAINT maintenance_demands_penalty_chk
      CHECK (penalty_amount >= 0 AND penalty_amount <= interest_amount);
  END IF;
END $$;

-- One row per bill and late month. The terms are kept with it, so later changes never alter it.
-- A removed (waived) month keeps its row and is never charged again.
CREATE TABLE IF NOT EXISTS maintenance_late_penalties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  demand_id uuid NOT NULL,
  flat_id uuid NOT NULL,
  billing_run_id uuid NOT NULL,
  charge_month integer NOT NULL,
  charged_on date NOT NULL,
  penalty_type varchar(16) NOT NULL,
  value numeric(14,2) NOT NULL,
  unpaid_amount numeric(14,2) NOT NULL,
  amount numeric(14,2) NOT NULL,
  journal_entry_id uuid NOT NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  waived_at timestamptz,
  waived_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  waive_reason text,
  waiver_journal_entry_id uuid,
  CONSTRAINT maintenance_late_penalties_demand_fk FOREIGN KEY (society_id, demand_id)
    REFERENCES maintenance_demands (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_late_penalties_flat_fk FOREIGN KEY (society_id, flat_id)
    REFERENCES flats (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_late_penalties_run_fk FOREIGN KEY (society_id, billing_run_id)
    REFERENCES maintenance_billing_runs (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_late_penalties_journal_fk FOREIGN KEY (society_id, journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_late_penalties_waiver_fk FOREIGN KEY (society_id, waiver_journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT maintenance_late_penalties_month_uq UNIQUE (society_id, demand_id, charge_month),
  CONSTRAINT maintenance_late_penalties_type_chk CHECK (penalty_type IN ('fixed','percent')),
  CONSTRAINT maintenance_late_penalties_amount_chk CHECK (amount > 0 AND value > 0 AND unpaid_amount > 0),
  CONSTRAINT maintenance_late_penalties_waiver_chk CHECK (
    (waived_at IS NULL AND waive_reason IS NULL AND waiver_journal_entry_id IS NULL)
    OR (waived_at IS NOT NULL AND length(btrim(waive_reason)) >= 3 AND waiver_journal_entry_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS maintenance_late_penalties_flat_idx ON maintenance_late_penalties (society_id, flat_id);
CREATE INDEX IF NOT EXISTS maintenance_late_penalties_run_idx ON maintenance_late_penalties (society_id, billing_run_id);

CREATE OR REPLACE FUNCTION trg_late_penalties_guard() RETURNS trigger AS $$
DECLARE d RECORD;
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: a late penalty cannot be deleted; remove it with a reason instead';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT flat_id, status, demand_type, due_date INTO d FROM maintenance_demands
      WHERE society_id = NEW.society_id AND id = NEW.demand_id;
    IF d.flat_id IS DISTINCT FROM NEW.flat_id OR d.status <> 'posted' OR d.demand_type <> 'regular'
       OR d.due_date >= NEW.charged_on OR NEW.waived_at IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNTING: a late penalty needs a live regular bill of the same flat that is past its due date';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.waived_at IS NOT NULL
     OR NEW.society_id IS DISTINCT FROM OLD.society_id OR NEW.demand_id IS DISTINCT FROM OLD.demand_id
     OR NEW.flat_id IS DISTINCT FROM OLD.flat_id OR NEW.billing_run_id IS DISTINCT FROM OLD.billing_run_id
     OR NEW.charge_month IS DISTINCT FROM OLD.charge_month OR NEW.charged_on IS DISTINCT FROM OLD.charged_on
     OR NEW.penalty_type IS DISTINCT FROM OLD.penalty_type OR NEW.value IS DISTINCT FROM OLD.value
     OR NEW.unpaid_amount IS DISTINCT FROM OLD.unpaid_amount OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'ACCOUNTING: a late penalty is immutable (it can only be removed, once)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_late_penalties_guard ON maintenance_late_penalties;
CREATE TRIGGER maintenance_late_penalties_guard BEFORE INSERT OR UPDATE OR DELETE ON maintenance_late_penalties
  FOR EACH ROW EXECUTE FUNCTION trg_late_penalties_guard();

-- Keeps the bill's own amounts in step with its live penalties.
CREATE OR REPLACE FUNCTION trg_late_penalties_sync() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN NULL; END IF;
  UPDATE maintenance_demands d
     SET penalty_amount = s.live,
         interest_amount = d.interest_amount - d.penalty_amount + s.live,
         total_amount = d.total_amount - d.penalty_amount + s.live
    FROM (SELECT COALESCE(SUM(amount), 0) AS live FROM maintenance_late_penalties
          WHERE society_id = NEW.society_id AND demand_id = NEW.demand_id AND waived_at IS NULL) s
   WHERE d.society_id = NEW.society_id AND d.id = NEW.demand_id AND d.penalty_amount <> s.live;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS maintenance_late_penalties_sync ON maintenance_late_penalties;
CREATE TRIGGER maintenance_late_penalties_sync AFTER INSERT OR UPDATE ON maintenance_late_penalties
  FOR EACH ROW EXECUTE FUNCTION trg_late_penalties_sync();
