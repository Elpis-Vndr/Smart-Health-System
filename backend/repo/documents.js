// Repository for users, patients, assignments, medical records, audit log,
// notifications, admins and sessions, stored as JSON documents through
// store.js (Redis when configured, otherwise JSON files next to the server).
//
// The Postgres implementation in ./postgres.js has the same functions.

import crypto from "node:crypto";

const newId = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const arr = (value) => (Array.isArray(value) ? value : []);
const lower = (value) => String(value || "").trim().toLowerCase();

// The audit log is one document here, so it is capped. Postgres keeps every
// entry. Raise the cap with AUDIT_LOG_MAX_ENTRIES if needed.
const AUDIT_MAX = Number(process.env.AUDIT_LOG_MAX_ENTRIES || 10000);

export function createDocumentRepo({ jsonPath, readJson, mutateJson }) {
  const files = {
    users: jsonPath("users.json"),
    patients: jsonPath("user_profiles.json"),
    assignments: jsonPath("doctor_assignments.json"),
    records: jsonPath("medical_records.json"),
    audit: jsonPath("audit_log.json"),
    notifications: jsonPath("notifications.json"),
    admins: jsonPath("admins.json"),
    sessions: jsonPath("sessions.json"),
  };

  // ---- users -------------------------------------------------------------
  const users = {
    async get(uid) {
      return arr(await readJson(files.users, [])).find((u) => u.id === uid) || null;
    },
    async list() {
      return arr(await readJson(files.users, []));
    },
    async touchLogin({ uid, email }) {
      return mutateJson(files.users, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((u) => u.id === uid);
        const at = nowIso();
        if (idx === -1) {
          const created = { id: uid, email, status: "active", role: "patient", created_at: at, last_login_at: at };
          return { write: [...list, created], result: created };
        }
        const updated = { ...list[idx], email, last_login_at: at };
        const next = [...list];
        next[idx] = updated;
        return { write: next, result: updated };
      });
    },
    async recordRole(uid, role) {
      await mutateJson(files.users, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((u) => u.id === uid);
        if (idx === -1 || list[idx].role === role) return {};
        const next = [...list];
        next[idx] = { ...list[idx], role };
        return { write: next };
      });
    },
    async setStatus(uid, status) {
      return mutateJson(files.users, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((u) => u.id === uid);
        if (idx === -1) return { result: null };
        const next = [...list];
        next[idx] = { ...list[idx], status, status_changed_at: nowIso() };
        return { write: next, result: next[idx] };
      });
    },
  };

  // ---- admins ------------------------------------------------------------
  const admins = {
    async list() {
      return arr(await readJson(files.admins, [])).map(lower);
    },
    async add(email) {
      const target = lower(email);
      await mutateJson(files.admins, [], (current) => {
        const list = arr(current).map(lower);
        return list.includes(target) ? {} : { write: [...list, target] };
      });
    },
    async remove(email) {
      const target = lower(email);
      await mutateJson(files.admins, [], (current) => {
        const list = arr(current).map(lower);
        return list.includes(target) ? { write: list.filter((e) => e !== target) } : {};
      });
    },
  };

  // ---- patients (demographic profile) ------------------------------------
  // Kept in user_profiles.json so existing profiles carry over.
  const toPatient = (p) =>
    p && {
      user_id: p.user_id ?? null,
      email: p.email ?? null,
      displayName: p.displayName ?? p.email ?? "",
      phoneNumber: p.phoneNumber ?? "",
      dateOfBirth: p.dateOfBirth ?? "",
      registered_by: p.registered_by ?? null,
    };

  const patients = {
    async get(uid) {
      const list = arr(await readJson(files.patients, []));
      return toPatient(list.find((p) => String(p.user_id) === String(uid)) || null);
    },
    async list() {
      return arr(await readJson(files.patients, [])).map(toPatient);
    },
    async upsert(uid, email, fields) {
      return mutateJson(files.patients, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((p) => String(p.user_id) === String(uid));
        const base = idx === -1 ? { user_id: uid, email } : list[idx];
        const updated = {
          ...base,
          email,
          displayName: fields.displayName ?? base.displayName ?? email,
          phoneNumber: fields.phoneNumber ?? base.phoneNumber ?? "",
          dateOfBirth: fields.dateOfBirth ?? base.dateOfBirth ?? "",
        };
        const next = [...list];
        if (idx === -1) next.push(updated);
        else next[idx] = updated;
        return { write: next, result: toPatient(updated) };
      });
    },
    // An admin registers a patient by email before they sign in. The record is
    // claimed by the first verified sign-in with that email.
    async preRegister({ email, displayName, phoneNumber, dateOfBirth }, actorEmail) {
      const target = lower(email);
      return mutateJson(files.patients, [], (current) => {
        const list = arr(current);
        if (list.some((p) => lower(p.email) === target)) {
          return { result: { conflict: true } };
        }
        const created = {
          user_id: null,
          email: target,
          displayName: displayName || target,
          phoneNumber: phoneNumber || "",
          dateOfBirth: dateOfBirth || "",
          registered_by: actorEmail,
        };
        return { write: [...list, created], result: toPatient(created) };
      });
    },
    async claimByEmail(uid, email) {
      const target = lower(email);
      await mutateJson(files.patients, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((p) => p.user_id == null && lower(p.email) === target);
        if (idx === -1 || list.some((p) => String(p.user_id) === String(uid))) return {};
        const next = [...list];
        next[idx] = { ...list[idx], user_id: uid };
        return { write: next };
      });
    },
  };

  // ---- doctor assignments ------------------------------------------------
  const assignments = {
    async list({ specialistId, patientId, activeOnly = false } = {}) {
      return arr(await readJson(files.assignments, [])).filter(
        (a) =>
          (specialistId == null || String(a.specialist_id) === String(specialistId)) &&
          (patientId == null || String(a.patient_id) === String(patientId)) &&
          (!activeOnly || a.status === "active"),
      );
    },
    async isActive(specialistId, patientId) {
      if (specialistId == null || patientId == null) return false;
      return (await assignments.list({ specialistId, patientId, activeOnly: true })).length > 0;
    },
    async assign(specialistId, patientId, actorEmail) {
      return mutateJson(files.assignments, [], (current) => {
        const list = arr(current);
        const existing = list.find(
          (a) =>
            String(a.specialist_id) === String(specialistId) &&
            String(a.patient_id) === String(patientId) &&
            a.status === "active",
        );
        if (existing) return { result: { assignment: existing, created: false } };
        const created = {
          id: newId(),
          specialist_id: String(specialistId),
          patient_id: String(patientId),
          status: "active",
          assigned_by: actorEmail,
          assigned_at: nowIso(),
          ended_by: null,
          ended_at: null,
        };
        return { write: [...list, created], result: { assignment: created, created: true } };
      });
    },
    async end(id, actorEmail) {
      return mutateJson(files.assignments, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((a) => a.id === id && a.status === "active");
        if (idx === -1) return { result: null };
        const next = [...list];
        next[idx] = { ...list[idx], status: "ended", ended_by: actorEmail, ended_at: nowIso() };
        return { write: next, result: next[idx] };
      });
    },
  };

  // ---- medical records (append-only history) -----------------------------
  const records = {
    async history(patientId) {
      return arr(await readJson(files.records, []))
        .filter((r) => String(r.user_id) === String(patientId))
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    },
    async latest(patientId) {
      return (await records.history(patientId))[0] || null;
    },
    // Each save is a new entry carrying forward fields that were not changed,
    // so the latest entry is always complete and older ones stay as history.
    async add(patientId, fields, authorEmail) {
      return mutateJson(files.records, [], (current) => {
        const list = arr(current);
        const previous = list
          .filter((r) => String(r.user_id) === String(patientId))
          .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
        const merged = { ...(previous || {}) };
        for (const [key, value] of Object.entries(fields)) {
          if (value !== undefined && value !== null && value !== "") merged[key] = value;
        }
        const created = {
          ...merged,
          id: newId(),
          user_id: String(patientId),
          updated_at: nowIso(),
          updated_by: authorEmail,
        };
        return { write: [...list, created], result: created };
      });
    },
  };

  // ---- audit log ---------------------------------------------------------
  const audit = {
    async add(entry) {
      const record = { id: newId(), at: nowIso(), ...entry };
      await mutateJson(files.audit, [], (current) => {
        const list = arr(current);
        list.push(record);
        return { write: list.length > AUDIT_MAX ? list.slice(list.length - AUDIT_MAX) : list };
      });
      return record;
    },
    async list({ limit = 200, offset = 0 } = {}) {
      const list = arr(await readJson(files.audit, []));
      return list.slice().reverse().slice(offset, offset + limit);
    },
  };

  // ---- notifications -----------------------------------------------------
  const notifications = {
    async add(userId, type, message) {
      if (!userId) return null;
      const created = { id: newId(), user_id: String(userId), type, message, created_at: nowIso(), read_at: null };
      await mutateJson(files.notifications, [], (current) => ({ write: [...arr(current), created] }));
      return created;
    },
    async listFor(userId) {
      return arr(await readJson(files.notifications, []))
        .filter((n) => n.user_id === String(userId))
        .reverse();
    },
    async markRead(userId, id) {
      return mutateJson(files.notifications, [], (current) => {
        const list = arr(current);
        const idx = list.findIndex((n) => n.id === id && n.user_id === String(userId));
        if (idx === -1) return { result: false };
        const next = [...list];
        next[idx] = { ...list[idx], read_at: list[idx].read_at || nowIso() };
        return { write: next, result: true };
      });
    },
  };

  // ---- sessions (keyed by hashed session id) -----------------------------
  const sessions = {
    async insert(key, record, { prune } = {}) {
      await mutateJson(files.sessions, {}, (current) => {
        const next = prune ? prune(current || {}) : { ...(current || {}) };
        next[key] = record;
        return { write: next };
      });
    },
    async get(key) {
      const all = (await readJson(files.sessions, {})) || {};
      return all[key] || null;
    },
    async touch(key, lastSeenAt) {
      await mutateJson(files.sessions, {}, (current) => {
        if (!current?.[key]) return {};
        return { write: { ...current, [key]: { ...current[key], lastSeenAt } } };
      });
    },
    async remove(key) {
      await mutateJson(files.sessions, {}, (current) => {
        if (!current?.[key]) return {};
        const next = { ...current };
        delete next[key];
        return { write: next };
      });
    },
    async removeForUser(uid) {
      await mutateJson(files.sessions, {}, (current) => {
        const next = {};
        let changed = false;
        for (const [k, v] of Object.entries(current || {})) {
          if (v?.uid === uid) changed = true;
          else next[k] = v;
        }
        return changed ? { write: next } : {};
      });
    },
    async removeExpired(isLive) {
      await mutateJson(files.sessions, {}, (current) => {
        const next = {};
        let changed = false;
        for (const [k, v] of Object.entries(current || {})) {
          if (isLive(v)) next[k] = v;
          else changed = true;
        }
        return changed ? { write: next } : {};
      });
    },
  };

  return { kind: "documents", users, admins, patients, assignments, records, audit, notifications, sessions };
}
