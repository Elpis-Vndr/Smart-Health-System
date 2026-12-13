// Postgres implementation of the repository in ./documents.js (same
// functions, same return shapes). Tables are defined in ../schema.sql.

import crypto from "node:crypto";

const newId = () => crypto.randomUUID();
const lower = (value) => String(value || "").trim().toLowerCase();
const iso = (value) => (value instanceof Date ? value.toISOString() : value ?? null);

const RECORD_FIELDS = [
  "blood_pressure_systolic",
  "blood_pressure_diastolic",
  "heart_rate",
  "weight",
  "height",
  "blood_sugar",
  "cholesterol",
  "sleep_hours",
  "exercise_minutes",
  "stress_level",
  "last_checkup",
  "notes",
];

function rowUser(r) {
  return r && {
    id: r.id,
    email: r.email,
    role: r.role,
    status: r.status,
    created_at: iso(r.created_at),
    last_login_at: iso(r.last_login_at),
    status_changed_at: iso(r.status_changed_at),
  };
}

function rowPatient(r) {
  return r && {
    user_id: r.user_id,
    email: r.email,
    displayName: r.display_name ?? r.email ?? "",
    phoneNumber: r.phone_number ?? "",
    dateOfBirth: r.date_of_birth ?? "",
    registered_by: r.registered_by ?? null,
  };
}

function rowAssignment(r) {
  return r && {
    id: r.id,
    specialist_id: String(r.specialist_id),
    patient_id: String(r.patient_id),
    status: r.status,
    assigned_by: r.assigned_by,
    assigned_at: iso(r.assigned_at),
    ended_by: r.ended_by,
    ended_at: iso(r.ended_at),
  };
}

function rowRecord(r) {
  if (!r) return null;
  const out = { id: r.id, user_id: r.user_id, updated_at: iso(r.updated_at), updated_by: r.updated_by };
  for (const f of RECORD_FIELDS) {
    if (r[f] === null || r[f] === undefined) continue;
    out[f] = f === "last_checkup" || f === "notes" ? r[f] : Number(r[f]);
  }
  return out;
}

function rowAudit(r) {
  return {
    id: r.id,
    at: iso(r.at),
    actor_uid: r.actor_uid,
    actor_email: r.actor_email,
    actor_role: r.actor_role,
    action: r.action,
    resource_type: r.resource_type,
    resource_id: r.resource_id,
    details: r.details,
    ip: r.ip,
  };
}

function rowNotification(r) {
  return {
    id: r.id,
    user_id: r.user_id,
    type: r.type,
    message: r.message,
    created_at: iso(r.created_at),
    read_at: iso(r.read_at),
  };
}

const numberOrNull = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function createPostgresRepo({ pool }) {
  const q = (text, params) => pool.query(text, params);

  const users = {
    async get(uid) {
      return rowUser((await q("SELECT * FROM users WHERE id = $1", [uid])).rows[0]);
    },
    async list() {
      return (await q("SELECT * FROM users ORDER BY created_at")).rows.map(rowUser);
    },
    async touchLogin({ uid, email }) {
      const r = await q(
        `INSERT INTO users (id, email, role, status, last_login_at)
         VALUES ($1, $2, 'patient', 'active', now())
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, last_login_at = now()
         RETURNING *`,
        [uid, email],
      );
      return rowUser(r.rows[0]);
    },
    async recordRole(uid, role) {
      await q("UPDATE users SET role = $1 WHERE id = $2 AND role IS DISTINCT FROM $1", [role, uid]);
    },
    async setStatus(uid, status) {
      const r = await q(
        "UPDATE users SET status = $1, status_changed_at = now() WHERE id = $2 RETURNING *",
        [status, uid],
      );
      return rowUser(r.rows[0]) || null;
    },
  };

  const admins = {
    async list() {
      return (await q("SELECT email FROM admins")).rows.map((r) => lower(r.email));
    },
    async add(email) {
      await q("INSERT INTO admins (email) VALUES ($1) ON CONFLICT (email) DO NOTHING", [lower(email)]);
    },
    async remove(email) {
      await q("DELETE FROM admins WHERE LOWER(email) = $1", [lower(email)]);
    },
  };

  const patients = {
    async get(uid) {
      return rowPatient((await q("SELECT * FROM patients WHERE user_id = $1", [uid])).rows[0]) || null;
    },
    async list() {
      return (await q("SELECT * FROM patients ORDER BY id")).rows.map(rowPatient);
    },
    async upsert(uid, email, fields) {
      const r = await q(
        `INSERT INTO patients (user_id, email, display_name, phone_number, date_of_birth)
         VALUES ($1, $2, COALESCE($3, $2), COALESCE($4, ''), COALESCE($5, ''))
         ON CONFLICT (user_id) DO UPDATE SET
           email = EXCLUDED.email,
           display_name = COALESCE($3, patients.display_name),
           phone_number = COALESCE($4, patients.phone_number),
           date_of_birth = COALESCE($5, patients.date_of_birth)
         RETURNING *`,
        [uid, email, fields.displayName ?? null, fields.phoneNumber ?? null, fields.dateOfBirth ?? null],
      );
      return rowPatient(r.rows[0]);
    },
    async preRegister({ email, displayName, phoneNumber, dateOfBirth }, actorEmail) {
      const target = lower(email);
      const exists = await q("SELECT 1 FROM patients WHERE LOWER(email) = $1", [target]);
      if (exists.rows.length) return { conflict: true };
      const r = await q(
        `INSERT INTO patients (user_id, email, display_name, phone_number, date_of_birth, registered_by)
         VALUES (NULL, $1, $2, $3, $4, $5) RETURNING *`,
        [target, displayName || target, phoneNumber || "", dateOfBirth || "", actorEmail],
      );
      return rowPatient(r.rows[0]);
    },
    async claimByEmail(uid, email) {
      await q(
        `UPDATE patients SET user_id = $1
         WHERE id = (SELECT id FROM patients WHERE user_id IS NULL AND LOWER(email) = $2 LIMIT 1)
           AND NOT EXISTS (SELECT 1 FROM patients WHERE user_id = $1)`,
        [uid, lower(email)],
      );
    },
  };

  const assignments = {
    async list({ specialistId, patientId, activeOnly = false } = {}) {
      const where = [];
      const params = [];
      if (specialistId != null) {
        params.push(String(specialistId));
        where.push(`specialist_id = $${params.length}`);
      }
      if (patientId != null) {
        params.push(String(patientId));
        where.push(`patient_id = $${params.length}`);
      }
      if (activeOnly) where.push("status = 'active'");
      const sql = `SELECT * FROM doctor_assignments ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY assigned_at`;
      return (await q(sql, params)).rows.map(rowAssignment);
    },
    async isActive(specialistId, patientId) {
      if (specialistId == null || patientId == null) return false;
      const r = await q(
        "SELECT 1 FROM doctor_assignments WHERE specialist_id = $1 AND patient_id = $2 AND status = 'active'",
        [String(specialistId), String(patientId)],
      );
      return r.rows.length > 0;
    },
    async assign(specialistId, patientId, actorEmail) {
      const r = await q(
        `INSERT INTO doctor_assignments (id, specialist_id, patient_id, status, assigned_by)
         VALUES ($1, $2, $3, 'active', $4)
         ON CONFLICT (specialist_id, patient_id) WHERE status = 'active' DO NOTHING
         RETURNING *`,
        [newId(), String(specialistId), String(patientId), actorEmail],
      );
      if (r.rows.length) return { assignment: rowAssignment(r.rows[0]), created: true };
      const existing = await q(
        "SELECT * FROM doctor_assignments WHERE specialist_id = $1 AND patient_id = $2 AND status = 'active'",
        [String(specialistId), String(patientId)],
      );
      return { assignment: rowAssignment(existing.rows[0]), created: false };
    },
    async end(id, actorEmail) {
      const r = await q(
        `UPDATE doctor_assignments SET status = 'ended', ended_by = $2, ended_at = now()
         WHERE id = $1 AND status = 'active' RETURNING *`,
        [id, actorEmail],
      );
      return rowAssignment(r.rows[0]) || null;
    },
  };

  const records = {
    async history(patientId) {
      const r = await q(
        "SELECT * FROM medical_records WHERE user_id = $1 ORDER BY updated_at DESC",
        [String(patientId)],
      );
      return r.rows.map(rowRecord);
    },
    async latest(patientId) {
      return (await records.history(patientId))[0] || null;
    },
    async add(patientId, fields, authorEmail) {
      const previous = await records.latest(patientId);
      const values = RECORD_FIELDS.map((f) => {
        const given = fields[f];
        const usable = given !== undefined && given !== null && given !== "";
        const value = usable ? given : previous?.[f];
        if (value === undefined || value === null) return null;
        return f === "last_checkup" || f === "notes" ? String(value) : numberOrNull(value);
      });
      const cols = RECORD_FIELDS.join(", ");
      const placeholders = RECORD_FIELDS.map((_, i) => `$${i + 3}`).join(", ");
      const r = await q(
        `INSERT INTO medical_records (id, user_id, ${cols}, updated_by)
         VALUES ($1, $2, ${placeholders}, $${RECORD_FIELDS.length + 3}) RETURNING *`,
        [newId(), String(patientId), ...values, authorEmail],
      );
      return rowRecord(r.rows[0]);
    },
  };

  const audit = {
    async add(entry) {
      const r = await q(
        `INSERT INTO audit_log (id, actor_uid, actor_email, actor_role, action, resource_type, resource_id, details, ip)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [
          newId(),
          entry.actor_uid ?? null,
          entry.actor_email ?? null,
          entry.actor_role ?? null,
          entry.action,
          entry.resource_type ?? null,
          entry.resource_id != null ? String(entry.resource_id) : null,
          entry.details ? JSON.stringify(entry.details) : null,
          entry.ip ?? null,
        ],
      );
      return rowAudit(r.rows[0]);
    },
    async list({ limit = 200, offset = 0 } = {}) {
      const r = await q("SELECT * FROM audit_log ORDER BY at DESC LIMIT $1 OFFSET $2", [limit, offset]);
      return r.rows.map(rowAudit);
    },
  };

  const notifications = {
    async add(userId, type, message) {
      if (!userId) return null;
      const r = await q(
        "INSERT INTO notifications (id, user_id, type, message) VALUES ($1, $2, $3, $4) RETURNING *",
        [newId(), String(userId), type, message],
      );
      return rowNotification(r.rows[0]);
    },
    async listFor(userId) {
      const r = await q(
        "SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200",
        [String(userId)],
      );
      return r.rows.map(rowNotification);
    },
    async markRead(userId, id) {
      const r = await q(
        "UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2",
        [id, String(userId)],
      );
      return r.rowCount > 0;
    },
  };

  const toSession = (r) =>
    r && {
      uid: r.uid,
      email: r.email,
      emailVerified: r.email_verified,
      csrfToken: r.csrf_token,
      createdAt: Number(r.created_at),
      lastSeenAt: Number(r.last_seen_at),
    };

  const sessions = {
    async insert(key, record) {
      await q(
        `INSERT INTO sessions (id, uid, email, email_verified, csrf_token, created_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [key, record.uid, record.email, record.emailVerified, record.csrfToken, record.createdAt, record.lastSeenAt],
      );
    },
    async get(key) {
      return toSession((await q("SELECT * FROM sessions WHERE id = $1", [key])).rows[0]) || null;
    },
    async touch(key, lastSeenAt) {
      await q("UPDATE sessions SET last_seen_at = $2 WHERE id = $1", [key, lastSeenAt]);
    },
    async remove(key) {
      await q("DELETE FROM sessions WHERE id = $1", [key]);
    },
    async removeForUser(uid) {
      await q("DELETE FROM sessions WHERE uid = $1", [uid]);
    },
    async removeExpired(isLive) {
      const r = await q("SELECT * FROM sessions");
      const dead = r.rows.filter((row) => !isLive(toSession(row))).map((row) => row.id);
      if (dead.length) await q("DELETE FROM sessions WHERE id = ANY($1)", [dead]);
    },
  };

  return { kind: "postgres", users, admins, patients, assignments, records, audit, notifications, sessions };
}
