-- ============================================================================
-- Milestone 5: expenses, vendor payments and funds — schema additions + safeguards.
-- Idempotent: safe to run repeatedly (npm run db:expenses).
-- Mirrors db/schema/accounting.ts + db/schema/society.ts. Run AFTER
-- npm run db:accounting-safeguards and npm run db:collections.
-- ============================================================================

-- ---- settings: maker-checker for expenses ------------------------------------
ALTER TABLE society_settings ADD COLUMN IF NOT EXISTS expense_maker_checker boolean NOT NULL DEFAULT false;

-- ---- vendors: payment details + default expense ledger ------------------------
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS bank_account_name varchar(255);
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS bank_account_number varchar(34);
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS bank_ifsc varchar(11);
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS upi_id varchar(128);
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS default_account_id uuid;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS notes text;

-- ---- bills: vendor bills (payables) and direct (paid-on-the-spot) expenses ----
ALTER TABLE bills ADD COLUMN IF NOT EXISTS bill_type varchar(16) NOT NULL DEFAULT 'vendor_bill';
ALTER TABLE bills ADD COLUMN IF NOT EXISTS fund_id uuid;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS financial_year_id uuid;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS reference_number varchar(64);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS posting_date date;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS paid_from_account_id uuid;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_mode varchar(16);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS payment_reference varchar(64);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS idempotency_key varchar(128);
ALTER TABLE bills ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS approved_at timestamptz;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS rejected_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS rejected_at timestamptz;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancelled_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancelled_at timestamptz;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancel_reason text;
ALTER TABLE bills ADD COLUMN IF NOT EXISTS cancellation_journal_entry_id uuid;
-- a direct expense may have no vendor and no vendor invoice number
ALTER TABLE bills ALTER COLUMN vendor_id DROP NOT NULL;
ALTER TABLE bills ALTER COLUMN bill_number DROP NOT NULL;
-- replaced by bills_vendor_invoice_uq (case-insensitive, ignores cancelled bills)
DROP INDEX IF EXISTS bills_society_vendor_number_uq;

-- ---- fund transactions ------------------------------------------------------
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS financial_year_id uuid;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS transaction_number varchar(64);
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS counter_account_id uuid;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS to_fund_id uuid;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS reference varchar(64);
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'posted';
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS reversal_journal_entry_id uuid;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS reversed_at timestamptz;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS reversed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS reversal_reason text;
ALTER TABLE fund_transactions ADD COLUMN IF NOT EXISTS idempotency_key varchar(128);
-- every fund transaction is backed by a posted journal entry
ALTER TABLE fund_transactions ALTER COLUMN journal_entry_id SET NOT NULL;

-- ---- vendor payments ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS vendor_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  vendor_id uuid NOT NULL,
  financial_year_id uuid NOT NULL,
  payment_number varchar(64) NOT NULL,
  payment_date date NOT NULL,
  amount numeric(14,2) NOT NULL,
  payment_mode varchar(16) NOT NULL,
  paid_from_account_id uuid NOT NULL,
  reference varchar(64),
  remarks text,
  status varchar(16) NOT NULL DEFAULT 'posted',
  journal_entry_id uuid NOT NULL,
  reversal_journal_entry_id uuid,
  reversed_at timestamptz,
  reversed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reversal_reason text,
  idempotency_key varchar(128),
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_payments_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT vendor_payments_vendor_fk FOREIGN KEY (society_id, vendor_id)
    REFERENCES vendors (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payments_fy_fk FOREIGN KEY (society_id, financial_year_id)
    REFERENCES financial_years (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payments_account_fk FOREIGN KEY (society_id, paid_from_account_id)
    REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payments_journal_fk FOREIGN KEY (society_id, journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payments_reversal_journal_fk FOREIGN KEY (society_id, reversal_journal_entry_id)
    REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payments_amount_chk CHECK (amount > 0),
  CONSTRAINT vendor_payments_mode_chk CHECK (payment_mode IN ('cash','bank_transfer','cheque','upi')),
  CONSTRAINT vendor_payments_status_chk CHECK (status IN ('posted','reversed')),
  CONSTRAINT vendor_payments_reversal_chk CHECK (status <> 'reversed' OR reversal_journal_entry_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_payments_number_uq
  ON vendor_payments (society_id, financial_year_id, payment_number);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_payments_idempotency_uq
  ON vendor_payments (society_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS vendor_payments_society_vendor_idx
  ON vendor_payments (society_id, vendor_id, payment_date);

CREATE TABLE IF NOT EXISTS vendor_payment_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  vendor_payment_id uuid NOT NULL,
  bill_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL,
  reversed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vendor_payment_allocations_payment_fk FOREIGN KEY (society_id, vendor_payment_id)
    REFERENCES vendor_payments (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payment_allocations_bill_fk FOREIGN KEY (society_id, bill_id)
    REFERENCES bills (society_id, id) ON DELETE RESTRICT,
  CONSTRAINT vendor_payment_allocations_amount_chk CHECK (amount > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_payment_allocations_pay_bill_uq
  ON vendor_payment_allocations (society_id, vendor_payment_id, bill_id);
CREATE INDEX IF NOT EXISTS vendor_payment_allocations_bill_idx
  ON vendor_payment_allocations (society_id, bill_id);

-- ---- constraints on pre-existing tables (added once, by name) ---------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vendors_default_account_fk') THEN
    ALTER TABLE vendors ADD CONSTRAINT vendors_default_account_fk
      FOREIGN KEY (society_id, default_account_id) REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_fund_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_fund_fk
      FOREIGN KEY (society_id, fund_id) REFERENCES society_funds (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_fy_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_fy_fk
      FOREIGN KEY (society_id, financial_year_id) REFERENCES financial_years (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_paid_from_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_paid_from_fk
      FOREIGN KEY (society_id, paid_from_account_id) REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_cancel_journal_fk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_cancel_journal_fk
      FOREIGN KEY (society_id, cancellation_journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_total_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_total_chk CHECK (total_amount = amount + tax_amount);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_due_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_due_chk CHECK (due_date IS NULL OR due_date >= bill_date);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_status_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_status_chk CHECK (status IN
      ('draft','pending_approval','approved','partially_paid','paid','rejected','cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_type_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_type_chk CHECK (
      (bill_type = 'vendor_bill' AND vendor_id IS NOT NULL)
      OR (bill_type = 'direct_expense' AND paid_from_account_id IS NOT NULL AND payment_mode IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_payment_mode_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_payment_mode_chk CHECK (
      payment_mode IS NULL OR payment_mode IN ('cash','bank_transfer','cheque','upi'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_posted_journal_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_posted_journal_chk CHECK (
      status NOT IN ('approved','partially_paid','paid','cancelled')
      OR (journal_entry_id IS NOT NULL AND reference_number IS NOT NULL AND posting_date IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bills_cancel_journal_chk') THEN
    ALTER TABLE bills ADD CONSTRAINT bills_cancel_journal_chk CHECK (
      status <> 'cancelled' OR cancellation_journal_entry_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_society_id_id_uq') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_to_fund_fk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_to_fund_fk
      FOREIGN KEY (society_id, to_fund_id) REFERENCES society_funds (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_counter_account_fk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_counter_account_fk
      FOREIGN KEY (society_id, counter_account_id) REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_fy_fk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_fy_fk
      FOREIGN KEY (society_id, financial_year_id) REFERENCES financial_years (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_reversal_journal_fk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_reversal_journal_fk
      FOREIGN KEY (society_id, reversal_journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_type_chk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_type_chk CHECK (
      transaction_type IN ('contribution','utilization','transfer'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_shape_chk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_shape_chk CHECK (
      (transaction_type = 'transfer' AND to_fund_id IS NOT NULL AND to_fund_id <> fund_id AND counter_account_id IS NULL)
      OR (transaction_type <> 'transfer' AND to_fund_id IS NULL AND counter_account_id IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fund_transactions_status_chk') THEN
    ALTER TABLE fund_transactions ADD CONSTRAINT fund_transactions_status_chk CHECK (
      status IN ('posted','reversed') AND (status <> 'reversed' OR reversal_journal_entry_id IS NOT NULL));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS bills_vendor_invoice_uq
  ON bills (society_id, vendor_id, upper(bill_number))
  WHERE bill_number IS NOT NULL AND vendor_id IS NOT NULL AND status <> 'cancelled';
CREATE UNIQUE INDEX IF NOT EXISTS bills_reference_uq
  ON bills (society_id, reference_number) WHERE reference_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bills_idempotency_uq
  ON bills (society_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS bills_society_vendor_idx ON bills (society_id, vendor_id);
CREATE INDEX IF NOT EXISTS bills_society_date_idx ON bills (society_id, bill_date);
CREATE UNIQUE INDEX IF NOT EXISTS fund_transactions_idempotency_uq
  ON fund_transactions (society_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS fund_transactions_society_date_idx
  ON fund_transactions (society_id, transaction_date);

-- ============================================================================
-- Safeguards: posted documents are immutable; money moves only by reversal.
-- ============================================================================

-- ---- bills ------------------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_bills_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNTING: a posted bill cannot be deleted; cancel it instead';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.journal_entry_id IS NOT NULL THEN
    IF NEW.society_id IS DISTINCT FROM OLD.society_id
       OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
       OR NEW.bill_type IS DISTINCT FROM OLD.bill_type
       OR NEW.expense_account_id IS DISTINCT FROM OLD.expense_account_id
       OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
       OR NEW.amount IS DISTINCT FROM OLD.amount
       OR NEW.tax_amount IS DISTINCT FROM OLD.tax_amount
       OR NEW.total_amount IS DISTINCT FROM OLD.total_amount
       OR NEW.bill_date IS DISTINCT FROM OLD.bill_date
       OR NEW.posting_date IS DISTINCT FROM OLD.posting_date
       OR NEW.bill_number IS DISTINCT FROM OLD.bill_number
       OR NEW.reference_number IS DISTINCT FROM OLD.reference_number
       OR NEW.paid_from_account_id IS DISTINCT FROM OLD.paid_from_account_id
       OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
       OR NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
       OR (OLD.cancellation_journal_entry_id IS NOT NULL
           AND NEW.cancellation_journal_entry_id IS DISTINCT FROM OLD.cancellation_journal_entry_id) THEN
      RAISE EXCEPTION 'ACCOUNTING: a posted bill is immutable (only payment status or cancellation can change)';
    END IF;
    IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'ACCOUNTING: a cancelled bill cannot change status';
    END IF;
    IF NEW.status NOT IN ('approved','partially_paid','paid','cancelled') THEN
      RAISE EXCEPTION 'ACCOUNTING: a posted bill cannot go back to %', NEW.status;
    END IF;
  ELSIF NEW.journal_entry_id IS NOT NULL AND NEW.status NOT IN ('approved','paid') THEN
    RAISE EXCEPTION 'ACCOUNTING: a bill is posted only by approving it';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS bills_guard ON bills;
CREATE TRIGGER bills_guard BEFORE UPDATE OR DELETE ON bills
  FOR EACH ROW EXECUTE FUNCTION trg_bills_guard();

-- ---- vendor payments ----------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_vendor_payments_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: vendor payments cannot be deleted; reverse them instead';
  END IF;
  IF NEW.society_id IS DISTINCT FROM OLD.society_id
     OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
     OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
     OR NEW.paid_from_account_id IS DISTINCT FROM OLD.paid_from_account_id
     OR NEW.payment_number IS DISTINCT FROM OLD.payment_number
     OR NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
     OR NEW.reference IS DISTINCT FROM OLD.reference
     OR (OLD.status = 'reversed') THEN
    RAISE EXCEPTION 'ACCOUNTING: a vendor payment is immutable (only reversal is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vendor_payments_guard ON vendor_payments;
CREATE TRIGGER vendor_payments_guard BEFORE UPDATE OR DELETE ON vendor_payments
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_payments_guard();

-- ---- vendor payment allocations: immutable, only reversal ---------------------
CREATE OR REPLACE FUNCTION trg_vendor_allocations_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: vendor payment allocations cannot be deleted';
  END IF;
  IF NEW.society_id IS DISTINCT FROM OLD.society_id
     OR NEW.vendor_payment_id IS DISTINCT FROM OLD.vendor_payment_id
     OR NEW.bill_id IS DISTINCT FROM OLD.bill_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR (OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at) THEN
    RAISE EXCEPTION 'ACCOUNTING: vendor payment allocations are immutable (only reversal is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vendor_payment_allocations_guard ON vendor_payment_allocations;
CREATE TRIGGER vendor_payment_allocations_guard BEFORE UPDATE OR DELETE ON vendor_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_allocations_guard();

-- ---- allocation limits, checked at COMMIT (all rows of the transaction visible) ---
CREATE OR REPLACE FUNCTION trg_vendor_allocations_limits() RETURNS trigger AS $$
DECLARE
  b RECORD; p RECORD; b_paid numeric; p_alloc numeric;
BEGIN
  SELECT * INTO p FROM vendor_payments WHERE society_id = NEW.society_id AND id = NEW.vendor_payment_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: vendor payment not found for allocation'; END IF;
  SELECT * INTO b FROM bills WHERE society_id = NEW.society_id AND id = NEW.bill_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: bill not found for allocation'; END IF;
  IF b.vendor_id IS DISTINCT FROM p.vendor_id THEN
    RAISE EXCEPTION 'ACCOUNTING: a payment can only settle bills of its own vendor';
  END IF;
  IF NEW.reversed_at IS NULL AND p.status = 'reversed' THEN
    RAISE EXCEPTION 'ACCOUNTING: a reversed vendor payment cannot settle bills';
  END IF;
  SELECT COALESCE(SUM(amount), 0) INTO b_paid FROM vendor_payment_allocations
    WHERE society_id = NEW.society_id AND bill_id = NEW.bill_id AND reversed_at IS NULL;
  IF b_paid > b.total_amount THEN
    RAISE EXCEPTION 'ACCOUNTING: bill over-paid (% > %)', b_paid, b.total_amount;
  END IF;
  IF b_paid > 0 AND (b.bill_type <> 'vendor_bill' OR b.journal_entry_id IS NULL OR b.status = 'cancelled') THEN
    RAISE EXCEPTION 'ACCOUNTING: only approved vendor bills can be paid';
  END IF;
  SELECT COALESCE(SUM(amount), 0) INTO p_alloc FROM vendor_payment_allocations
    WHERE society_id = NEW.society_id AND vendor_payment_id = NEW.vendor_payment_id AND reversed_at IS NULL;
  IF p_alloc > p.amount THEN
    RAISE EXCEPTION 'ACCOUNTING: vendor payment over-allocated (% > %)', p_alloc, p.amount;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS vendor_payment_allocations_limits ON vendor_payment_allocations;
CREATE CONSTRAINT TRIGGER vendor_payment_allocations_limits
  AFTER INSERT OR UPDATE ON vendor_payment_allocations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION trg_vendor_allocations_limits();

-- ---- fund transactions ----------------------------------------------------------
CREATE OR REPLACE FUNCTION trg_fund_transactions_guard() RETURNS trigger AS $$
BEGIN
  IF current_setting('app.allow_ledger_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNTING: fund transactions cannot be deleted; reverse them instead';
  END IF;
  IF NEW.society_id IS DISTINCT FROM OLD.society_id
     OR NEW.fund_id IS DISTINCT FROM OLD.fund_id
     OR NEW.to_fund_id IS DISTINCT FROM OLD.to_fund_id
     OR NEW.counter_account_id IS DISTINCT FROM OLD.counter_account_id
     OR NEW.transaction_type IS DISTINCT FROM OLD.transaction_type
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.transaction_date IS DISTINCT FROM OLD.transaction_date
     OR NEW.transaction_number IS DISTINCT FROM OLD.transaction_number
     OR NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id
     OR (OLD.status = 'reversed') THEN
    RAISE EXCEPTION 'ACCOUNTING: a fund transaction is immutable (only reversal is allowed)';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS fund_transactions_guard ON fund_transactions;
CREATE TRIGGER fund_transactions_guard BEFORE UPDATE OR DELETE ON fund_transactions
  FOR EACH ROW EXECUTE FUNCTION trg_fund_transactions_guard();

-- ---- permissions catalogue ------------------------------------------------------
INSERT INTO permissions (code, module, description) VALUES
  ('expenses.view', 'expenses', 'View vendors, bills, vendor payments, payables and expense reports'),
  ('expenses.create', 'expenses', 'Create and edit vendors and bills, submit bills for approval'),
  ('expenses.approve', 'expenses', 'Approve, reject and cancel bills (posts them to the ledger); reverse vendor payments'),
  ('expenses.pay', 'expenses', 'Record payments to vendors against approved bills'),
  ('funds.view', 'funds', 'View society funds, balances and fund statements'),
  ('funds.manage', 'funds', 'Record and reverse fund contributions, utilizations and transfers')
ON CONFLICT (code) DO NOTHING;
