// Tests for the storage layer: the Redis/file backends and the atomic
// read-modify-write primitive that appointment writes depend on.
//
// The Redis path is exercised against a stub that implements the same contract
// as CAS_SCRIPT (GET, compare, SET only when unchanged), so the retry logic is
// covered without needing a live server. No test here touches the committed
// JSON files: each one works in its own temp directory.
//
// Run with: npm test

import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  __setClientForTests,
  mutateJson,
  readJson,
  storageStatus,
  writeJson,
} from "./store.js";

const tempDirs = [];

const tempDir = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "smarthealth-store-"));
  tempDirs.push(dir);
  return dir;
};

const fileIn = async (dir, name, contents) => {
  const file = path.join(dir, name);
  await fs.writeFile(file, JSON.stringify(contents));
  return file;
};

const keyFor = (file) => `smarthealth:${path.basename(file)}`;

/**
 * Stub redis client. `injectConflicts` makes the first N compare-and-set calls
 * fail after someone else writes, which is exactly what a concurrent booking
 * does between our read and our write.
 */
function redisStub({ initial = [], injectConflicts = 0 } = {}) {
  const mem = new Map();
  const stats = { evals: 0, conflicts: 0, sets: 0 };
  let pendingConflicts = injectConflicts;

  const stub = {
    get: async (key) => (mem.has(key) ? mem.get(key) : null),
    set: async (key, value) => {
      stats.sets++;
      mem.set(key, value);
      return "OK";
    },
    eval: async (_script, { keys, arguments: args }) => {
      stats.evals++;
      const [expected, next] = args;
      const current = mem.get(keys[0]) ?? "";

      if (pendingConflicts > 0) {
        pendingConflicts--;
        // A competing writer lands between our read and our SET.
        const list = JSON.parse(current || "[]");
        list.push({ id: "concurrent", appointment_time: "concurrent" });
        mem.set(keys[0], JSON.stringify(list));
        stats.conflicts++;
        return [0, mem.get(keys[0])];
      }

      if (current !== expected) {
        stats.conflicts++;
        return [0, current];
      }
      mem.set(keys[0], next);
      return [1, next];
    },
  };

  if (initial.length) mem.set("__seed__", JSON.stringify(initial));
  return { stub, mem, stats };
}

after(async () => {
  __setClientForTests(null);
  await Promise.all(
    tempDirs.map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

// ---------------------------------------------------------------------------
// File backend
// ---------------------------------------------------------------------------

test("file backend: reads the document next to the code", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "specialists.json", [{ id: "1", name: "A" }]);

  assert.deepEqual(await readJson(file, []), [{ id: "1", name: "A" }]);
});

test("file backend: missing document falls back to the given value", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = path.join(dir, "nope.json");

  assert.deepEqual(await readJson(file, ["fallback"]), ["fallback"]);
});

test("file backend: writes are visible to the next read", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);

  await writeJson(file, [{ id: "1" }]);
  assert.deepEqual(await readJson(file, []), [{ id: "1" }]);
});

test("file backend: 25 concurrent mutations lose no updates", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);

  const N = 25;
  await Promise.all(
    Array.from({ length: N }, (_, i) =>
      mutateJson(file, [], (current) => {
        const list = Array.isArray(current) ? current : [];
        list.push({ id: String(i + 1) });
        return { write: list, result: list.length };
      }),
    ),
  );

  const stored = JSON.parse(await fs.readFile(file, "utf8"));
  assert.equal(stored.length, N, "every concurrent insert must be persisted");
  assert.equal(
    new Set(stored.map((a) => a.id)).size,
    N,
    "ids must be unique, which they cannot be if a write was lost",
  );
});

test("file backend: writes leave no temporary files behind", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);

  await mutateJson(file, [], () => ({ write: [{ id: "1" }] }));

  assert.deepEqual(await fs.readdir(dir), ["appointments.json"]);
});

// ---------------------------------------------------------------------------
// Redis backend
// ---------------------------------------------------------------------------

test("redis: first read seeds the key from the committed file", async () => {
  const dir = await tempDir();
  const seed = [{ id: "1", name: "Seeded" }];
  const file = await fileIn(dir, "specialists.json", seed);
  const { stub, mem } = redisStub();
  __setClientForTests(stub);

  assert.deepEqual(await readJson(file, []), seed);
  assert.deepEqual(JSON.parse(mem.get(keyFor(file))), seed);
});

test("redis: later reads are served from redis, not the file", async () => {
  const dir = await tempDir();
  const file = await fileIn(dir, "specialists.json", [{ id: "1" }]);
  const { stub, mem } = redisStub();
  __setClientForTests(stub);

  await readJson(file, []);
  mem.set(keyFor(file), JSON.stringify([{ id: "99", name: "FromRedis" }]));

  assert.deepEqual(await readJson(file, []), [{ id: "99", name: "FromRedis" }]);
});

test("redis: writes go to redis and leave the file untouched", async () => {
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);
  const { stub, mem } = redisStub();
  __setClientForTests(stub);

  await writeJson(file, [{ id: "1" }]);

  assert.deepEqual(JSON.parse(mem.get(keyFor(file))), [{ id: "1" }]);
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), []);
});

test("redis: a corrupt payload falls back to the file instead of crashing", async () => {
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", [{ id: "from-file" }]);
  const { stub, mem } = redisStub();
  __setClientForTests(stub);

  mem.set(keyFor(file), "{not json");

  assert.deepEqual(await readJson(file, []), [{ id: "from-file" }]);
});

test("redis: a write failure surfaces instead of being swallowed", async () => {
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);
  __setClientForTests({
    get: async () => null,
    set: async () => {
      throw new Error("connection lost");
    },
    eval: async () => {
      throw new Error("connection lost");
    },
  });

  await assert.rejects(() => writeJson(file, [{ id: "1" }]), /connection lost/);
});

test("redis: 10 concurrent mutations survive an interleaved competing write", async () => {
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);
  const { stub, mem, stats } = redisStub({ injectConflicts: 1 });
  __setClientForTests(stub);

  const N = 10;
  await Promise.all(
    Array.from({ length: N }, (_, i) =>
      mutateJson(file, [], (current) => {
        const list = Array.isArray(current) ? current : [];
        list.push({ id: `b${i}` });
        return { write: list, result: true };
      }),
    ),
  );

  const stored = JSON.parse(mem.get(keyFor(file)));
  const mine = stored.filter((a) => String(a.id).startsWith("b"));
  assert.equal(mine.length, N, "every booking must survive the CAS retry");
  assert.ok(
    stored.some((a) => a.id === "concurrent"),
    "the competing writer's booking must not be lost either",
  );
  assert.ok(stats.conflicts >= 1, "the conflict must actually have happened");
  assert.equal(stats.evals, N + stats.conflicts, "one CAS per attempt");
});

// ---------------------------------------------------------------------------
// mutateJson contract
// ---------------------------------------------------------------------------

test("mutateJson: a throwing mutator aborts without writing", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", [{ id: "keep" }]);

  await assert.rejects(
    () =>
      mutateJson(file, [], () => {
        throw new Error("abort");
      }),
    /abort/,
  );

  assert.deepEqual(await readJson(file, []), [{ id: "keep" }]);
});

test("mutateJson: returning only a result makes no change", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", [{ id: "keep" }]);

  const result = await mutateJson(file, [], () => ({ result: "noop" }));

  assert.equal(result, "noop");
  assert.deepEqual(await readJson(file, []), [{ id: "keep" }]);
});

test("mutateJson: the result is returned to the caller", async () => {
  __setClientForTests(null);
  const dir = await tempDir();
  const file = await fileIn(dir, "appointments.json", []);

  const created = await mutateJson(file, [], (current) => {
    const list = Array.isArray(current) ? current : [];
    const appointment = { id: String(list.length + 1) };
    list.push(appointment);
    return { write: list, result: appointment };
  });

  assert.deepEqual(created, { id: "1" });
});

test("storageStatus reports which backend is active", async () => {
  __setClientForTests(null);
  assert.deepEqual(storageStatus(), {
    backend: "files",
    redisConfigured: Boolean(process.env.REDIS_URL || process.env.REDIS_HOST),
  });

  __setClientForTests(redisStub().stub);
  assert.equal(storageStatus().backend, "redis");
});
