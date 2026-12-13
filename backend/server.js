import express from "express";
import cors from "cors";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import twilio from "twilio";
import { sendEmailReminder, sendSMSReminder } from "./reminders.js";
import {
  connect as connectStore,
  close as closeStore,
  isRedisEnabled,
  mutateJson as mutateStoredJson,
  readJson as readStoredJson,
  storageStatus,
  writeJson as writeStoredJson,
} from "./store.js";
import { AuthError, bearerToken, firebaseProjectId, verifyIdToken } from "./auth.js";
import { escapeHtml } from "./html.js";
import {
  canDecideAppointment,
  canReadPatientRecords,
  canWritePatientRecords,
  can,
  permissionsFor,
  requirePermission,
} from "./permissions.js";
import { createDocumentRepo } from "./repo/documents.js";
import { createPostgresRepo } from "./repo/postgres.js";
import {
  SESSION_COOKIE,
  clearedSessionCookie,
  createRateLimiter,
  createSessionStore,
  csrfMatches,
  parseCookies,
  sessionConfig,
  sessionCookie,
} from "./session.js";

dotenv.config();

// Email configuration
const emailTransporter = process.env.SMTP_HOST ? nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: parseInt(process.env.SMTP_PORT || "587"),
  secure: process.env.SMTP_PORT === "465",
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
}) : null;

// Twilio SMS configuration
const twilioClient = process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN
  ? twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
  : null;

// Contact form recipient email
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || "170306@sisc.edu.kh";

async function sendEmail(to, subject, text, html) {
  if (!emailTransporter) {
    console.log("[EMAIL] SMTP not configured. Would send:", { to, subject });
    return { success: false, error: "SMTP not configured" };
  }
  try {
    const info = await emailTransporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to,
      subject,
      text,
      html,
    });
    console.log("[EMAIL] Sent:", info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error("[EMAIL] Error:", error);
    return { success: false, error: error.message };
  }
}

async function sendSMS(to, message) {
  if (!twilioClient) {
    console.log("[SMS] Twilio not configured. Would send:", { to, message });
    return { success: false, error: "Twilio not configured" };
  }
  try {
    const result = await twilioClient.messages.create({
      body: message,
      from: process.env.TWILIO_PHONE_NUMBER,
      to,
    });
    console.log("[SMS] Sent:", result.sid);
    return { success: true, sid: result.sid };
  } catch (error) {
    console.error("[SMS] Error:", error);
    return { success: false, error: error.message };
  }
}

const { Pool, types } = pg;
// Keep DATE columns as 'YYYY-MM-DD' strings (as in JSON mode) instead of JS
// Date objects shifted by the server's time zone.
types.setTypeParser(1082, (value) => value);
const hasDatabase = process.env.USE_DATABASE === "true";
const pool = hasDatabase
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
    })
  : null;

const app = express();
const PORT = process.env.PORT || 3000;

// Express 4 does not catch errors thrown by async handlers: a rejected promise
// leaves the request hanging and can crash the process. Wrap every route
// handler so failures reach the error handler registered at the end.
const wrapAsync = (fn) =>
  typeof fn === "function" && fn.length < 4
    ? (req, res, next) => {
        try {
          return Promise.resolve(fn(req, res, next)).catch(next);
        } catch (error) {
          return next(error);
        }
      }
    : fn;
for (const method of ["get", "post", "put", "patch", "delete"]) {
  const original = app[method].bind(app);
  app[method] = (route, ...handlers) =>
    // app.get("setting") with one argument reads a setting; leave it alone.
    handlers.length === 0 ? original(route) : original(route, ...handlers.map(wrapAsync));
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The API is served from the same origin as the app, and sessions use
// SameSite=Strict cookies. Cross-origin access is off unless CORS_ORIGINS
// lists the allowed origins (comma-separated).
const corsOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
if (corsOrigins.length) app.use(cors({ origin: corsOrigins, credentials: true }));
// Behind a reverse proxy (Docker host, Render, etc.) set TRUST_PROXY so the
// login rate limit sees real client addresses.
if (process.env.TRUST_PROXY) {
  const value = process.env.TRUST_PROXY;
  app.set("trust proxy", /^\d+$/.test(value) ? Number(value) : value === "true" ? true : value);
}
app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
// API responses can carry medical data: never let a browser or proxy cache them.
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

// Test seam: tests point this at a temp directory so they never read or write
// the committed JSON, which doubles as the seed for an empty Redis.
const dataDir = process.env.SMARTHEALTH_DATA_DIR || __dirname;
const jsonPath = (name) => path.join(dataDir, name);
const specialistsFile = jsonPath("specialists.json");
const appointmentsFile = jsonPath("appointments.json");
const slotsFile = jsonPath("availability_slots.json");

// Storage is delegated to ./store.js, which uses Redis when REDIS_URL is set
// and falls back to the JSON files in this directory otherwise.
async function readJson(filePath, fallbackValue) {
  return readStoredJson(filePath, fallbackValue);
}

async function writeJson(filePath, data) {
  try {
    await writeStoredJson(filePath, data);
    console.log(
      `[DEBUG] Successfully wrote ${path.basename(filePath)} with ${Array.isArray(data) ? data.length : "object"} items`,
    );
  } catch (error) {
    console.error(`[ERROR] Failed to write ${filePath}:`, error);
    throw error;
  }
}

// Atomic read-modify-write for a document. The mutator must be free of side
// effects because it can run more than once under write contention.
async function mutateJson(filePath, fallbackValue, mutator) {
  return mutateStoredJson(filePath, fallbackValue, mutator);
}

// Thrown from inside a mutation to abort it and answer with a given status.
class HttpError extends Error {
  constructor(status, body) {
    super((body && body.error) || "Request failed");
    this.status = status;
    this.body = body;
  }
}

function sendHttpError(res, error) {
  if (error instanceof HttpError) {
    res.status(error.status).json(error.body);
    return true;
  }
  return false;
}

function nextId(items) {
  const max = items.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
  return String(max + 1);
}

function timeToMinutes(t) {
  if (!t) return 0;
  const [h, m] = String(t)
    .split(":")
    .map((n) => parseInt(n || "0", 10));
  return h * 60 + m;
}

function dayNameFromDate(dateStr) {
  const d = new Date(`${dateStr}T00:00:00`);
  const day = d.getDay();
  const names = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ];
  return names[day] || "Monday";
}

function normalizeAppointments(rawAppointments) {
  const arr = Array.isArray(rawAppointments) ? rawAppointments : [];
  const normalized = [];
  let next = 1;

  for (const a of arr) {
    if (
      a &&
      (a.appointment_date ||
        a.appointment_time ||
        a.specialist_id ||
        a.specialist_name)
    ) {
      const id = a.id != null ? String(a.id) : String(next++);
      normalized.push({
        id,
        customer_id: a.customer_id ?? "legacy",
        specialist_id: a.specialist_id ?? null,
        specialist_name: a.specialist_name ?? a.doctor ?? "Unknown",
        appointment_date: a.appointment_date ?? a.date ?? "",
        appointment_time: a.appointment_time ?? a.time ?? "09:00",
        appointment_end_time: a.appointment_end_time ?? a.end_time ?? null,
        slot_id: a.slot_id ?? null,
        status: a.status ?? "pending",
        change_request_details: a.change_request_details ?? null,
        notes: a.notes ?? null,
        email: a.email ?? null,
        description: a.description ?? null,
        phone_number: a.phone_number ?? null,
        reminder_sent: a.reminder_sent ?? false,
        dayof_reminder_sent: a.dayof_reminder_sent ?? false,
      });
      continue;
    }

    if (a && (a.doctor || a.date)) {
      normalized.push({
        id: a.id != null ? String(a.id) : String(next++),
        customer_id: "legacy",
        specialist_id: null,
        specialist_name: a.doctor ?? "Unknown",
        appointment_date: a.date ?? "",
        appointment_time: "09:00",
        appointment_end_time: null,
        slot_id: null,
        status: "pending",
        change_request_details: null,
        notes: null,
        email: null,
        customer_name: a.name ?? null,
        description: a.description ?? null,
      });
    }
  }

  return normalized;
}

// ---------------------------------------------------------------------------
// Repository, sessions and permissions
// ---------------------------------------------------------------------------

const repo = hasDatabase
  ? createPostgresRepo({ pool })
  : createDocumentRepo({ jsonPath, readJson, mutateJson });
const sessions = createSessionStore(repo.sessions);

// Admin and doctor roles are granted by email address, so they require a
// verified email: otherwise anyone could register an unclaimed admin or
// doctor address in Firebase and inherit that role. Set
// ALLOW_UNVERIFIED_ROLE_EMAILS=true only for local demos.
const allowUnverifiedRoleEmails = process.env.ALLOW_UNVERIFIED_ROLE_EMAILS === "true";

async function listSpecialists() {
  if (hasDatabase) return (await pool.query("SELECT * FROM specialists ORDER BY id")).rows;
  return readJson(specialistsFile, []);
}

async function findSpecialistIdByEmail(email) {
  if (!email) return null;
  if (hasDatabase) {
    const doctorCheck = await pool.query(
      "SELECT id FROM specialists WHERE LOWER(email) = $1",
      [email],
    );
    return doctorCheck.rows[0]?.id != null ? String(doctorCheck.rows[0].id) : null;
  }
  const specialists = await readJson(specialistsFile, []);
  const match = specialists.find(
    (s) => s.email && String(s.email).toLowerCase() === email,
  );
  return match ? String(match.id) : null;
}

// Role precedence: admin > doctor > patient. Looked up on every request, so a
// promotion, demotion or doctor-email change applies immediately.
async function resolveRole({ email, emailVerified }) {
  const eligible = Boolean(email) && (emailVerified || allowUnverifiedRoleEmails);
  if (!eligible) return { role: "patient", specialistId: null };
  const isAdmin = (await repo.admins.list()).includes(email);
  const specialistId = await findSpecialistIdByEmail(email);
  if (isAdmin) return { role: "admin", specialistId };
  if (specialistId != null) return { role: "doctor", specialistId };
  return { role: "patient", specialistId: null };
}

const clientIp = (req) => req.ip || req.socket?.remoteAddress || null;

async function audit(req, action, { resourceType, resourceId, details, actor } = {}) {
  const who = actor || req.user || {};
  try {
    await repo.audit.add({
      actor_uid: who.id ?? who.uid ?? null,
      actor_email: who.email ?? null,
      actor_role: who.role ?? null,
      action,
      resource_type: resourceType ?? null,
      resource_id: resourceId != null ? String(resourceId) : null,
      details: details ?? null,
      ip: clientIp(req),
    });
  } catch (error) {
    // An audit write failure must be visible but must not break the request.
    console.error(`[AUDIT] failed to record ${action}:`, error.message);
  }
}

async function notify(userId, type, message) {
  try {
    await repo.notifications.add(userId, type, message);
  } catch (error) {
    console.error(`[NOTIFY] failed to notify ${userId}:`, error.message);
  }
}

async function userIdForEmail(email) {
  if (!email) return null;
  const target = String(email).toLowerCase();
  const match = (await repo.users.list()).find((u) => String(u.email || "").toLowerCase() === target);
  return match?.id ?? null;
}

const authProjectId = firebaseProjectId();
if (!authProjectId) {
  console.error(
    "[AUTH] FIREBASE_PROJECT_ID (or VITE_FIREBASE_PROJECT_ID) is not set: nobody can sign in until it is.",
  );
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Authenticates every protected route from the session cookie. Requests that
// change data must also send the session's CSRF token in X-CSRF-Token.
const checkAuth = async (req, res, next) => {
  const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = await sessions.get(sessionId);
  if (!session) {
    if (sessionId) res.setHeader("Set-Cookie", clearedSessionCookie());
    return res.status(401).json({ error: "Not signed in or session expired", code: "SESSION_EXPIRED" });
  }

  if (!SAFE_METHODS.has(req.method) && !csrfMatches(session.csrfToken, req.get("x-csrf-token"))) {
    return res.status(403).json({ error: "Missing or invalid CSRF token", code: "CSRF" });
  }

  const account = await repo.users.get(session.uid);
  if (!account || account.status === "deactivated") {
    await sessions.destroyAllFor(session.uid);
    res.setHeader("Set-Cookie", clearedSessionCookie());
    return res.status(403).json({ error: "This account has been deactivated", code: "ACCOUNT_DEACTIVATED" });
  }

  const { role, specialistId } = await resolveRole(session);
  if (account.role !== role) await repo.users.recordRole(session.uid, role);

  req.sessionId = sessionId;
  req.session = session;
  req.user = {
    id: session.uid,
    email: session.email,
    emailVerified: session.emailVerified,
    role,
    specialistId,
    status: account.status,
  };
  return next();
};

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    role: user.role,
    specialistId: user.specialistId,
    permissions: permissionsFor(user),
  };
}

// Sign-in attempts per client IP: 10 per 15 minutes by default.
const loginLimiter = createRateLimiter({
  windowMs: Number(process.env.LOGIN_RATE_WINDOW_MINUTES || 15) * 60 * 1000,
  max: Number(process.env.LOGIN_RATE_MAX || 10),
});

// Exchange a Firebase ID token for a server session (sign-in).
app.post("/api/session", async (req, res) => {
  const limit = loginLimiter(clientIp(req) || "unknown");
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSeconds));
    return res.status(429).json({ error: "Too many sign-in attempts. Try again later." });
  }

  const token = bearerToken(req);
  if (!token) return res.status(401).json({ error: "Missing Firebase ID token" });
  if (!authProjectId) {
    return res
      .status(500)
      .json({ error: "Server authentication is not configured (FIREBASE_PROJECT_ID)." });
  }

  let identity;
  try {
    identity = await verifyIdToken(token, { projectId: authProjectId });
  } catch (error) {
    if (error instanceof AuthError) {
      await audit(req, "auth.login_failed", { details: { reason: error.message }, actor: {} });
      return res.status(401).json({ error: "Invalid or expired sign-in. Please sign in again." });
    }
    console.error("[AUTH] Token verification unavailable:", error.message);
    return res.status(503).json({ error: "Authentication service unavailable" });
  }

  const account = await repo.users.touchLogin({ uid: identity.uid, email: identity.email });
  if (account.status === "deactivated") {
    await audit(req, "auth.login_blocked", {
      actor: { id: identity.uid, email: identity.email },
      details: { reason: "deactivated" },
    });
    return res.status(403).json({ error: "This account has been deactivated", code: "ACCOUNT_DEACTIVATED" });
  }

  if (identity.emailVerified) await repo.patients.claimByEmail(identity.uid, identity.email);

  // Always issue a brand-new session id and drop whatever the browser sent,
  // so a session id fixed before sign-in is never promoted.
  const previousId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const { id, record } = await sessions.create(identity, { replaceId: previousId });
  const { role, specialistId } = await resolveRole(identity);
  await repo.users.recordRole(identity.uid, role);

  const user = {
    id: identity.uid,
    email: identity.email,
    emailVerified: identity.emailVerified,
    role,
    specialistId,
    status: account.status,
  };
  res.setHeader("Set-Cookie", sessionCookie(id, { maxAgeMs: sessionConfig().absoluteMs }));
  await audit(req, "auth.login", { actor: user });
  return res.json({
    csrfToken: record.csrfToken,
    user: publicUser(user),
    idleTimeoutSeconds: Math.floor(sessionConfig().idleMs / 1000),
  });
});

// Current session (used after a page reload to recover the CSRF token).
app.get("/api/session", checkAuth, async (req, res) => {
  res.json({
    csrfToken: req.session.csrfToken,
    user: publicUser(req.user),
    idleTimeoutSeconds: Math.floor(sessionConfig().idleMs / 1000),
  });
});

// Sign-out: the session is deleted on the server, not just forgotten by the
// browser. Works even if the session already expired.
app.delete("/api/session", async (req, res) => {
  const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const session = await sessions.get(sessionId);
  if (session) {
    if (!csrfMatches(session.csrfToken, req.get("x-csrf-token"))) {
      return res.status(403).json({ error: "Missing or invalid CSRF token", code: "CSRF" });
    }
    await sessions.destroy(sessionId);
    await audit(req, "auth.logout", { actor: { id: session.uid, email: session.email } });
  }
  res.setHeader("Set-Cookie", clearedSessionCookie());
  return res.status(204).end();
});

app.get("/api/user/role", checkAuth, async (req, res) => {
  res.json({ role: req.user.role, permissions: permissionsFor(req.user) });
});

// ---- user administration ---------------------------------------------------

app.get("/api/admin/users", checkAuth, requirePermission("users:manage"), async (req, res) => {
  const [users, admins] = await Promise.all([repo.users.list(), repo.admins.list()]);
  res.json(
    users.map((u) => ({
      ...u,
      is_admin: admins.includes(String(u.email || "").toLowerCase()),
    })),
  );
});

app.post("/api/admin/users/:id/status", checkAuth, requirePermission("users:manage"), async (req, res) => {
  const { status } = req.body || {};
  if (!["active", "deactivated"].includes(status)) {
    return res.status(400).json({ error: "status must be 'active' or 'deactivated'" });
  }
  if (req.params.id === req.user.id && status === "deactivated") {
    return res.status(400).json({ error: "You cannot deactivate your own account" });
  }
  const updated = await repo.users.setStatus(req.params.id, status);
  if (!updated) return res.status(404).json({ error: "User not found" });
  if (status === "deactivated") await sessions.destroyAllFor(req.params.id);
  await audit(req, status === "deactivated" ? "user.deactivate" : "user.reactivate", {
    resourceType: "user",
    resourceId: req.params.id,
  });
  res.json(updated);
});

app.post("/api/admin/promote", checkAuth, requirePermission("users:manage"), async (req, res) => {
  const { email } = req.body || {};
  if (!email) return res.status(400).json({ error: "Email is required" });
  const targetEmail = String(email).trim().toLowerCase();
  await repo.admins.add(targetEmail);
  await audit(req, "user.promote_admin", { resourceType: "user", resourceId: targetEmail });
  return res.json({
    success: true,
    message: `User ${targetEmail} is now an admin (takes effect once their email is verified)`,
  });
});

app.post("/api/admin/demote", checkAuth, requirePermission("users:manage"), async (req, res) => {
  const { email } = req.body || {};
  if (!email) return res.status(400).json({ error: "Email is required" });
  const targetEmail = String(email).trim().toLowerCase();
  if (targetEmail === req.user.email) {
    return res.status(400).json({ error: "You cannot remove your own admin rights" });
  }
  await repo.admins.remove(targetEmail);
  await audit(req, "user.demote_admin", { resourceType: "user", resourceId: targetEmail });
  return res.json({ success: true });
});

app.get("/api/admin/audit-log", checkAuth, requirePermission("audit:read"), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  await audit(req, "audit.read");
  res.json(await repo.audit.list({ limit, offset }));
});

// ---- notifications ---------------------------------------------------------

app.get("/api/notifications", checkAuth, requirePermission("notifications:read-own"), async (req, res) => {
  res.json(await repo.notifications.listFor(req.user.id));
});

app.post(
  "/api/notifications/:id/read",
  checkAuth,
  requirePermission("notifications:read-own"),
  async (req, res) => {
    const ok = await repo.notifications.markRead(req.user.id, req.params.id);
    if (!ok) return res.status(404).json({ error: "Not found" });
    res.json({ success: true });
  },
);

// ---- patients and doctor assignments ----------------------------------------

app.get("/api/admin/patients", checkAuth, requirePermission("patients:read-all"), async (req, res) => {
  const [patients, users] = await Promise.all([repo.patients.list(), repo.users.list()]);
  const byId = new Map(patients.filter((p) => p.user_id).map((p) => [String(p.user_id), p]));
  const rows = users
    .filter((u) => u.role === "patient" || byId.has(String(u.id)))
    .map((u) => ({
      id: u.id,
      email: u.email,
      status: u.status,
      displayName: byId.get(String(u.id))?.displayName || u.email,
      phoneNumber: byId.get(String(u.id))?.phoneNumber || "",
      dateOfBirth: byId.get(String(u.id))?.dateOfBirth || "",
      registered: true,
    }));
  // Patients an admin registered who have not signed in yet.
  for (const p of patients.filter((p) => !p.user_id)) {
    rows.push({ id: null, email: p.email, status: "invited", displayName: p.displayName, phoneNumber: p.phoneNumber, dateOfBirth: p.dateOfBirth, registered: false });
  }
  await audit(req, "patients.list");
  res.json(rows);
});

app.post("/api/admin/patients", checkAuth, requirePermission("patients:register"), async (req, res) => {
  const { email, displayName, phoneNumber, dateOfBirth } = req.body || {};
  if (!email || !/^[^@\s]+@[^@\s]+$/.test(String(email))) {
    return res.status(400).json({ error: "A valid email is required" });
  }
  const created = await repo.patients.preRegister(
    { email, displayName, phoneNumber, dateOfBirth },
    req.user.email,
  );
  if (created?.conflict) return res.status(409).json({ error: "A patient with this email already exists" });
  await audit(req, "patient.register", { resourceType: "patient", resourceId: created.email });
  res.status(201).json(created);
});

app.get("/api/admin/assignments", checkAuth, requirePermission("assignments:manage"), async (req, res) => {
  res.json(await repo.assignments.list({ activeOnly: req.query.active === "true" }));
});

app.post("/api/admin/assignments", checkAuth, requirePermission("assignments:manage"), async (req, res) => {
  const { specialist_id, patient_id } = req.body || {};
  if (!specialist_id || !patient_id) {
    return res.status(400).json({ error: "specialist_id and patient_id are required" });
  }
  const specialists = await listSpecialists();
  const specialist = specialists.find((s) => String(s.id) === String(specialist_id));
  if (!specialist) return res.status(404).json({ error: "Doctor not found" });
  const patientAccount = await repo.users.get(String(patient_id));
  if (!patientAccount) return res.status(404).json({ error: "Patient not found" });

  const { assignment, created } = await repo.assignments.assign(specialist_id, patient_id, req.user.email);
  if (created) {
    await audit(req, "assignment.create", {
      resourceType: "assignment",
      resourceId: assignment.id,
      details: { specialist_id: String(specialist_id), patient_id: String(patient_id) },
    });
    await notify(patient_id, "assignment", `${specialist.name} has been assigned as your doctor.`);
    await notify(
      await userIdForEmail(specialist.email),
      "assignment",
      `${patientAccount.email} has been assigned to you as a patient.`,
    );
  }
  res.status(created ? 201 : 200).json(assignment);
});

app.post(
  "/api/admin/assignments/:id/end",
  checkAuth,
  requirePermission("assignments:manage"),
  async (req, res) => {
    const ended = await repo.assignments.end(req.params.id, req.user.email);
    if (!ended) return res.status(404).json({ error: "Active assignment not found" });
    await audit(req, "assignment.end", { resourceType: "assignment", resourceId: ended.id });
    const specialist = (await listSpecialists()).find((s) => String(s.id) === ended.specialist_id);
    await notify(ended.patient_id, "assignment", `${specialist?.name || "A doctor"} is no longer assigned to you.`);
    res.json(ended);
  },
);

app.get("/api/specialists/:id/slots", async (req, res) => {
  const specialistId = String(req.params.id);
  const { date } = req.query;

  if (!hasDatabase) {
    const allSlots = await readJson(slotsFile, []);
    let slots = allSlots.filter(
      (s) => String(s.specialist_id) === specialistId,
    );

    if (date) {
      const day_of_week = dayNameFromDate(date);
      
      // Check if there are specific_date slots for this exact date
      const specificDateSlots = slots.filter(
        (s) => s.slot_type === "specific_date" && s.specific_date === date
      );
      
      // If specific date slots exist, ONLY show those (not recurring slots)
      if (specificDateSlots.length > 0) {
        // Check if any of them is a holiday (no availability)
        const hasHoliday = specificDateSlots.some(s => s.is_holiday);
        if (hasHoliday) {
          // Holiday - return empty slots
          slots = [];
        } else {
          slots = specificDateSlots;
        }
      } else {
        // Otherwise, show recurring slots that apply to this day of week
        slots = slots.filter((s) => {
          // Skip specific_date slots for other dates
          if (s.slot_type === "specific_date") {
            return false;
          }
          // Support legacy format (day_of_week string)
          if (s.day_of_week && !s.days) {
            return String(s.day_of_week) === String(day_of_week);
          }
          // New format with days array
          if (s.days && Array.isArray(s.days)) {
            return s.days.includes(day_of_week);
          }
          // slot_type based logic
          if (s.slot_type === "weekdays") {
            return ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].includes(day_of_week);
          }
          if (s.slot_type === "all_week") {
            return true;
          }
          return false;
        });
      }

      // Get appointments for this specific date to check time conflicts
      const rawAppointments = await readJson(appointmentsFile, []);
      const appointments = normalizeAppointments(rawAppointments);
      const bookedOnDate = appointments.filter(
        (a) =>
          String(a.specialist_id) === specialistId &&
          a.appointment_date === date &&
          a.status !== "rejected",
      );

      // For each slot, calculate remaining available time
      // Instead of blocking entire slot, we return the slot with booked times info
      slots = slots.map((slot) => {
        const slotStart = timeToMinutes(slot.start_time);
        const slotEnd = timeToMinutes(slot.end_time);
        
        // Find all bookings that overlap with this slot's time range
        const bookingsInSlot = bookedOnDate.filter((a) => {
          const aptStart = timeToMinutes(a.appointment_time);
          const aptEnd = timeToMinutes(a.appointment_end_time || a.appointment_time);
          return aptStart < slotEnd && aptEnd > slotStart;
        });

        return {
          ...slot,
          booked_times: bookingsInSlot.map((b) => ({
            start: b.appointment_time,
            end: b.appointment_end_time,
          })),
        };
      });
    }

    return res.json(slots);
  }

  // Database mode - similar logic
  let query = "SELECT * FROM availability_slots WHERE specialist_id = $1";
  let params = [specialistId];

  const slotsResult = await pool.query(
    query + " ORDER BY start_time",
    params,
  );

  let slots = slotsResult.rows;

  if (date) {
    const day_of_week = dayNameFromDate(date);
    // Same rules as file mode: slots for this exact date replace the recurring
    // ones, and a holiday entry means no availability that day.
    const specificDateSlots = slots.filter(
      (s) => s.slot_type === "specific_date" && s.specific_date === date,
    );
    slots = specificDateSlots.length > 0
      ? (specificDateSlots.some((s) => s.is_holiday) ? [] : specificDateSlots)
      : slots.filter((s) => {
      if (s.slot_type === "specific_date") {
        return false;
      }
      if (s.day_of_week && !s.days) {
        return String(s.day_of_week) === String(day_of_week);
      }
      if (s.days && Array.isArray(s.days)) {
        return s.days.includes(day_of_week);
      }
      if (s.slot_type === "weekdays") {
        return ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].includes(day_of_week);
      }
      if (s.slot_type === "all_week") {
        return true;
      }
      return false;
    });

    const booked = await pool.query(
      "SELECT appointment_time, appointment_end_time FROM appointments WHERE specialist_id = $1 AND appointment_date = $2 AND status != 'rejected'",
      [specialistId, date],
    );
    
    const bookedOnDate = booked.rows;
    slots = slots.map((slot) => {
      const slotStart = timeToMinutes(slot.start_time);
      const slotEnd = timeToMinutes(slot.end_time);
      
      const bookingsInSlot = bookedOnDate.filter((a) => {
        const aptStart = timeToMinutes(a.appointment_time);
        const aptEnd = timeToMinutes(a.appointment_end_time || a.appointment_time);
        return aptStart < slotEnd && aptEnd > slotStart;
      });

      return {
        ...slot,
        booked_times: bookingsInSlot.map((b) => ({
          start: b.appointment_time,
          end: b.appointment_end_time,
        })),
      };
    });
  }

  return res.json(slots);
});

app.post("/api/admin/specialists/:id/slots", checkAuth, requirePermission("availability:manage"), async (req, res) => {
  const { slot_type, days, start_time, end_time, day_of_week, specific_date, is_holiday } = req.body;
  const specialistId = String(req.params.id);

  if (!hasDatabase) {
    const allSlots = await readJson(slotsFile, []);
    
    // Support both new format (slot_type + days) and legacy format (day_of_week)
    const slot = {
      id: nextId(allSlots),
      specialist_id: specialistId,
      slot_type: slot_type || "specific_day",
      days: days || (day_of_week ? [day_of_week] : []),
      start_time,
      end_time,
    };
    
    // Add specific_date for specific_date type slots
    if (slot_type === "specific_date" && specific_date) {
      slot.specific_date = specific_date;
      // Add is_holiday flag if set (for marking days with no availability)
      if (is_holiday) {
        slot.is_holiday = true;
      }
    }
    
    // For backwards compatibility, also store day_of_week if it's a single day
    if (day_of_week && !days) {
      slot.day_of_week = day_of_week;
    }
    
    const saved = await mutateJson(slotsFile, [], (current) => {
      const list = Array.isArray(current) ? current : [];
      const created = { ...slot, id: nextId(list) };
      return { write: [...list, created], result: created };
    });
    await audit(req, "availability.create", { resourceType: "slot", resourceId: saved.id, details: { specialist_id: specialistId } });
    return res.json(saved);
  }

  // For database, store the new format
  const result = await pool.query(
    "INSERT INTO availability_slots (specialist_id, slot_type, days, start_time, end_time, specific_date, is_holiday) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
    [
      specialistId,
      slot_type || "specific_day",
      days || (day_of_week ? [day_of_week] : []),
      start_time,
      end_time,
      slot_type === "specific_date" ? specific_date || null : null,
      slot_type === "specific_date" && Boolean(is_holiday),
    ],
  );
  await audit(req, "availability.create", { resourceType: "slot", resourceId: result.rows[0].id, details: { specialist_id: specialistId } });
  return res.json(result.rows[0]);
});

app.delete("/api/admin/slots/:id", checkAuth, requirePermission("availability:manage"), async (req, res) => {
  if (!hasDatabase) {
    await mutateJson(slotsFile, [], (current) => ({
      write: (Array.isArray(current) ? current : []).filter(
        (s) => String(s.id) !== String(req.params.id),
      ),
    }));
  } else {
    await pool.query("DELETE FROM availability_slots WHERE id = $1", [req.params.id]);
  }
  await audit(req, "availability.delete", { resourceType: "slot", resourceId: req.params.id });
  return res.json({ success: true });
});

app.post("/api/admin/specialists", checkAuth, requirePermission("doctors:manage"), async (req, res) => {
  try {
    const { name, specialty, availability_notes, email, qualifications } = req.body;
    if (!name || !specialty)
      return res.status(400).json({ error: "Name and specialty are required" });

    if (!hasDatabase) {
      const specialist = await mutateJson(specialistsFile, [], (current) => {
        const list = Array.isArray(current) ? current : [];
        const created = {
          id: nextId(list),
          name,
          specialty,
          availability_notes: availability_notes || "",
          email: email ? String(email).trim().toLowerCase() : "",
          qualifications: qualifications || "",
        };
        return { write: [...list, created], result: created };
      });
      await audit(req, "doctor.register", { resourceType: "doctor", resourceId: specialist.id });
      return res.json(specialist);
    }

    const result = await pool.query(
      "INSERT INTO specialists (name, specialty, availability_notes, email, qualifications) VALUES ($1, $2, $3, $4, $5) RETURNING *",
      [name, specialty, availability_notes, email ? String(email).trim().toLowerCase() : null, qualifications || null],
    );
    await audit(req, "doctor.register", { resourceType: "doctor", resourceId: result.rows[0].id });
    return res.json(result.rows[0]);
  } catch (error) {
    console.error("Error adding specialist:", error);
    return res.status(500).json({ error: error?.message || "Server error" });
  }
});

app.delete("/api/admin/specialists/:id", checkAuth, requirePermission("doctors:manage"), async (req, res) => {
  // End the doctor's assignments so no access survives the removal.
  for (const a of await repo.assignments.list({ specialistId: req.params.id, activeOnly: true })) {
    await repo.assignments.end(a.id, req.user.email);
  }
  await audit(req, "doctor.remove", { resourceType: "doctor", resourceId: req.params.id });
  if (!hasDatabase) {
    await mutateJson(specialistsFile, [], (current) => ({
      write: (Array.isArray(current) ? current : []).filter(
        (s) => String(s.id) !== String(req.params.id),
      ),
    }));

    await mutateJson(appointmentsFile, [], (appointments) => ({
      write: (Array.isArray(appointments) ? appointments : []).filter(
        (a) => String(a.specialist_id) !== String(req.params.id),
      ),
    }));
    return res.json({ success: true });
  }
  await pool.query("DELETE FROM appointments WHERE specialist_id = $1", [
    req.params.id,
  ]);
  await pool.query("DELETE FROM specialists WHERE id = $1", [req.params.id]);
  return res.json({ success: true });
});

// Public list: no doctor emails (they decide who gets the doctor role).
app.get("/api/specialists", async (req, res) => {
  const specialists = await listSpecialists();
  return res.json(specialists.map(({ email, ...rest }) => rest));
});

// Admin list, with the login emails.
app.get("/api/admin/specialists", checkAuth, requirePermission("doctors:manage"), async (req, res) => {
  return res.json(await listSpecialists());
});

app.patch("/api/specialists/:id", checkAuth, async (req, res) => {
  const isAdmin = can(req.user, "doctors:manage");
  const isOwnProfile =
    can(req.user, "doctors:update-own-profile") &&
    String(req.user.specialistId) === String(req.params.id);

  if (!isAdmin && !isOwnProfile) {
    return res.status(403).json({ error: "Forbidden" });
  }

  const { availability_notes, email, name, specialty, qualifications } = req.body;
  // Doctors may edit their notes and qualifications; only admins may change
  // the login email, name or specialty.
  const changes = {};
  if (availability_notes !== undefined) changes.availability_notes = availability_notes;
  if (qualifications !== undefined) changes.qualifications = qualifications;
  if (isAdmin) {
    if (email !== undefined) changes.email = email ? String(email).trim().toLowerCase() : "";
    if (name !== undefined) changes.name = name;
    if (specialty !== undefined) changes.specialty = specialty;
  }

  if (!hasDatabase) {
    const found = await mutateJson(specialistsFile, [], (current) => {
      const list = Array.isArray(current) ? current : [];
      const idx = list.findIndex((s) => String(s.id) === String(req.params.id));
      if (idx === -1) return { result: false };
      const next = [...list];
      next[idx] = { ...list[idx], ...changes };
      return { write: next, result: true };
    });
    if (!found) return res.status(404).json({ error: "Not found" });
  } else if (Object.keys(changes).length > 0) {
    const cols = Object.keys(changes);
    const values = cols.map((c) => changes[c]);
    values.push(req.params.id);
    await pool.query(
      `UPDATE specialists SET ${cols.map((c, i) => `${c} = $${i + 1}`).join(", ")} WHERE id = $${cols.length + 1}`,
      values,
    );
  }
  await audit(req, "doctor.update", {
    resourceType: "doctor",
    resourceId: req.params.id,
    details: { fields: Object.keys(changes) },
  });
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Appointments
// ---------------------------------------------------------------------------

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;
const APPOINTMENT_STATUSES = ["pending", "approved", "rejected", "change_requested"];

const overlapsRange = (startMins, endMins, a) =>
  Math.max(startMins, timeToMinutes(a.appointment_time)) <
  Math.min(endMins, timeToMinutes(a.appointment_end_time || a.appointment_time));

async function findSlot(slotId) {
  if (slotId == null || slotId === "") return null;
  if (hasDatabase) {
    const r = await pool.query("SELECT * FROM availability_slots WHERE id = $1", [Number(slotId) || -1]);
    return r.rows[0] || null;
  }
  const allSlots = await readJson(slotsFile, []);
  return allSlots.find((s) => String(s.id) === String(slotId)) || null;
}

// Checks the requested date/time against the chosen availability slot.
// Returns an error message, or null when the request fits.
function validateAgainstSlot(slot, { specialistId, date, startMins, endMins }) {
  if (!slot) return "Availability slot not found.";
  if (String(slot.specialist_id) !== String(specialistId)) {
    return "That availability slot belongs to a different doctor.";
  }
  if (slot.is_holiday) return "The doctor is not available on that date.";
  if (slot.slot_type === "specific_date" && slot.specific_date && slot.specific_date !== date) {
    return "That availability slot is for a different date.";
  }
  if (startMins < timeToMinutes(slot.start_time) || endMins > timeToMinutes(slot.end_time)) {
    return "Requested time is outside the available slot.";
  }
  return null;
}

async function patientNames() {
  const patients = await repo.patients.list();
  return new Map(patients.filter((p) => p.user_id).map((p) => [String(p.user_id), p.displayName]));
}

async function listAppointments({ customerId, specialistId } = {}) {
  let rows;
  if (!hasDatabase) {
    rows = normalizeAppointments(await readJson(appointmentsFile, []));
  } else {
    rows = (await pool.query("SELECT * FROM appointments ORDER BY appointment_date, appointment_time")).rows;
  }
  rows = rows
    .map((a) => ({ ...a, id: String(a.id), specialist_id: a.specialist_id != null ? String(a.specialist_id) : null }))
    .filter(
      (a) =>
        (customerId == null || a.customer_id === customerId) &&
        (specialistId == null || a.specialist_id === String(specialistId)),
    );
  const [specialists, names] = await Promise.all([listSpecialists(), patientNames()]);
  const specById = new Map(specialists.map((s) => [String(s.id), s]));
  return rows.map((a) => ({
    ...a,
    specialist_name: a.specialist_name || specById.get(String(a.specialist_id))?.name || "Unknown",
    patient_name: names.get(String(a.customer_id)) || a.email || a.customer_id,
  }));
}

async function getAppointment(id) {
  if (!hasDatabase) {
    return normalizeAppointments(await readJson(appointmentsFile, [])).find(
      (a) => String(a.id) === String(id),
    ) || null;
  }
  const r = await pool.query("SELECT * FROM appointments WHERE id = $1", [Number(id) || -1]);
  return r.rows[0] ? { ...r.rows[0], id: String(r.rows[0].id), specialist_id: String(r.rows[0].specialist_id) } : null;
}

app.get("/api/appointments", checkAuth, requirePermission("appointments:read-own"), async (req, res) => {
  if (can(req.user, "appointments:read-all")) {
    return res.json(await listAppointments());
  }
  return res.json(await listAppointments({ customerId: req.user.id }));
});

app.post("/api/appointments", checkAuth, requirePermission("appointments:book"), async (req, res) => {
  const { specialist_id, date, time, end_time, slot_id, description, phone_number } = req.body || {};

  if (!specialist_id) return res.status(400).json({ error: "Specialist is required." });
  if (!date || !DATE_RE.test(String(date))) return res.status(400).json({ error: "A valid date is required." });
  if (!time || !end_time) return res.status(400).json({ error: "Start and end time are required." });
  if (!TIME_RE.test(String(time)) || !TIME_RE.test(String(end_time))) {
    return res.status(400).json({ error: "Times must look like HH:MM." });
  }
  const startMins = timeToMinutes(time);
  const endMins = timeToMinutes(end_time);
  if (endMins <= startMins) return res.status(400).json({ error: "End time must be after start time." });

  const specialist = (await listSpecialists()).find((s) => String(s.id) === String(specialist_id));
  if (!specialist) return res.status(400).json({ error: "Specialist not found" });

  const slotError = validateAgainstSlot(await findSlot(slot_id), {
    specialistId: specialist_id,
    date,
    startMins,
    endMins,
  });
  if (slotError) return res.status(400).json({ error: slotError });

  const profile = await repo.patients.get(req.user.id);
  const phone = phone_number || profile?.phoneNumber || "";
  let created;

  if (!hasDatabase) {
    // The overlap check and the insert run inside one atomic mutation, so two
    // concurrent bookings can neither both pass the check nor overwrite each
    // other's appointment.
    try {
      created = await mutateJson(appointmentsFile, [], (rawAppointments) => {
        const appointments = normalizeAppointments(rawAppointments);
        const clash = appointments.find(
          (a) =>
            String(a.specialist_id) === String(specialist_id) &&
            a.appointment_date === date &&
            a.status !== "rejected" &&
            overlapsRange(startMins, endMins, a),
        );
        if (clash) {
          throw new HttpError(400, { error: "Requested time overlaps an existing booking on this date." });
        }
        const apt = {
          id: nextId(appointments),
          customer_id: req.user.id,
          specialist_id: String(specialist_id),
          appointment_date: date,
          appointment_time: time,
          appointment_end_time: end_time,
          slot_id: slot_id != null ? String(slot_id) : null,
          status: "pending",
          specialist_name: specialist.name,
          description: description || null,
          email: req.user.email,
          phone_number: phone,
          reminder_sent: false,
          dayof_reminder_sent: false,
        };
        appointments.push(apt);
        return { write: appointments, result: apt };
      });
    } catch (error) {
      if (sendHttpError(res, error)) return;
      throw error;
    }
  } else {
    // Same guarantee in Postgres: a transaction-scoped advisory lock per
    // doctor and date serialises the check and the insert.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`appt:${specialist_id}:${date}`]);
      const existing = await client.query(
        "SELECT appointment_time, appointment_end_time FROM appointments WHERE specialist_id = $1 AND appointment_date = $2 AND status != 'rejected'",
        [Number(specialist_id), date],
      );
      if (existing.rows.some((a) => overlapsRange(startMins, endMins, a))) {
        await client.query("ROLLBACK");
        return res.status(400).json({ error: "Requested time overlaps an existing booking on this date." });
      }
      const result = await client.query(
        `INSERT INTO appointments
           (customer_id, specialist_id, appointment_date, appointment_time, appointment_end_time,
            slot_id, status, email, description, phone_number)
         VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9) RETURNING *`,
        [
          req.user.id,
          Number(specialist_id),
          date,
          time,
          end_time,
          slot_id != null && slot_id !== "" ? Number(slot_id) : null,
          req.user.email,
          description || null,
          phone,
        ],
      );
      await client.query("COMMIT");
      created = {
        ...result.rows[0],
        id: String(result.rows[0].id),
        specialist_id: String(result.rows[0].specialist_id),
        specialist_name: specialist.name,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  await audit(req, "appointment.create", {
    resourceType: "appointment",
    resourceId: created.id,
    details: { specialist_id: String(specialist_id), date, time, end_time },
  });
  await notify(
    await userIdForEmail(specialist.email),
    "appointment",
    `New appointment request on ${date} at ${time}.`,
  );
  return res.json(created);
});

app.patch("/api/appointments/:id", checkAuth, async (req, res) => {
  const body = req.body || {};
  const { status, change_request_details, notes, appointment_date, appointment_time, appointment_end_time, slot_id } = body;

  const current = await getAppointment(req.params.id);
  if (!current) return res.status(404).json({ error: "Not found" });

  const isOwner = current.customer_id === req.user.id && can(req.user, "appointments:change-own");
  const mayDecide = canDecideAppointment(req.user, current);
  const mayAnnotate = can(req.user, "appointments:annotate");

  if (!isOwner && !mayDecide && !mayAnnotate) {
    return res.status(403).json({ error: "Unauthorized" });
  }
  if (status !== undefined && !APPOINTMENT_STATUSES.includes(status)) {
    return res.status(400).json({ error: "Unknown status" });
  }
  if ((status === "approved" || status === "rejected") && !mayDecide) {
    return res.status(403).json({ error: "Only admins and the assigned doctor can approve or reject" });
  }
  if (status === "pending" && !mayDecide) {
    return res.status(403).json({ error: "Only admins and the assigned doctor can reset an appointment" });
  }
  if (notes !== undefined && !mayDecide && !mayAnnotate) {
    return res.status(403).json({ error: "Only staff can add notes" });
  }
  if (change_request_details !== undefined && !isOwner) {
    return res.status(403).json({ error: "Only the patient can request a change" });
  }

  const isTimeChange =
    appointment_date !== undefined ||
    appointment_time !== undefined ||
    appointment_end_time !== undefined ||
    slot_id !== undefined;
  if (isTimeChange && !isOwner && !mayDecide) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  const next = {
    appointment_date: appointment_date ?? current.appointment_date,
    appointment_time: appointment_time ?? current.appointment_time,
    appointment_end_time: appointment_end_time ?? current.appointment_end_time,
    slot_id: slot_id ?? current.slot_id,
  };
  // A patient who moves an appointment sends it back for approval.
  let nextStatus = status ?? current.status;
  if (isTimeChange && !mayDecide) nextStatus = "pending";

  let startMins = 0;
  let endMins = 0;
  if (isTimeChange) {
    if (!DATE_RE.test(String(next.appointment_date)) || !TIME_RE.test(String(next.appointment_time)) || !TIME_RE.test(String(next.appointment_end_time))) {
      return res.status(400).json({ error: "A valid date and start/end time are required." });
    }
    startMins = timeToMinutes(next.appointment_time);
    endMins = timeToMinutes(next.appointment_end_time);
    if (endMins <= startMins) return res.status(400).json({ error: "End time must be after start time." });
    const slotError = validateAgainstSlot(await findSlot(next.slot_id), {
      specialistId: current.specialist_id,
      date: next.appointment_date,
      startMins,
      endMins,
    });
    if (slotError) return res.status(400).json({ error: slotError });
  }

  const clashMessage = "Requested time overlaps an existing booking on this date.";
  const clashes = (list) =>
    isTimeChange &&
    list.some(
      (a) =>
        String(a.id) !== String(current.id) &&
        String(a.specialist_id) === String(current.specialist_id) &&
        a.appointment_date === next.appointment_date &&
        a.status !== "rejected" &&
        overlapsRange(startMins, endMins, a),
    );

  let saved;
  if (!hasDatabase) {
    try {
      saved = await mutateJson(appointmentsFile, [], (rawAppointments) => {
        const appointments = normalizeAppointments(rawAppointments);
        const idx = appointments.findIndex((a) => String(a.id) === String(req.params.id));
        if (idx === -1) throw new HttpError(404, { error: "Not found" });
        if (clashes(appointments)) throw new HttpError(400, { error: clashMessage });
        const fresh = appointments[idx];
        appointments[idx] = {
          ...fresh,
          ...(isTimeChange ? next : {}),
          slot_id: isTimeChange && next.slot_id != null ? String(next.slot_id) : fresh.slot_id,
          status: String(nextStatus),
          change_request_details:
            change_request_details !== undefined ? change_request_details : fresh.change_request_details,
          notes: notes !== undefined ? notes : fresh.notes,
          // A new time needs new reminders.
          ...(isTimeChange ? { reminder_sent: false, dayof_reminder_sent: false } : {}),
        };
        return { write: appointments, result: appointments[idx] };
      });
    } catch (error) {
      if (sendHttpError(res, error)) return;
      throw error;
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (isTimeChange) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `appt:${current.specialist_id}:${next.appointment_date}`,
        ]);
        const others = await client.query(
          "SELECT id, specialist_id, appointment_date, appointment_time, appointment_end_time, status FROM appointments WHERE specialist_id = $1 AND appointment_date = $2",
          [Number(current.specialist_id), next.appointment_date],
        );
        if (clashes(others.rows)) {
          await client.query("ROLLBACK");
          return res.status(400).json({ error: clashMessage });
        }
      }
      const result = await client.query(
        `UPDATE appointments SET
           status = $1,
           change_request_details = CASE WHEN $2::boolean THEN $3 ELSE change_request_details END,
           notes = CASE WHEN $4::boolean THEN $5 ELSE notes END,
           appointment_date = $6,
           appointment_time = $7,
           appointment_end_time = $8,
           slot_id = $9,
           reminder_sent = CASE WHEN $10::boolean THEN false ELSE reminder_sent END,
           dayof_reminder_sent = CASE WHEN $10::boolean THEN false ELSE dayof_reminder_sent END
         WHERE id = $11 RETURNING *`,
        [
          nextStatus,
          change_request_details !== undefined,
          change_request_details ?? null,
          notes !== undefined,
          notes ?? null,
          next.appointment_date,
          next.appointment_time,
          next.appointment_end_time,
          next.slot_id != null && next.slot_id !== "" ? Number(next.slot_id) : null,
          isTimeChange,
          Number(req.params.id),
        ],
      );
      await client.query("COMMIT");
      saved = { ...result.rows[0], id: String(result.rows[0].id), specialist_id: String(result.rows[0].specialist_id) };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  await audit(req, "appointment.update", {
    resourceType: "appointment",
    resourceId: current.id,
    details: {
      fields: Object.keys(body),
      ...(String(nextStatus) !== String(current.status) ? { from: current.status, to: nextStatus } : {}),
    },
  });
  if (String(nextStatus) !== String(current.status) && current.customer_id !== req.user.id) {
    await notify(
      current.customer_id,
      "appointment",
      `Your appointment on ${saved.appointment_date} at ${saved.appointment_time} is now ${nextStatus.replace("_", " ")}.`,
    );
  }
  return res.json(saved);
});

app.delete("/api/appointments/:id", checkAuth, async (req, res) => {
  const current = await getAppointment(req.params.id);
  if (!current) return res.status(404).json({ error: "Not found" });

  const isOwner = current.customer_id === req.user.id && can(req.user, "appointments:change-own");
  if (!isOwner && !can(req.user, "appointments:annotate")) {
    return res.status(403).json({ error: "Unauthorized" });
  }

  if (!hasDatabase) {
    // Remove atomically: writing back an array read earlier would also drop
    // any booking that landed in the meantime.
    try {
      await mutateJson(appointmentsFile, [], (freshRaw) => {
        const fresh = normalizeAppointments(freshRaw);
        const idx = fresh.findIndex((a) => String(a.id) === String(req.params.id));
        if (idx === -1) throw new HttpError(404, { error: "Not found" });
        fresh.splice(idx, 1);
        return { write: fresh, result: true };
      });
    } catch (error) {
      if (sendHttpError(res, error)) return;
      throw error;
    }
  } else {
    await pool.query("DELETE FROM appointments WHERE id = $1", [Number(req.params.id)]);
  }

  await audit(req, "appointment.delete", { resourceType: "appointment", resourceId: current.id });
  if (!isOwner) {
    await notify(
      current.customer_id,
      "appointment",
      `Your appointment on ${current.appointment_date} at ${current.appointment_time} was cancelled by the clinic.`,
    );
  }
  return res.json({ success: true });
});

// ---------------------------------------------------------------------------
// Own profile (patient demographics)
// ---------------------------------------------------------------------------

app.post("/api/user/profile", checkAuth, requirePermission("profile:manage-own"), async (req, res) => {
  const { displayName, phoneNumber, dateOfBirth } = req.body || {};
  const profile = await repo.patients.upsert(req.user.id, req.user.email, {
    displayName: displayName || undefined,
    phoneNumber: phoneNumber ?? undefined,
    dateOfBirth: dateOfBirth ?? undefined,
  });
  await audit(req, "profile.update", { resourceType: "patient", resourceId: req.user.id });
  return res.json(profile);
});

app.get("/api/user/profile", checkAuth, requirePermission("profile:manage-own"), async (req, res) => {
  const profile = await repo.patients.get(req.user.id);
  return res.json(
    profile || {
      user_id: req.user.id,
      email: req.user.email,
      displayName: req.user.email,
      phoneNumber: "",
      dateOfBirth: "",
    },
  );
});

// ---------------------------------------------------------------------------
// Reminders (24 hours and 1-3 hours before approved appointments)
// ---------------------------------------------------------------------------

async function markReminderFlags(id, updates) {
  if (hasDatabase) {
    await pool.query(
      `UPDATE appointments SET
         reminder_sent = reminder_sent OR $2,
         dayof_reminder_sent = dayof_reminder_sent OR $3
       WHERE id = $1`,
      [Number(id), Boolean(updates.reminder_sent), Boolean(updates.dayof_reminder_sent)],
    );
    return;
  }
  // Flag merge is atomic so a booking created while reminders were being sent
  // is not lost when the array is written back.
  await mutateJson(appointmentsFile, [], (allAppointments) => {
    const fresh = Array.isArray(allAppointments) ? allAppointments : [];
    const idx = fresh.findIndex((a) => String(a.id) === String(id));
    if (idx === -1) return {};
    fresh[idx] = { ...fresh[idx], ...updates };
    return { write: fresh, result: true };
  });
}

async function checkAndSendReminders() {
  try {
    const now = new Date();
    const appointments = (await listAppointments()).filter(
      (a) => a.status === "approved" && (!a.reminder_sent || !a.dayof_reminder_sent),
    );

    for (const apt of appointments) {
      try {
        const aptDate = new Date(`${apt.appointment_date}T${String(apt.appointment_time).slice(0, 5)}:00`);
        if (isNaN(aptDate.getTime())) continue;
        const hoursUntil = (aptDate - now) / (1000 * 60 * 60);
        const email = apt.email || "";
        const phoneNumber = apt.phone_number || "";
        const updates = {};

        const send = async (isDayOf) => {
          let sent = false;
          if (email && (await sendEmailReminder(email, apt, isDayOf))) sent = true;
          if (phoneNumber && (await sendSMSReminder(phoneNumber, apt, isDayOf))) sent = true;
          return sent;
        };

        if (!apt.reminder_sent && hoursUntil >= 23 && hoursUntil <= 25 && (await send(false))) {
          updates.reminder_sent = true;
        }
        if (!apt.dayof_reminder_sent && hoursUntil >= 1 && hoursUntil <= 3 && (await send(true))) {
          updates.dayof_reminder_sent = true;
        }
        if (Object.keys(updates).length) {
          await markReminderFlags(apt.id, updates);
          console.log(`[Reminder] sent for appointment ${apt.id}`, updates);
        }
      } catch (error) {
        console.error("Error sending reminders for appointment", apt.id, error);
      }
    }
  } catch (error) {
    console.error("Error in reminder check:", error);
  }
}

// ---------------------------------------------------------------------------
// Contact form
// ---------------------------------------------------------------------------

app.post("/api/contact", async (req, res) => {
  const { name, email, subject, message } = req.body || {};

  if (!name || !email || !subject || !message) {
    return res.status(400).json({ error: "All fields are required" });
  }
  if ([name, email, subject].some((v) => String(v).length > 200) || String(message).length > 5000) {
    return res.status(400).json({ error: "Message is too long" });
  }

  // Everything the visitor typed is escaped before it goes into HTML.
  const emailHtml = `
    <h2>New Contact Form Submission</h2>
    <p><strong>From:</strong> ${escapeHtml(name)} (${escapeHtml(email)})</p>
    <p><strong>Subject:</strong> ${escapeHtml(subject)}</p>
    <hr>
    <p><strong>Message:</strong></p>
    <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
  `;

  const emailText = `
New Contact Form Submission
From: ${name} (${email})
Subject: ${subject}
---
Message:
${message}
  `;

  if (hasDatabase) {
    await pool.query(
      "INSERT INTO contact_messages (name, email, subject, message) VALUES ($1, $2, $3, $4)",
      [name, email, subject, message],
    );
  }

  const result = await sendEmail(
    CONTACT_EMAIL,
    `[SmartHealth Contact] ${String(subject).replace(/[\r\n]+/g, " ")}`,
    emailText,
    emailHtml,
  );

  if (result.success) {
    res.json({ success: true, message: "Message sent successfully" });
  } else {
    console.log("[CONTACT] Form submission (email not configured):", { name, email, subject });
    res.json({ success: true, message: "Message received (email delivery pending configuration)" });
  }
});

// Notification channel status
app.get("/api/notifications/status", (req, res) => {
  res.json({
    email: {
      configured: !!emailTransporter,
      required: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"],
    },
    sms: {
      configured: !!twilioClient,
      required: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"],
    },
  });
});

// ---------------------------------------------------------------------------
// Doctor views and medical records
// ---------------------------------------------------------------------------

// A doctor's own schedule. Appointments booked with a doctor are visible to
// that doctor (they run the calendar), but medical records are only visible
// for patients actively assigned to them.
app.get(
  "/api/doctor/appointments",
  checkAuth,
  requirePermission("appointments:read-assigned"),
  async (req, res) => {
    if (req.user.role === "admin" && req.query.specialist_id === undefined) {
      return res.json(await listAppointments());
    }
    const specialistId = req.user.role === "admin" ? req.query.specialist_id : req.user.specialistId;
    if (!specialistId) {
      return res.status(400).json({ error: "No doctor profile linked to this account" });
    }
    const rows = await listAppointments({ specialistId });
    rows.sort((a, b) =>
      `${b.appointment_date} ${b.appointment_time}`.localeCompare(`${a.appointment_date} ${a.appointment_time}`),
    );
    return res.json(rows);
  },
);

// Patients actively assigned to the signed-in doctor.
app.get("/api/doctor/patients", checkAuth, requirePermission("patients:read-assigned"), async (req, res) => {
  if (!req.user.specialistId) return res.json([]);
  const [active, patients, users] = await Promise.all([
    repo.assignments.list({ specialistId: req.user.specialistId, activeOnly: true }),
    repo.patients.list(),
    repo.users.list(),
  ]);
  const profileById = new Map(patients.filter((p) => p.user_id).map((p) => [String(p.user_id), p]));
  const userById = new Map(users.map((u) => [String(u.id), u]));
  res.json(
    active.map((a) => {
      const profile = profileById.get(a.patient_id);
      const account = userById.get(a.patient_id);
      return {
        id: a.patient_id,
        email: account?.email || profile?.email || a.patient_id,
        displayName: profile?.displayName || account?.email || a.patient_id,
        assigned_at: a.assigned_at,
      };
    }),
  );
});

const RECORD_INPUT_FIELDS = [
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

// Latest medical record (kept at this path for the existing pages).
app.get("/api/health-stats/:userId", checkAuth, async (req, res) => {
  const { userId } = req.params;
  if (!(await canReadPatientRecords(req.user, userId, repo))) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const latest = await repo.records.latest(userId);
  if (req.user.id !== userId) {
    await audit(req, "record.read", { resourceType: "patient", resourceId: userId });
  }
  res.json(latest);
});

// Full history of a patient's medical record entries.
app.get("/api/patients/:userId/records", checkAuth, async (req, res) => {
  const { userId } = req.params;
  if (!(await canReadPatientRecords(req.user, userId, repo))) {
    return res.status(403).json({ error: "Forbidden" });
  }
  const history = await repo.records.history(userId);
  if (req.user.id !== userId) {
    await audit(req, "record.read_history", { resourceType: "patient", resourceId: userId });
  }
  res.json(history);
});

// Add medical information: assigned doctors only (admins only if policy allows).
app.post("/api/health-stats/:userId", checkAuth, async (req, res) => {
  const { userId } = req.params;
  if (!(await canWritePatientRecords(req.user, userId, repo))) {
    return res.status(403).json({ error: "Only a doctor assigned to this patient can update their medical record" });
  }
  const fields = {};
  for (const key of RECORD_INPUT_FIELDS) {
    if (req.body?.[key] !== undefined) fields[key] = req.body[key];
  }
  const saved = await repo.records.add(userId, fields, req.user.email);
  await audit(req, "record.write", {
    resourceType: "patient",
    resourceId: userId,
    details: { fields: Object.keys(fields) },
  });
  await notify(userId, "record", "Your doctor updated your health record.");
  res.json({ success: true, record: saved });
});

app.get("/api/health", (req, res) => {
  const status = storageStatus();
  res.json({
    ok: !status.redisConfigured || isRedisEnabled(),
    ...status,
    backend: hasDatabase ? "postgres" : status.backend,
    authConfigured: Boolean(authProjectId),
  });
});

// Serve the built SPA after all API routes. Set SERVE_STATIC=false when the
// front end is hosted elsewhere (Vercel, Netlify, Firebase Hosting).
if (process.env.SERVE_STATIC !== "false") {
  app.use(express.static(path.join(__dirname, "../dist")));
  app.get(/^\/(?!api\/).*/, (req, res) => {
    res.sendFile(path.join(__dirname, "../dist/index.html"));
  });
}

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Last: turns any error thrown by a route into a JSON 500.
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  if (res.headersSent) return next(err);
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON body" });
  res.status(500).json({ error: "Server error" });
});

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

// Refuse to start when Redis is configured but unreachable: silently falling
// back to container-local files would mean accepting writes that vanish on the
// next restart.
try {
  const usingRedis = await connectStore();
  console.log(
    usingRedis
      ? "[store] using Redis"
      : "[store] using local JSON files (no REDIS_URL configured)",
  );
} catch (error) {
  console.error("[store] Redis connection failed:", error.message);
  process.exit(1);
}

if (hasDatabase) {
  try {
    const schema = await fs.readFile(path.join(__dirname, "schema.sql"), "utf8");
    await pool.query(schema);
    console.log("[db] schema is up to date");
  } catch (error) {
    console.error("[db] could not apply schema.sql:", error.message);
    process.exit(1);
  }
}

// Reminders and session cleanup start only once storage is ready.
const reminderTimer = setInterval(checkAndSendReminders, 60 * 60 * 1000);
const sessionTimer = setInterval(() => sessions.prune().catch(() => {}), 15 * 60 * 1000);
reminderTimer.unref?.();
sessionTimer.unref?.();
checkAndSendReminders();

const server = app.listen(PORT, "0.0.0.0", () =>
  console.log(`✅ Server running on http://0.0.0.0:${PORT}`),
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log(`[shutdown] ${signal} received, closing connections`);
    server.close();
    await closeStore();
    if (pool) await pool.end().catch(() => {});
    process.exit(0);
  });
}
