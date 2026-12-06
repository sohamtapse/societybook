-- ============================================================================
-- Milestone 3: accounting engine database safeguards.
-- Idempotent: safe to run repeatedly (npm run db:accounting-safeguards).
-- These are the LAST line of defence behind the central posting service:
--   * posted journal entries/lines are immutable (no UPDATE / DELETE)
--   * every entry must balance (deferred check at COMMIT) and have >= 2 lines
--   * lines on subledger-control accounts must carry the matching dimension
--   * no posting into locked periods / closed years / dates outside the period
--   * an entry can be reversed at most once
-- ============================================================================

-- ---- structural pieces that mirror db/schema/accounting.ts -----------------
ALTER TABLE chart_of_accounts ADD COLUMN IF NOT EXISTS system_key varchar(64);
CREATE UNIQUE INDEX IF NOT EXISTS chart_of_accounts_society_system_key_uq
  ON chart_of_accounts (society_id, system_key) WHERE system_key IS NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_parent_fk') THEN
    ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_parent_fk
      FOREIGN KEY (society_id, parent_account_id)
      REFERENCES chart_of_accounts (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chart_of_accounts_type_chk') THEN
    ALTER TABLE chart_of_accounts ADD CONSTRAINT chart_of_accounts_type_chk
      CHECK (account_type IN ('asset','liability','equity','income','expense'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'journal_entries_status_chk') THEN
    ALTER TABLE journal_entries ADD CONSTRAINT journal_entries_status_chk
      CHECK (status IN ('draft','pending_approval','posted','reversed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'financial_years_status_chk') THEN
    ALTER TABLE financial_years ADD CONSTRAINT financial_years_status_chk
      CHECK (status IN ('open','closing','closed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS voucher_sequences (
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  financial_year_id uuid NOT NULL,
  series varchar(16) NOT NULL,
  last_number integer NOT NULL DEFAULT 0,
  CONSTRAINT voucher_sequences_fy_fk FOREIGN KEY (society_id, financial_year_id)
    REFERENCES financial_years (society_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS voucher_sequences_pk_uq
  ON voucher_sequences (society_id, financial_year_id, series);

-- An entry can be reversed at most once (reversal entry points at the original).
CREATE UNIQUE INDEX IF NOT EXISTS journal_entries_reversal_once_uq
  ON journal_entries (society_id, reversed_entry_id) WHERE reversed_entry_id IS NOT NULL;

-- Only one current financial year per society.
CREATE UNIQUE INDEX IF NOT EXISTS financial_years_one_current_uq
  ON financial_years (society_id) WHERE is_current;

-- ---- journal_entries: period / year validation on insert --------------------
CREATE OR REPLACE FUNCTION trg_je_before_insert() RETURNS trigger AS $$
DECLARE
  fy RECORD;
  per RECORD;
BEGIN
  SELECT * INTO fy FROM financial_years
   WHERE society_id = NEW.society_id AND id = NEW.financial_year_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: financial year not found for entry'; END IF;
  IF fy.status NOT IN ('open','closing') THEN
    RAISE EXCEPTION 'ACCOUNTING: financial year % is closed; posting is not allowed', fy.label;
  END IF;
  IF NEW.entry_date < fy.start_date OR NEW.entry_date > fy.end_date THEN
    RAISE EXCEPTION 'ACCOUNTING: entry date % is outside financial year %', NEW.entry_date, fy.label;
  END IF;

  SELECT * INTO per FROM accounting_periods
   WHERE society_id = NEW.society_id AND id = NEW.accounting_period_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: accounting period not found for entry'; END IF;
  IF per.financial_year_id <> NEW.financial_year_id THEN
    RAISE EXCEPTION 'ACCOUNTING: accounting period does not belong to the entry financial year';
  END IF;
  IF NEW.entry_date < per.start_date OR NEW.entry_date > per.end_date THEN
    RAISE EXCEPTION 'ACCOUNTING: entry date % is outside period %', NEW.entry_date, per.name;
  END IF;
  IF per.is_locked THEN
    RAISE EXCEPTION 'ACCOUNTING: period % is locked; posting is not allowed', per.name;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS je_before_insert ON journal_entries;
CREATE TRIGGER je_before_insert BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION trg_je_before_insert();

-- ---- journal_entries: immutability -----------------------------------------
CREATE OR REPLACE FUNCTION trg_je_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_setting('app.allow_ledger_purge', true) = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: posted journal entries cannot be deleted; post a reversal instead';
  END IF;
  -- UPDATE: only status posted -> reversed is allowed; every other column is frozen.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.society_id IS DISTINCT FROM OLD.society_id
     OR NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
     OR NEW.accounting_period_id IS DISTINCT FROM OLD.accounting_period_id
     OR NEW.voucher_series IS DISTINCT FROM OLD.voucher_series
     OR NEW.voucher_number IS DISTINCT FROM OLD.voucher_number
     OR NEW.entry_date IS DISTINCT FROM OLD.entry_date
     OR NEW.description IS DISTINCT FROM OLD.description
     OR NEW.source_type IS DISTINCT FROM OLD.source_type
     OR NEW.source_id IS DISTINCT FROM OLD.source_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.reversed_entry_id IS DISTINCT FROM OLD.reversed_entry_id
     OR NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id
     OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNTING: posted journal entries are immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NOT (OLD.status = 'posted' AND NEW.status = 'reversed') THEN
    RAISE EXCEPTION 'ACCOUNTING: invalid journal entry status transition % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS je_guard ON journal_entries;
CREATE TRIGGER je_guard BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION trg_je_guard();

-- ---- journal_lines: validation on insert ----------------------------------
CREATE OR REPLACE FUNCTION trg_jl_before_insert() RETURNS trigger AS $$
DECLARE
  acc RECORD;
  je RECORD;
BEGIN
  SELECT * INTO je FROM journal_entries
   WHERE society_id = NEW.society_id AND id = NEW.journal_entry_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: journal entry not found for line'; END IF;
  IF NEW.entry_date IS DISTINCT FROM je.entry_date THEN
    RAISE EXCEPTION 'ACCOUNTING: line entry_date must equal the journal entry date';
  END IF;

  SELECT * INTO acc FROM chart_of_accounts
   WHERE society_id = NEW.society_id AND id = NEW.account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: account not found for line'; END IF;
  IF acc.is_group THEN
    RAISE EXCEPTION 'ACCOUNTING: cannot post to group account % (%)', acc.code, acc.name;
  END IF;
  IF NOT acc.is_active THEN
    RAISE EXCEPTION 'ACCOUNTING: account % (%) is inactive', acc.code, acc.name;
  END IF;
  IF acc.requires_flat AND NEW.flat_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING: account % requires a flat dimension', acc.code;
  END IF;
  IF acc.requires_vendor AND NEW.vendor_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING: account % requires a vendor dimension', acc.code;
  END IF;
  IF acc.requires_fund AND NEW.fund_id IS NULL THEN
    RAISE EXCEPTION 'ACCOUNTING: account % requires a fund dimension', acc.code;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS jl_before_insert ON journal_lines;
CREATE TRIGGER jl_before_insert BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION trg_jl_before_insert();

-- ---- journal_lines: immutability ------------------------------------------
CREATE OR REPLACE FUNCTION trg_jl_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.allow_ledger_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'ACCOUNTING: posted journal lines are immutable (% blocked)', TG_OP;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS jl_guard ON journal_lines;
CREATE TRIGGER jl_guard BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION trg_jl_guard();

-- ---- balance check: deferred to COMMIT so header + all lines are visible ------
CREATE OR REPLACE FUNCTION trg_je_balance_check() RETURNS trigger AS $$
DECLARE
  entry_id uuid;
  soc_id uuid;
  tot_debit numeric;
  tot_credit numeric;
  line_count integer;
BEGIN
  IF TG_TABLE_NAME = 'journal_entries' THEN
    entry_id := NEW.id; soc_id := NEW.society_id;
  ELSE
    entry_id := NEW.journal_entry_id; soc_id := NEW.society_id;
  END IF;
  SELECT COALESCE(SUM(debit),0), COALESCE(SUM(credit),0), COUNT(*)
    INTO tot_debit, tot_credit, line_count
    FROM journal_lines WHERE society_id = soc_id AND journal_entry_id = entry_id;
  IF line_count < 2 THEN
    RAISE EXCEPTION 'ACCOUNTING: journal entry % must have at least 2 lines', entry_id;
  END IF;
  IF tot_debit <> tot_credit THEN
    RAISE EXCEPTION 'ACCOUNTING: journal entry % is unbalanced (debit %, credit %)', entry_id, tot_debit, tot_credit;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS jl_balance_check ON journal_lines;
CREATE CONSTRAINT TRIGGER jl_balance_check AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_je_balance_check();

DROP TRIGGER IF EXISTS je_balance_check ON journal_entries;
CREATE CONSTRAINT TRIGGER je_balance_check AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION trg_je_balance_check();
