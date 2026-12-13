// Server-side sessions for the SmartHealth API.
//
// Lifecycle:
//   1. The browser signs in with Firebase.
//   2. It sends the Firebase ID token once to POST /api/session.
//   3. The server verifies the token (auth.js) and creates a NEW session with a
//      random id, returned in an HttpOnly, Secure, SameSite=Strict cookie.
//      Any session the browser already had is destroyed first, so a session id
//      planted before login can never become authenticated (fixation).
//   4. Every later request is authenticated by that cookie. Requests that
//      change data must also carry the session's CSRF token in X-CSRF-Token.
//   5. Sessions expire after IDLE minutes without use and after ABSOLUTE hours
//      regardless; activity renews the idle window. Logout deletes the session
//      on the server, and deactivating an account deletes all of its sessions.
//
// Only a SHA-256 hash of each session id is stored, so a leaked store does not
// hand out live cookies.

import crypto from "node:crypto";

export const SESSION_COOKIE = "sh_session";
const IDLE_MS = Number(process.env.SESSION_IDLE_MINUTES || 30) * 60 * 1000;
const ABSOLUTE_MS = Number(process.env.SESSION_ABSOLUTE_HOURS || 8) * 60 * 60 * 1000;
// Write a renewed lastSeenAt at most this often, to avoid a store write per
// request (never less often than a quarter of the idle window).
const TOUCH_INTERVAL_MS = Math.min(60 * 1000, IDLE_MS / 4);

const hashId = (id) => crypto.createHash("sha256").update(id).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("base64url");

export function sessionConfig() {
  return { idleMs: IDLE_MS, absoluteMs: ABSOLUTE_MS };
}

export function cookieSecure() {
  // Secure is on unless explicitly turned off. Browsers accept Secure cookies
  // on http://localhost, so local development works with the default.
  return process.env.COOKIE_SECURE !== "false";
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(part.slice(idx + 1).trim());
    } catch {
      out[name] = part.slice(idx + 1).trim();
    }
  }
  return out;
}

export function sessionCookie(value, { maxAgeMs } = {}) {
  const attrs = [
    `${SESSION_COOKIE}=${value}`,
    "Path=/api",
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (cookieSecure()) attrs.push("Secure");
  if (maxAgeMs !== undefined) attrs.push(`Max-Age=${Math.max(0, Math.floor(maxAgeMs / 1000))}`);
  return attrs.join("; ");
}

export const clearedSessionCookie = () => sessionCookie("", { maxAgeMs: 0 });

function isLive(record, now) {
  return (
    record &&
    now - record.lastSeenAt < IDLE_MS &&
    now - record.createdAt < ABSOLUTE_MS
  );
}

/**
 * Session store on top of a repository's `sessions` backend (documents in
 * Redis/JSON, or the Postgres `sessions` table): see repo/documents.js and
 * repo/postgres.js.
 */
export function createSessionStore(backend) {
  const live = (record) => isLive(record, Date.now());

  async function create(identity, { replaceId } = {}) {
    if (replaceId) await backend.remove(hashId(replaceId));
    const id = randomToken();
    const now = Date.now();
    const record = {
      uid: identity.uid,
      email: identity.email,
      emailVerified: Boolean(identity.emailVerified),
      csrfToken: randomToken(),
      createdAt: now,
      lastSeenAt: now,
    };
    await backend.insert(hashId(id), record, {
      prune: (all) => {
        const next = {};
        for (const [k, v] of Object.entries(all)) if (live(v)) next[k] = v;
        return next;
      },
    });
    return { id, record };
  }

  async function get(id) {
    if (!id) return null;
    const key = hashId(id);
    const record = await backend.get(key);
    const now = Date.now();
    if (!isLive(record, now)) {
      if (record) await backend.remove(key);
      return null;
    }
    if (now - record.lastSeenAt >= TOUCH_INTERVAL_MS) {
      await backend.touch(key, now);
      record.lastSeenAt = now;
    }
    return record;
  }

  return {
    create,
    get,
    destroy: async (id) => {
      if (id) await backend.remove(hashId(id));
    },
    destroyAllFor: (uid) => backend.removeForUser(uid),
    prune: () => backend.removeExpired(live),
  };
}

export function csrfMatches(expected, given) {
  if (typeof expected !== "string" || typeof given !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Fixed-window rate limiter kept in memory, keyed by client (IP).
 * Good enough for a single instance; a multi-instance deployment should move
 * this into Redis.
 */
export function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return function check(key) {
    const now = Date.now();
    const entry = hits.get(key);
    if (!entry || now - entry.start >= windowMs) {
      hits.set(key, { start: now, count: 1 });
      if (hits.size > 10000) {
        for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k);
      }
      return { allowed: true };
    }
    entry.count += 1;
    if (entry.count > max) {
      return { allowed: false, retryAfterSeconds: Math.ceil((entry.start + windowMs - now) / 1000) };
    }
    return { allowed: true };
  };
}
