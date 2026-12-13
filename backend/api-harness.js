// Shared helpers for the API tests: a stand-in for Google's signing-key
// endpoint, real RS256 Firebase-style ID tokens, and a way to boot the server
// against throwaway data (JSON files in a temp dir, or a fresh Postgres DB).
//
// Not used by the application.

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const backendDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(backendDir, "..");

export const PROJECT_ID = "smarthealth-test";

export async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

/** A local JWKS endpoint plus a signer whose tokens it vouches for. */
export async function startKeyServer() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "test-key-1";
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=3600" });
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

  // A key the server has never seen, for forged tokens.
  const rogue = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;

  function sign({
    uid,
    email,
    emailVerified = true,
    aud = PROJECT_ID,
    iss = `https://securetoken.google.com/${PROJECT_ID}`,
    expiresIn = 3600,
    alg = "RS256",
    key = privateKey,
    keyId = kid,
  }) {
    const now = Math.floor(Date.now() / 1000);
    const header = b64({ alg, kid: keyId, typ: "JWT" });
    const payload = b64({
      iss,
      aud,
      sub: uid,
      user_id: uid,
      email,
      email_verified: emailVerified,
      auth_time: now - 10,
      iat: now - 10,
      exp: now + expiresIn,
    });
    if (alg === "none") return `${header}.${payload}.`;
    const signature = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), key).toString("base64url");
    return `${header}.${payload}.${signature}`;
  }

  return {
    url: `http://127.0.0.1:${port}/keys`,
    sign,
    rogueKey: rogue,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitForHealth(baseUrl, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited with ${child.exitCode}`);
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

/**
 * Boots backend/server.js.
 *   mode "files"    -> seed JSON copied into a temp dir
 *   mode "postgres" -> a fresh database created from TEST_DATABASE_URL
 */
export async function startServer({ mode = "files", keys, env = {}, seed } = {}) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const cleanups = [];
  const extraEnv = {};

  if (mode === "files") {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "smarthealth-api-"));
    for (const entry of await fs.readdir(backendDir)) {
      if (entry.endsWith(".json")) {
        await fs.copyFile(path.join(backendDir, entry), path.join(dataDir, entry));
      }
    }
    if (seed?.files) await seed.files(dataDir);
    extraEnv.SMARTHEALTH_DATA_DIR = dataDir;
    extraEnv.USE_DATABASE = "false";
    cleanups.push(() => fs.rm(dataDir, { recursive: true, force: true }));
  } else {
    const { default: pg } = await import("pg");
    const adminUrl = process.env.TEST_DATABASE_URL;
    const dbName = `smarthealth_test_${process.pid}_${Date.now()}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = new URL(adminUrl);
    url.pathname = `/${dbName}`;
    extraEnv.USE_DATABASE = "true";
    extraEnv.DATABASE_URL = url.toString();
    // Data dir still points somewhere harmless for anything file-based.
    extraEnv.SMARTHEALTH_DATA_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "smarthealth-pg-"));
    cleanups.push(async () => {
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await c.end();
      await fs.rm(extraEnv.SMARTHEALTH_DATA_DIR, { recursive: true, force: true });
    });
  }

  const child = spawn(process.execPath, ["backend/server.js"], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      REDIS_URL: "",
      REDIS_HOST: "",
      SMTP_HOST: "",
      TWILIO_ACCOUNT_SID: "",
      FIREBASE_PROJECT_ID: PROJECT_ID,
      FIREBASE_JWKS_URL: keys.url,
      LOGIN_RATE_MAX: "1000",
      ...extraEnv,
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d;
    if (process.env.TEST_VERBOSE) process.stderr.write(`[server] ${d}`);
  });

  try {
    await waitForHealth(base, child);
  } catch (error) {
    process.stderr.write(stderr);
    throw error;
  }

  if (mode === "postgres" && seed?.postgres) {
    const { default: pg } = await import("pg");
    const c = new pg.Client({ connectionString: extraEnv.DATABASE_URL });
    await c.connect();
    await seed.postgres(c);
    await c.end();
  }

  return {
    base,
    async stop() {
      if (child.exitCode === null) {
        child.kill("SIGTERM");
        await new Promise((resolve) => child.once("exit", resolve));
      }
      for (const fn of cleanups) await fn();
    },
  };
}

/** A signed-in browser: keeps the session cookie and CSRF token. */
export function createClient(base, keys) {
  return {
    cookie: null,
    csrf: null,
    user: null,
    async login(identity, { token } = {}) {
      const res = await fetch(`${base}/api/session`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token ?? keys.sign(identity)}`,
          ...(this.cookie ? { cookie: this.cookie } : {}),
        },
      });
      const body = await res.json().catch(() => ({}));
      const setCookie = res.headers.get("set-cookie");
      if (res.ok) {
        this.rawSetCookie = setCookie;
        this.cookie = setCookie.split(";")[0];
        this.csrf = body.csrfToken;
        this.user = body.user;
      }
      return { res, body };
    },
    async request(method, urlPath, body, { csrf = this.csrf, headers = {} } = {}) {
      const res = await fetch(`${base}${urlPath}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(csrf && method !== "GET" ? { "x-csrf-token": csrf } : {}),
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = text;
      }
      return { status: res.status, body: json, headers: res.headers };
    },
    get(p, opts) {
      return this.request("GET", p, undefined, opts);
    },
    post(p, b, opts) {
      return this.request("POST", p, b ?? {}, opts);
    },
    patch(p, b, opts) {
      return this.request("PATCH", p, b ?? {}, opts);
    },
    del(p, opts) {
      return this.request("DELETE", p, undefined, opts);
    },
  };
}
