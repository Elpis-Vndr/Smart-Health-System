// API tests: boots the real Express server against a throwaway copy of the
// data files and drives it over HTTP, including concurrent requests. The point
// is the appointment races: two bookings for the same time must not both win,
// and a booking made while a PATCH or DELETE is in flight must not be dropped.
//
// The server is started with SMARTHEALTH_DATA_DIR set, so nothing here reads or
// writes the committed JSON files.
//
// Run with: npm test

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(backendDir, "..");

const ADMIN = { "x-user-id": "test-admin", "x-user-email": "admin@admin.com" };
const CUSTOMER = { "x-user-id": "test-customer", "x-user-email": "customer@example.com" };

const DATE = "2026-05-05"; // a Tuesday, inside the seeded weekday slot

let child;
let base;
let dataDir;

const authHeaders = (who = CUSTOMER) => ({
  "content-type": "application/json",
  ...who,
});

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return res.json();
      lastError = `status ${res.status}`;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`server did not become healthy: ${lastError}`);
}

const readAppointments = async () =>
  JSON.parse(await fs.readFile(path.join(dataDir, "appointments.json"), "utf8"));

const book = (time, endTime, { slot = "1", date = DATE, who = CUSTOMER } = {}) =>
  fetch(`${base}/api/appointments`, {
    method: "POST",
    headers: authHeaders(who),
    body: JSON.stringify({
      specialist_id: "1",
      date,
      time,
      end_time: endTime,
      slot_id: slot,
      description: "test",
    }),
  });

describe("SmartHealth API", () => {
  before(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "smarthealth-api-"));

    // Start from the same seed data the app ships with.
    for (const entry of await fs.readdir(backendDir)) {
      if (entry.endsWith(".json")) {
        await fs.copyFile(
          path.join(backendDir, entry),
          path.join(dataDir, entry),
        );
      }
    }

    const port = await freePort();
    base = `http://127.0.0.1:${port}`;

    child = spawn(process.execPath, ["backend/server.js"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        PORT: String(port),
        SMARTHEALTH_DATA_DIR: dataDir,
        USE_DATABASE: "false",
        REDIS_URL: "",
        REDIS_HOST: "",
        SMTP_HOST: "",
        TWILIO_ACCOUNT_SID: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));

    await waitForHealth(base);
  });

  after(async () => {
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      await new Promise((resolve) => child.once("exit", resolve));
    }
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
  });

  it("health reports the file backend", async () => {
    const body = await waitForHealth(base);
    assert.equal(body.ok, true);
    assert.equal(body.backend, "files");
  });

  it("serves the seeded specialists", async () => {
    const res = await fetch(`${base}/api/specialists`);
    assert.equal(res.status, 200);
    const specialists = await res.json();
    assert.ok(specialists.length >= 1);
  });

  it("rejects requests without an identity", async () => {
    const res = await fetch(`${base}/api/appointments`, {
      headers: { "content-type": "application/json" },
    });
    assert.equal(res.status, 401);
  });

  it("rejects a booking whose end time precedes its start", async () => {
    const res = await book("15:00", "14:00");
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /after start/i);
  });

  it("rejects a booking outside the offered slot", async () => {
    const res = await book("03:00", "04:00");
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /outside the available slot/i);
  });

  it("12 identical concurrent bookings produce exactly one appointment", async () => {
    const before = (await readAppointments()).length;

    const responses = await Promise.all(
      Array.from({ length: 12 }, () => book("12:00", "13:00")),
    );
    const codes = responses.map((r) => r.status);

    assert.equal(
      codes.filter((c) => c === 200).length,
      1,
      `exactly one booking may win, got ${codes.join(",")}`,
    );
    assert.equal(
      codes.filter((c) => c === 400).length,
      11,
      `the rest must be rejected as overlaps, got ${codes.join(",")}`,
    );

    const after = await readAppointments();
    const forSlot = after.filter(
      (a) => a.appointment_date === DATE && a.appointment_time === "12:00",
    );
    assert.equal(forSlot.length, 1, "exactly one row may be persisted");
    assert.equal(after.length, before + 1, "no pre-existing row may be lost");
  });

  it("a booking made while a PATCH is in flight survives", async () => {
    const target = (await readAppointments()).find(
      (a) => a.appointment_date === DATE && a.appointment_time === "12:00",
    );
    assert.ok(target, "the earlier test must have created this appointment");

    const [patch, booking] = await Promise.all([
      fetch(`${base}/api/appointments/${target.id}`, {
        method: "PATCH",
        headers: authHeaders(ADMIN),
        body: JSON.stringify({ status: "approved" }),
      }),
      book("16:00", "17:00"),
    ]);

    assert.equal(patch.status, 200);
    assert.equal(booking.status, 200);

    const appointments = await readAppointments();
    const patched = appointments.find(
      (a) => String(a.id) === String(target.id),
    );
    assert.equal(patched.status, "approved", "the PATCH must persist");
    assert.ok(
      appointments.some(
        (a) => a.appointment_date === DATE && a.appointment_time === "16:00",
      ),
      "the concurrent booking must not be overwritten by the PATCH write",
    );
  });

  it("refuses a status change from a customer who does not own the appointment", async () => {
    const target = (await readAppointments()).find(
      (a) => a.appointment_date === DATE && a.appointment_time === "12:00",
    );

    const res = await fetch(`${base}/api/appointments/${target.id}`, {
      method: "PATCH",
      headers: authHeaders({
        "x-user-id": "someone-else",
        "x-user-email": "someone@example.com",
      }),
      body: JSON.stringify({ status: "rejected" }),
    });

    assert.equal(res.status, 403);
  });

  it("a booking made while a DELETE is in flight survives", async () => {
    const target = (await readAppointments()).find(
      (a) => a.appointment_date === DATE && a.appointment_time === "16:00",
    );
    assert.ok(target, "the earlier test must have created this appointment");

    const [deletion, booking] = await Promise.all([
      fetch(`${base}/api/appointments/${target.id}`, {
        method: "DELETE",
        headers: authHeaders(ADMIN),
      }),
      book("18:00", "19:00"),
    ]);

    assert.equal(deletion.status, 200);
    assert.equal(booking.status, 200);

    const appointments = await readAppointments();
    // Key on the slot, not the id: ids are max+1, so the concurrent booking can
    // legitimately reuse the deleted row's id.
    assert.ok(
      !appointments.some(
        (a) => a.appointment_date === DATE && a.appointment_time === "16:00",
      ),
      "the deleted appointment must be gone",
    );
    assert.ok(
      appointments.some(
        (a) => a.appointment_date === DATE && a.appointment_time === "18:00",
      ),
      "the concurrent booking must not be dropped by the DELETE write",
    );
  });

  it("deleting an appointment that does not exist reports 404", async () => {
    const res = await fetch(`${base}/api/appointments/999999`, {
      method: "DELETE",
      headers: authHeaders(ADMIN),
    });
    assert.equal(res.status, 404);
  });
});
