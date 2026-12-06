/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Prisma } = require("@prisma/client");
const { harness } = require("./helpers/processing-loader.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const ACCOUNT = "33333333-3333-4333-8333-333333333333";
const FILE = { name: "private-original.jpg", size: 1024, type: "image/jpeg" };
const KEY = "events/" + EVENT + "/originals/" + PHOTO;
const SENSITIVE = "postgresql://private.invalid/secret";
const URL = "https://offline.invalid/put?X-Amz-SignedHeaders=content-type%3Bhost%3Bif-none-match";
const TEMPORARY = "TEMPORARY_REGISTRATION_FAILURE";
const UNKNOWN = "UNKNOWN_REGISTRATION_FAILURE";
const known = (code, meta) => new Prisma.PrismaClientKnownRequestError(SENSITIVE, {
  code, meta, clientVersion: "offline",
});
const init = (code) => new Prisma.PrismaClientInitializationError(SENSITIVE, "offline", code);
const PHOTO_ROW = { id: PHOTO, eventId: EVENT, fileName: FILE.name, fileSize: BigInt(FILE.size),
  mimeType: FILE.type, status: "PENDING", originalKey: null };
const NOT_FOUND_REASON = "Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore, or was obtained before disconnecting.";

function fixture(fail, { initialPhoto, elapsedAt = {} } = {}) {
  let pending = initialPhoto && { ...initialPhoto };
  let created = 0;
  let clock = 100;
  const stages = [];
  function reached(stage) {
    stages.push(stage);
    clock += elapsedAt[stage] ?? 7;
    const error = fail?.(stage);
    if (error) throw error;
  }
  const tx = {
    async $queryRaw(sql, ...params) {
      const statement = sql.join("?");
      if (statement.includes('INSERT INTO "Photo"')) {
        reached("insert");
        assert.match(statement, /WHERE NOT EXISTS/);
        assert.match(statement, /RETURNING "id", "originalKey"/);
        assert.deepEqual(params, [PHOTO, EVENT, FILE.name, BigInt(FILE.size), FILE.type, KEY, EVENT, FILE.name, BigInt(FILE.size)]);
        if (pending) return [];
        created++;
        pending = { ...PHOTO_ROW, originalKey: KEY };
        return [{ id: PHOTO, originalKey: KEY }];
      }
      const photographer = statement.includes('FROM "Photographer"');
      reached(photographer ? "lockPhotographer" : "lockEvent");
      return photographer ? [{ status: "ACTIVE" }] : [{ photographerId: ACCOUNT, isBlocked: false }];
    },
    async $executeRaw(sql, ...params) {
      assert.match(sql.join("?"), /pg_advisory_xact_lock/);
      reached("advisory");
      assert.equal(params[0], "upload:" + EVENT + ":" + FILE.name + ":" + FILE.size);
    },
    photo: {
      async findMany() { reached("readIdentity"); return pending ? [pending] : []; },
      async findUnique({ where }) { reached("readPhoto"); return pending?.id === where.id ? pending : null; },
      async update({ where, data }) {
        reached("updateKey");
        assert.equal(where.id, PHOTO);
        assert.equal(data.originalKey, KEY);
        pending = { ...pending, originalKey: data.originalKey };
      },
    },
  };
  const h = harness({
    "node:crypto": { randomUUID: () => PHOTO },
    "src/lib/db.ts": { prisma: { async $transaction(run, options) {
      assert.deepEqual({ ...options }, { maxWait: 5000, timeout: 15000 });
      reached("start");
      const before = pending;
      const beforeCreated = created;
      let result;
      try { result = await run(tx); }
      catch (error) { pending = before; created = beforeCreated; throw error; }
      // A failure after this point simulates a committed transaction whose
      // acknowledgement did not reach the server action.
      reached("commit");
      return result;
    } } },
    "src/lib/auth-guards.ts": { AuthError: class extends Error {}, async requireActivePhotographer() {
      reached("auth");
      return { id: ACCOUNT };
    } },
    "@aws-sdk/s3-request-presigner": { async getSignedUrl() { reached("sign"); return URL; } },
  }, {}, { Date: { now: () => clock } });
  const { generateUploadUrl } = h.load("src/app/dashboard/events/[id]/actions.ts");
  return {
    run: (id) => generateUploadUrl(EVENT, FILE, id),
    stages,
    logs: h.logs,
    state: () => ({ created, pending }),
  };
}

test("registration retries only recognized database availability, timeouts and contention", async () => {
  for (const [point, error, code, category, stage, state] of [
    ["auth", init("P1001"), "P1001", "database_connection", "authenticate"],
    ["start", known("P2024"), "P2024", "pool_timeout", "start_transaction"],
    ["start", known("P2028", { error: "Unable to start a transaction in the given time." }),
      "P2028", "transaction_start_timeout", "start_transaction"],
    ["commit", known("P2028", { error: "Commit cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms" }),
      "P2028", "transaction_expired", "commit"],
    ["lockEvent", known("P1002"), "P1002", "database_timeout", "lock_account_event"],
    ["advisory", known("P2010", { code: "55P03", message: SENSITIVE }), "P2010", "database_contention", "lock_upload_identity", "55P03"],
    ["lockPhotographer", known("P2010", { code: "40P01" }), "P2010", "database_contention", "lock_account_event", "40P01"],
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
    ["lockPhotographer", known("P2028", { error: "Transaction not found." }), "database_error", "lock_account_event"],
    ["advisory", known("P2010", { code: "42601" }), "database_error", "lock_upload_identity"],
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
    ["advisory", 15001, TEMPORARY, "transaction_not_found_at_deadline"],
    ["insert", 15001, TEMPORARY, "transaction_not_found_at_deadline"],
    ["advisory", 100, UNKNOWN, "database_error"],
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
  const s = fixture((stage) => stage === "advisory" ? known("P2028", { error: reason }) : undefined,
    { elapsedAt: { advisory: 15001 } });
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
  assert.deepEqual(s.stages, ["auth", "start", "lockPhotographer", "lockEvent", "advisory", "insert", "sign", "commit",
    "auth", "start", "lockPhotographer", "lockEvent", "advisory", "insert", "readIdentity", "sign", "commit"]);
  assert.equal((await s.run(PHOTO)).photoId, PHOTO);
  assert.equal(s.state().created, 1);
});
