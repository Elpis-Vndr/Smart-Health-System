import { auth, logout as firebaseLogout } from './firebase';

// Session handling for the API.
//
// 1. The user signs in with Firebase.
// 2. startSession() sends the Firebase ID token once to POST /api/session.
// 3. The server verifies it and sets an HttpOnly session cookie, and returns a
//    CSRF token plus the user's role and permissions.
// 4. apiFetch() sends the cookie automatically and adds the CSRF token to
//    every request that changes data.
// 5. If the session has expired, apiFetch() renews it once from the current
//    Firebase sign-in and retries the request.

let csrfToken = null;
let currentUser = null;
let pending = null;
const listeners = new Set();

export class SessionError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function setSession(body) {
  csrfToken = body?.csrfToken || null;
  currentUser = body?.user || null;
  for (const fn of listeners) fn(currentUser);
}

export function onSessionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const sessionUser = () => currentUser;

export async function startSession() {
  const firebaseUser = auth.currentUser;
  if (!firebaseUser) throw new SessionError('Not signed in', 'NO_USER');
  if (!pending) {
    pending = (async () => {
      const token = await firebaseUser.getIdToken();
      const res = await fetch('/api/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSession(null);
        throw new SessionError(body.error || `Sign-in failed (HTTP ${res.status})`, body.code || res.status);
      }
      setSession(body);
      return body.user;
    })().finally(() => {
      pending = null;
    });
  }
  return pending;
}

export async function endSession() {
  try {
    await fetch('/api/session', {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
    });
  } finally {
    setSession(null);
    await firebaseLogout();
  }
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function apiFetch(url, options = {}, { retry = true } = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers || {});
  if (!SAFE.has(method) && csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const res = await fetch(url, { ...options, headers, credentials: 'same-origin' });

  // Session expired or lost (e.g. server restart): renew from the Firebase
  // sign-in once, then retry the original request with the new CSRF token.
  if (res.status === 401 && retry && auth.currentUser && url !== '/api/session') {
    try {
      await startSession();
    } catch {
      return res;
    }
    return apiFetch(url, options, { retry: false });
  }
  if (res.status === 403) {
    const body = await res.clone().json().catch(() => null);
    if (body?.code === 'ACCOUNT_DEACTIVATED') {
      setSession(null);
      await firebaseLogout();
    }
  }
  return res;
}
