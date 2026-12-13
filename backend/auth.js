// Verifies Firebase ID tokens on the server.
//
// The browser signs in with Firebase and sends its ID token as
// `Authorization: Bearer <token>`. The token is a JWT signed by Google; this
// module checks the signature against Google's published keys and checks the
// claims Firebase documents for ID tokens (audience, issuer, expiry, subject).
// Only a token that passes is trusted, so a caller can no longer claim another
// identity by setting request headers.
//
// No extra dependency: Node's crypto verifies RS256 from the published JWKs.

import crypto from "node:crypto";

const DEFAULT_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

// Tolerance for small clock differences between Google and this server.
const CLOCK_SKEW_SECONDS = 60;
// An unknown key id triggers a refetch, but at most this often, so a stream of
// forged tokens cannot make the server hammer Google.
const MIN_REFRESH_INTERVAL_MS = 60 * 1000;

export class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = "AuthError";
  }
}

export function firebaseProjectId() {
  return (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    ""
  ).trim();
}

const jwksUrl = () => process.env.FIREBASE_JWKS_URL || DEFAULT_JWKS_URL;

let keyCache = { url: null, keys: new Map(), expiresAt: 0, fetchedAt: 0 };
let inflight = null;

async function fetchKeys(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetching signing keys failed: HTTP ${res.status}`);
  const body = await res.json();
  const keys = new Map();
  for (const jwk of body?.keys || []) {
    if (!jwk?.kid || jwk.kty !== "RSA") continue;
    keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: "jwk" }));
  }
  const maxAge = Number(
    /max-age=(\d+)/.exec(res.headers.get("cache-control") || "")?.[1] || 3600,
  );
  const now = Date.now();
  keyCache = { url, keys, expiresAt: now + maxAge * 1000, fetchedAt: now };
  return keys;
}

async function getKeys({ refresh = false } = {}) {
  const url = jwksUrl();
  const now = Date.now();
  const fresh = keyCache.url === url && now < keyCache.expiresAt;
  const mayRefresh = now - keyCache.fetchedAt >= MIN_REFRESH_INTERVAL_MS;

  if (fresh && !(refresh && mayRefresh)) return keyCache.keys;

  if (!inflight) {
    inflight = fetchKeys(url).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

function decodeSegment(segment, what) {
  try {
    return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
  } catch {
    throw new AuthError(`malformed token ${what}`);
  }
}

/**
 * Verify a Firebase ID token.
 * Resolves to { uid, email, emailVerified, claims } or throws AuthError when
 * the token is not acceptable. Other errors (e.g. keys unreachable) propagate
 * as plain Errors so the caller can answer 503 instead of 401.
 */
export async function verifyIdToken(token, { projectId = firebaseProjectId() } = {}) {
  if (!projectId) throw new Error("FIREBASE_PROJECT_ID is not configured");
  if (typeof token !== "string" || !token) throw new AuthError("missing token");

  const parts = token.split(".");
  if (parts.length !== 3) throw new AuthError("malformed token");
  const [headerB64, payloadB64, signatureB64] = parts;

  const header = decodeSegment(headerB64, "header");
  const payload = decodeSegment(payloadB64, "payload");

  if (header.alg !== "RS256") throw new AuthError("unexpected signing algorithm");
  if (typeof header.kid !== "string" || !header.kid) throw new AuthError("missing key id");

  let keys = await getKeys();
  let key = keys.get(header.kid);
  if (!key) {
    keys = await getKeys({ refresh: true });
    key = keys.get(header.kid);
  }
  if (!key) throw new AuthError("unknown signing key");

  const valid = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${headerB64}.${payloadB64}`),
    key,
    Buffer.from(signatureB64, "base64url"),
  );
  if (!valid) throw new AuthError("invalid signature");

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) throw new AuthError("wrong audience");
  if (payload.iss !== `https://securetoken.google.com/${projectId}`)
    throw new AuthError("wrong issuer");
  if (typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128)
    throw new AuthError("invalid subject");
  if (typeof payload.exp !== "number" || payload.exp <= now - CLOCK_SKEW_SECONDS)
    throw new AuthError("token expired");
  if (typeof payload.iat !== "number" || payload.iat > now + CLOCK_SKEW_SECONDS)
    throw new AuthError("token issued in the future");
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== "number" || payload.auth_time > now + CLOCK_SKEW_SECONDS)
  )
    throw new AuthError("invalid auth_time");

  return {
    uid: payload.sub,
    email: typeof payload.email === "string" ? payload.email.toLowerCase() : "",
    emailVerified: payload.email_verified === true,
    claims: payload,
  };
}

export function bearerToken(req) {
  const value = req.headers.authorization || "";
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  return match ? match[1] : null;
}

// Test seam: forget cached keys between test cases.
export function __resetKeyCacheForTests() {
  keyCache = { url: null, keys: new Map(), expiresAt: 0, fetchedAt: 0 };
  inflight = null;
}
