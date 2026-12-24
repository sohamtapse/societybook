-- Society meetings: repeating schedules, meetings, chosen people, in-app reminders.
-- Idempotent: safe to run more than once. Apply with: npm run db:meetings

-- A repeating schedule (monthly committee meeting, yearly general meeting, ...).
CREATE TABLE IF NOT EXISTS meeting_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  title varchar(200) NOT NULL,
  frequency_months integer NOT NULL,
  repeat_by varchar(16) NOT NULL,
  anchor_date date NOT NULL,
  start_time time NOT NULL,
  end_time time,
  venue varchar(255) NOT NULL,
  remind_days integer NOT NULL DEFAULT 7,
  is_active boolean NOT NULL DEFAULT true,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meeting_plans_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT meeting_plans_frequency_chk CHECK (frequency_months IN (1, 3, 6, 12)),
  CONSTRAINT meeting_plans_repeat_chk CHECK (repeat_by IN ('date', 'weekday')),
  CONSTRAINT meeting_plans_time_chk CHECK (end_time IS NULL OR end_time > start_time),
  CONSTRAINT meeting_plans_remind_chk CHECK (remind_days BETWEEN 1 AND 60)
);

-- One meeting. occurrence_date is the date the schedule gave it; meeting_date is when it is held
-- (they differ when a single meeting was moved).
CREATE TABLE IF NOT EXISTS meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  plan_id uuid,
  occurrence_date date,
  title varchar(200) NOT NULL,
  meeting_date date NOT NULL,
  start_time time NOT NULL,
  end_time time,
  venue varchar(255) NOT NULL,
  remind_days integer NOT NULL DEFAULT 7,
  audience varchar(16) NOT NULL DEFAULT 'admins',
  status varchar(16) NOT NULL DEFAULT 'scheduled',
  agenda text,
  minutes text,
  share_minutes boolean NOT NULL DEFAULT false,
  cancel_reason varchar(500),
  closed_at timestamptz,
  closed_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT meetings_society_id_id_uq UNIQUE (society_id, id),
  CONSTRAINT meetings_plan_fk FOREIGN KEY (society_id, plan_id) REFERENCES meeting_plans (society_id, id),
  CONSTRAINT meetings_plan_chk CHECK ((plan_id IS NULL) = (occurrence_date IS NULL)),
  CONSTRAINT meetings_time_chk CHECK (end_time IS NULL OR end_time > start_time),
  CONSTRAINT meetings_remind_chk CHECK (remind_days BETWEEN 1 AND 60),
  CONSTRAINT meetings_audience_chk CHECK (audience IN ('admins', 'chosen', 'staff', 'everyone')),
  CONSTRAINT meetings_status_chk CHECK (status IN ('scheduled', 'held', 'cancelled')),
  CONSTRAINT meetings_closed_chk CHECK ((status = 'scheduled') = (closed_at IS NULL))
);
-- A schedule creates each of its meetings once, however many people are online at that moment.
CREATE UNIQUE INDEX IF NOT EXISTS meetings_plan_occurrence_uq
  ON meetings (society_id, plan_id, occurrence_date) WHERE plan_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS meetings_society_date_idx ON meetings (society_id, status, meeting_date);

-- Staff chosen for a meeting (audience = 'chosen'). Society admins always get the reminder.
CREATE TABLE IF NOT EXISTS meeting_invitees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  society_id uuid NOT NULL REFERENCES societies(id) ON DELETE CASCADE,
  meeting_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT meeting_invitees_meeting_fk FOREIGN KEY (society_id, meeting_id)
    REFERENCES meetings (society_id, id) ON DELETE CASCADE,
  CONSTRAINT meeting_invitees_uq UNIQUE (society_id, meeting_id, user_id)
);

-- A notification with a dedupe_key reaches each person once (a reminder must not repeat on every visit).
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS dedupe_key varchar(128);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_staff_dedupe_uq
  ON notifications (society_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_resident_dedupe_uq
  ON notifications (society_id, portal_account_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND portal_account_id IS NOT NULL;

INSERT INTO permissions (code, module, description) VALUES
  ('meetings.view', 'meetings', 'View all society meetings, agendas and minutes'),
  ('meetings.manage', 'meetings', 'Schedule, change and cancel meetings, choose who is reminded, write agendas and minutes')
ON CONFLICT (code) DO NOTHING;
