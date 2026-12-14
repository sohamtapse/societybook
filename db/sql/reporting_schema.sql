-- Milestone 6: reporting & bank reconciliation. Idempotent: safe to run more than once.
-- Apply with: npm run db:reporting

-- ------------------------------------------------------------------ cash / bank ledgers
-- Marks which asset ledgers are cash books and which are bank books (cash book, bank book,
-- bank reconciliation). Backfilled once, when the column is first added.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'chart_of_accounts' AND column_name = 'cash_bank_type'
  ) THEN
    ALTER TABLE chart_of_accounts ADD COLUMN cash_bank_type varchar(8);
    UPDATE chart_of_accounts SET cash_bank_type = 'cash' WHERE system_key = 'cash';
    UPDATE chart_of_accounts SET cash_bank_type = 'bank' WHERE system_key = 'bank';
    -- Other plain asset ledgers created under the same group as the system cash/bank ledgers.
    UPDATE chart_of_accounts a
       SET cash_bank_type = CASE WHEN a.name ILIKE '%cash%' THEN 'cash' ELSE 'bank' END
      FROM chart_of_accounts s
     WHERE s.society_id = a.society_id AND s.system_key IN ('cash', 'bank')
       AND a.parent_account_id = s.parent_account_id
       AND a.cash_bank_type IS NULL AND a.account_type = 'asset' AND NOT a.is_group
       AND NOT a.requires_flat AND NOT a.requires_vendor AND NOT a.requires_fund;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_cash_bank_chk') THEN
    ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_cash_bank_chk CHECK (
      cash_bank_type IS NULL OR (
        cash_bank_type IN ('cash', 'bank') AND account_type = 'asset' AND NOT is_group
        AND NOT requires_flat AND NOT requires_vendor AND NOT requires_fund
      )
    );
  END IF;
END $$;

-- Composite key so bank matches can reference a journal line within the same society.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'journal_lines_society_id_id_uq') THEN
    ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_society_id_id_uq UNIQUE (society_id, id);
  END IF;
END $$;

-- ------------------------------------------------------------------ statement imports
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE bank_statement_imports ALTER COLUMN bank_account_id DROP NOT NULL;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS file_sha256 varchar(64);
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS file_mime varchar(128);
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS column_mapping jsonb;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS row_count integer NOT NULL DEFAULT 0;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS total_debit numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS total_credit numeric(14,2) NOT NULL DEFAULT 0;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS status varchar(16) NOT NULL DEFAULT 'active';
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS discarded_at timestamptz;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS discarded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS discard_reason text;
ALTER TABLE bank_statement_imports ADD COLUMN IF NOT EXISTS notes text;
-- The table was unused before this milestone (no rows), so these can be made mandatory.
ALTER TABLE bank_statement_imports ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE bank_statement_imports ALTER COLUMN file_sha256 SET NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_imports_account_fk') THEN
    ALTER TABLE bank_statement_imports ADD CONSTRAINT bank_statement_imports_account_fk
      FOREIGN KEY (society_id, account_id) REFERENCES chart_of_accounts(society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_imports_status_chk') THEN
    ALTER TABLE bank_statement_imports ADD CONSTRAINT bank_statement_imports_status_chk
      CHECK (status IN ('active', 'discarded'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_imports_dates_chk') THEN
    ALTER TABLE bank_statement_imports ADD CONSTRAINT bank_statement_imports_dates_chk
      CHECK (statement_to_date >= statement_from_date);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_imports_discard_chk') THEN
    ALTER TABLE bank_statement_imports ADD CONSTRAINT bank_statement_imports_discard_chk
      CHECK ((status = 'discarded') = (discarded_at IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS bank_statement_imports_file_uq
  ON bank_statement_imports (society_id, account_id, file_sha256) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS bank_statement_imports_account_idx
  ON bank_statement_imports (society_id, account_id, statement_from_date);

-- ------------------------------------------------------------------ approved reconciliations
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE bank_reconciliations ALTER COLUMN bank_account_id DROP NOT NULL;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS prepared_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS report jsonb;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS reopened_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bank_reconciliations ADD COLUMN IF NOT EXISTS reopen_reason text;
ALTER TABLE bank_reconciliations ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE bank_reconciliations ALTER COLUMN status SET DEFAULT 'approved';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_society_id_id_uq') THEN
    ALTER TABLE bank_reconciliations ADD CONSTRAINT bank_reconciliations_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_account_fk') THEN
    ALTER TABLE bank_reconciliations ADD CONSTRAINT bank_reconciliations_account_fk
      FOREIGN KEY (society_id, account_id) REFERENCES chart_of_accounts(society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_status_chk') THEN
    ALTER TABLE bank_reconciliations ADD CONSTRAINT bank_reconciliations_status_chk
      CHECK (status IN ('approved', 'reopened'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_approved_chk') THEN
    ALTER TABLE bank_reconciliations ADD CONSTRAINT bank_reconciliations_approved_chk
      CHECK (approved_at IS NOT NULL AND report IS NOT NULL AND reconciling_difference = 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_reconciliations_reopen_chk') THEN
    ALTER TABLE bank_reconciliations ADD CONSTRAINT bank_reconciliations_reopen_chk
      CHECK ((status = 'reopened') = (reopened_at IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS bank_reconciliations_live_uq
  ON bank_reconciliations (society_id, account_id, as_of_date) WHERE status = 'approved';

-- ------------------------------------------------------------------ statement rows
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS row_number integer;
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS ignore_reason text;
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS ignored_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS ignored_at timestamptz;
ALTER TABLE bank_statement_transactions ADD COLUMN IF NOT EXISTS reconciliation_id uuid;
ALTER TABLE bank_statement_transactions DROP COLUMN IF EXISTS matched_journal_entry_id;
ALTER TABLE bank_statement_transactions ALTER COLUMN account_id SET NOT NULL;
ALTER TABLE bank_statement_transactions ALTER COLUMN row_number SET NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_transactions_society_id_id_uq') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_statement_transactions_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_account_fk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_account_fk
      FOREIGN KEY (society_id, account_id) REFERENCES chart_of_accounts(society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_reconciliation_fk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_reconciliation_fk
      FOREIGN KEY (society_id, reconciliation_id) REFERENCES bank_reconciliations(society_id, id) ON DELETE RESTRICT;
  END IF;
  -- Statement rows belong to an import that is never deleted (only discarded): no cascade.
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_import_fk' AND confdeltype = 'c') THEN
    ALTER TABLE bank_statement_transactions DROP CONSTRAINT bank_stmt_txns_import_fk;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_import_fk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_import_fk
      FOREIGN KEY (society_id, import_id) REFERENCES bank_statement_imports(society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_one_side_chk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_one_side_chk
      CHECK ((debit > 0) <> (credit > 0));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_status_chk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_status_chk
      CHECK (match_status IN ('unmatched', 'suggested', 'ambiguous', 'matched', 'ignored'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_stmt_txns_ignore_chk') THEN
    ALTER TABLE bank_statement_transactions ADD CONSTRAINT bank_stmt_txns_ignore_chk
      CHECK ((match_status = 'ignored') = (ignored_at IS NOT NULL AND ignore_reason IS NOT NULL));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS bank_stmt_txns_import_row_uq
  ON bank_statement_transactions (society_id, import_id, row_number);
CREATE INDEX IF NOT EXISTS bank_stmt_txns_account_date_idx
  ON bank_statement_transactions (society_id, account_id, transaction_date);

-- ------------------------------------------------------------------ matches
-- A statement row is matched to one or more book (journal) lines on the same bank ledger whose
-- total equals the row amount. 'suggested' rows come from auto-matching and are never treated as
-- reconciled; only 'confirmed' matches (an explicit user action) clear an item.
CREATE TABLE IF NOT EXISTS bank_statement_matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  statement_transaction_id uuid NOT NULL,
  journal_line_id uuid NOT NULL,
  journal_entry_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL,
  status varchar(16) NOT NULL,
  method varchar(16) NOT NULL,
  score integer,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  confirmed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  removed_at timestamptz,
  removed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_matches_stmt_fk FOREIGN KEY (society_id, statement_transaction_id)
    REFERENCES bank_statement_transactions(society_id, id) ON DELETE RESTRICT,
  CONSTRAINT bank_statement_matches_line_fk FOREIGN KEY (society_id, journal_line_id)
    REFERENCES journal_lines(society_id, id) ON DELETE RESTRICT,
  CONSTRAINT bank_statement_matches_entry_fk FOREIGN KEY (society_id, journal_entry_id)
    REFERENCES journal_entries(society_id, id) ON DELETE RESTRICT,
  CONSTRAINT bank_statement_matches_amount_chk CHECK (amount > 0),
  CONSTRAINT bank_statement_matches_status_chk CHECK (status IN ('suggested', 'confirmed')),
  CONSTRAINT bank_statement_matches_method_chk CHECK (method IN ('auto', 'manual', 'adjustment')),
  CONSTRAINT bank_statement_matches_confirm_chk CHECK ((status = 'confirmed') = (confirmed_at IS NOT NULL)),
  CONSTRAINT bank_statement_matches_removed_chk CHECK (removed_at IS NULL OR status = 'confirmed')
);
-- A book line can be cleared by only one live confirmed match.
-- 'opening' matches clear book lines dated before the first imported statement that the user has
-- confirmed are already reflected in that statement's opening balance (no statement row).
ALTER TABLE bank_statement_matches ALTER COLUMN statement_transaction_id DROP NOT NULL;
ALTER TABLE bank_statement_matches ADD COLUMN IF NOT EXISTS account_id uuid;
ALTER TABLE bank_statement_matches ADD COLUMN IF NOT EXISTS cleared_on date;
ALTER TABLE bank_statement_matches ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE bank_statement_matches ALTER COLUMN account_id SET NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_matches_account_fk') THEN
    ALTER TABLE bank_statement_matches ADD CONSTRAINT bank_statement_matches_account_fk
      FOREIGN KEY (society_id, account_id) REFERENCES chart_of_accounts(society_id, id) ON DELETE RESTRICT;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_matches_method_chk'
             AND pg_get_constraintdef(oid) NOT LIKE '%opening%') THEN
    ALTER TABLE bank_statement_matches DROP CONSTRAINT bank_statement_matches_method_chk;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_matches_method_chk') THEN
    ALTER TABLE bank_statement_matches ADD CONSTRAINT bank_statement_matches_method_chk
      CHECK (method IN ('auto', 'manual', 'adjustment', 'opening'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bank_statement_matches_opening_chk') THEN
    ALTER TABLE bank_statement_matches ADD CONSTRAINT bank_statement_matches_opening_chk CHECK (
      (statement_transaction_id IS NULL) = (method = 'opening')
      AND (method <> 'opening' OR (status = 'confirmed' AND cleared_on IS NOT NULL))
    );
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS bank_statement_matches_account_idx ON bank_statement_matches (society_id, account_id);

CREATE UNIQUE INDEX IF NOT EXISTS bank_statement_matches_line_live_uq
  ON bank_statement_matches (society_id, journal_line_id) WHERE status = 'confirmed' AND removed_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS bank_statement_matches_suggest_uq
  ON bank_statement_matches (society_id, statement_transaction_id, journal_line_id) WHERE status = 'suggested';
CREATE INDEX IF NOT EXISTS bank_statement_matches_stmt_idx
  ON bank_statement_matches (society_id, statement_transaction_id);

-- ------------------------------------------------------------------ guards
-- Statement rows are evidence: their imported content never changes; once locked by an approved
-- reconciliation their match state is frozen too.
CREATE OR REPLACE FUNCTION trg_bank_stmt_txns_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: bank statement rows cannot be deleted (discard the import instead)';
  END IF;
  IF NEW.society_id <> OLD.society_id OR NEW.import_id <> OLD.import_id OR NEW.account_id <> OLD.account_id
     OR NEW.row_number <> OLD.row_number OR NEW.transaction_date <> OLD.transaction_date
     OR NEW.description <> OLD.description OR NEW.reference_number IS DISTINCT FROM OLD.reference_number
     OR NEW.debit <> OLD.debit OR NEW.credit <> OLD.credit OR NEW.balance IS DISTINCT FROM OLD.balance THEN
    RAISE EXCEPTION 'ACCOUNTING: imported bank statement rows are immutable';
  END IF;
  IF OLD.reconciliation_id IS NOT NULL AND NEW.reconciliation_id IS NOT NULL
     AND (NEW.match_status <> OLD.match_status OR NEW.ignore_reason IS DISTINCT FROM OLD.ignore_reason
          OR NEW.reconciliation_id <> OLD.reconciliation_id) THEN
    RAISE EXCEPTION 'ACCOUNTING: this statement row is part of an approved bank reconciliation';
  END IF;
  -- Unlocking is only possible once the reconciliation itself has been reopened.
  IF OLD.reconciliation_id IS NOT NULL AND NEW.reconciliation_id IS NULL AND NOT EXISTS (
    SELECT 1 FROM bank_reconciliations r
     WHERE r.society_id = OLD.society_id AND r.id = OLD.reconciliation_id AND r.status = 'reopened'
  ) THEN
    RAISE EXCEPTION 'ACCOUNTING: this statement row is part of an approved bank reconciliation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bank_stmt_txns_guard ON bank_statement_transactions;
CREATE TRIGGER bank_stmt_txns_guard BEFORE UPDATE OR DELETE ON bank_statement_transactions
  FOR EACH ROW EXECUTE FUNCTION trg_bank_stmt_txns_guard();

CREATE OR REPLACE FUNCTION trg_bank_matches_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  l record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'suggested' OR current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: confirmed bank matches cannot be deleted (unmatch instead)';
  END IF;
  IF NEW.statement_transaction_id IS NOT NULL THEN
    SELECT account_id, debit, credit, reconciliation_id, transaction_date INTO s
      FROM bank_statement_transactions WHERE society_id = NEW.society_id AND id = NEW.statement_transaction_id;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT jl.account_id, jl.debit, jl.credit, jl.journal_entry_id, je.status INTO l
      FROM journal_lines jl JOIN journal_entries je ON je.society_id = jl.society_id AND je.id = jl.journal_entry_id
     WHERE jl.society_id = NEW.society_id AND jl.id = NEW.journal_line_id;
    IF l.account_id IS NULL THEN RAISE EXCEPTION 'ACCOUNTING: journal line not found'; END IF;
    IF l.account_id <> NEW.account_id THEN RAISE EXCEPTION 'ACCOUNTING: match account mismatch'; END IF;
    IF l.journal_entry_id <> NEW.journal_entry_id THEN RAISE EXCEPTION 'ACCOUNTING: journal entry mismatch'; END IF;
    IF l.status NOT IN ('posted', 'reversed') THEN RAISE EXCEPTION 'ACCOUNTING: only posted entries can be matched'; END IF;
    IF NEW.statement_transaction_id IS NULL THEN
      IF NEW.amount <> l.debit + l.credit THEN RAISE EXCEPTION 'ACCOUNTING: match amount must equal the book line'; END IF;
      IF EXISTS (SELECT 1 FROM bank_reconciliations r WHERE r.society_id = NEW.society_id
                  AND r.account_id = NEW.account_id AND r.status = 'approved') THEN
        RAISE EXCEPTION 'ACCOUNTING: opening items cannot change once a reconciliation has been approved';
      END IF;
      RETURN NEW;
    END IF;
    IF l.account_id <> s.account_id THEN
      RAISE EXCEPTION 'ACCOUNTING: a statement row can only match lines on the same bank ledger';
    END IF;
    -- bank credit (deposit) = book debit to the bank ledger; bank debit (withdrawal) = book credit
    IF NOT ((s.credit > 0 AND l.debit > 0 AND NEW.amount = l.debit) OR (s.debit > 0 AND l.credit > 0 AND NEW.amount = l.credit)) THEN
      RAISE EXCEPTION 'ACCOUNTING: book line direction or amount does not fit the statement row';
    END IF;
    IF s.reconciliation_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNTING: this statement row is part of an approved bank reconciliation';
    END IF;
    RETURN NEW;
  END IF;
  -- UPDATE: only suggested -> confirmed, or confirmed -> removed
  IF NEW.society_id <> OLD.society_id OR NEW.statement_transaction_id IS DISTINCT FROM OLD.statement_transaction_id
     OR NEW.account_id <> OLD.account_id OR NEW.cleared_on IS DISTINCT FROM OLD.cleared_on OR NEW.journal_line_id <> OLD.journal_line_id OR NEW.journal_entry_id <> OLD.journal_entry_id
     OR NEW.amount <> OLD.amount OR NEW.method <> OLD.method THEN
    RAISE EXCEPTION 'ACCOUNTING: bank matches are immutable';
  END IF;
  IF OLD.removed_at IS NOT NULL THEN RAISE EXCEPTION 'ACCOUNTING: a removed match cannot change'; END IF;
  IF OLD.status = 'confirmed' AND NEW.status <> 'confirmed' THEN RAISE EXCEPTION 'ACCOUNTING: invalid match change'; END IF;
  -- Nested IFs on purpose: PL/pgSQL does not reliably short-circuit AND, and "s" is only assigned
  -- when the match has a statement row (opening items have none).
  IF NEW.removed_at IS NOT NULL AND NEW.statement_transaction_id IS NOT NULL THEN
    IF s.reconciliation_id IS NOT NULL THEN
      RAISE EXCEPTION 'ACCOUNTING: this statement row is part of an approved bank reconciliation';
    END IF;
  END IF;
  IF NEW.removed_at IS NOT NULL AND NEW.statement_transaction_id IS NULL AND EXISTS (
    SELECT 1 FROM bank_reconciliations r WHERE r.society_id = NEW.society_id
       AND r.account_id = NEW.account_id AND r.status = 'approved') THEN
    RAISE EXCEPTION 'ACCOUNTING: opening items cannot change once a reconciliation has been approved';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bank_matches_guard ON bank_statement_matches;
CREATE TRIGGER bank_matches_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_statement_matches
  FOR EACH ROW EXECUTE FUNCTION trg_bank_matches_guard();

-- The sum of a statement row's live confirmed matches must equal the row amount (checked at commit,
-- so several lines can be inserted in one transaction).
CREATE OR REPLACE FUNCTION trg_bank_matches_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  total numeric;
  want numeric;
  n integer;
BEGIN
  IF NEW.statement_transaction_id IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(SUM(amount), 0), COUNT(*) INTO total, n FROM bank_statement_matches
   WHERE society_id = NEW.society_id AND statement_transaction_id = NEW.statement_transaction_id
     AND status = 'confirmed' AND removed_at IS NULL;
  SELECT debit + credit INTO want FROM bank_statement_transactions
   WHERE society_id = NEW.society_id AND id = NEW.statement_transaction_id;
  IF n > 0 AND total <> want THEN
    RAISE EXCEPTION 'ACCOUNTING: matched book amount (%) must equal the statement amount (%)', total, want;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS bank_matches_total ON bank_statement_matches;
CREATE CONSTRAINT TRIGGER bank_matches_total AFTER INSERT OR UPDATE ON bank_statement_matches
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_bank_matches_total();

-- Approved reconciliations are a permanent record: only the latest can be reopened (status
-- approved -> reopened, with who/when/why); nothing else may change and nothing is deleted.
CREATE OR REPLACE FUNCTION trg_bank_reconciliations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: bank reconciliations cannot be deleted';
  END IF;
  IF NEW.society_id <> OLD.society_id OR NEW.account_id <> OLD.account_id OR NEW.as_of_date <> OLD.as_of_date
     OR NEW.statement_closing_balance <> OLD.statement_closing_balance
     OR NEW.book_closing_balance <> OLD.book_closing_balance
     OR NEW.reconciling_difference <> OLD.reconciling_difference
     OR NEW.report IS DISTINCT FROM OLD.report OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id THEN
    RAISE EXCEPTION 'ACCOUNTING: approved bank reconciliations are immutable';
  END IF;
  IF NOT (OLD.status = 'approved' AND NEW.status = 'reopened') THEN
    RAISE EXCEPTION 'ACCOUNTING: only an approved reconciliation can be reopened';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bank_reconciliations_guard ON bank_reconciliations;
CREATE TRIGGER bank_reconciliations_guard BEFORE UPDATE OR DELETE ON bank_reconciliations
  FOR EACH ROW EXECUTE FUNCTION trg_bank_reconciliations_guard();

-- Imports are discarded, never deleted.
CREATE OR REPLACE FUNCTION trg_bank_imports_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: bank statement imports cannot be deleted (discard instead)';
  END IF;
  IF OLD.status = 'discarded' THEN RAISE EXCEPTION 'ACCOUNTING: a discarded import cannot change'; END IF;
  IF NEW.society_id <> OLD.society_id OR NEW.account_id <> OLD.account_id OR NEW.file_sha256 <> OLD.file_sha256
     OR NEW.statement_from_date <> OLD.statement_from_date OR NEW.statement_to_date <> OLD.statement_to_date
     OR NEW.opening_balance IS DISTINCT FROM OLD.opening_balance OR NEW.closing_balance IS DISTINCT FROM OLD.closing_balance
     OR NEW.row_count <> OLD.row_count OR NEW.total_debit <> OLD.total_debit OR NEW.total_credit <> OLD.total_credit THEN
    RAISE EXCEPTION 'ACCOUNTING: imported statements are immutable';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS bank_imports_guard ON bank_statement_imports;
CREATE TRIGGER bank_imports_guard BEFORE UPDATE OR DELETE ON bank_statement_imports
  FOR EACH ROW EXECUTE FUNCTION trg_bank_imports_guard();

-- ------------------------------------------------------------------ permissions
INSERT INTO permissions (code, module, description) VALUES
  ('bank.reconcile', 'bank', 'Import bank statements, match transactions and prepare bank reconciliations'),
  ('bank.reconcile_approve', 'bank', 'Approve and reopen bank reconciliations')
ON CONFLICT (code) DO NOTHING;
