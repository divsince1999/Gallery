/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Prisma } = require("@prisma/client");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const FILE = { name: "private-original.jpg", size: 1024, type: "image/jpeg" };
const KEY = "events/" + EVENT + "/originals/" + PHOTO;
const SENSITIVE = "postgresql://private.invalid/secret";
const URL = "https://offline.invalid/put?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match";
const TEMPORARY = "TEMPORARY_REGISTRATION_FAILURE";
const UNKNOWN = "UNKNOWN_REGISTRATION_FAILURE";
const known = (code, meta) => new Prisma.PrismaClientKnownRequestError(SENSITIVE, {
  code, meta, clientVersion: "offline",
});
const init = (code) => new Prisma.PrismaClientInitializationError(SENSITIVE, "offline", code);
const PHOTO_ROW = { id: PHOTO, eventId: EVENT, fileName: FILE.name, fileSize: BigInt(FILE.size),
  mimeType: FILE.type, status: "PENDING", originalKey: null };
const NOT_FOUND_REASON = "Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting.";

function fixture(fail, { initialPhoto, elapsedAt = {}, blocked = false, photographerStatus = "ACTIVE",
  eventOwner = ACCOUNT, signedUrl = URL } = {}) {
  let photos = new Map(initialPhoto ? [[initialPhoto.id, { ...initialPhoto }]] : []);
  let created = 0;
  let clock = 100;
  let ids = 0;
  let eventLock = Promise.resolve();
  const stages = [];
  const transactions = [];
  function reached(stage, trace) {
    stages.push(stage);
    trace?.push(stage);
    clock += elapsedAt[stage] ?? 7;
    const error = fail?.(stage);
    if (error) throw error;
  }
  function byIdentity(eventId, fileName, fileSize) {
    return [...photos.values()].filter((photo) =>
      photo.eventId === eventId && photo.fileName === fileName && photo.fileSize === fileSize);
  }
  const h = harness({
    "node:crypto": { randomUUID: () => PHOTO.slice(0, -4) + (0x2222 + ids++).toString(16) },
    "src/lib/db.ts": { prisma: { async $transaction(run, options) {
      assert.deepEqual({ ...options }, { maxWait: 5000, timeout: 15000 });
      const trace = [];
      transactions.push(trace);
      reached("start", trace);
      let release, before, beforeCreated;
      function underEventLock(stage) {
        assert.ok(before, "Registration touches photo identity only after locking the event");
        reached(stage, trace);
      }
      const tx = {
        async $queryRaw(sql, ...params) {
          const statement = sql.join("?").replace(/\s+/g, " ").trim();
          if (statement.startsWith('INSERT INTO "Photo"')) {
            underEventLock("insert");
            assert.match(statement, /WHERE NOT EXISTS \( SELECT 1 FROM "Photo" WHERE "eventId" = \? AND "fileName" = \? AND "fileSize" = \?/);
            assert.match(statement, /"status" IN \('PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED'\)/);
            assert.match(statement, /RETURNING "id", "originalKey"/);
            const [id, eventId, fileName, fileSize, mimeType, originalKey] = params;
            assert.match(statement, /COUNT\(\*\) < \? AND COALESCE\(SUM\("fileSize"\), 0\) \+ \? <= \?/);
            assert.deepEqual(params.slice(6), [eventId, fileName, fileSize, 3000, fileSize, 10000000000n, eventId]);
            assert.equal(eventId, EVENT);
            assert.equal(originalKey, "events/" + eventId + "/originals/" + id);
            if (byIdentity(eventId, fileName, fileSize).length) return [];
            created++;
            photos.set(id, { id, eventId, fileName, fileSize, mimeType, originalKey, status: "PENDING" });
            return [{ id, originalKey }];
          }
          assert.match(statement, /FOR UPDATE$/);
          if (statement.includes('FROM "Photographer"')) {
            reached("lockPhotographer", trace);
            assert.deepEqual(params, [ACCOUNT, 0]);
            return [{ status: photographerStatus }];
          }
          assert.match(statement, /FROM "Event"/);
          assert.deepEqual(trace, ["start", "lockPhotographer"]);
          assert.deepEqual(params, [EVENT]);
          reached("lockEvent", trace);
          // Simulate serialization at the event row, allowing both callers to
          // enter their transactions before either reaches the photo insert.
          const wait = eventLock;
          eventLock = new Promise((resolve) => { release = resolve; });
          await wait;
          before = new Map(photos);
          beforeCreated = created;
          return [{ photographerId: eventOwner, isBlocked: blocked }];
        },
        $executeRaw: forbidden,
        photo: {
          async findMany({ where }) {
            underEventLock("readIdentity");
            return byIdentity(where.eventId, where.fileName, where.fileSize);
          },
          async findUnique({ where }) {
            underEventLock("readPhoto");
            return photos.get(where.id) ?? null;
          },
          async update({ where, data }) {
            underEventLock("updateKey");
            assert.equal(data.originalKey, "events/" + EVENT + "/originals/" + where.id);
            photos.set(where.id, { ...photos.get(where.id), originalKey: data.originalKey });
          },
        },
      };
      try {
        let result;
        try { result = await run(tx); }
        catch (error) {
          if (before) { photos = before; created = beforeCreated; }
          throw error;
        }
        // A failure here models a committed transaction with a lost acknowledgment.
        reached("commit", trace);
        return result;
      } finally {
        release?.();
      }
    } } },
    "src/lib/auth-guards.ts": { AuthError: class extends Error {}, async requireActivePhotographer() {
      reached("auth");
      return { id: ACCOUNT, sessionRevision: 0 };
    } },
    "@aws-sdk/s3-request-presigner": { async getSignedUrl(_client, command, options) {
      reached("sign");
      assert.equal(command.input.IfNoneMatch, "*");
      assert.equal(options.expiresIn, 900);
      assert.ok(options.signableHeaders.has("if-none-match") && options.signableHeaders.has("content-type"));
      return signedUrl;
    } },
  }, {}, { Date: { now: () => clock } });
  const { generateUploadUrl } = h.load("src/app/dashboard/events/[id]/actions.ts");
  return {
    run: (id, file = FILE) => generateUploadUrl(EVENT, file, id),
    stages,
    transactions,
    logs: h.logs,
    state: () => ({ created, pending: photos.values().next().value, photos: [...photos.values()] }),
  };
}

test("new registration inserts and signs under the parent locks with exactly three transaction statements", async () => {
  const s = fixture();
  const result = await s.run();
  assert.equal(result.code, "PUT_REQUIRED");
  assert.equal(result.photoId, PHOTO);
  assert.equal(result.headers["If-None-Match"], "*");
  assert.equal(result.headers["Content-Type"], FILE.type);
  assert.equal(s.state().created, 1);
  assert.deepEqual(s.state().pending, { ...PHOTO_ROW, originalKey: KEY });
  assert.deepEqual(s.stages, ["auth", "start", "lockPhotographer", "lockEvent", "insert", "sign", "commit"]);
});

test("concurrent identical registrations reuse one pending photo and original key", async () => {
  const s = fixture();
  const results = await Promise.all([s.run(), s.run()]);
  assert.deepEqual(results.map((result) => [result.code, result.photoId]), [["PUT_REQUIRED", PHOTO], ["PUT_REQUIRED", PHOTO]]);
  assert.deepEqual(s.state().photos, [{ ...PHOTO_ROW, originalKey: KEY }]);
  assert.deepEqual(s.transactions, [
    ["start", "lockPhotographer", "lockEvent", "insert", "commit"],
    ["start", "lockPhotographer", "lockEvent", "insert", "readIdentity", "commit"],
  ]);
});

test("concurrent registrations with different sizes in the same event keep independent identities", async () => {
  const s = fixture();
  const results = await Promise.all([s.run(), s.run(undefined, { ...FILE, size: FILE.size + 1 })]);
  assert.deepEqual(results.map((result) => result.code), ["PUT_REQUIRED", "PUT_REQUIRED"]);
  assert.notEqual(results[0].photoId, results[1].photoId);
  assert.equal(s.state().created, 2);
  assert.equal(new Set(s.state().photos.map((row) => row.originalKey)).size, 2);
  assert.deepEqual(s.transactions, Array.from({ length: 2 }, () => ["start", "lockPhotographer", "lockEvent", "insert", "commit"]));
});

test("verified duplicates and explicit retries preserve identity, access checks and statement counts", async () => {
  const ready = fixture(undefined, { initialPhoto: { ...PHOTO_ROW, status: "READY", originalKey: KEY } });
  assert.equal((await ready.run()).code, "DUPLICATE");
  assert.equal((await ready.run(PHOTO)).code, "ALREADY_VERIFIED");
  assert.equal((await ready.run(PHOTO, { ...FILE, type: "image/png" })).code, "RETRY_METADATA_MISMATCH");
  assert.equal(ready.stages.includes("sign"), false);
  assert.equal(ready.state().pending.originalKey, KEY);
  assert.deepEqual(ready.transactions, [
    ["start", "lockPhotographer", "lockEvent", "insert", "readIdentity", "commit"],
    ["start", "lockPhotographer", "lockEvent", "readPhoto", "commit"],
    ["start", "lockPhotographer", "lockEvent", "readPhoto", "commit"],
  ]);
  const legacy = fixture(undefined, { initialPhoto: PHOTO_ROW });
  assert.equal((await legacy.run(PHOTO)).photoId, PHOTO);
  assert.equal(legacy.state().pending.originalKey, KEY);
  assert.deepEqual(legacy.transactions[0], ["start", "lockPhotographer", "lockEvent", "readPhoto", "updateKey", "commit"]);
  for (const options of [{ photographerStatus: "SUSPENDED" }, { blocked: true }, { eventOwner: "other" }]) {
    const restricted = fixture(undefined, options);
    assert.equal((await restricted.run()).code, "OPERATION_RESTRICTED");
    assert.deepEqual(restricted.transactions[0], options.photographerStatus
      ? ["start", "lockPhotographer", "commit"]
      : ["start", "lockPhotographer", "lockEvent", "commit"]);
    assert.equal(restricted.state().created, 0);
    assert.equal(restricted.stages.includes("sign"), false);
  }
});

test("conditional signing rejection rolls back a new insert before releasing the locks", async () => {
  const s = fixture(undefined, { signedUrl: "https://offline.invalid/put?X-Amz-SignedHeaders=content-type%3Bhost" });
  assert.equal((await s.run()).code, UNKNOWN);
  assert.equal(s.state().created, 0);
  assert.deepEqual(s.state().photos, []);
  assert.deepEqual(s.stages, ["auth", "start", "lockPhotographer", "lockEvent", "insert", "sign"]);
});

test("registration retries only recognized database availability, timeouts and contention", async () => {
  for (const [point, error, code, category, stage, state] of [
    ["auth", init("P1001"), "P1001", "database_connection", "authenticate"],
    ["start", known("P2024"), "P2024", "pool_timeout", "start_transaction"],
    ["start", known("P2028", { error: "Unable to start a transaction in the given time." }),
      "P2028", "transaction_start_timeout", "start_transaction"],
    ["commit", known("P2028", { error: "Commit cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms" }),
      "P2028", "transaction_expired", "commit"],
    ["lockEvent", known("P1002"), "P1002", "database_timeout", "lock_event"],
    ["lockEvent", known("P2010", { code: "55P03", message: SENSITIVE }), "P2010", "database_contention", "lock_event", "55P03"],
    ["lockPhotographer", known("P2010", { code: "40P01" }), "P2010", "database_contention", "lock_photographer", "40P01"],
    ["insert", known("P2010", { code: "40001" }), "P2010", "database_contention", "insert_pending", "40001"],
    ["insert", known("P2034"), "P2034", "database_contention", "insert_pending"],
    ["updateKey", known("P1008"), "P1008", "database_timeout", "assign_original_key"],
    ["commit", known("P1017"), "P1017", "database_connection", "commit"],
  ]) {
    const s = fixture((at) => at === point ? error : undefined,
      { initialPhoto: point === "updateKey" ? PHOTO_ROW : undefined });
    const result = await s.run();
    assert.deepEqual({ success: result.success, code: result.code }, { success: false, code: TEMPORARY });
    assert.equal(s.logs.length, 1);
    assert.equal(s.logs[0].length, 1);
    const log = JSON.parse(s.logs[0][0]);
    assert.equal(log.source, "upload-registration");
    assert.equal(log.category, category);
    assert.equal(log.stage, stage);
    assert.equal(log.prismaCode, code);
    assert.equal(log.sqlState, state);
    assert.equal(log.eventId, point === "auth" ? undefined : EVENT);
    assert.ok(log.elapsedMs >= log.stageMs && log.stageMs > 0);
    assert.equal(log.transactionAcquireMs, ["auth", "start"].includes(point) ? undefined : 7);
    assert.equal(log.retryable, true);
    assert.doesNotMatch(s.logs[0][0] + JSON.stringify(result), /postgresql|private-original|offline\.invalid/i);
  }
});

test("bad configuration, unknown transaction errors and signer failures remain non-retryable", async () => {
  for (const [point, error, category, stage] of [
    ["auth", init("P1000"), "database_error", "authenticate"],
    ["start", init("P1012"), "database_error", "start_transaction"],
    ["lockPhotographer", known("P2028", { error: "Transaction not found." }), "database_error", "lock_photographer"],
    ["insert", known("P2010", { code: "42601" }), "database_error", "insert_pending"],
    ["readIdentity", Object.assign(new Error(SENSITIVE), { code: "P1017" }), "unexpected_error", "read_photo"],
    ["sign", new Error(URL), "signing_error", "sign"],
  ]) {
    const s = fixture((at) => at === point ? error : undefined,
      { initialPhoto: point === "readIdentity" ? PHOTO_ROW : undefined });
    assert.equal((await s.run()).code, UNKNOWN);
    assert.equal(s.state().created, 0);
    const log = JSON.parse(s.logs[0][0]);
    assert.equal(log.category, category);
    assert.equal(log.stage, stage);
    assert.equal(log.retryable, false);
    assert.doesNotMatch(s.logs[0][0], /postgresql|private-original|offline\.invalid/i);
  }
});

test("Prisma 5.22 transaction-not-found is retryable only at the current transaction deadline", async () => {
  // Shape captured from the installed engine's raw-query rejection. The
  // longer formatted message includes invocation context outside meta.error.
  const error = new Prisma.PrismaClientKnownRequestError(
    "Invalid `prisma.$executeRaw()` invocation: Transaction API error: " + NOT_FOUND_REASON,
    { code: "P2028", clientVersion: "5.22.0", meta: { error: NOT_FOUND_REASON } },
  );
  for (const [stage, delay, code, category] of [
    ["lockEvent", 15001, TEMPORARY, "transaction_not_found_at_deadline"],
    ["insert", 15001, TEMPORARY, "transaction_not_found_at_deadline"],
    ["lockEvent", 100, UNKNOWN, "database_error"],
    ["start", 15001, UNKNOWN, "database_error"],
  ]) {
    const s = fixture((at) => at === stage ? error : undefined, { elapsedAt: { [stage]: delay } });
    assert.equal((await s.run()).code, code);
    assert.equal(JSON.parse(s.logs[0][0]).category, category);
    assert.doesNotMatch(s.logs[0][0], /Transaction ID|Invalid .*invocation/);
    assert.equal(s.state().created, 0);
  }
});

test("a closed transaction for a non-expiry reason remains permanent even after the deadline", async () => {
  const reason = "Transaction already closed: A query cannot be executed on a committed transaction";
  const s = fixture((stage) => stage === "lockEvent" ? known("P2028", { error: reason }) : undefined,
    { elapsedAt: { lockEvent: 15001 } });
  assert.equal((await s.run()).code, UNKNOWN);
  assert.equal(JSON.parse(s.logs[0][0]).retryable, false);
});

test("retry after ambiguous commit reuses the same PENDING row, original key and locked identity", async () => {
  let first = true;
  const s = fixture((stage) => {
    if (stage !== "commit" || !first) return;
    first = false;
    return known("P1017");
  });
  assert.equal((await s.run()).code, TEMPORARY);
  assert.equal(s.state().pending.originalKey, KEY);
  const result = await s.run();
  assert.equal(result.code, "PUT_REQUIRED");
  assert.equal(result.photoId, PHOTO);
  assert.equal(s.state().created, 1);
  assert.equal(s.state().pending.originalKey, KEY);
  assert.deepEqual(s.stages, ["auth", "start", "lockPhotographer", "lockEvent", "insert", "sign", "commit",
    "auth", "start", "lockPhotographer", "lockEvent", "insert", "readIdentity", "sign", "commit"]);
  assert.equal((await s.run(PHOTO)).photoId, PHOTO);
  assert.equal(s.state().created, 1);
});
