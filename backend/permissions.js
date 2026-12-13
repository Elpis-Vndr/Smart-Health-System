// One place for "who may do what". Routes ask for a named permission with
// requirePermission(...) instead of comparing role strings inline.
//
// Role-level permissions say what kind of action a role may take at all.
// Resource-level checks (is this doctor assigned to this patient? is this the
// patient's own appointment?) are made in the route against the actual record,
// using the helpers at the bottom of this file.
//
// Policy switches (environment variables):
//   ADMIN_CAN_VIEW_PATIENT_RECORDS   default true  - admins may read records (read-only)
//   ADMIN_CAN_EDIT_MEDICAL_RECORDS   default false - admins may add medical information
//   AUDIT_LOG_ADMINS                 optional comma-separated list of admin emails
//                                    allowed to read the audit log; unset = all admins

export const ROLES = ["patient", "doctor", "admin"];

const flag = (name, fallback) => {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  return value === "true";
};

export function buildPermissions() {
  const adminViewsRecords = flag("ADMIN_CAN_VIEW_PATIENT_RECORDS", true);
  const adminEditsRecords = flag("ADMIN_CAN_EDIT_MEDICAL_RECORDS", false);

  return {
    // Own account and appointments: every signed-in, active user.
    "profile:manage-own": ["patient", "doctor", "admin"],
    "appointments:read-own": ["patient", "doctor", "admin"],
    "appointments:book": ["patient", "doctor", "admin"],
    "appointments:change-own": ["patient", "doctor", "admin"],
    "records:read-own": ["patient", "doctor", "admin"],
    "notifications:read-own": ["patient", "doctor", "admin"],

    // Doctors: their own schedule and their assigned patients.
    "appointments:read-assigned": ["doctor", "admin"],
    "appointments:decide": ["doctor", "admin"], // doctor: only their own appointments
    "patients:read-assigned": ["doctor"],
    "records:read-assigned": ["doctor"],
    "records:write": adminEditsRecords ? ["doctor", "admin"] : ["doctor"], // doctor: assigned only
    "doctors:update-own-profile": ["doctor"],

    // Administration.
    "appointments:read-all": ["admin"],
    "appointments:annotate": ["admin"],
    "patients:read-all": adminViewsRecords ? ["admin"] : [],
    "records:read-all": adminViewsRecords ? ["admin"] : [],
    "patients:register": ["admin"],
    "doctors:manage": ["admin"],
    "availability:manage": ["admin"],
    "assignments:manage": ["admin"],
    "users:manage": ["admin"],
    "audit:read": ["admin"], // further restricted by AUDIT_LOG_ADMINS
  };
}

let table = buildPermissions();

// Tests change the policy flags at runtime.
export function reloadPermissions() {
  table = buildPermissions();
}

export function can(user, permission) {
  if (!user || user.status === "deactivated") return false;
  const allowed = table[permission];
  if (!allowed) throw new Error(`Unknown permission: ${permission}`);
  if (!allowed.includes(user.role)) return false;
  if (permission === "audit:read") {
    const list = (process.env.AUDIT_LOG_ADMINS || "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    if (list.length && !list.includes(user.email)) return false;
  }
  return true;
}

export function permissionsFor(user) {
  return Object.keys(table).filter((p) => can(user, p));
}

// Express middleware: 403 unless the signed-in user holds every permission.
export const requirePermission = (...permissions) => (req, res, next) => {
  for (const permission of permissions) {
    if (!can(req.user, permission)) {
      return res.status(403).json({ error: "Forbidden", permission });
    }
  }
  return next();
};

// ---- resource-level checks -------------------------------------------------

/**
 * May this user read the given patient's records?
 * Patients: only their own. Doctors: only patients actively assigned to them.
 * Admins: only when policy allows, and read-only.
 */
export async function canReadPatientRecords(user, patientId, repo) {
  if (!user) return false;
  if (String(user.id) === String(patientId) && can(user, "records:read-own")) return true;
  if (can(user, "records:read-all")) return true;
  if (can(user, "records:read-assigned")) {
    return repo.assignments.isActive(user.specialistId, patientId);
  }
  return false;
}

/** May this user add medical information for the given patient? */
export async function canWritePatientRecords(user, patientId, repo) {
  if (!can(user, "records:write")) return false;
  if (user.role === "admin") return true; // only reachable when policy allows it
  return repo.assignments.isActive(user.specialistId, patientId);
}

/** May this user approve or reject the appointment? */
export function canDecideAppointment(user, appointment) {
  if (!can(user, "appointments:decide")) return false;
  if (user.role === "admin") return true;
  return String(user.specialistId) === String(appointment.specialist_id);
}
