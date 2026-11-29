import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import pg from "pg";
import dotenv from "dotenv";
import nodemailer from "nodemailer";
import twilio from "twilio";
import {
  connect as connectStore,
  close as closeStore,
  isRedisEnabled,
  mutateJson as mutateStoredJson,
  readJson as readStoredJson,
  storageStatus,
  writeJson as writeStoredJson,
} from "./store.js";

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

const { Pool } = pg;
const hasDatabase = process.env.USE_DATABASE === "true";
const pool = hasDatabase
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
    })
  : null;

const app = express();
const PORT = process.env.PORT || 3000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

app.use(cors());
app.use(express.json());

// Test seam: tests point this at a temp directory so they never read or write
// the committed JSON, which doubles as the seed for an empty Redis.
const dataDir = process.env.SMARTHEALTH_DATA_DIR || __dirname;
const jsonPath = (name) => path.join(dataDir, name);
const specialistsFile = jsonPath("specialists.json");
const appointmentsFile = jsonPath("appointments.json");
const slotsFile = jsonPath("availability_slots.json");
const profilesFile = jsonPath("user_profiles.json");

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

function minutesToTime(mins) {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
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

function mergeTimeRanges(ranges) {
  const sorted = ranges
    .map((r) => ({ start: r.start, end: r.end, ids: r.ids || [] }))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...r });
      continue;
    }
    // merge overlapping or adjacent
    if (r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
      last.ids = Array.from(new Set([...(last.ids || []), ...(r.ids || [])]));
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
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

const adminsFile = jsonPath("admins.json");

async function getAdminEmails() {
  if (hasDatabase) {
    try {
      const result = await pool.query("SELECT email FROM admins");
      return result.rows.map(row => row.email.toLowerCase());
    } catch (err) {
      console.error("Error fetching admins from database:", err);
      const admins = await readJson(adminsFile, ["admin@admin.com"]);
      return admins.map(email => email.toLowerCase());
    }
  }
  const admins = await readJson(adminsFile, ["admin@admin.com"]);
  return admins.map(email => email.toLowerCase());
}

const checkAuth = async (req, res, next) => {
  const userId = req.headers["x-user-id"];
  if (!userId) {
    console.log("[AUTH] No user ID in headers");
    return res.status(401).json({ error: "Unauthorized" });
  }

  const email = (req.headers["x-user-email"] || "").toLowerCase();
  const adminEmails = await getAdminEmails();
  const isAdmin = adminEmails.includes(email);
  
  // Check if user is a doctor (email matches a specialist)
  let isDoctor = false;
  let specialistId = null;
  if (hasDatabase) {
    const doctorCheck = await pool.query("SELECT id FROM specialists WHERE LOWER(email) = $1", [email]);
    if (doctorCheck.rows.length > 0) {
      isDoctor = true;
      specialistId = doctorCheck.rows[0].id;
    }
  }
  
  console.log(`[AUTH] User: ${email}, isAdmin: ${isAdmin}, isDoctor: ${isDoctor}`);

  // Determine role (admin > doctor > customer)
  let role = "customer";
  if (isAdmin) role = "admin";
  else if (isDoctor) role = "doctor";

  if (!hasDatabase) {
    req.user = { id: userId, email, role, specialistId };
    return next();
  }

  const result = await pool.query("SELECT * FROM users WHERE id = $1", [
    userId,
  ]);
  if (result.rows.length === 0) {
    await pool.query(
      "INSERT INTO users (id, email, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [userId, email, role],
    );
    req.user = { id: userId, email, role, specialistId };
  } else {
    // Update role if changed
    if (result.rows[0].role !== role) {
      await pool.query("UPDATE users SET role = $1 WHERE id = $2", [role, userId]);
    }
    req.user = { id: userId, email, role, specialistId };
  }
  return next();
};

app.post("/api/admin/promote", checkAuth, async (req, res) => {
  if (req.user.role !== "admin")
    return res.status(403).json({ error: "Forbidden" });
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: "Email is required" });

  const targetEmail = email.toLowerCase();

  if (!hasDatabase) {
    const adminEmails = await getAdminEmails();
    if (!adminEmails.includes(targetEmail)) {
      adminEmails.push(targetEmail);
      await writeJson(adminsFile, adminEmails);
    }
    return res.json({
      success: true,
      message: `User ${targetEmail} is now an admin`,
    });
  }
  // Add to admins table
  await pool.query("INSERT INTO admins (email) VALUES ($1) ON CONFLICT (email) DO NOTHING", [targetEmail]);
  // Also update users table if they exist
  await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [targetEmail]);
  return res.json({ success: true, message: `User ${targetEmail} is now an admin` });
});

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
    slots = slots.filter((s) => {
      // Specific date slots only appear on their exact date
      if (s.slot_type === "specific_date") {
        return s.specific_date === date;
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

app.post("/api/admin/specialists/:id/slots", checkAuth, async (req, res) => {
  if (req.user.role !== "admin")
    return res.status(403).json({ error: "Forbidden" });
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
    
    allSlots.push(slot);
    await writeJson(slotsFile, allSlots);
    return res.json(slot);
  }

  // For database, store the new format
  const result = await pool.query(
    "INSERT INTO availability_slots (specialist_id, slot_type, days, start_time, end_time, specific_date) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
    [specialistId, slot_type || "specific_day", days || (day_of_week ? [day_of_week] : []), start_time, end_time, specific_date || null],
  );
  return res.json(result.rows[0]);
});

app.delete("/api/admin/slots/:id", checkAuth, async (req, res) => {
  if (req.user.role !== "admin")
    return res.status(403).json({ error: "Forbidden" });

  if (!hasDatabase) {
    const allSlots = await readJson(slotsFile, []);
    const remaining = allSlots.filter(
      (s) => String(s.id) !== String(req.params.id),
    );
    await writeJson(slotsFile, remaining);
    return res.json({ success: true });
  }

  await pool.query("DELETE FROM availability_slots WHERE id = $1", [
    req.params.id,
  ]);
  return res.json({ success: true });
});

app.post("/api/admin/specialists", checkAuth, async (req, res) => {
  try {
    if (req.user.role !== "admin")
      return res.status(403).json({ error: "Forbidden" });
    const { name, specialty, availability_notes, email } = req.body;
    if (!name || !specialty)
      return res.status(400).json({ error: "Name and specialty are required" });

    if (!hasDatabase) {
      const specialists = await readJson(specialistsFile, []);
      const specialist = {
        id: nextId(specialists),
        name,
        specialty,
        availability_notes: availability_notes || "",
        email: email || "",
      };
      specialists.push(specialist);
      await writeJson(specialistsFile, specialists);
      return res.json(specialist);
    }

    const result = await pool.query(
      "INSERT INTO specialists (name, specialty, availability_notes, email) VALUES ($1, $2, $3, $4) RETURNING *",
      [name, specialty, availability_notes, email || null],
    );
    return res.json(result.rows[0]);
  } catch (error) {
    console.error("Error adding specialist:", error);
    return res.status(500).json({ error: error?.message || "Server error" });
  }
});

app.delete("/api/admin/specialists/:id", checkAuth, async (req, res) => {
  if (req.user.role !== "admin")
    return res.status(403).json({ error: "Forbidden" });
  if (!hasDatabase) {
    const specialists = await readJson(specialistsFile, []);
    const filtered = specialists.filter(
      (s) => String(s.id) !== String(req.params.id),
    );
    await writeJson(specialistsFile, filtered);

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

app.get("/api/specialists", async (req, res) => {
  if (!hasDatabase) {
    const specialists = await readJson(specialistsFile, []);
    return res.json(specialists);
  }
  const result = await pool.query("SELECT * FROM specialists");
  return res.json(result.rows);
});

app.patch("/api/specialists/:id", checkAuth, async (req, res) => {
  const isAdmin = req.user.role === "admin";
  const isDoctor = req.user.role === "doctor";
  const isOwnProfile = isDoctor && String(req.user.specialistId) === String(req.params.id);
  
  if (!isAdmin && !isOwnProfile) {
    return res.status(403).json({ error: "Forbidden" });
  }
  
  const { availability_notes, email, name, specialty } = req.body;
  
  if (!hasDatabase) {
    const specialists = await readJson(specialistsFile, []);
    const updated = specialists.map((s) => {
      if (String(s.id) !== String(req.params.id)) return s;
      const changes = { ...s };
      // Doctors can only update availability_notes on their own profile
      if (availability_notes !== undefined) changes.availability_notes = availability_notes;
      // Only admins can change email, name, specialty
      if (isAdmin) {
        if (email !== undefined) changes.email = email;
        if (name !== undefined) changes.name = name;
        if (specialty !== undefined) changes.specialty = specialty;
      }
      return changes;
    });
    await writeJson(specialistsFile, updated);
    return res.json({ success: true });
  }
  
  const updates = [];
  const values = [];
  let paramCount = 1;
  
  // Doctors can only update availability_notes
  if (availability_notes !== undefined) {
    updates.push(`availability_notes = $${paramCount++}`);
    values.push(availability_notes);
  }
  
  // Only admins can update email, name, specialty
  if (isAdmin) {
    if (email !== undefined) {
      updates.push(`email = $${paramCount++}`);
      values.push(email);
    }
    if (name !== undefined) {
      updates.push(`name = $${paramCount++}`);
      values.push(name);
    }
    if (specialty !== undefined) {
      updates.push(`specialty = $${paramCount++}`);
      values.push(specialty);
    }
  }
  
  if (updates.length > 0) {
    values.push(req.params.id);
    await pool.query(
      `UPDATE specialists SET ${updates.join(', ')} WHERE id = $${paramCount}`,
      values,
    );
  }
  return res.json({ success: true });
});

app.get("/api/appointments", checkAuth, async (req, res) => {
  if (!hasDatabase) {
    const rawAppointments = await readJson(appointmentsFile, []);
    const appointments = normalizeAppointments(rawAppointments);
    const specialists = await readJson(specialistsFile, []);
    const profiles = await readJson(profilesFile, []);
    const specById = new Map(specialists.map((s) => [String(s.id), s]));
    const profileById = new Map(profiles.map((p) => [String(p.user_id), p]));
    const withNames = appointments.map((a) => {
      const profile = profileById.get(String(a.customer_id));
      return {
        ...a,
        specialist_name:
          a.specialist_name || specById.get(String(a.specialist_id))?.name,
        patient_name: profile?.displayName || a.email || a.customer_id,
      };
    });
    if (req.user.role !== "admin")
      return res.json(withNames.filter((a) => a.customer_id === req.user.id));
    return res.json(withNames);
  }
  let query =
    "SELECT a.*, s.name as specialist_name, u.email as user_email FROM appointments a JOIN specialists s ON a.specialist_id = s.id LEFT JOIN users u ON a.customer_id = u.id";
  let params = [];
  if (req.user.role !== "admin") {
    query += " WHERE a.customer_id = $1";
    params = [req.user.id];
  }
  const result = await pool.query(query, params);
  const withNames = result.rows.map(a => ({
    ...a,
    patient_name: a.user_email || a.email || a.customer_id
  }));
  res.json(withNames);
});

app.post("/api/appointments", checkAuth, async (req, res) => {
  const {
    specialist_id,
    date,
    time,
    end_time,
    slot_id,
    description,
    phone_number,
  } = req.body;
  if (!hasDatabase) {
    const rawAppointments = await readJson(appointmentsFile, []);
    const appointments = normalizeAppointments(rawAppointments);
    const specialists = await readJson(specialistsFile, []);
    const specialist = specialists.find(
      (s) => String(s.id) === String(specialist_id),
    );
    if (!specialist)
      return res.status(400).json({ error: "Specialist not found" });

    if (!time || !end_time) {
      return res
        .status(400)
        .json({ error: "Start and end time are required." });
    }

    const startMins = timeToMinutes(time);
    const endMins = timeToMinutes(end_time);
    if (endMins <= startMins) {
      return res
        .status(400)
        .json({ error: "End time must be after start time." });
    }

    // Validate against the selected availability slot
    const allSlots = await readJson(slotsFile, []);
    const slot = allSlots.find((s) => String(s.id) === String(slot_id));
    if (!slot)
      return res.status(400).json({ error: "Availability slot not found." });

    const slotStart = timeToMinutes(slot.start_time);
    const slotEnd = timeToMinutes(slot.end_time);
    if (startMins < slotStart || endMins > slotEnd) {
      return res
        .status(400)
        .json({ error: "Requested time is outside the available slot." });
    }

    const profiles = await readJson(profilesFile, []);
    const userProfile = profiles.find(
      (p) => String(p.user_id) === String(req.user.id),
    );

    // The overlap check and the insert run inside one atomic mutation, so two
    // concurrent bookings can neither both pass the check nor overwrite each
    // other's appointment.
    try {
      const apt = await mutateJson(appointmentsFile, [], (rawAppointments) => {
        const appointments = normalizeAppointments(rawAppointments);

        // Check for time overlaps on the same date (not tied to slot_id)
        const overlaps = appointments.find(
          (a) =>
            String(a.specialist_id) === String(specialist_id) &&
            a.appointment_date === date &&
            a.status !== "rejected" &&
            // overlap check: two ranges overlap if max(start1, start2) < min(end1, end2)
            Math.max(startMins, timeToMinutes(a.appointment_time)) <
              Math.min(
                endMins,
                timeToMinutes(a.appointment_end_time || a.appointment_time),
              ),
        );
        if (overlaps) {
          throw new HttpError(400, {
            error: "Requested time overlaps an existing booking on this date.",
          });
        }

        const created = {
          id: nextId(appointments),
          customer_id: req.user.id,
          specialist_id,
          appointment_date: date,
          appointment_time: time,
          appointment_end_time: end_time,
          slot_id: slot_id || null,
          status: "pending",
          specialist_name: specialist.name,
          description: description || null,
          email: req.user.email,
          phone_number: phone_number || userProfile?.phoneNumber || "",
          reminder_sent: false,
        };
        appointments.push(created);
        return { write: appointments, result: created };
      });

      return res.json(apt);
    } catch (error) {
      if (sendHttpError(res, error)) return;
      console.error("[BOOKING] Error creating appointment:", error);
      return res.status(500).json({ error: "Failed to create appointment" });
    }
  }

  // Check for time overlaps on the same date (database mode)
  const existing = await pool.query(
    "SELECT * FROM appointments WHERE specialist_id = $1 AND appointment_date = $2 AND status != 'rejected'",
    [specialist_id, date],
  );

  const startMinsDb = timeToMinutes(time);
  const endMinsDb = timeToMinutes(end_time);
  const hasOverlap = existing.rows.some((a) => {
    const aptStart = timeToMinutes(a.appointment_time);
    const aptEnd = timeToMinutes(a.appointment_end_time || a.appointment_time);
    return Math.max(startMinsDb, aptStart) < Math.min(endMinsDb, aptEnd);
  });

  if (hasOverlap) {
    return res
      .status(400)
      .json({ error: "Requested time overlaps an existing booking on this date." });
  }

  const result = await pool.query(
    "INSERT INTO appointments (customer_id, specialist_id, appointment_date, appointment_time, appointment_end_time, slot_id) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
    [req.user.id, specialist_id, date, time, end_time, slot_id],
  );

  const response = result.rows[0];
  const specResult = await pool.query(
    "SELECT name FROM specialists WHERE id = $1",
    [specialist_id],
  );
  response.specialist_name = specResult.rows[0]?.name;

  res.json(response);
});

app.patch("/api/appointments/:id", checkAuth, async (req, res) => {
  const {
    status,
    change_request_details,
    notes,
    appointment_date,
    appointment_time,
    appointment_end_time,
    slot_id,
  } = req.body;

  if (!hasDatabase) {
    const rawAppointments = await readJson(appointmentsFile, []);
    const appointments = normalizeAppointments(rawAppointments);
    const idx = appointments.findIndex(
      (a) => String(a.id) === String(req.params.id),
    );
    if (idx === -1) {
      console.error(
        `[ERROR] Appointment ${req.params.id} not found in appointments array (length: ${appointments.length})`,
      );
      return res.status(404).json({ error: "Not found" });
    }

    const current = appointments[idx];
    console.log(
      `[DEBUG] Found appointment ${req.params.id} at index ${idx}, current status: ${current.status}`,
    );

    // Find the corresponding raw appointment to update
    const rawIdx = rawAppointments.findIndex((a) => {
      const aId = a?.id != null ? String(a.id) : null;
      return aId === String(req.params.id);
    });

    // Allow setting notes to empty string (clear notes)
    const shouldUpdateNotes = notes !== undefined;
    const isDoctor = req.user.role === "doctor";
    const isAdmin = req.user.role === "admin";
    const isPatient = current.customer_id === req.user.id;
    const isDoctorForAppointment = isDoctor && String(req.user.specialistId) === String(current.specialist_id);
    
    if (!isAdmin && !isPatient && !isDoctorForAppointment) {
      return res.status(403).json({ error: "Unauthorized" });
    }
    // Only admins and the assigned doctor can approve/reject
    if (!isAdmin && !isDoctorForAppointment && (status === "approved" || status === "rejected")) {
      return res.status(403).json({ error: "Only admins and the assigned doctor can approve or reject" });
    }

    // If the old appointment was approved and we're changing status (to rejected or anything else), merge its time back into availability
    const willChangeFromApproved =
      current.status === "approved" && status && status !== "approved";
    if (
      willChangeFromApproved &&
      current.specialist_id &&
      current.appointment_date &&
      current.appointment_time &&
      current.appointment_end_time
    ) {
      const specialistId = String(current.specialist_id);
      const day_of_week = dayNameFromDate(current.appointment_date);
      const addStart = timeToMinutes(current.appointment_time);
      const addEnd = timeToMinutes(current.appointment_end_time);

      const allSlots = await readJson(slotsFile, []);
      const sameDay = allSlots.filter(
        (s) =>
          String(s.specialist_id) === specialistId &&
          String(s.day_of_week) === String(day_of_week),
      );
      const other = allSlots.filter(
        (s) =>
          !(
            String(s.specialist_id) === specialistId &&
            String(s.day_of_week) === String(day_of_week)
          ),
      );

      const ranges = sameDay.map((s) => ({
        start: timeToMinutes(s.start_time),
        end: timeToMinutes(s.end_time),
        ids: [String(s.id)],
      }));
      ranges.push({ start: addStart, end: addEnd, ids: [] });

      const merged = mergeTimeRanges(ranges);
      const nextSlots = merged.map((m) => {
        const existingIds = (m.ids || []).filter(Boolean);
        const chosenId =
          existingIds.length > 0
            ? existingIds.sort((a, b) => Number(a) - Number(b))[0]
            : nextId(allSlots);
        return {
          id: chosenId,
          specialist_id: specialistId,
          day_of_week,
          start_time: minutesToTime(m.start),
          end_time: minutesToTime(m.end),
        };
      });

      await writeJson(slotsFile, other.concat(nextSlots));
    }

    // Validate slot/time changes (used by reschedule flow)
    // Only validate slot/time if rescheduling or changing times — not for status-only updates
    const isTimeChange =
      appointment_date !== undefined ||
      appointment_time !== undefined ||
      appointment_end_time !== undefined ||
      slot_id !== undefined;

    const nextDate = appointment_date ?? current.appointment_date;
    const nextStart = appointment_time ?? current.appointment_time;
    const nextEnd = appointment_end_time ?? current.appointment_end_time;
    const nextSlotId = slot_id ?? current.slot_id;
    const nextStatus = status ?? current.status;

    if (isTimeChange && nextSlotId && nextDate && nextStart && nextEnd) {
      const startMins = timeToMinutes(nextStart);
      const endMins = timeToMinutes(nextEnd);
      if (endMins <= startMins) {
        return res
          .status(400)
          .json({ error: "End time must be after start time." });
      }

      const allSlots = await readJson(slotsFile, []);
      const slot = allSlots.find((s) => String(s.id) === String(nextSlotId));
      if (!slot)
        return res.status(400).json({ error: "Availability slot not found." });

      const slotStart = timeToMinutes(slot.start_time);
      const slotEnd = timeToMinutes(slot.end_time);
      if (startMins < slotStart || endMins > slotEnd) {
        return res
          .status(400)
          .json({ error: "Requested time is outside the available slot." });
      }

      // Prevent overlaps with other non-rejected appointments in same slot/date
      const overlaps = appointments.find(
        (a) =>
          String(a.id) !== String(current.id) &&
          String(a.specialist_id) === String(current.specialist_id) &&
          a.appointment_date === nextDate &&
          String(a.slot_id || "") === String(nextSlotId) &&
          a.status !== "rejected" &&
          Math.max(startMins, timeToMinutes(a.appointment_time)) <
            Math.min(
              endMins,
              timeToMinutes(a.appointment_end_time || a.appointment_time),
            ),
      );
      if (overlaps) {
        return res
          .status(400)
          .json({
            error: "Requested time overlaps an existing booking in this slot.",
          });
      }
    }

    // Determine the final status - if status is provided, use it; otherwise keep current
    const finalStatus = status !== undefined ? status : current.status;

    // Create updated appointment with explicit status - ensure ALL fields are preserved
    const updatedAppointment = {
      id: String(current.id),
      customer_id: current.customer_id,
      specialist_id: current.specialist_id,
      specialist_name: current.specialist_name || null,
      appointment_date:
        appointment_date !== undefined
          ? appointment_date
          : current.appointment_date,
      appointment_time:
        appointment_time !== undefined
          ? appointment_time
          : current.appointment_time,
      appointment_end_time:
        appointment_end_time !== undefined
          ? appointment_end_time
          : current.appointment_end_time,
      slot_id: slot_id !== undefined ? slot_id : current.slot_id,
      status: String(finalStatus), // Explicitly set status as string - CRITICAL
      change_request_details:
        change_request_details !== undefined
          ? change_request_details
          : current.change_request_details,
      notes: shouldUpdateNotes
        ? notes !== undefined
          ? notes
          : null
        : current.notes,
      email: current.email || null,
      description: current.description || null,
      phone_number: current.phone_number || null,
      reminder_sent: current.reminder_sent || false,
    };

    // Update the appointments array
    appointments[idx] = updatedAppointment;
    const updated = appointments[idx];

    // Debug log to verify status is set
    if (status === "rejected") {
      console.log(
        `[DEBUG] Rejecting appointment ${req.params.id}: current.status=${current.status}, finalStatus=${finalStatus}, updated.status=${updated.status}`,
      );
    }

    // Only split slots for specific_date type - recurring slots (weekdays, all_week, etc.) should remain
    // intact since they represent availability across multiple dates
    if (finalStatus === "approved" && updated.slot_id) {
      const allSlots = await readJson(slotsFile, []);
      const slotIndex = allSlots.findIndex(
        (s) => String(s.id) === String(updated.slot_id),
      );
      if (slotIndex !== -1) {
        const slot = allSlots[slotIndex];
        
        // Only split specific_date slots - recurring slots should stay intact
        const isRecurringSlot = slot.slot_type !== "specific_date";
        
        if (!isRecurringSlot) {
          const slotStart = timeToMinutes(slot.start_time);
          const slotEnd = timeToMinutes(slot.end_time);
          const aptStart = timeToMinutes(updated.appointment_time);
          const aptEnd = timeToMinutes(
            updated.appointment_end_time || updated.appointment_time,
          );

          if (aptStart >= slotStart && aptEnd <= slotEnd) {
            const newSlots = [];

            if (aptStart > slotStart) {
              newSlots.push({
                id: nextId(allSlots.concat(newSlots)),
                specialist_id: slot.specialist_id,
                day_of_week: slot.day_of_week,
                slot_type: slot.slot_type,
                specific_date: slot.specific_date,
                start_time: slot.start_time,
                end_time: minutesToTime(aptStart),
              });
            }

            if (aptEnd < slotEnd) {
              newSlots.push({
                id: nextId(allSlots.concat(newSlots)),
                specialist_id: slot.specialist_id,
                day_of_week: slot.day_of_week,
                slot_type: slot.slot_type,
                specific_date: slot.specific_date,
                start_time: minutesToTime(aptEnd),
                end_time: slot.end_time,
              });
            }

            allSlots.splice(slotIndex, 1, ...newSlots);
            await writeJson(slotsFile, allSlots);
          }
        }
      }
    }

    // Only merge for rejected status if it wasn't already merged above (i.e., if it wasn't previously approved)
    if (
      finalStatus === "rejected" &&
      current.status !== "approved" &&
      updated.specialist_id &&
      updated.appointment_date &&
      updated.appointment_time &&
      updated.appointment_end_time
    ) {
      const specialistId = String(updated.specialist_id);
      const day_of_week = dayNameFromDate(updated.appointment_date);
      const addStart = timeToMinutes(updated.appointment_time);
      const addEnd = timeToMinutes(updated.appointment_end_time);

      const allSlots = await readJson(slotsFile, []);
      const sameDay = allSlots.filter(
        (s) =>
          String(s.specialist_id) === specialistId &&
          String(s.day_of_week) === String(day_of_week),
      );
      const other = allSlots.filter(
        (s) =>
          !(
            String(s.specialist_id) === specialistId &&
            String(s.day_of_week) === String(day_of_week)
          ),
      );

      const ranges = sameDay.map((s) => ({
        start: timeToMinutes(s.start_time),
        end: timeToMinutes(s.end_time),
        ids: [String(s.id)],
      }));
      ranges.push({ start: addStart, end: addEnd, ids: [] });

      const merged = mergeTimeRanges(ranges);
      const nextSlots = merged.map((m) => {
        const existingIds = (m.ids || []).filter(Boolean);
        const chosenId =
          existingIds.length > 0
            ? existingIds.sort((a, b) => Number(a) - Number(b))[0]
            : nextId(allSlots);
        return {
          id: chosenId,
          specialist_id: specialistId,
          day_of_week,
          start_time: minutesToTime(m.start),
          end_time: minutesToTime(m.end),
        };
      });

      await writeJson(slotsFile, other.concat(nextSlots));
    }

    // The lookup, the field updates and the write run inside one atomic
    // mutation. Re-reading first is not enough: a booking that lands between
    // the read and the write would still be clobbered by the stale array.
    try {
      const saved = await mutateJson(
        appointmentsFile,
        [],
        (rawAppointments) => {
          const freshAppointments = normalizeAppointments(rawAppointments);
          const freshIdx = freshAppointments.findIndex(
            (a) => String(a.id) === String(req.params.id),
          );
          if (freshIdx === -1) {
            throw new HttpError(404, { error: "Not found" });
          }

          const freshCurrent = freshAppointments[freshIdx];
          freshAppointments[freshIdx] = {
            ...freshCurrent,
            status:
              status !== undefined ? String(status) : freshCurrent.status,
            change_request_details:
              change_request_details !== undefined
                ? change_request_details
                : freshCurrent.change_request_details,
            notes: shouldUpdateNotes
              ? notes !== undefined
                ? notes
                : null
              : freshCurrent.notes,
            appointment_date:
              appointment_date !== undefined
                ? appointment_date
                : freshCurrent.appointment_date,
            appointment_time:
              appointment_time !== undefined
                ? appointment_time
                : freshCurrent.appointment_time,
            appointment_end_time:
              appointment_end_time !== undefined
                ? appointment_end_time
                : freshCurrent.appointment_end_time,
            slot_id: slot_id !== undefined ? slot_id : freshCurrent.slot_id,
          };

          // CRITICAL: Force status if rejecting (double-check)
          if (status === "rejected") {
            freshAppointments[freshIdx].status = "rejected";
          }

          return {
            write: freshAppointments,
            result: freshAppointments[freshIdx],
          };
        },
      );

      return res.json(saved);
    } catch (error) {
      if (sendHttpError(res, error)) return;
      console.error("[ERROR] Failed to write appointments file:", error);
      return res.status(500).json({ error: "Failed to save appointment" });
    }
  }

  // Database mode continues here...
  const isAdmin = req.user.role === "admin";
  const isDoctor = req.user.role === "doctor";
  
  // Get the appointment first to check authorization
  const aptCheck = await pool.query("SELECT * FROM appointments WHERE id = $1", [req.params.id]);
  if (aptCheck.rows.length === 0) {
    return res.status(404).json({ error: "Appointment not found" });
  }
  const appointment = aptCheck.rows[0];
  
  const isPatient = appointment.customer_id === req.user.id;
  const isDoctorForAppointment = isDoctor && String(req.user.specialistId) === String(appointment.specialist_id);
  
  if (!isAdmin && !isPatient && !isDoctorForAppointment) {
    return res.status(403).json({ error: "Unauthorized" });
  }
  
  // Only admins and the assigned doctor can approve/reject
  if (!isAdmin && !isDoctorForAppointment && (status === "approved" || status === "rejected")) {
    return res.status(403).json({ error: "Only admins and the assigned doctor can approve or reject" });
  }

  if (status === "approved") {
    const apt = await pool.query("SELECT * FROM appointments WHERE id = $1", [
      req.params.id,
    ]);
    if (apt.rows.length > 0 && apt.rows[0].slot_id) {
    }
  }

  let query =
    "UPDATE appointments SET status = COALESCE($1, status), change_request_details = COALESCE($2, change_request_details), notes = COALESCE($3, notes), appointment_date = COALESCE($4, appointment_date), appointment_time = COALESCE($5, appointment_time) WHERE id = $6";
  let params = [
    status,
    change_request_details,
    notes,
    appointment_date,
    appointment_time,
    req.params.id,
  ];

  await pool.query(query, params);
  res.json({ success: true });
});

app.delete("/api/appointments/:id", checkAuth, async (req, res) => {
  if (!hasDatabase) {
    const rawAppointments = await readJson(appointmentsFile, []);
    const appointments = normalizeAppointments(rawAppointments);
    const idx = appointments.findIndex(
      (a) => String(a.id) === String(req.params.id),
    );
    if (idx === -1) return res.status(404).json({ error: "Not found" });

    const apt = appointments[idx];
    if (req.user.role !== "admin" && apt.customer_id !== req.user.id) {
      return res.status(403).json({ error: "Unauthorized" });
    }

    if (
      apt.status === "approved" &&
      apt.specialist_id &&
      apt.appointment_date &&
      apt.appointment_time &&
      apt.appointment_end_time
    ) {
      const specialistId = String(apt.specialist_id);
      const day_of_week = dayNameFromDate(apt.appointment_date);
      const addStart = timeToMinutes(apt.appointment_time);
      const addEnd = timeToMinutes(apt.appointment_end_time);

      const allSlots = await readJson(slotsFile, []);
      const sameDay = allSlots.filter(
        (s) =>
          String(s.specialist_id) === specialistId &&
          String(s.day_of_week) === String(day_of_week),
      );
      const other = allSlots.filter(
        (s) =>
          !(
            String(s.specialist_id) === specialistId &&
            String(s.day_of_week) === String(day_of_week)
          ),
      );

      const ranges = sameDay.map((s) => ({
        start: timeToMinutes(s.start_time),
        end: timeToMinutes(s.end_time),
        ids: [String(s.id)],
      }));
      ranges.push({ start: addStart, end: addEnd, ids: [] });

      const merged = mergeTimeRanges(ranges);
      const nextSlots = merged.map((m) => {
        const existingIds = (m.ids || []).filter(Boolean);
        const chosenId =
          existingIds.length > 0
            ? existingIds.sort((a, b) => Number(a) - Number(b))[0]
            : nextId(allSlots);
        return {
          id: chosenId,
          specialist_id: specialistId,
          day_of_week,
          start_time: minutesToTime(m.start),
          end_time: minutesToTime(m.end),
        };
      });

      await writeJson(slotsFile, other.concat(nextSlots));
    }

    // Remove atomically: writing back the array read above would also drop any
    // booking that landed in the meantime.
    try {
      await mutateJson(appointmentsFile, [], (freshRaw) => {
        const fresh = normalizeAppointments(freshRaw);
        const freshIdx = fresh.findIndex(
          (a) => String(a.id) === String(req.params.id),
        );
        if (freshIdx === -1) {
          throw new HttpError(404, { error: "Not found" });
        }
        fresh.splice(freshIdx, 1);
        return { write: fresh, result: true };
      });
    } catch (error) {
      if (sendHttpError(res, error)) return;
      console.error("[ERROR] Failed to delete appointment:", error);
      return res.status(500).json({ error: "Failed to delete appointment" });
    }
    return res.json({ success: true });
  }
  const result = await pool.query(
    "DELETE FROM appointments WHERE id = $1 AND (customer_id = $2 OR (SELECT role FROM users WHERE id = $2) = 'admin') RETURNING *",
    [req.params.id, req.user.id],
  );
  if (result.rows.length === 0)
    return res.status(403).json({ error: "Unauthorized or not found" });
  res.json({ success: true });
});

app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({ error: err?.message || "Server error" });
});

app.post("/api/user/profile", checkAuth, async (req, res) => {
  const { displayName, phoneNumber } = req.body;
  if (!hasDatabase) {
    const profiles = await readJson(profilesFile, []);
    const existing = profiles.findIndex(
      (p) => String(p.user_id) === String(req.user.id),
    );
    const profile = {
      user_id: req.user.id,
      email: req.user.email,
      displayName: displayName || req.user.email,
      phoneNumber: phoneNumber || "",
    };
    if (existing >= 0) {
      profiles[existing] = profile;
    } else {
      profiles.push(profile);
    }
    await writeJson(profilesFile, profiles);
    return res.json(profile);
  }
  return res.json({ success: true });
});

app.get("/api/user/profile", checkAuth, async (req, res) => {
  if (!hasDatabase) {
    const profiles = await readJson(profilesFile, []);
    const profile = profiles.find(
      (p) => String(p.user_id) === String(req.user.id),
    );
    return res.json(
      profile || {
        user_id: req.user.id,
        email: req.user.email,
        displayName: req.user.email,
        phoneNumber: "",
      },
    );
  }
  return res.json({ displayName: req.user.email, phoneNumber: "" });
});

async function checkAndSendReminders() {
  try {
    if (!hasDatabase) {
      const rawAppointments = await readJson(appointmentsFile, []);
      const appointments = normalizeAppointments(rawAppointments);
      const now = new Date();

      for (const apt of appointments) {
        if (apt.status !== "approved") continue;

        try {
          const aptDate = new Date(
            `${apt.appointment_date}T${apt.appointment_time}:00`,
          );
          if (isNaN(aptDate.getTime())) continue;

          const hoursUntil = (aptDate - now) / (1000 * 60 * 60);
          const { sendEmailReminder, sendSMSReminder } = await import(
            "./reminders.js"
          );
          const email = apt.email || "";
          const phoneNumber = apt.phone_number || "";

          let updateNeeded = false;
          let updates = {};

          // 24-hour reminder (23-25 hours before)
          if (!apt.reminder_sent && hoursUntil > 0 && hoursUntil <= 25 && hoursUntil >= 23) {
            let sent = false;
            if (email) {
              const emailSent = await sendEmailReminder(email, apt, false);
              if (emailSent) sent = true;
            }
            if (phoneNumber) {
              const smsSent = await sendSMSReminder(phoneNumber, apt, false);
              if (smsSent) sent = true;
            }
            if (sent) {
              updates.reminder_sent = true;
              updateNeeded = true;
              console.log(`[Reminder] 24h reminder sent for appointment ${apt.id}`);
            }
          }

          // Day-of reminder (1-3 hours before appointment)
          if (!apt.dayof_reminder_sent && hoursUntil > 0 && hoursUntil <= 3 && hoursUntil >= 1) {
            let sent = false;
            if (email) {
              const emailSent = await sendEmailReminder(email, apt, true);
              if (emailSent) sent = true;
            }
            if (phoneNumber) {
              const smsSent = await sendSMSReminder(phoneNumber, apt, true);
              if (smsSent) sent = true;
            }
            if (sent) {
              updates.dayof_reminder_sent = true;
              updateNeeded = true;
              console.log(`[Reminder] Day-of reminder sent for appointment ${apt.id}`);
            }
          }

          // Update appointment if any reminders were sent
          if (updateNeeded) {
            // Flag merge is atomic so a booking created while reminders were
            // being sent is not lost when we write the array back.
            await mutateJson(appointmentsFile, [], (allAppointments) => {
              const fresh = Array.isArray(allAppointments)
                ? allAppointments
                : [];
              const idx = fresh.findIndex(
                (a) => String(a.id) === String(apt.id),
              );
              if (idx === -1) return {};
              fresh[idx] = { ...fresh[idx], ...updates };
              return { write: fresh, result: true };
            });
          }
        } catch (error) {
          console.error(
            "Error sending reminders for appointment",
            apt.id,
            error,
          );
        }
      }
    }
  } catch (error) {
    console.error("Error in reminder check:", error);
  }
}

// Run reminder check every hour
setInterval(checkAndSendReminders, 60 * 60 * 1000);
// Also run immediately on startup
checkAndSendReminders();

app.get("/api/user/role", checkAuth, async (req, res) => {
  res.json({ role: req.user.role });
});

// Contact form endpoint
app.post("/api/contact", async (req, res) => {
  const { name, email, subject, message } = req.body;
  
  if (!name || !email || !subject || !message) {
    return res.status(400).json({ error: "All fields are required" });
  }

  const emailHtml = `
    <h2>New Contact Form Submission</h2>
    <p><strong>From:</strong> ${name} (${email})</p>
    <p><strong>Subject:</strong> ${subject}</p>
    <hr>
    <p><strong>Message:</strong></p>
    <p>${message.replace(/\n/g, '<br>')}</p>
  `;

  const emailText = `
New Contact Form Submission
From: ${name} (${email})
Subject: ${subject}
---
Message:
${message}
  `;

  const result = await sendEmail(
    CONTACT_EMAIL,
    `[SmartHealth Contact] ${subject}`,
    emailText,
    emailHtml
  );

  if (result.success) {
    res.json({ success: true, message: "Message sent successfully" });
  } else {
    console.log("[CONTACT] Form submission (email not configured):", { name, email, subject });
    res.json({ success: true, message: "Message received (email delivery pending configuration)" });
  }
});

// Notification status endpoint
app.get("/api/notifications/status", (req, res) => {
  res.json({
    email: {
      configured: !!emailTransporter,
      required: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"]
    },
    sms: {
      configured: !!twilioClient,
      required: ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_PHONE_NUMBER"]
    }
  });
});

// Doctor-specific appointments endpoint
app.get("/api/doctor/appointments", checkAuth, async (req, res) => {
  try {
    console.log(`[DOCTOR APPOINTMENTS] User: ${req.user.email}, Role: ${req.user.role}, SpecialistId: ${req.user.specialistId}`);
    
    if (req.user.role !== "doctor" && req.user.role !== "admin") {
      console.log(`[DOCTOR APPOINTMENTS] Access denied - role is ${req.user.role}`);
      return res.status(403).json({ error: "Forbidden" });
    }
    
    if (!req.user.specialistId && req.user.role === "doctor") {
      console.log(`[DOCTOR APPOINTMENTS] No specialist profile linked`);
      return res.status(400).json({ error: "No specialist profile linked to this account" });
    }

    const specialistId = req.user.specialistId;
    console.log(`[DOCTOR APPOINTMENTS] Fetching appointments for specialist ID: ${specialistId}`);
    
    if (!hasDatabase) {
      return res.json([]);
    }

    const query = `
      SELECT a.*, s.name as specialist_name, u.email as patient_email 
      FROM appointments a 
      JOIN specialists s ON a.specialist_id = s.id 
      LEFT JOIN users u ON a.customer_id = u.id
      WHERE a.specialist_id = $1
      ORDER BY a.appointment_date DESC, a.appointment_time DESC
    `;
    const result = await pool.query(query, [specialistId]);
    console.log(`[DOCTOR APPOINTMENTS] Found ${result.rows.length} appointments`);
    const withNames = result.rows.map(a => ({
      ...a,
      patient_name: a.email || a.patient_email || a.customer_id
    }));
    res.json(withNames);
  } catch (err) {
    console.error("[DOCTOR APPOINTMENTS] Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Health statistics endpoints
app.get("/api/health-stats/:userId", checkAuth, async (req, res) => {
  try {
    const { userId } = req.params;
    
    // Only the patient themselves or doctors can view health stats
    if (req.user.id !== userId && req.user.role !== "doctor" && req.user.role !== "admin") {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (!hasDatabase) {
      return res.json(null);
    }

    const result = await pool.query(
      "SELECT * FROM health_statistics WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 1",
      [userId]
    );
    res.json(result.rows[0] || null);
  } catch (err) {
    console.error("[HEALTH-STATS GET] Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

app.post("/api/health-stats/:userId", checkAuth, async (req, res) => {
  try {
    const { userId } = req.params;
    
    // Only doctors/admins can update health stats
    if (req.user.role !== "doctor" && req.user.role !== "admin") {
      return res.status(403).json({ error: "Only doctors can update health statistics" });
    }

    if (!hasDatabase) {
      return res.status(400).json({ error: "Database required" });
    }

    const {
      blood_pressure_systolic,
      blood_pressure_diastolic,
      heart_rate,
      weight,
      height,
      blood_sugar,
      cholesterol,
      sleep_hours,
      exercise_minutes,
      stress_level,
      last_checkup,
      notes
    } = req.body;

    // Check if record exists
    const existing = await pool.query("SELECT id FROM health_statistics WHERE user_id = $1", [userId]);
    
    if (existing.rows.length > 0) {
      // Update existing
      await pool.query(`
        UPDATE health_statistics SET
          blood_pressure_systolic = COALESCE($1, blood_pressure_systolic),
          blood_pressure_diastolic = COALESCE($2, blood_pressure_diastolic),
          heart_rate = COALESCE($3, heart_rate),
          weight = COALESCE($4, weight),
          height = COALESCE($5, height),
          blood_sugar = COALESCE($6, blood_sugar),
          cholesterol = COALESCE($7, cholesterol),
          sleep_hours = COALESCE($8, sleep_hours),
          exercise_minutes = COALESCE($9, exercise_minutes),
          stress_level = COALESCE($10, stress_level),
          last_checkup = COALESCE($11, last_checkup),
          notes = COALESCE($12, notes),
          updated_at = CURRENT_TIMESTAMP,
          updated_by = $13
        WHERE user_id = $14
      `, [
        blood_pressure_systolic, blood_pressure_diastolic, heart_rate,
        weight, height, blood_sugar, cholesterol, sleep_hours,
        exercise_minutes, stress_level, last_checkup, notes,
        req.user.email, userId
      ]);
    } else {
      // Insert new
      await pool.query(`
        INSERT INTO health_statistics (
          user_id, blood_pressure_systolic, blood_pressure_diastolic, heart_rate,
          weight, height, blood_sugar, cholesterol, sleep_hours,
          exercise_minutes, stress_level, last_checkup, notes, updated_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      `, [
        userId, blood_pressure_systolic, blood_pressure_diastolic, heart_rate,
        weight, height, blood_sugar, cholesterol, sleep_hours,
        exercise_minutes, stress_level, last_checkup, notes, req.user.email
      ]);
    }

    res.json({ success: true });
  } catch (err) {
    console.error("[HEALTH-STATS POST] Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Get patient list for doctors
app.get("/api/doctor/patients", checkAuth, async (req, res) => {
  try {
    if (req.user.role !== "doctor" && req.user.role !== "admin") {
      return res.status(403).json({ error: "Forbidden" });
    }

    if (!hasDatabase) {
      return res.json([]);
    }

    // Get unique patients who have appointments with this doctor
    const query = `
      SELECT DISTINCT a.customer_id, a.email as patient_email, u.email as user_email
      FROM appointments a
      LEFT JOIN users u ON a.customer_id = u.id
      WHERE a.specialist_id = $1
    `;
    const result = await pool.query(query, [req.user.specialistId]);
    
    const patients = result.rows.map(r => ({
      id: r.customer_id,
      email: r.patient_email || r.user_email || r.customer_id
    }));
    
    res.json(patients);
  } catch (err) {
    console.error("[DOCTOR PATIENTS] Error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// Container/orchestrator healthcheck. Reports which storage backend is live.
app.get("/api/health", (req, res) => {
  const status = storageStatus();
  res.json({ ok: !status.redisConfigured || isRedisEnabled(), ...status });
});

// Serve static files and SPA catch-all AFTER all API routes
app.use(express.static(path.join(__dirname, "../dist")));
app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "../dist/index.html"));
});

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

const server = app.listen(PORT, "0.0.0.0", () =>
  console.log(`✅ Server running on http://0.0.0.0:${PORT}`),
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    console.log(`[shutdown] ${signal} received, closing connections`);
    server.close();
    await closeStore();
    process.exit(0);
  });
}
