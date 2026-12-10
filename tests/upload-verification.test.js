/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Prisma } = require("@prisma/client");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
const KEY = `events/${EVENT}/originals/${PHOTO}`;
const FILE = { name: "original.jpg", size: 1024, type: "image/jpeg" };
const HEAD = { ContentLength: FILE.size, ContentType: FILE.type };
const ACTIONS = "src/app/dashboard/events/[id]/actions.ts";
const RESTRICTED = "OPERATION_RESTRICTED";

test("revocation prevents verification before HEAD and again after a HEAD started with a live session", async () => {
  const revoked = setup({ accountRevision: 1 });
  assert.equal((await revoked.verifyUpload(PHOTO)).code, RESTRICTED);
  assert.equal(revoked.observer.heads, 0);
  assert.equal((await revoked.generateUploadUrl(EVENT,FILE,PHOTO)).code, RESTRICTED);
  const inFlight = setup({ head: async () => { inFlight.observer.lockRevision = 1; return HEAD; } });
  assert.equal((await inFlight.verifyUpload(PHOTO)).code, RESTRICTED);
  assert.equal(inFlight.observer.updates, 0);
});

function setup({ photo: overrides, accountId = OWNER, blocked = false, signedIn = true, accountStatus = "ACTIVE",
  accountRole = "PHOTOGRAPHER", sessionRevision = 0, accountRevision = 0, head = async () => HEAD, lookupFailure, forceZeroRows = false,
  transactionFailure, globals } = {}) {
  const photo = {
    id: PHOTO, eventId: EVENT, originalKey: KEY, fileName: FILE.name, fileSize: BigInt(FILE.size),
    mimeType: FILE.type, status: "PENDING", processingAttempts: 0, webKey: null, thumbKey: null,
    ...overrides,
  };
  const event = { photographerId: OWNER, isBlocked: blocked };
  const observer = { steps: [], statements: [], heads: 0, ticks: 0, signs: 0, updates: 0, lockStatus: accountStatus, lockRevision: accountRevision };
  let locked = false;
  let tail = Promise.resolve();
  const tx = {
    async $queryRaw(parts, ...params) {
      assert.equal(locked, true);
      const sql = parts.join("?");
      if (sql.includes('FROM "Photographer"')) {
        observer.statements.push("lock photographer");
        observer.steps.push("photographer lock");
        assert.deepEqual(params, [accountId, sessionRevision]);
        return observer.lockRevision === sessionRevision ? [{ status: observer.lockStatus }] : [];
      }
      assert.match(sql, /FROM "Event"/);
      observer.statements.push("lock event");
      observer.steps.push("event lock");
      transactionFailure?.("lock");
      return [event];
    },
    $executeRaw: forbidden,
    photo: {
      findUnique: async ({ where, select }) => {
        observer.statements.push("read photo under lock");
        assert.equal(locked, true);
        if (select) assert.deepEqual(Object.keys(select).sort(),
          ["eventId", "fileName", "fileSize", "mimeType", "originalKey", "processingAttempts", "status"]);
        return where.id === PHOTO ? { ...photo } : null;
      },
      async updateMany({ where, data }) {
        observer.statements.push("guarded UPDATE");
        assert.equal(locked, true);
        assert.equal(where.id, PHOTO);
        assert.equal(where.eventId, EVENT);
        assert.equal(where.status, "PENDING");
        assert.deepEqual(Object.keys(where).sort(), ["eventId", "fileName", "fileSize", "id", "mimeType", "originalKey", "status"]);
        assert.deepEqual({ ...data }, { status: "UPLOADED" });
        if (forceZeroRows || !Object.entries(where).every(([field, expected]) => photo[field] === expected)) return { count: 0 };
        photo.status = data.status;
        observer.updates++;
        observer.steps.push("transition");
        return { count: 1 };
      },
      async update({ where, data }) {
        assert.equal(where.id, PHOTO);
        assert.equal(data.originalKey, KEY);
        observer.updates++;
        return photo;
      },
    },
  };
  const db = {
    photographer: { findUnique: async () => ({ id: accountId, role: accountRole, status: accountStatus, sessionRevision: accountRevision }) },
    photo: { findUnique: forbidden },
    async $queryRaw(parts, ...bindings) {
      assert.equal(locked, false);
      observer.statements.push("scoped lookup");
      const query = Prisma.sql(parts, ...bindings);
      assert.deepEqual(query.values, [PHOTO, accountId, "PHOTOGRAPHER", "ADMIN", sessionRevision]);
      assert.match(query.sql, /JOIN "Event" e ON e\."id" = p\."eventId"\s+JOIN "Photographer" ph ON ph\."id" = e\."photographerId"/);
      assert.match(query.sql, /p\."id" = \? AND ph\."id" = \?\s+AND ph\."status" = 'ACTIVE' AND ph\."role" IN \(\?,\?\)\s+AND ph\."sessionRevision" = \?\s+AND NOT e\."isBlocked"/);
      assert.doesNotMatch(query.sql, /email|password|SELECT \*/i);
      if (lookupFailure) throw lookupFailure;
      return photo.eventId === EVENT && accountId === event.photographerId && !event.isBlocked && accountStatus === "ACTIVE" &&
        ["PHOTOGRAPHER", "ADMIN"].includes(accountRole) && accountRevision === sessionRevision ? [{ ...photo }] : [];
    },
    $transaction(work, options) {
      assert.deepEqual({ ...options }, { maxWait: 5000, timeout: 15000 });
      const task = tail.then(async () => {
        transactionFailure?.("start");
        locked = true;
        try {
          const result = await work(tx);
          observer.steps.push("commit");
          transactionFailure?.("committed");
          return result;
        } finally {
          locked = false;
        }
      });
      tail = task.catch(() => {});
      return task;
    },
  };
  const h = harness({
    "src/lib/db.ts": { prisma: db },
    "src/lib/auth.ts": { authOptions: {} },
    "next-auth": { getServerSession: async () => signedIn ? { user: { id: accountId, sessionRevision } } : null },
    "src/lib/r2.ts": { R2_BUCKET_NAME: "offline-originals", r2Client: {
      async send(command, { abortSignal }) {
        assert.equal(locked, false);
        assert.equal(command.kind, "HeadObjectCommand");
        assert.equal(command.input.Key, KEY);
        observer.heads++;
        observer.steps.push("head");
        return head({ event, photo, observer, abortSignal });
      },
    } },
    "@aws-sdk/s3-request-presigner": {
      async getSignedUrl(_client, command, options) {
        assert.equal(command.kind, "PutObjectCommand");
        assert.equal(command.input.Key, KEY);
        assert.equal(command.input.ContentType, FILE.type);
        assert.equal(command.input.IfNoneMatch, "*");
        assert.equal(options.expiresIn, 900);
        observer.signs++;
        return "https://offline.invalid/put?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match";
      },
    },
    "src/lib/processing-dispatch.ts": {
      async dispatchProcessingTick(id) {
        assert.equal(id, EVENT);
        assert.ok(observer.steps.lastIndexOf("commit") > observer.steps.lastIndexOf("transition"));
        observer.ticks++;
        return { accepted: false };
      },
    },
  }, {}, globals);
  return { ...h.load(ACTIONS), photo, observer, logs: h.logs };
}

test("verified metadata allows one PENDING transition before handoff", async () => {
  const s = setup({ head: async () => ({ ...HEAD, ContentType: "Image/JPEG; charset=binary" }) });
  assert.equal((await s.verifyUpload(PHOTO)).code, "NEWLY_VERIFIED");
  assert.equal(s.photo.status, "UPLOADED");
  assert.equal(s.photo.processingAttempts, 0);
  assert.equal(s.photo.originalKey, KEY);
  assert.deepEqual(s.observer.steps, ["head", "photographer lock", "event lock", "transition", "commit"]);
  assert.deepEqual(s.observer.statements, ["scoped lookup", "lock photographer", "lock event", "guarded UPDATE"]);
  assert.equal(s.observer.ticks, 1);
});

test("opt-in verification timings distinguish HEAD, pool acquisition, parent locks and transition without logging the original", async () => {
  const s = setup({ globals: { process: { env: { NODE_ENV: "development", GALLERY_PERFORMANCE_TIMINGS: "1" } } } });
  assert.equal((await s.verifyUpload(PHOTO)).code, "NEWLY_VERIFIED");
  assert.equal(s.logs.length, 1);
  const entry = s.logs[0][0];
  const log = JSON.parse(entry);
  assert.equal(log.source, "upload-verification");
  assert.equal(log.category, "complete");
  for (const stage of ["lookup_verification_target", "head_original", "start_transaction", "lock_photographer", "lock_event", "transition_uploaded", "commit", "dispatch_processing"]) {
    assert.ok(log.stagesWallMs[stage] >= 0, stage);
  }
  assert.equal(Object.hasOwn(log.stagesWallMs, "read_verification_fallback"), false);
  assert.ok(!entry.includes(KEY));
  assert.ok(!entry.includes(FILE.name));
});

test("repeat verification and retry registration recover a lost success response without storage or writes", async () => {
  const s = setup();
  await s.verifyUpload(PHOTO); // Simulate a caller that never received this result.
  const before = { ...s.photo };
  assert.equal((await s.verifyUpload(PHOTO)).code, "ALREADY_VERIFIED");
  const registered = await s.generateUploadUrl(EVENT, FILE, PHOTO);
  assert.deepEqual({ ...registered }, { success: true, code: "ALREADY_VERIFIED", photoId: PHOTO });
  assert.deepEqual(s.photo, before);
  assert.equal(s.observer.heads, 1);
  assert.equal(s.observer.updates, 1);
  assert.equal(s.observer.signs, 0);
  assert.equal(s.observer.ticks, 1);
});

test("retry can verify a stored original after an earlier HEAD failure without obtaining a PUT URL", async () => {
  let first = true;
  const s = setup({ head: async () => {
    if (first) {
      first = false;
      throw Object.assign(new Error("offline timeout"), { name: "TimeoutError" });
    }
    return HEAD;
  } });
  assert.equal((await s.verifyUpload(PHOTO)).code, "TEMPORARY_STORAGE_FAILURE");
  assert.deepEqual(JSON.parse(s.logs[0][0]).outcome, "TEMPORARY_STORAGE_FAILURE");
  assert.equal(JSON.parse(s.logs[0][0]).stage, "head_original");
  assert.equal(s.photo.status, "PENDING");
  assert.equal((await s.verifyUpload(PHOTO)).code, "NEWLY_VERIFIED");
  assert.equal(s.observer.signs, 0);
  assert.equal(s.observer.ticks, 1);
});

test("verification classifies Prisma 5.22 expiry and a retry verifies the same original", async () => {
  let first = true;
  const reason = "Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 15000 ms, however 15003 ms passed since the start of the transaction.";
  const s = setup({
    transactionFailure(stage) {
      if (stage !== "lock" || !first) return;
      first = false;
      throw new Prisma.PrismaClientKnownRequestError("Transaction API error: " + reason + " private context", {
        code: "P2028", clientVersion: "5.22.0", meta: { error: reason },
      });
    },
  });
  assert.equal((await s.verifyUpload(PHOTO)).code, "TEMPORARY_VERIFICATION_FAILURE");
  assert.equal(s.photo.status, "PENDING");
  const log = JSON.parse(s.logs[0][0]);
  assert.equal(log.source, "upload-verification");
  assert.equal(log.stage, "lock_event");
  assert.equal(log.prismaCode, "P2028");
  assert.equal(log.category, "transaction_expired");
  assert.equal(log.photoId, PHOTO);
  assert.equal(log.eventId, EVENT);
  assert.ok(log.transactionMs >= log.transactionAcquireMs);
  assert.doesNotMatch(s.logs[0][0], /private context|Transaction already closed/);
  assert.equal((await s.verifyUpload(PHOTO)).code, "NEWLY_VERIFIED");
  assert.equal(s.photo.originalKey, KEY);
  assert.equal(s.observer.heads, 2);
  assert.equal(s.observer.signs, 0);
  assert.equal(s.observer.updates, 1);
  assert.equal(s.observer.ticks, 1);
});

test("verification never substitutes a missing result for a database error after HEAD", async () => {
  const s = setup({
    head: async () => { throw Object.assign(new Error("offline missing"), { name: "NotFound" }); },
    transactionFailure(stage) {
      if (stage === "start") throw new Prisma.PrismaClientKnownRequestError("Transaction already closed", {
        code: "P2028", clientVersion: "5.22.0", meta: { error: "Transaction already closed: A query cannot be executed on a committed transaction" },
      });
    },
  });
  assert.equal((await s.verifyUpload(PHOTO)).code, "UNKNOWN_VERIFICATION_FAILURE");
  assert.equal(JSON.parse(s.logs[0][0]).retryable, false);
  assert.equal(s.photo.status, "PENDING");
  assert.equal(s.observer.updates, 0);
});

test("ambiguous verification commit acknowledges an already-verified photo without a second transition", async () => {
  let first = true;
  const s = setup({
    transactionFailure(stage) {
      if (stage !== "committed" || !first) return;
      first = false;
      throw new Prisma.PrismaClientKnownRequestError("connection closed", { code: "P1017", clientVersion: "5.22.0" });
    },
  });
  assert.equal((await s.verifyUpload(PHOTO)).code, "TEMPORARY_VERIFICATION_FAILURE");
  assert.equal(JSON.parse(s.logs[0][0]).stage, "commit");
  assert.equal((await s.verifyUpload(PHOTO)).code, "ALREADY_VERIFIED");
  assert.equal(s.photo.status, "UPLOADED");
  assert.equal(s.photo.originalKey, KEY);
  assert.equal(s.observer.heads, 1);
  assert.equal(s.observer.updates, 1);
  assert.equal(s.observer.ticks, 0);
  assert.equal(s.observer.signs, 0);
});

test("only recognized verified states with an original key are acknowledged without HEAD", async () => {
  for (const [status, processingAttempts, originalKey, expected] of [
    ["UPLOADED", 0, KEY, "ALREADY_VERIFIED"],
    ["PROCESSING", 2, KEY, "ALREADY_VERIFIED"],
    ["READY", 5, KEY, "ALREADY_VERIFIED"],
    ["FAILED", 3, KEY, "ALREADY_VERIFIED"],
    ["FAILED", 0, KEY, "INVALID_PHOTO_STATE"],
    ["UPLOADING", 0, KEY, "INVALID_PHOTO_STATE"],
    ["UNEXPECTED", 4, KEY, "INVALID_PHOTO_STATE"],
    ["READY", 1, null, "INVALID_PHOTO_STATE"],
  ]) {
    const s = setup({ photo: { originalKey, status, processingAttempts, webKey: "existing-web" } });
    const before = { ...s.photo };
    assert.equal((await s.verifyUpload(PHOTO)).code, expected, status);
    assert.equal((await s.generateUploadUrl(EVENT, FILE, PHOTO)).code, expected, status);
    assert.deepEqual(s.photo, before);
    assert.equal(s.observer.heads + s.observer.updates + s.observer.ticks + s.observer.signs, 0);
  }
});

test("wrong or missing size and MIME metadata leave the original pending", async () => {
  for (const response of [
    { ...HEAD, ContentLength: 512 },
    { ...HEAD, ContentLength: undefined },
    { ...HEAD, ContentLength: 0 },
    { ...HEAD, ContentType: "image/png" },
    { ...HEAD, ContentType: "application/octet-stream" },
    { ...HEAD, ContentType: undefined },
  ]) {
    const s = setup({ head: async () => response });
    assert.equal((await s.verifyUpload(PHOTO)).code, "ORIGINAL_METADATA_MISMATCH");
    assert.equal(s.photo.status, "PENDING");
    assert.equal(s.observer.updates + s.observer.ticks, 0);
  }
});

test("HEAD classifies absence separately from permission, transient and unknown errors", async () => {
  for (const [details, expected] of [
    [{ name: "NotFound", $metadata: { httpStatusCode: 404 } }, "ORIGINAL_NOT_FOUND"],
    [{ Code: "NoSuchKey" }, "ORIGINAL_NOT_FOUND"],
    [{ $metadata: { httpStatusCode: 403 } }, "STORAGE_ACCESS_DENIED"],
    [{ name: "NoSuchBucket", $metadata: { httpStatusCode: 404 } }, "UNKNOWN_VERIFICATION_FAILURE"],
    [{ name: "TimeoutError" }, "TEMPORARY_STORAGE_FAILURE"],
    [{ cause: { code: "ECONNRESET" } }, "TEMPORARY_STORAGE_FAILURE"],
    [{ $metadata: { httpStatusCode: 503 } }, "TEMPORARY_STORAGE_FAILURE"],
    [{ name: "UnexpectedStorageError" }, "UNKNOWN_VERIFICATION_FAILURE"],
  ]) {
    const s = setup({ head: async () => { throw Object.assign(new Error("opaque SDK details"), details); } });
    const result = await s.verifyUpload(PHOTO);
    assert.equal(result.success, false);
    assert.equal(result.code, expected);
    assert.doesNotMatch(JSON.stringify(result), /opaque SDK/);
    assert.equal(s.photo.status, "PENDING");
    assert.equal(s.observer.updates + s.observer.ticks, 0);
  }
});

test("registration validates runtime input and matches retry filename, size and MIME before signing", async () => {
  const s = setup();
  for (const file of [null, { ...FILE, size: -1 }, { ...FILE, size: 1.5 }, { ...FILE, type: "text/plain" }]) {
    assert.equal((await s.generateUploadUrl(EVENT, file, PHOTO)).code, "INVALID_FILE_METADATA");
  }
  for (const file of [{ ...FILE, name: "other.jpg" }, { ...FILE, size: 1025 }, { ...FILE, type: "image/png" }]) {
    assert.equal((await s.generateUploadUrl(EVENT, file, PHOTO)).code, "RETRY_METADATA_MISMATCH");
  }
  assert.equal(s.observer.signs + s.observer.updates, 0);
  assert.equal((await s.generateUploadUrl(EVENT, FILE, PHOTO)).code, "PUT_REQUIRED");
  assert.equal(s.observer.signs, 1);
  assert.equal(s.observer.updates, 0, "retry preserves the assigned original key");

  const invalidKey = setup({ photo: { originalKey: "different-key" } });
  assert.equal((await invalidKey.generateUploadUrl(EVENT, FILE, PHOTO)).code, "INVALID_PHOTO_STATE");
  assert.equal(invalidKey.observer.updates + invalidKey.observer.signs, 0);
});

test("two verification requests can HEAD together but only one commits and sends a handoff", async () => {
  let letHeadFinish;
  const bothAtHead = new Promise((resolve) => { letHeadFinish = resolve; });
  const s = setup({ head: async ({ observer }) => {
    if (observer.heads === 2) letHeadFinish();
    await bothAtHead;
    return HEAD;
  } });
  const results = await Promise.all([s.verifyUpload(PHOTO), s.verifyUpload(PHOTO)]);
  assert.deepEqual(results.map(({ code }) => code).sort(), ["ALREADY_VERIFIED", "NEWLY_VERIFIED"]);
  assert.equal(s.observer.heads, 2);
  assert.equal(s.observer.updates, 1);
  assert.equal(s.observer.ticks, 1);
  assert.equal(s.observer.statements.filter((stage) => stage === "guarded UPDATE").length, 2);
  assert.equal(s.observer.statements.filter((stage) => stage === "read photo under lock").length, 1);
});

test("unauthorized, suspended or blocked callers cannot acknowledge or retry an existing upload", async () => {
  for (const options of [{ accountId: OTHER }, { blocked: true }, { signedIn: false }, { accountStatus: "SUSPENDED" }, { accountRole: "INVALID" }]) {
    for (const status of ["PENDING", "READY"]) {
      const s = setup({ ...options, photo: { status } });
      assert.equal((await s.verifyUpload(PHOTO)).code, RESTRICTED);
      assert.deepEqual(s.observer.statements, options.signedIn === false ? [] : ["scoped lookup"]);
      assert.equal((await s.generateUploadUrl(EVENT, FILE, PHOTO)).code, RESTRICTED);
      assert.equal(s.observer.heads + s.observer.updates + s.observer.signs + s.observer.ticks, 0);
    }
  }
  const s = setup({ photo: { eventId: OTHER } });
  assert.equal((await s.generateUploadUrl(EVENT, FILE, PHOTO)).code, RESTRICTED);
  assert.equal(s.observer.signs, 0);
});

test("verification rechecks account, event and registered metadata after HEAD", async () => {
  for (const [mutate, expected] of [
    [({ event }) => { event.isBlocked = true; }, RESTRICTED],
    [({ observer }) => { observer.lockStatus = "SUSPENDED"; }, RESTRICTED],
    [({ event }) => { event.photographerId = OTHER; }, RESTRICTED],
    [({ photo }) => { photo.eventId = OTHER; }, RESTRICTED],
    [({ photo }) => { photo.originalKey = "different-key"; }, "INVALID_PHOTO_STATE"],
    [({ photo }) => { photo.fileSize += 1n; }, "INVALID_PHOTO_STATE"],
    [({ photo }) => { photo.mimeType = "image/png"; }, "INVALID_PHOTO_STATE"],
    [({ photo }) => { photo.fileName = "different.jpg"; }, "INVALID_PHOTO_STATE"],
  ]) {
    const s = setup({ head: async (context) => { mutate(context); return HEAD; } });
    assert.equal((await s.verifyUpload(PHOTO)).code, expected);
    assert.equal(s.photo.status, "PENDING");
    assert.equal(s.observer.updates + s.observer.ticks, 0);
  }
});

test("zero-row transition rechecks the photo and never acknowledges an unchanged pending row", async () => {
  const s = setup({ forceZeroRows: true });
  assert.equal((await s.verifyUpload(PHOTO)).code, "UNKNOWN_VERIFICATION_FAILURE");
  assert.deepEqual(s.observer.statements, ["scoped lookup", "lock photographer", "lock event", "guarded UPDATE", "read photo under lock"]);
  assert.equal(s.observer.updates + s.observer.ticks, 0);
});

test("locked fallback retains the caller's retry metadata mismatch classification", async () => {
  const s = setup({ head: async ({ photo }) => { photo.fileName = "different.jpg"; return HEAD; } });
  assert.equal((await s.verifyUpload(PHOTO, { fileMetadata: FILE })).code, "RETRY_METADATA_MISMATCH");
  assert.deepEqual(s.observer.statements, ["scoped lookup", "lock photographer", "lock event", "guarded UPDATE", "read photo under lock"]);
  assert.equal(s.observer.updates + s.observer.ticks, 0);
});

test("a temporary database lookup failure is retryable and never reaches HEAD or logs the exception", async () => {
  const s = setup({ lookupFailure: new Prisma.PrismaClientKnownRequestError("private.jpg https://signed.example.invalid", {
    code: "P2024", clientVersion: "5.22.0",
  }) });
  assert.equal((await s.verifyUpload(PHOTO)).code, "TEMPORARY_VERIFICATION_FAILURE");
  assert.deepEqual(s.observer.statements, ["scoped lookup"]);
  assert.equal(s.observer.heads, 0);
  const [line] = s.logs[0];
  assert.equal(JSON.parse(line).stage, "lookup_verification_target");
  assert.equal(JSON.parse(line).prismaCode, "P2024");
  assert.doesNotMatch(line, /private\.jpg|signed\.example/);
});

test("conditional PUT conflict requires matching storage metadata even for already-verified rows", async () => {
  for (const [head, expected] of [
    [async () => HEAD, "ALREADY_VERIFIED"],
    [async () => ({ ...HEAD, ContentLength: 512 }), "ORIGINAL_METADATA_MISMATCH"],
    [async () => { throw Object.assign(new Error("missing"), { name: "NotFound" }); }, "ORIGINAL_NOT_FOUND"],
    [async () => { throw new Error("unknown"); }, "UNKNOWN_VERIFICATION_FAILURE"],
  ]) {
    const s = setup({ photo: { status: "READY", processingAttempts: 1 }, head });
    const before = { ...s.photo };
    const result = await s.verifyUpload(PHOTO, { checkStoredOriginal: true, fileMetadata: FILE });
    assert.equal(result.code, expected);
    assert.equal(result.success, expected === "ALREADY_VERIFIED");
    assert.deepEqual(s.photo, before);
    assert.equal(s.observer.heads, 1);
    assert.equal(s.observer.updates + s.observer.signs + s.observer.ticks, 0);
  }
});

test("conflict verification still fails when another request advanced the row before the HEAD result", async () => {
  const s = setup({ head: async ({ photo }) => {
    photo.status = "UPLOADED";
    return { ...HEAD, ContentType: "image/png" };
  } });
  const result = await s.verifyUpload(PHOTO, { checkStoredOriginal: true, fileMetadata: FILE });
  assert.equal(result.code, "ORIGINAL_METADATA_MISMATCH");
  assert.equal(s.observer.heads, 1);
  assert.equal(s.observer.updates + s.observer.ticks, 0);
});

test("strict conflict verification can transition PENDING only while the HEAD-checked original is still registered", async () => {
  for (const changeKey of [false, true]) {
    const s = setup({ head: async ({ photo }) => {
      if (changeKey) photo.originalKey = "different-key";
      return HEAD;
    } });
    const result = await s.verifyUpload(PHOTO, { checkStoredOriginal: true, fileMetadata: FILE });
    assert.equal(result.code, changeKey ? "INVALID_PHOTO_STATE" : "NEWLY_VERIFIED");
    assert.equal(s.observer.heads, 1);
    assert.equal(s.observer.updates, changeKey ? 0 : 1);
    assert.equal(s.observer.ticks, changeKey ? 0 : 1);
  }
});

test("retry metadata mismatch is rejected before acknowledging an already-verified photo", async () => {
  const s = setup({ photo: { status: "READY", processingAttempts: 1 } });
  const mismatch = { ...FILE, type: "image/png" };
  assert.equal((await s.verifyUpload(PHOTO, { fileMetadata: mismatch })).code, "RETRY_METADATA_MISMATCH");
  assert.equal((await s.generateUploadUrl(EVENT, mismatch, PHOTO)).code, "RETRY_METADATA_MISMATCH");
  assert.equal(s.observer.heads + s.observer.updates + s.observer.signs + s.observer.ticks, 0);
});

test("HEAD has one 15-second deadline, aborts the SDK, and ignores a late successful result", async () => {
  let expire, finishHead, signal;
  const timers = new Map();
  const s = setup({
    head: ({ abortSignal }) => {
      signal = abortSignal;
      return new Promise((resolve) => { finishHead = resolve; });
    },
    globals: {
      setTimeout(callback, delay) {
        assert.equal(delay, 15_000);
        expire = callback;
        timers.set(1, callback);
        return 1;
      },
      clearTimeout(id) { timers.delete(id); },
    },
  });
  const check = s.verifyUpload(PHOTO);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(s.observer.steps, ["head"]);
  assert.equal(timers.size, 1);
  assert.equal(signal.aborted, false);
  expire();
  const result = await check;
  assert.equal(signal.aborted, true);
  assert.equal(result.code, "TEMPORARY_STORAGE_FAILURE");
  assert.equal(timers.size, 0);
  finishHead(HEAD);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(s.photo.status, "PENDING");
  assert.equal(s.observer.updates + s.observer.ticks, 0);
});

test("successful HEAD clears its deadline without aborting the SDK request", async () => {
  let cleared, signal;
  const s = setup({
    head: async ({ abortSignal }) => { signal = abortSignal; return HEAD; },
    globals: {
      setTimeout(_callback, delay) { assert.equal(delay, 15_000); return 17; },
      clearTimeout(id) { cleared = id; },
    },
  });
  assert.equal((await s.verifyUpload(PHOTO)).code, "NEWLY_VERIFIED");
  assert.equal(signal.aborted, false);
  assert.equal(cleared, 17);
});

test("missing-original check signs nothing and matching reselection reuses the pending row and original key", async () => {
  let stored = false;
  const s = setup({ head: async () => {
    if (!stored) throw Object.assign(new Error("not found"), { name: "NotFound" });
    return HEAD;
  } });
  assert.equal((await s.verifyUpload(PHOTO)).code, "ORIGINAL_NOT_FOUND");
  assert.equal(s.observer.signs + s.observer.updates + s.observer.ticks, 0);
  for (const file of [{ ...FILE, name: "other.jpg" }, { ...FILE, size: FILE.size + 1 }, { ...FILE, type: "image/png" }]) {
    assert.equal((await s.verifyUpload(PHOTO, { fileMetadata: file })).code, "RETRY_METADATA_MISMATCH");
    assert.equal((await s.generateUploadUrl(EVENT, file, PHOTO)).code, "RETRY_METADATA_MISMATCH");
  }
  assert.equal(s.observer.signs + s.observer.updates + s.observer.ticks, 0);
  const url = await s.generateUploadUrl(EVENT, FILE, PHOTO);
  assert.equal(url.code, "PUT_REQUIRED");
  assert.equal(url.photoId, PHOTO);
  assert.equal(url.headers["If-None-Match"], "*");
  assert.equal(s.photo.originalKey, KEY);
  stored = true;
  assert.equal((await s.verifyUpload(PHOTO, { fileMetadata: FILE })).code, "NEWLY_VERIFIED");
  assert.equal((await s.verifyUpload(PHOTO)).code, "ALREADY_VERIFIED");
  assert.equal(s.observer.ticks, 1);
});
