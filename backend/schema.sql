-- SmartHealth Postgres schema.
--
-- Applied automatically at server start when USE_DATABASE=true. Every
-- statement is idempotent (IF NOT EXISTS), so it is safe to run against an
-- existing database: missing tables and columns are added, nothing is dropped.
--
-- Dates and times are stored as text ('YYYY-MM-DD', 'HH:MM') to match the JSON
-- storage mode and the front end exactly.

-- Users: authentication identity (Firebase uid), account status, cached role.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT,
  role TEXT NOT NULL DEFAULT 'patient',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE users ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS users_email_idx ON users (LOWER(email));

-- Admin email list. Admin rights also require a verified email at sign-in.
CREATE TABLE IF NOT EXISTS admins (
  email TEXT PRIMARY KEY
);

-- Doctors: the specialist profile. A user whose verified email matches
-- specialists.email signs in with the doctor role.
CREATE TABLE IF NOT EXISTS specialists (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  specialty TEXT NOT NULL,
  availability_notes TEXT
);
ALTER TABLE specialists ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE specialists ADD COLUMN IF NOT EXISTS qualifications TEXT;

-- Patients: demographic profile. user_id is NULL while an admin-registered
-- patient has not signed in yet; the first verified sign-in with the same
-- email claims the record.
CREATE TABLE IF NOT EXISTS patients (
  id SERIAL PRIMARY KEY,
  user_id TEXT UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  email TEXT,
  display_name TEXT,
  phone_number TEXT,
  date_of_birth TEXT,
  registered_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS patients_email_unclaimed_idx
  ON patients (LOWER(email)) WHERE user_id IS NULL;

CREATE TABLE IF NOT EXISTS availability_slots (
  id SERIAL PRIMARY KEY,
  specialist_id INTEGER NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL
);
ALTER TABLE availability_slots ADD COLUMN IF NOT EXISTS slot_type TEXT;
ALTER TABLE availability_slots ADD COLUMN IF NOT EXISTS days TEXT[];
ALTER TABLE availability_slots ADD COLUMN IF NOT EXISTS day_of_week TEXT;
ALTER TABLE availability_slots ADD COLUMN IF NOT EXISTS specific_date TEXT;
ALTER TABLE availability_slots ADD COLUMN IF NOT EXISTS is_holiday BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS appointments (
  id SERIAL PRIMARY KEY,
  customer_id TEXT NOT NULL,
  specialist_id INTEGER NOT NULL,
  appointment_date TEXT NOT NULL,
  appointment_time TEXT NOT NULL
);
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS appointment_end_time TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS slot_id INTEGER;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS change_request_details TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS phone_number TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS reminder_sent BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS dayof_reminder_sent BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS appointments_specialist_date_idx
  ON appointments (specialist_id, appointment_date);

-- Doctor assignments: which doctor may see which patient's records, with
-- history (ended assignments are kept).
CREATE TABLE IF NOT EXISTS doctor_assignments (
  id TEXT PRIMARY KEY,
  specialist_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  assigned_by TEXT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_by TEXT,
  ended_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS doctor_assignments_active_idx
  ON doctor_assignments (specialist_id, patient_id) WHERE status = 'active';

-- Medical records: append-only clinical entries written by assigned doctors.
-- The newest entry per patient is the current record.
CREATE TABLE IF NOT EXISTS medical_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  blood_pressure_systolic NUMERIC,
  blood_pressure_diastolic NUMERIC,
  heart_rate NUMERIC,
  weight NUMERIC,
  height NUMERIC,
  blood_sugar NUMERIC,
  cholesterol NUMERIC,
  sleep_hours NUMERIC,
  exercise_minutes NUMERIC,
  stress_level NUMERIC,
  last_checkup TEXT,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS medical_records_user_idx ON medical_records (user_id, updated_at DESC);

-- Audit log: who viewed or changed what, and when.
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  actor_uid TEXT,
  actor_email TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  details JSONB,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at DESC);

-- Notifications: assignment and appointment updates for a user.
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);

-- Server sessions. id is a SHA-256 hash of the cookie value.
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  email TEXT,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  csrf_token TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_uid_idx ON sessions (uid);

CREATE TABLE IF NOT EXISTS contact_messages (
  id SERIAL PRIMARY KEY,
  name TEXT,
  email TEXT,
  subject TEXT,
  message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One-time carry-over from the old single-row health_statistics table, if this
-- database has one and medical_records is still empty.
DO $$
BEGIN
  IF to_regclass('public.health_statistics') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM medical_records) THEN
    INSERT INTO medical_records (
      id, user_id, blood_pressure_systolic, blood_pressure_diastolic, heart_rate,
      weight, height, blood_sugar, cholesterol, sleep_hours, exercise_minutes,
      stress_level, last_checkup, notes, updated_at, updated_by
    )
    SELECT gen_random_uuid()::text, user_id::text, blood_pressure_systolic,
      blood_pressure_diastolic, heart_rate, weight, height, blood_sugar,
      cholesterol, sleep_hours, exercise_minutes, stress_level,
      last_checkup::text, notes, COALESCE(updated_at, now()), updated_by
    FROM health_statistics;
  END IF;
END $$;
