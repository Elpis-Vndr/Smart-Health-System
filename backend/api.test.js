// API tests: boot the real Express server against throwaway data and drive it
// over HTTP with real signed ID tokens.
//
// Covered: Firebase token verification, server sessions (cookie flags, CSRF,
// fixation, logout, expiry, renewal), login rate limiting, account
// deactivation, the permission table and doctor-patient assignments, the
// audit log and notifications, and the appointment races (two bookings for
// the same time must not both win; a booking made during a PATCH or DELETE
// must not be dropped).
//
// The suite runs against the JSON-file backend always, and against Postgres
// too when TEST_DATABASE_URL points at a server the tests may create
// databases on, e.g.
//   TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres npm test
//
// Run with: npm test

import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import { PROJECT_ID, createClient, startKeyServer, startServer } from "./api-harness.js";

const DATE = "2026-05-05"; // a Tuesday, inside the seeded weekday slot

const ADMIN = { uid: "test-admin", email: "admin@admin.com" };
const DOCTOR = { uid: "test-doctor", email: "doctor@example.com" };
const PATIENT = { uid: "test-patient", email: "patient@example.com" };
const OTHER = { uid: "test-other", email: "other@example.com" };

// Give the seeded doctor (Dr. Jones, id 1) a login email.
const seed = {
  async files(dir) {
    const file = path.join(dir, "specialists.json");
    const specialists = JSON.parse(await fs.readFile(file, "utf8"));
    specialists[0].email = DOCTOR.email;
    await fs.writeFile(file, JSON.stringify(specialists, null, 2));
  },
  async postgres(db) {
    await db.query("INSERT INTO admins (email) VALUES ($1)", [ADMIN.email]);
    await db.query(
      "INSERT INTO specialists (id, name, specialty, availability_notes, email) VALUES (1, 'Dr. Jones', 'Dermatology', 'Mon-Fri', $1)",
      [DOCTOR.email],
    );
    await db.query("SELECT setval('specialists_id_seq', 1)");
    await db.query(
      "INSERT INTO availability_slots (id, specialist_id, slot_type, days, start_time, end_time) VALUES (1, 1, 'weekdays', $1, '09:00', '19:00')",
      [["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]],
    );
    await db.query("SELECT setval('availability_slots_id_seq', 1)");
  },
};

const modes = ["files"];
if (process.env.TEST_DATABASE_URL) modes.push("postgres");

for (const mode of modes) {
  describe(`SmartHealth API (${mode})`, () => {
    let keys;
    let server;
    let base;
    let admin;
    let doctor;
    let patient;
    let other;

    const book = (client, time, endTime, { slot = "1", date = DATE } = {}) =>
      client.post("/api/appointments", {
        specialist_id: "1",
        date,
        time,
        end_time: endTime,
        slot_id: slot,
        description: "test",
      });

    const allAppointments = async () => (await admin.get("/api/appointments")).body;

    before(async () => {
      keys = await startKeyServer();
      server = await startServer({ mode, keys, seed });
      base = server.base;
      admin = createClient(base, keys);
      doctor = createClient(base, keys);
      patient = createClient(base, keys);
      other = createClient(base, keys);
      for (const [client, who] of [
        [admin, ADMIN],
        [doctor, DOCTOR],
        [patient, PATIENT],
        [other, OTHER],
      ]) {
        const { res } = await client.login(who);
        assert.equal(res.status, 200, `login for ${who.email}`);
      }
    });

    after(async () => {
      await server?.stop();
      await keys?.close();
    });

    // ---- authentication -------------------------------------------------

    describe("authentication", () => {
      it("health reports the active backend", async () => {
        const body = await (await fetch(`${base}/api/health`)).json();
        assert.equal(body.ok, true);
        assert.equal(body.backend, mode === "files" ? "files" : "postgres");
        assert.equal(body.authConfigured, true);
      });

      it("rejects requests without a session", async () => {
        const res = await fetch(`${base}/api/appointments`);
        assert.equal(res.status, 401);
      });

      it("ignores the old identity headers: they no longer authenticate anyone", async () => {
        const res = await fetch(`${base}/api/admin/users`, {
          headers: { "x-user-id": "attacker", "x-user-email": ADMIN.email },
        });
        assert.equal(res.status, 401);
      });

      it("rejects sign-in without a token", async () => {
        const res = await fetch(`${base}/api/session`, { method: "POST" });
        assert.equal(res.status, 401);
      });

      it("rejects a token signed by an unknown key", async () => {
        const c = createClient(base, keys);
        const { res } = await c.login(ADMIN, { token: keys.sign({ ...ADMIN, key: keys.rogueKey }) });
        assert.equal(res.status, 401);
      });

      it("rejects a token whose signature was tampered with", async () => {
        const [h, , s] = keys.sign(PATIENT).split(".");
        const forgedPayload = Buffer.from(
          JSON.stringify({
            iss: `https://securetoken.google.com/${PROJECT_ID}`,
            aud: PROJECT_ID,
            sub: ADMIN.uid,
            email: ADMIN.email,
            email_verified: true,
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 3600,
          }),
        ).toString("base64url");
        const c = createClient(base, keys);
        const { res } = await c.login(ADMIN, { token: `${h}.${forgedPayload}.${s}` });
        assert.equal(res.status, 401);
      });

      it("rejects an expired token", async () => {
        const c = createClient(base, keys);
        const { res } = await c.login(PATIENT, { token: keys.sign({ ...PATIENT, expiresIn: -600 }) });
        assert.equal(res.status, 401);
      });

      it("rejects a token for another Firebase project", async () => {
        const c = createClient(base, keys);
        const { res } = await c.login(PATIENT, {
          token: keys.sign({ ...PATIENT, aud: "someone-elses-project" }),
        });
        assert.equal(res.status, 401);
      });

      it("rejects an unsigned (alg none) token", async () => {
        const c = createClient(base, keys);
        const { res } = await c.login(PATIENT, { token: keys.sign({ ...PATIENT, alg: "none" }) });
        assert.equal(res.status, 401);
      });

      it("issues an HttpOnly, Secure, SameSite=Strict session cookie and a CSRF token", async () => {
        const c = createClient(base, keys);
        const { res, body } = await c.login(PATIENT);
        assert.equal(res.status, 200);
        const cookie = c.rawSetCookie;
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /Secure/);
        assert.match(cookie, /SameSite=Strict/);
        assert.match(cookie, /Path=\/api/);
        assert.ok(body.csrfToken && body.csrfToken.length >= 32);
        assert.equal(body.user.role, "patient");
      });

      it("gives admin rights only to a verified admin email", async () => {
        const c = createClient(base, keys);
        const { body } = await c.login({ ...ADMIN, uid: "unverified-admin", emailVerified: false });
        assert.equal(body.user.role, "patient");
        assert.equal((await c.get("/api/admin/users")).status, 403);
        assert.equal(admin.user.role, "admin");
      });

      it("refuses data changes without the CSRF token", async () => {
        const missing = await patient.request("POST", "/api/user/profile", { displayName: "x" }, { csrf: null });
        assert.equal(missing.status, 403);
        const wrong = await patient.request("POST", "/api/user/profile", { displayName: "x" }, { csrf: "nope" });
        assert.equal(wrong.status, 403);
        const ok = await patient.post("/api/user/profile", { displayName: "Pat" });
        assert.equal(ok.status, 200);
      });

      it("issues a new session id at sign-in and voids the one presented (fixation)", async () => {
        const c = createClient(base, keys);
        await c.login(PATIENT);
        const before = c.cookie;
        await c.login(PATIENT); // sends the old cookie along
        assert.notEqual(c.cookie, before);
        const reuse = await fetch(`${base}/api/session`, { headers: { cookie: before } });
        assert.equal(reuse.status, 401);
      });

      it("logout deletes the session on the server", async () => {
        const c = createClient(base, keys);
        await c.login(PATIENT);
        const cookie = c.cookie;
        assert.equal((await c.del("/api/session")).status, 204);
        const res = await fetch(`${base}/api/session`, { headers: { cookie } });
        assert.equal(res.status, 401);
      });

      it("GET /api/session recovers the CSRF token and permissions after a reload", async () => {
        const res = await patient.get("/api/session");
        assert.equal(res.status, 200);
        assert.equal(res.body.csrfToken, patient.csrf);
        assert.ok(res.body.user.permissions.includes("appointments:book"));
        assert.ok(!res.body.user.permissions.includes("users:manage"));
      });
    });

    // ---- account deactivation -------------------------------------------

    describe("account deactivation", () => {
      it("blocks a deactivated user immediately and at sign-in, and can be undone", async () => {
        const c = createClient(base, keys);
        const victim = { uid: "to-deactivate", email: "deact@example.com" };
        await c.login(victim);
        assert.equal((await c.get("/api/appointments")).status, 200);

        const off = await admin.post(`/api/admin/users/${victim.uid}/status`, { status: "deactivated" });
        assert.equal(off.status, 200);
        assert.equal((await c.get("/api/appointments")).status, 401, "existing session is revoked");

        const relogin = await createClient(base, keys).login(victim);
        assert.equal(relogin.res.status, 403);

        assert.equal(
          (await admin.post(`/api/admin/users/${victim.uid}/status`, { status: "active" })).status,
          200,
        );
        assert.equal((await createClient(base, keys).login(victim)).res.status, 200);
      });

      it("only admins may change account status", async () => {
        const res = await patient.post(`/api/admin/users/${OTHER.uid}/status`, { status: "deactivated" });
        assert.equal(res.status, 403);
      });
    });

    // ---- permissions and assignments ------------------------------------

    describe("permissions and doctor assignments", () => {
      let assignmentId;

      it("does not expose doctor emails publicly", async () => {
        const list = await (await fetch(`${base}/api/specialists`)).json();
        assert.ok(list.length >= 1);
        assert.ok(list.every((s) => !("email" in s)));
        const adminList = await admin.get("/api/admin/specialists");
        assert.equal(adminList.body[0].email, DOCTOR.email);
      });

      it("resolves the doctor role from the specialist email", () => {
        assert.equal(doctor.user.role, "doctor");
        assert.equal(String(doctor.user.specialistId), "1");
      });

      it("keeps admin pages and the audit log from patients and doctors", async () => {
        for (const c of [patient, doctor]) {
          assert.equal((await c.get("/api/admin/users")).status, 403);
          assert.equal((await c.get("/api/admin/audit-log")).status, 403);
          assert.equal((await c.post("/api/admin/promote", { email: "x@example.com" })).status, 403);
        }
      });

      it("an unassigned doctor cannot read or write a patient's record", async () => {
        assert.equal((await doctor.get(`/api/health-stats/${PATIENT.uid}`)).status, 403);
        assert.equal(
          (await doctor.post(`/api/health-stats/${PATIENT.uid}`, { heart_rate: 70 })).status,
          403,
        );
        assert.deepEqual((await doctor.get("/api/doctor/patients")).body, []);
      });

      it("an admin assigns the doctor; the patient is notified", async () => {
        const res = await admin.post("/api/admin/assignments", {
          specialist_id: "1",
          patient_id: PATIENT.uid,
        });
        assert.equal(res.status, 201);
        assignmentId = res.body.id;
        const again = await admin.post("/api/admin/assignments", { specialist_id: "1", patient_id: PATIENT.uid });
        assert.equal(again.status, 200, "a second assign is a no-op");
        assert.equal(again.body.id, assignmentId);

        const notes = (await patient.get("/api/notifications")).body;
        assert.ok(notes.some((n) => n.type === "assignment"));
      });

      it("the assigned doctor can read and add to the record; history is kept", async () => {
        assert.deepEqual(
          (await doctor.get("/api/doctor/patients")).body.map((p) => p.id),
          [PATIENT.uid],
        );
        assert.equal(
          (await doctor.post(`/api/health-stats/${PATIENT.uid}`, { heart_rate: 72, weight: 80 })).status,
          200,
        );
        assert.equal((await doctor.post(`/api/health-stats/${PATIENT.uid}`, { heart_rate: 75 })).status, 200);
        const latest = await doctor.get(`/api/health-stats/${PATIENT.uid}`);
        assert.equal(Number(latest.body.heart_rate), 75);
        assert.equal(Number(latest.body.weight), 80, "unchanged fields carry forward");
        const history = await doctor.get(`/api/patients/${PATIENT.uid}/records`);
        assert.equal(history.body.length, 2);
      });

      it("the patient reads their own record; other patients cannot", async () => {
        assert.equal((await patient.get(`/api/health-stats/${PATIENT.uid}`)).status, 200);
        assert.equal((await other.get(`/api/health-stats/${PATIENT.uid}`)).status, 403);
        assert.equal((await patient.post(`/api/health-stats/${PATIENT.uid}`, { heart_rate: 1 })).status, 403);
      });

      it("admins can view records read-only, by default", async () => {
        assert.equal((await admin.get(`/api/health-stats/${PATIENT.uid}`)).status, 200);
        assert.equal((await admin.post(`/api/health-stats/${PATIENT.uid}`, { heart_rate: 1 })).status, 403);
      });

      it("record access and changes are in the audit log", async () => {
        const log = (await admin.get("/api/admin/audit-log")).body;
        const actions = log.map((e) => e.action);
        for (const action of ["auth.login", "assignment.create", "record.write", "record.read"]) {
          assert.ok(actions.includes(action), `missing ${action}`);
        }
        const write = log.find((e) => e.action === "record.write");
        assert.equal(write.actor_email, DOCTOR.email);
        assert.equal(write.resource_id, PATIENT.uid);
      });

      it("ending the assignment removes the doctor's access", async () => {
        const res = await admin.post(`/api/admin/assignments/${assignmentId}/end`);
        assert.equal(res.status, 200);
        assert.equal((await doctor.get(`/api/health-stats/${PATIENT.uid}`)).status, 403);
        const history = (await admin.get("/api/admin/assignments")).body;
        assert.ok(history.some((a) => a.id === assignmentId && a.status === "ended"));
      });

      it("an admin can register a patient, claimed at their first verified sign-in", async () => {
        const res = await admin.post("/api/admin/patients", {
          email: "newpatient@example.com",
          displayName: "New Patient",
          phoneNumber: "+15550001",
        });
        assert.equal(res.status, 201);
        assert.equal((await admin.post("/api/admin/patients", { email: "newpatient@example.com" })).status, 409);
        const c = createClient(base, keys);
        await c.login({ uid: "new-patient", email: "newpatient@example.com" });
        const profile = await c.get("/api/user/profile");
        assert.equal(profile.body.displayName, "New Patient");
        assert.equal(profile.body.phoneNumber, "+15550001");
      });
    });

    // ---- appointments ----------------------------------------------------

    describe("appointments", () => {
      it("rejects a booking whose end time precedes its start", async () => {
        const res = await book(patient, "15:00", "14:00");
        assert.equal(res.status, 400);
        assert.match(res.body.error, /after start/i);
      });

      it("rejects a booking outside the offered slot", async () => {
        const res = await book(patient, "03:00", "04:00");
        assert.equal(res.status, 400);
        assert.match(res.body.error, /outside the available slot/i);
      });

      it("12 identical concurrent bookings produce exactly one appointment", async () => {
        const before = (await allAppointments()).length;
        const responses = await Promise.all(Array.from({ length: 12 }, () => book(patient, "12:00", "13:00")));
        const codes = responses.map((r) => r.status);
        assert.equal(codes.filter((c) => c === 200).length, 1, `exactly one booking may win, got ${codes.join(",")}`);
        assert.equal(codes.filter((c) => c === 400).length, 11, `the rest must be overlaps, got ${codes.join(",")}`);

        const after = await allAppointments();
        assert.equal(
          after.filter((a) => a.appointment_date === DATE && a.appointment_time === "12:00").length,
          1,
        );
        assert.equal(after.length, before + 1, "no pre-existing row may be lost");
      });

      it("patients see only their own appointments", async () => {
        const mine = (await patient.get("/api/appointments")).body;
        assert.ok(mine.length >= 1);
        assert.ok(mine.every((a) => a.customer_id === PATIENT.uid));
        assert.deepEqual((await other.get("/api/appointments")).body, []);
      });

      it("a patient cannot approve their own appointment; the doctor can, and the patient is told", async () => {
        const target = (await allAppointments()).find((a) => a.appointment_time === "12:00");
        assert.equal((await patient.patch(`/api/appointments/${target.id}`, { status: "approved" })).status, 403);
        assert.equal((await other.patch(`/api/appointments/${target.id}`, { status: "rejected" })).status, 403);
        const res = await doctor.patch(`/api/appointments/${target.id}`, { status: "approved" });
        assert.equal(res.status, 200);
        assert.equal(res.body.status, "approved");
        const notes = (await patient.get("/api/notifications")).body;
        assert.ok(notes.some((n) => n.type === "appointment" && /approved/.test(n.message)));
      });

      it("the doctor's calendar lists appointments booked with them", async () => {
        const res = await doctor.get("/api/doctor/appointments");
        assert.equal(res.status, 200);
        assert.ok(res.body.some((a) => a.appointment_time === "12:00"));
        assert.equal((await patient.get("/api/doctor/appointments")).status, 403);
      });

      it("a booking made while a PATCH is in flight survives", async () => {
        const target = (await allAppointments()).find((a) => a.appointment_time === "12:00");
        const [patch, booking] = await Promise.all([
          admin.patch(`/api/appointments/${target.id}`, { notes: "bring results" }),
          book(patient, "16:00", "17:00"),
        ]);
        assert.equal(patch.status, 200);
        assert.equal(booking.status, 200);
        const list = await allAppointments();
        assert.equal(list.find((a) => String(a.id) === String(target.id)).notes, "bring results");
        assert.ok(list.some((a) => a.appointment_time === "16:00"));
      });

      it("a patient who moves an approved appointment sends it back for approval", async () => {
        const target = (await allAppointments()).find((a) => a.appointment_time === "12:00");
        const res = await patient.patch(`/api/appointments/${target.id}`, {
          appointment_time: "10:00",
          appointment_end_time: "11:00",
        });
        assert.equal(res.status, 200);
        assert.equal(res.body.status, "pending");
        const clash = await patient.patch(`/api/appointments/${target.id}`, {
          appointment_time: "16:30",
          appointment_end_time: "17:30",
        });
        assert.equal(clash.status, 400, "cannot move onto another booking");
      });

      it("approving or rejecting never creates or splits availability slots", async () => {
        const before = (await (await fetch(`${base}/api/specialists/1/slots`)).json()).length;
        const target = (await allAppointments()).find((a) => a.appointment_time === "10:00");
        await doctor.patch(`/api/appointments/${target.id}`, { status: "approved" });
        await doctor.patch(`/api/appointments/${target.id}`, { status: "rejected" });
        const afterSlots = (await (await fetch(`${base}/api/specialists/1/slots`)).json()).length;
        assert.equal(afterSlots, before);
      });

      it("a booking made while a DELETE is in flight survives", async () => {
        const target = (await allAppointments()).find((a) => a.appointment_time === "16:00");
        const [deletion, booking] = await Promise.all([
          admin.del(`/api/appointments/${target.id}`),
          book(patient, "18:00", "19:00"),
        ]);
        assert.equal(deletion.status, 200);
        assert.equal(booking.status, 200);
        const list = await allAppointments();
        assert.ok(!list.some((a) => a.appointment_time === "16:00"), "the deleted appointment must be gone");
        assert.ok(list.some((a) => a.appointment_time === "18:00"), "the concurrent booking must survive");
      });

      it("another patient cannot cancel someone else's appointment", async () => {
        const target = (await allAppointments()).find((a) => a.appointment_time === "18:00");
        assert.equal((await other.del(`/api/appointments/${target.id}`)).status, 403);
      });

      it("deleting an appointment that does not exist reports 404", async () => {
        assert.equal((await admin.del("/api/appointments/999999")).status, 404);
      });
    });
  });
}

// ---- session timing and rate limiting (short timeouts, own server) -------

describe("session expiry, renewal and login rate limiting", () => {
  let keys;
  let server;

  before(async () => {
    keys = await startKeyServer();
    server = await startServer({
      mode: "files",
      keys,
      env: { SESSION_IDLE_MINUTES: String(1.5 / 60), LOGIN_RATE_MAX: "3" }, // 1.5 s idle
    });
  });

  after(async () => {
    await server?.stop();
    await keys?.close();
  });

  it("activity renews the session; idleness expires it", async () => {
    const c = createClient(server.base, keys);
    assert.equal((await c.login(PATIENT)).res.status, 200);
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 600));
      assert.equal((await c.get("/api/session")).status, 200, `still signed in after ${(i + 1) * 0.6}s of activity`);
    }
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal((await c.get("/api/session")).status, 401);
  });

  it("limits sign-in attempts per client", async () => {
    // One login already used above; two more are allowed, then 429.
    const results = [];
    for (let i = 0; i < 3; i++) {
      results.push((await createClient(server.base, keys).login(OTHER)).res.status);
    }
    assert.deepEqual(results, [200, 200, 429]);
  });
});
