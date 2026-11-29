// Storage layer for the SmartHealth backend.
//
// Two interchangeable backends behind one API:
//
//   Redis   -> when REDIS_URL (or REDIS_HOST) is set. Survives container
//              restarts and, with a replica/volume, is the durable store.
//   JSON    -> otherwise. Reads/writes the JSON files next to this module,
//              which is how the project ran before containers existed.
//
// Both backends store whole collections as a single JSON document, matching the
// readJson/writeJson contract the server already uses everywhere. Keys are
// derived from the file name, so `specialists.json` becomes `smarthealth:specialists.json`.
//
// NOTE: Postgres (USE_DATABASE=true) is handled separately inside server.js and
// takes precedence over this module when enabled.

import fs from "fs/promises";
import path from "path";
import { createClient } from "redis";

const KEY_PREFIX = process.env.REDIS_KEY_PREFIX || "smarthealth";

let client = null;
let enabled = false;

function resolveRedisUrl() {
  if (process.env.REDIS_URL) return process.env.REDIS_URL;

  if (process.env.REDIS_HOST) {
    const port = process.env.REDIS_PORT || "6379";
    const auth = process.env.REDIS_PASSWORD ? `:${encodeURIComponent(process.env.REDIS_PASSWORD)}@` : "";
    const db = process.env.REDIS_DB ? `/${process.env.REDIS_DB}` : "";
    return `redis://${auth}${process.env.REDIS_HOST}:${port}${db}`;
  }

  return null;
}

function redactUrl(url) {
  // Never log credentials.
  return url.replace(/\/\/[^@/]*@/, "//***@");
}

export function redisUrl() {
  return resolveRedisUrl();
}

export function isRedisEnabled() {
  return enabled;
}

export function storageStatus() {
  return {
    backend: enabled ? "redis" : "files",
    redisConfigured: Boolean(resolveRedisUrl()),
  };
}

const keyFor = (filePath) => `${KEY_PREFIX}:${path.basename(filePath)}`;

async function readFromDisk(filePath, fallbackValue) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch {
    return fallbackValue;
  }
}

async function writeToDisk(filePath, data) {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf8");
}

// Write to a sibling temp file then rename, so a reader never observes a
// half-written document (rename is atomic within a filesystem).
async function writeToDiskAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), "utf8");
    await fs.rename(tmp, filePath);
  } catch (error) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

// Serialises mutations per file. Only needed for the JSON backend (a single
// process is the only writer); Redis uses a server-side CAS instead.
const fileLocks = new Map();

function withFileLock(key, fn) {
  const previous = fileLocks.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);
  fileLocks.set(
    key,
    run.then(
      () => {},
      () => {},
    ),
  );
  return run;
}

export async function connect({ logger = console } = {}) {
  const url = resolveRedisUrl();

  if (!url) {
    enabled = false;
    return false;
  }

  const c = createClient({ url });
  c.on("error", (err) => logger.error("[redis] client error:", err.message));

  // node-redis retries reconnections indefinitely by default, so a bad
  // REDIS_URL would hang startup forever instead of failing. Bound the initial
  // connection attempt; unbounded retries still apply once we are up, so a
  // transient Redis restart is survivable.
  const timeoutMs = Number(process.env.REDIS_CONNECT_TIMEOUT_MS || 10000);
  let timer;

  try {
    await Promise.race([
      c.connect(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`connection timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
    await c.ping();
  } catch (error) {
    clearTimeout(timer);
    try {
      c.disconnect();
    } catch {
      // already closed
    }
    throw error;
  }

  clearTimeout(timer);
  client = c;
  enabled = true;
  logger.log(`[redis] connected to ${redactUrl(url)}`);
  return true;
}

export async function close() {
  if (!client) return;

  const c = client;
  client = null;
  enabled = false;

  try {
    if (typeof c.quit === "function") await c.quit();
    else if (typeof c.disconnect === "function") await c.disconnect();
  } catch {
    try {
      c.disconnect?.();
    } catch {
      // already gone
    }
  }
}

export async function readJson(filePath, fallbackValue) {
  if (enabled && client) {
    const key = keyFor(filePath);

    try {
      const cached = await client.get(key);
      if (cached != null) return JSON.parse(cached);
    } catch (err) {
      // Corrupt payload or transient Redis failure: prefer serving the
      // committed data over a 500 on every read.
      console.error(`[redis] read failed for ${key}:`, err.message);
      return readFromDisk(filePath, fallbackValue);
    }

    // First boot against an empty Redis: seed from the JSON committed in the
    // repo so the app has specialists, slots, etc. instead of starting empty.
    const seed = await readFromDisk(filePath, fallbackValue);
    try {
      await client.set(key, JSON.stringify(seed));
    } catch (err) {
      console.error(`[redis] seed failed for ${key}:`, err.message);
    }
    return seed;
  }

  return readFromDisk(filePath, fallbackValue);
}

export async function writeJson(filePath, data) {
  if (enabled && client) {
    // Deliberately do not fall back to disk here: silently splitting writes
    // between Redis and ephemeral container files would hide data loss.
    await client.set(keyFor(filePath), JSON.stringify(data));
    return;
  }

  await writeToDisk(filePath, data);
}

// Compare-and-set: apply SET only when the document still equals the value the
// caller read. Returning the current value on conflict lets the caller retry
// with fresh data. Atomic inside Redis, so it holds across processes and
// instances, unlike WATCH/MULTI on a shared client connection where other
// commands can interleave between WATCH and EXEC.
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if not cur then cur = '' end
if cur ~= ARGV[1] then
  return {0, cur}
end
redis.call('SET', KEYS[1], ARGV[2])
return {1, ARGV[2]}
`;

const MUTATE_MAX_ATTEMPTS = Number(process.env.STORE_MUTATE_RETRIES || 50);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readCurrent(filePath, fallbackValue) {
  const key = keyFor(filePath);
  const raw = await client.get(key);

  if (raw == null) return { raw: "", value: await readFromDisk(filePath, fallbackValue) };

  try {
    return { raw, value: JSON.parse(raw) };
  } catch {
    // Corrupt payload: fall back to the committed data and overwrite it.
    return { raw, value: await readFromDisk(filePath, fallbackValue) };
  }
}

async function mutateRedis(filePath, fallbackValue, mutator) {
  const key = keyFor(filePath);

  for (let attempt = 1; attempt <= MUTATE_MAX_ATTEMPTS; attempt++) {
    const { raw, value } = await readCurrent(filePath, fallbackValue);

    // A thrown error from the mutator aborts the whole mutation (it is not a
    // conflict) and propagates to the caller.
    const outcome = (await mutator(value)) ?? {};
    if (outcome.write === undefined) return outcome.result;

    const nextRaw = JSON.stringify(outcome.write);
    const reply = await client.eval(CAS_SCRIPT, {
      keys: [key],
      arguments: [raw, nextRaw],
    });

    if (Number(Array.isArray(reply) ? reply[0] : reply) === 1) {
      return outcome.result;
    }

    // Someone else wrote between our read and our write: retry on fresh data.
    await sleep(2 + Math.random() * Math.min(10 * attempt, 100));
  }

  throw new Error(
    `mutateJson: gave up on ${key} after ${MUTATE_MAX_ATTEMPTS} conflicting writes`,
  );
}

/**
 * Atomic read-modify-write for one document.
 *
 * The mutator receives the current value and returns `{ write, result }` to
 * persist `write`, `{ result }` to make no change, or throws to abort. It may
 * run more than once under contention, so it must be free of side effects.
 */
export async function mutateJson(filePath, fallbackValue, mutator) {
  if (enabled && client) return mutateRedis(filePath, fallbackValue, mutator);

  return withFileLock(filePath, async () => {
    const current = await readFromDisk(filePath, fallbackValue);
    const outcome = (await mutator(current)) ?? {};
    if (outcome.write !== undefined) {
      await writeToDiskAtomic(filePath, outcome.write);
    }
    return outcome.result;
  });
}

// Test seam: allow a stub client so the Redis code path is verifiable without
// a live server. Not used by the application.
export function __setClientForTests(stub) {
  client = stub;
  enabled = Boolean(stub);
}
