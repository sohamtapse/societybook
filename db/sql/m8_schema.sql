-- Milestone 8: complaints, notices, notifications, session security and monitoring.
-- Idempotent: safe to run more than once. Apply with: npm run db:m8

-- ================================================================== complaints
CREATE TABLE IF NOT EXISTS complaint_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  name varchar(64) NOT NULL,
  description varchar(255),
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT complaint_categories_society_id_id_uq UNIQUE (society_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS complaint_categories_society_name_uq
  ON complaint_categories (society_id, lower(name));

ALTER TABLE complaints ADD COLUMN IF NOT EXISTS complaint_number integer;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS category_id uuid;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS reported_by_name varchar(255);
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS reported_by_phone varchar(32);
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS reported_via varchar(32) NOT NULL DEFAULT 'staff';
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS location varchar(255);
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS due_date date;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS resolution_notes text;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0;
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
-- Who sees a complaint besides its own flat: staff only, or every flat of the society. Residents
-- choose this when they raise one in the portal; complaints recorded by staff stay 'staff'.
ALTER TABLE complaints ADD COLUMN IF NOT EXISTS visibility varchar(16) NOT NULL DEFAULT 'staff';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'complaints_category_fk') THEN
    ALTER TABLE complaints ADD CONSTRAINT complaints_category_fk
      FOREIGN KEY (society_id, category_id) REFERENCES complaint_categories (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'complaints_status_chk') THEN
    ALTER TABLE complaints ADD CONSTRAINT complaints_status_chk
      CHECK (status IN ('open', 'in_progress', 'on_hold', 'resolved', 'closed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'complaints_priority_chk') THEN
    ALTER TABLE complaints ADD CONSTRAINT complaints_priority_chk
      CHECK (priority IN ('low', 'medium', 'high', 'urgent'));
  END IF;
  -- Replaced when it is the earlier version without 'portal' (raised by a resident).
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'complaints_reported_via_chk'
                   AND pg_get_constraintdef(oid) LIKE '%portal%') THEN
    ALTER TABLE complaints DROP CONSTRAINT IF EXISTS complaints_reported_via_chk;
    ALTER TABLE complaints ADD CONSTRAINT complaints_reported_via_chk
      CHECK (reported_via IN ('staff', 'phone', 'walk_in', 'email', 'whatsapp', 'letter', 'other', 'portal'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'complaints_visibility_chk') THEN
    ALTER TABLE complaints ADD CONSTRAINT complaints_visibility_chk CHECK (visibility IN ('staff', 'everyone'));
  END IF;
END $$;

-- Complaint numbers run 1, 2, 3... per society.
CREATE UNIQUE INDEX IF NOT EXISTS complaints_society_number_uq
  ON complaints (society_id, complaint_number) WHERE complaint_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS complaints_society_flat_idx ON complaints (society_id, flat_id);
CREATE INDEX IF NOT EXISTS complaints_society_assignee_idx ON complaints (society_id, assigned_to_user_id);
CREATE INDEX IF NOT EXISTS complaints_society_created_idx ON complaints (society_id, created_at DESC);
CREATE INDEX IF NOT EXISTS complaints_society_everyone_idx
  ON complaints (society_id, created_at DESC) WHERE visibility = 'everyone';

-- Resolution history: every change of status, assignment or priority.
CREATE TABLE IF NOT EXISTS complaint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  complaint_id uuid NOT NULL,
  event varchar(32) NOT NULL,
  from_status varchar(32),
  to_status varchar(32),
  note text,
  -- internal events (assignment, priority) are never shown to residents
  is_internal boolean NOT NULL DEFAULT false,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT complaint_events_complaint_fk FOREIGN KEY (society_id, complaint_id)
    REFERENCES complaints (society_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS complaint_events_complaint_idx ON complaint_events (society_id, complaint_id, created_at);

-- History and comments are append-only. Only foreign-key cascades get through (deleting the complaint,
-- or a deleted user's id set to NULL), and a test purge (app.allow_ledger_purge).
CREATE OR REPLACE FUNCTION trg_complaint_history_guard() RETURNS trigger AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND COALESCE(current_setting('app.allow_ledger_purge', true), '') = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'COMPLAINTS: complaint history and comments cannot be changed or deleted';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS complaint_events_guard ON complaint_events;
CREATE TRIGGER complaint_events_guard BEFORE UPDATE OR DELETE ON complaint_events
  FOR EACH ROW EXECUTE FUNCTION trg_complaint_history_guard();
DROP TRIGGER IF EXISTS complaint_comments_guard ON complaint_comments;
CREATE TRIGGER complaint_comments_guard BEFORE UPDATE OR DELETE ON complaint_comments
  FOR EACH ROW EXECUTE FUNCTION trg_complaint_history_guard();

-- A complaint is never deleted (closing keeps it), except by cascade or a test purge.
CREATE OR REPLACE FUNCTION trg_complaints_no_delete() RETURNS trigger AS $$
BEGIN
  IF COALESCE(current_setting('app.allow_ledger_purge', true), '') = 'on' OR pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'COMPLAINTS: complaints cannot be deleted; close them instead';
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS complaints_no_delete ON complaints;
CREATE TRIGGER complaints_no_delete BEFORE DELETE ON complaints
  FOR EACH ROW EXECUTE FUNCTION trg_complaints_no_delete();

-- ================================================================== notices
ALTER TABLE notices ADD COLUMN IF NOT EXISTS category varchar(32) NOT NULL DEFAULT 'general';
ALTER TABLE notices ADD COLUMN IF NOT EXISTS is_pinned boolean NOT NULL DEFAULT false;
ALTER TABLE notices ADD COLUMN IF NOT EXISTS expires_on date;
ALTER TABLE notices ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE notices ADD COLUMN IF NOT EXISTS published_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE notices ADD COLUMN IF NOT EXISTS updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE notices ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notices_society_id_id_uq') THEN
    ALTER TABLE notices ADD CONSTRAINT notices_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notices_audience_chk') THEN
    ALTER TABLE notices ADD CONSTRAINT notices_audience_chk CHECK (audience IN ('all', 'owners', 'tenants', 'staff'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notices_category_chk') THEN
    ALTER TABLE notices ADD CONSTRAINT notices_category_chk
      CHECK (category IN ('general', 'meeting', 'maintenance', 'event', 'emergency', 'financial'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notices_published_chk') THEN
    ALTER TABLE notices ADD CONSTRAINT notices_published_chk CHECK (NOT is_published OR published_at IS NOT NULL);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS notices_society_created_idx ON notices (society_id, created_at DESC);

-- ================================================================== notifications (in-app)
CREATE TABLE IF NOT EXISTS notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  recipient_type varchar(16) NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  portal_account_id uuid,
  type varchar(64) NOT NULL,
  title varchar(255) NOT NULL,
  body text,
  entity_type varchar(64),
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_portal_account_fk FOREIGN KEY (society_id, portal_account_id)
    REFERENCES flat_portal_accounts (society_id, id) ON DELETE CASCADE,
  CONSTRAINT notifications_recipient_chk CHECK (
    (recipient_type = 'staff' AND user_id IS NOT NULL AND portal_account_id IS NULL)
    OR (recipient_type = 'resident' AND portal_account_id IS NOT NULL AND user_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS notifications_staff_idx
  ON notifications (society_id, user_id, created_at DESC) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_resident_idx
  ON notifications (society_id, portal_account_id, created_at DESC) WHERE portal_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_unread_staff_idx
  ON notifications (society_id, user_id) WHERE user_id IS NOT NULL AND read_at IS NULL;
CREATE INDEX IF NOT EXISTS notifications_unread_resident_idx
  ON notifications (society_id, portal_account_id) WHERE portal_account_id IS NOT NULL AND read_at IS NULL;

-- ================================================================== sessions
-- Staff and platform refresh sessions (residents use resident_sessions). Only a SHA-256 hash of the
-- refresh token is stored. Each refresh rotates the token; replaying an older token revokes the session.
CREATE TABLE IF NOT EXISTS auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_type varchar(16) NOT NULL,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  platform_user_id uuid REFERENCES platform_users(id) ON DELETE CASCADE,
  society_id uuid REFERENCES societies(id) ON DELETE CASCADE,
  refresh_token_hash varchar(64) NOT NULL,
  previous_token_hash varchar(64),
  rotated_at timestamptz,
  credential_version integer NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason varchar(32),
  ip_address varchar(64),
  user_agent text,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_sessions_subject_chk CHECK (
    (account_type = 'staff' AND user_id IS NOT NULL AND platform_user_id IS NULL AND society_id IS NOT NULL)
    OR (account_type = 'platform' AND platform_user_id IS NOT NULL AND user_id IS NULL AND society_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS auth_sessions_user_idx ON auth_sessions (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_platform_user_idx ON auth_sessions (platform_user_id) WHERE platform_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS auth_sessions_expires_idx ON auth_sessions (expires_at);

ALTER TABLE resident_sessions ADD COLUMN IF NOT EXISTS previous_token_hash varchar(64);
ALTER TABLE resident_sessions ADD COLUMN IF NOT EXISTS rotated_at timestamptz;
ALTER TABLE resident_sessions ADD COLUMN IF NOT EXISTS revoke_reason varchar(32);
ALTER TABLE resident_sessions ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
CREATE INDEX IF NOT EXISTS resident_sessions_expires_idx ON resident_sessions (expires_at);

-- Login throttling looks up recent failures per identifier and per IP address.
CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx ON login_attempts (ip_address, attempted_at);
CREATE INDEX IF NOT EXISTS login_attempts_time_idx ON login_attempts (attempted_at);

-- ================================================================== monitoring
-- Server errors (500s and uncaught render / route errors). No request bodies, tokens or passwords.
CREATE TABLE IF NOT EXISTS app_error_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  request_id varchar(64),
  source varchar(16) NOT NULL,
  method varchar(16),
  path varchar(512),
  route varchar(255),
  error_name varchar(128),
  message varchar(1000),
  digest varchar(64),
  society_id uuid REFERENCES societies(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS app_error_events_time_idx ON app_error_events (occurred_at DESC);

-- ================================================================== permissions
INSERT INTO permissions (code, module, description) VALUES
  ('complaints.view', 'complaints', 'View complaints, their comments, history and attachments'),
  ('complaints.create', 'complaints', 'Record complaints on behalf of residents and edit their details'),
  ('notices.view', 'notices', 'View society notices, including drafts'),
  ('notices.manage', 'notices', 'Create, edit, publish and archive society notices')
ON CONFLICT (code) DO NOTHING;
UPDATE permissions SET description = 'Assign and reassign complaints, change priority and due date, manage complaint categories'
  WHERE code = 'complaints.assign';
UPDATE permissions SET description = 'Work on complaints: change status, resolve, close and reopen, add comments'
  WHERE code = 'complaints.resolve';

-- ================================================================== defaults for existing societies
-- Default complaint categories, only for societies that have none yet.
INSERT INTO complaint_categories (society_id, name, sort_order)
SELECT s.id, c.name, c.ord
FROM societies s
CROSS JOIN (VALUES
  ('Plumbing', 1), ('Electrical', 2), ('Water supply', 3), ('Lift', 4), ('Housekeeping', 5),
  ('Security', 6), ('Parking', 7), ('Common area', 8), ('Noise / nuisance', 9), ('Other', 10)
) AS c(name, ord)
WHERE NOT EXISTS (SELECT 1 FROM complaint_categories x WHERE x.society_id = s.id);

-- A "Complaint Manager" role in every society that has none of that name.
INSERT INTO society_roles (society_id, name, description, is_system_admin)
SELECT s.id, 'Complaint Manager', 'Records, assigns and resolves complaints; reads notices', false
FROM societies s
WHERE NOT EXISTS (SELECT 1 FROM society_roles r WHERE r.society_id = s.id AND r.name = 'Complaint Manager');

INSERT INTO role_permissions (society_id, role_id, permission_id)
SELECT r.society_id, r.id, p.id
FROM society_roles r
JOIN permissions p ON p.code IN ('complaints.view', 'complaints.create', 'complaints.assign', 'complaints.resolve', 'notices.view', 'flats.view')
WHERE r.name = 'Complaint Manager'
  AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.society_id = r.society_id AND rp.role_id = r.id)
ON CONFLICT DO NOTHING;

-- ================================================================== tenant-safe subscription billing links
-- Invoice → subscription and payment → invoice links must stay inside one society. The original
-- single-column keys allowed a row of one society to point at another society's row; they are
-- replaced by composite (society_id, id) keys. The DO block refuses to run if existing data
-- already crosses societies (it never rewrites billing data).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM subscription_invoices i JOIN subscriptions s ON s.id = i.subscription_id WHERE s.society_id <> i.society_id)
     OR EXISTS (SELECT 1 FROM subscription_payments p JOIN subscription_invoices i ON i.id = p.invoice_id WHERE i.society_id <> p.society_id) THEN
    RAISE EXCEPTION 'subscription billing rows cross societies; fix them before applying m8';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscriptions_society_id_id_uq') THEN
    ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_invoices_society_id_id_uq') THEN
    ALTER TABLE subscription_invoices ADD CONSTRAINT subscription_invoices_society_id_id_uq UNIQUE (society_id, id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_invoices_subscription_fk') THEN
    ALTER TABLE subscription_invoices
      ADD CONSTRAINT subscription_invoices_subscription_fk FOREIGN KEY (society_id, subscription_id)
      REFERENCES subscriptions (society_id, id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'subscription_payments_invoice_fk') THEN
    ALTER TABLE subscription_payments
      ADD CONSTRAINT subscription_payments_invoice_fk FOREIGN KEY (society_id, invoice_id)
      REFERENCES subscription_invoices (society_id, id) ON DELETE RESTRICT;
  END IF;
END $$;
ALTER TABLE subscription_invoices DROP CONSTRAINT IF EXISTS subscription_invoices_subscription_id_subscriptions_id_fk;
ALTER TABLE subscription_payments DROP CONSTRAINT IF EXISTS subscription_payments_invoice_id_subscription_invoices_id_fk;
