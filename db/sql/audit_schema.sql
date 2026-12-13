-- Milestone 7: year closing and audit. Idempotent: safe to run more than once.
-- Apply with: npm run db:audit

-- ------------------------------------------------------------------ year_closings
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS next_financial_year_id uuid;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS checks_json jsonb;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS acknowledgements_json jsonb;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS summary_json jsonb;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS carry_forward_json jsonb;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS reopened_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS reopen_reason text;
ALTER TABLE year_closings ADD COLUMN IF NOT EXISTS reopen_journal_entry_id uuid;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'year_closings_next_fy_fk') THEN
    ALTER TABLE year_closings ADD CONSTRAINT year_closings_next_fy_fk
      FOREIGN KEY (society_id, next_financial_year_id) REFERENCES financial_years (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'year_closings_reopen_je_fk') THEN
    ALTER TABLE year_closings ADD CONSTRAINT year_closings_reopen_je_fk
      FOREIGN KEY (society_id, reopen_journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'year_closings_status_chk') THEN
    ALTER TABLE year_closings ADD CONSTRAINT year_closings_status_chk CHECK (status IN ('completed', 'reopened'));
  END IF;
END $$;

-- A year can be closed again after a reopen (the reopened record stays), so the old one-row-per-year
-- index is replaced by: at most one completed (not reopened) closing per financial year.
DROP INDEX IF EXISTS year_closings_society_fy_uq;
-- At most one completed (not reopened) closing per financial year.
CREATE UNIQUE INDEX IF NOT EXISTS year_closings_one_completed_uq
  ON year_closings (society_id, financial_year_id) WHERE status = 'completed';
CREATE INDEX IF NOT EXISTS year_closings_society_fy_idx ON year_closings (society_id, financial_year_id);

-- ------------------------------------------------------------------ audit_sessions
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS audit_type varchar(32) NOT NULL DEFAULT 'statutory';
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS title varchar(255);
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS scope text;
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS auditor_firm varchar(255);
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS submitted_at timestamptz;
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS reopened_at timestamptz;
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS reopen_reason text;
ALTER TABLE audit_sessions ADD COLUMN IF NOT EXISTS next_observation_number integer NOT NULL DEFAULT 1;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_sessions_status_chk') THEN
    ALTER TABLE audit_sessions ADD CONSTRAINT audit_sessions_status_chk CHECK (status IN ('in_progress', 'submitted', 'closed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_sessions_type_chk') THEN
    ALTER TABLE audit_sessions ADD CONSTRAINT audit_sessions_type_chk CHECK (audit_type IN ('statutory', 'internal', 'concurrent', 'special'));
  END IF;
END $$;

-- ------------------------------------------------------------------ audit_observations
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS observation_number integer;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS category varchar(64);
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS reference_text varchar(255);
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS journal_entry_id uuid;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS due_date date;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS raised_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS responded_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS responded_at timestamptz;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS auditor_remarks text;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS verified_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE audit_observations ADD COLUMN IF NOT EXISTS verified_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_observations_society_id_id_uq') THEN
    ALTER TABLE audit_observations ADD CONSTRAINT audit_observations_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  -- An observation may point at a journal entry of the SAME society only.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_observations_je_fk') THEN
    ALTER TABLE audit_observations ADD CONSTRAINT audit_observations_je_fk
      FOREIGN KEY (society_id, journal_entry_id) REFERENCES journal_entries (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_observations_severity_chk') THEN
    ALTER TABLE audit_observations ADD CONSTRAINT audit_observations_severity_chk CHECK (severity IN ('low', 'medium', 'high', 'critical'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audit_observations_status_chk') THEN
    ALTER TABLE audit_observations ADD CONSTRAINT audit_observations_status_chk
      CHECK (rectification_status IN ('open', 'in_review', 'rectified'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS audit_observations_number_uq
  ON audit_observations (society_id, audit_session_id, observation_number);

-- History of every observation: raised, edited, responded, returned, accepted. Append-only.
CREATE TABLE IF NOT EXISTS audit_observation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE RESTRICT,
  observation_id uuid NOT NULL,
  event varchar(32) NOT NULL,
  from_status varchar(32),
  to_status varchar(32),
  note text,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_observation_events_obs_fk FOREIGN KEY (society_id, observation_id)
    REFERENCES audit_observations (society_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS audit_observation_events_obs_idx
  ON audit_observation_events (society_id, observation_id, created_at);

-- ------------------------------------------------------------------ attachments
-- Category of a stored document (audit: final_report, management_letter, working_paper,
-- rectification_evidence, other). Bills leave it empty.
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS category varchar(32);
CREATE INDEX IF NOT EXISTS attachments_society_entity_idx ON attachments (society_id, entity_type, entity_id);

-- ------------------------------------------------------------------ posting vs. closing
-- Same checks as before, but the financial year and period rows are read FOR SHARE: a posting
-- waits while a year is being closed (or a period locked) and then sees the new state, so nothing
-- can slip into a year in the middle of its closing.
CREATE OR REPLACE FUNCTION trg_je_before_insert() RETURNS trigger AS $$
DECLARE
  fy RECORD;
  per RECORD;
BEGIN
  SELECT * INTO fy FROM financial_years
   WHERE society_id = NEW.society_id AND id = NEW.financial_year_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNTING: financial year not found for entry'; END IF;
  IF fy.status NOT IN ('open','closing') THEN
    RAISE EXCEPTION 'ACCOUNTING: financial year % is closed; posting is not allowed', fy.label;
  END IF;
  IF NEW.entry_date < fy.start_date OR NEW.entry_date > fy.end_date THEN
    RAISE EXCEPTION 'ACCOUNTING: entry date % is outside financial year %', NEW.entry_date, fy.label;
  END IF;

  SELECT * INTO per FROM accounting_periods
   WHERE society_id = NEW.society_id AND id = NEW.accounting_period_id FOR SHARE;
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

-- ------------------------------------------------------------------ financial year guard
-- A year is closed and reopened only through the year-closing service (which sets the flags below
-- inside its own transaction). A closed year cannot be deleted or have its dates changed.
CREATE OR REPLACE FUNCTION trg_fy_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'closed' AND COALESCE(current_setting('app.allow_ledger_purge', true), '') <> 'on' THEN
      RAISE EXCEPTION 'ACCOUNTING: a closed financial year cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'closed' AND NEW.status IS DISTINCT FROM 'closed'
     AND COALESCE(current_setting('app.fy_reopen', true), '') <> 'on' THEN
    RAISE EXCEPTION 'ACCOUNTING: financial year % is closed; reopen it through year closing', OLD.label;
  END IF;
  IF NEW.status = 'closed' AND OLD.status IS DISTINCT FROM 'closed'
     AND COALESCE(current_setting('app.fy_close', true), '') <> 'on' THEN
    RAISE EXCEPTION 'ACCOUNTING: a financial year can only be closed through year closing';
  END IF;
  IF OLD.status = 'closed' AND (NEW.start_date IS DISTINCT FROM OLD.start_date
       OR NEW.end_date IS DISTINCT FROM OLD.end_date OR NEW.society_id IS DISTINCT FROM OLD.society_id
       OR NEW.label IS DISTINCT FROM OLD.label) THEN
    RAISE EXCEPTION 'ACCOUNTING: a closed financial year cannot be changed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS fy_guard ON financial_years;
CREATE TRIGGER fy_guard BEFORE UPDATE OR DELETE ON financial_years
  FOR EACH ROW EXECUTE FUNCTION trg_fy_guard();

-- Periods of a closed year stay locked (unless the year is being reopened).
CREATE OR REPLACE FUNCTION trg_period_guard() RETURNS trigger AS $$
DECLARE
  st varchar;
BEGIN
  IF OLD.is_locked AND NOT NEW.is_locked THEN
    SELECT status INTO st FROM financial_years WHERE society_id = OLD.society_id AND id = OLD.financial_year_id;
    IF st = 'closed' AND COALESCE(current_setting('app.fy_reopen', true), '') <> 'on' THEN
      RAISE EXCEPTION 'ACCOUNTING: periods of a closed financial year cannot be unlocked';
    END IF;
  END IF;
  IF NEW.start_date IS DISTINCT FROM OLD.start_date OR NEW.end_date IS DISTINCT FROM OLD.end_date
     OR NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id OR NEW.society_id IS DISTINCT FROM OLD.society_id THEN
    RAISE EXCEPTION 'ACCOUNTING: accounting period dates cannot be changed';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS period_guard ON accounting_periods;
CREATE TRIGGER period_guard BEFORE UPDATE ON accounting_periods
  FOR EACH ROW EXECUTE FUNCTION trg_period_guard();

-- ------------------------------------------------------------------ year_closings guard
-- A closing record is permanent: it can only be marked reopened (with the reopen details).
CREATE OR REPLACE FUNCTION trg_year_closings_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF COALESCE(current_setting('app.allow_ledger_purge', true), '') = 'on' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'ACCOUNTING: year closing records cannot be deleted';
  END IF;
  IF NEW.society_id IS DISTINCT FROM OLD.society_id
     OR NEW.financial_year_id IS DISTINCT FROM OLD.financial_year_id
     OR NEW.closing_journal_entry_id IS DISTINCT FROM OLD.closing_journal_entry_id
     OR NEW.opening_balance_journal_entry_id IS DISTINCT FROM OLD.opening_balance_journal_entry_id
     OR NEW.next_financial_year_id IS DISTINCT FROM OLD.next_financial_year_id
     OR NEW.checks_json IS DISTINCT FROM OLD.checks_json
     OR NEW.acknowledgements_json IS DISTINCT FROM OLD.acknowledgements_json
     OR NEW.summary_json IS DISTINCT FROM OLD.summary_json
     OR NEW.carry_forward_json IS DISTINCT FROM OLD.carry_forward_json
     OR NEW.notes IS DISTINCT FROM OLD.notes
     OR NEW.closed_by_user_id IS DISTINCT FROM OLD.closed_by_user_id
     OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
    RAISE EXCEPTION 'ACCOUNTING: year closing records are immutable';
  END IF;
  IF NOT (OLD.status = 'completed' AND NEW.status = 'reopened') THEN
    RAISE EXCEPTION 'ACCOUNTING: invalid year closing status change % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS year_closings_guard ON year_closings;
CREATE TRIGGER year_closings_guard BEFORE UPDATE OR DELETE ON year_closings
  FOR EACH ROW EXECUTE FUNCTION trg_year_closings_guard();

-- ------------------------------------------------------------------ observation history guard
CREATE OR REPLACE FUNCTION trg_audit_events_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (COALESCE(current_setting('app.allow_ledger_purge', true), '') = 'on'
                           OR pg_trigger_depth() > 1) THEN
    RETURN OLD; -- purge, or cascade from deleting the observation itself
  END IF;
  RAISE EXCEPTION 'AUDIT: observation history cannot be changed or deleted';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_guard ON audit_observation_events;
CREATE TRIGGER audit_events_guard BEFORE UPDATE OR DELETE ON audit_observation_events
  FOR EACH ROW EXECUTE FUNCTION trg_audit_events_guard();

-- ------------------------------------------------------------------ permissions
INSERT INTO permissions (code, module, description) VALUES
  ('accounting.close_year', 'accounting', 'Close and reopen financial years (year-end closing)'),
  ('audit.view', 'audit', 'View the audit module: sessions, observations, schedules and attachments'),
  ('audit.manage', 'audit', 'Create and close audit sessions and upload audit documents'),
  ('audit.observe', 'audit', 'Auditor: record observations, verify rectifications, submit the audit'),
  ('audit.rectify', 'audit', 'Respond to audit observations with rectification details')
ON CONFLICT (code) DO NOTHING;

-- ------------------------------------------------------------------ read-only auditor role
-- Every society gets a "Read-only Auditor" role (if it has none of that name): view-only access to
-- the books and reports plus the auditor's own audit actions. It changes nothing else.
INSERT INTO society_roles (society_id, name, description, is_system_admin)
SELECT s.id, 'Read-only Auditor', 'External / internal auditor: read-only access to books and reports, records audit observations', false
FROM societies s
WHERE NOT EXISTS (SELECT 1 FROM society_roles r WHERE r.society_id = s.id AND r.name = 'Read-only Auditor');

INSERT INTO role_permissions (society_id, role_id, permission_id)
SELECT r.society_id, r.id, p.id
FROM society_roles r
JOIN permissions p ON p.code IN (
  'accounting.view', 'accounting.view_balance_sheet', 'reports.export', 'expenses.view', 'funds.view',
  'maintenance.view_all', 'flats.view', 'audit.view', 'audit.observe')
WHERE r.name = 'Read-only Auditor'
  -- Only a role that has no permissions yet (just created): an admin's later changes are kept.
  AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = r.id);
