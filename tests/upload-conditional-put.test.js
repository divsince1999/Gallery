/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");
const { uploadUI } = require("./helpers/upload-ui-fixture.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const OWNER = "33333333-3333-4333-8333-333333333333";
const DIRECTORY = "src/app/dashboard/events/[id]/";
const KEY = ["events", EVENT, "originals", PHOTO].join("/");
const FILE = { name: "original.jpg", type: "image/jpeg", size: 1024 };
const HEADERS = { "Content-Type": "image/jpeg", "If-None-Match": "*" };
const PUT_URL = "https://offline.invalid/put";

function registration(signer, status = "PENDING", existingKey = KEY) {
  const photo = {
    id: PHOTO, eventId: EVENT, originalKey: existingKey, status, processingAttempts: 0,
    fileName: FILE.name, fileSize: BigInt(FILE.size), mimeType: FILE.type,
  };
  const tx = {
    $queryRaw: async (sql) => sql.join("").includes('FROM "Photographer"')
      ? [{ status: "ACTIVE" }] : [{ photographerId: OWNER, isBlocked: false }],
    photo: {
      findUnique: async () => photo,
      update: async ({ data }) => { photo.originalKey = data.originalKey; },
    },
  };
  let commits = 0, rollbacks = 0;
  const db = {
    async $transaction(work) {
      const before = { ...photo };
      try {
        const result = await work(tx);
        commits++;
        return result;
      } catch (error) {
        rollbacks++;
        Object.assign(photo, before);
        throw error;
      }
    },
  };
  const client = new S3Client({
    region: "auto", endpoint: "https://offline.invalid",
    credentials: { accessKeyId: "synthetic-id", secretAccessKey: "synthetic-secret" },
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { handle: forbidden },
  });
  const h = harness({
    "src/lib/db.ts": { prisma: db },
    "src/lib/auth-guards.ts": { AuthError: class extends Error {}, requireActivePhotographer: async () => ({ id: OWNER, sessionRevision: 0 }) },
    "src/lib/r2.ts": { r2Client: client, R2_BUCKET_NAME: "offline-originals" },
    "@aws-sdk/client-s3": { PutObjectCommand },
    "@aws-sdk/s3-request-presigner": { getSignedUrl: signer },
  });
  const { generateUploadUrl } = h.load(DIRECTORY + "actions.ts");
  return { run: () => generateUploadUrl(EVENT, FILE, PHOTO), state: () => ({ commits, rollbacks, originalKey: photo.originalKey }) };
}

test("real SDK presigning binds content length, MIME and write condition for 900 seconds", async () => {
  const signingDate = new Date("2026-11-28T12:00:00Z");
  let alternateSignature;
  let alternateSizeSignature;
  const r = registration(async (client, command, options) => {
    assert.equal(command.input.Key, KEY);
    assert.equal(command.input.IfNoneMatch, "*");
    assert.equal(command.input.ContentType, FILE.type);
    assert.equal(command.input.ContentLength, FILE.size);
    const signOptions = { ...options, signingDate };
    const alternate = await getSignedUrl(client,
      new PutObjectCommand({ ...command.input, IfNoneMatch: '"other-condition"' }), signOptions);
    alternateSignature = new URL(alternate).searchParams.get("X-Amz-Signature");
    const alternateSize = await getSignedUrl(client,
      new PutObjectCommand({ ...command.input, ContentLength: FILE.size + 1 }), signOptions);
    alternateSizeSignature = new URL(alternateSize).searchParams.get("X-Amz-Signature");
    return getSignedUrl(client, command, signOptions);
  });
  const result = await r.run();
  assert.equal(result.code, "PUT_REQUIRED");
  assert.deepEqual({ ...result.headers }, HEADERS);
  const url = new URL(result.url);
  assert.equal(url.pathname, "/" + KEY);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "content-length;content-type;host;if-none-match");
  const signature = url.searchParams.get("X-Amz-Signature");
  assert.ok(signature && alternateSignature);
  assert.notEqual(signature, alternateSignature, "changing the condition changes the signature");
  assert.ok(alternateSizeSignature);
  assert.notEqual(signature, alternateSizeSignature, "changing the length changes the signature");
});

test("a presigner response without Content-Length cannot authorize an original", async () => {
  const r = registration(async () => PUT_URL + "?X-Amz-SignedHeaders=content-type%3Bhost%3Bif-none-match", "PENDING", null);
  assert.equal((await r.run()).code, "UNKNOWN_REGISTRATION_FAILURE");
  assert.deepEqual(r.state(), { commits: 0, rollbacks: 1, originalKey: null });
});

test("an SDK URL without the signed write condition fails safely and rolls back registration", async () => {
  const r = registration(async () => PUT_URL + "?X-Amz-SignedHeaders=content-type%3Bhost", "PENDING", null);
  const result = await r.run();
  assert.equal(result.success, false);
  assert.equal(result.code, "UNKNOWN_REGISTRATION_FAILURE");
  assert.equal("url" in result, false);
  assert.deepEqual(r.state(), { commits: 0, rollbacks: 1, originalKey: null });
});

test("already-verified registration never calls the signer or returns upload headers", async () => {
  const result = await registration(forbidden, "READY").run();
  assert.deepEqual({ ...result }, { success: true, code: "ALREADY_VERIFIED", photoId: PHOTO });
});

async function runUpload(component, status, verification) {
  const verifications = [];
  const ui = uploadUI(component, {
    eventId: EVENT,
    async generateUploadUrl(eventId, metadata) {
      assert.equal(eventId, EVENT);
      assert.deepEqual({ ...metadata }, FILE);
      return { success: true, code: "PUT_REQUIRED", photoId: PHOTO, url: PUT_URL, headers: HEADERS };
    },
    async verifyUpload(photoId, options) {
      verifications.push({ photoId, ...options, fileMetadata: { ...options.fileMetadata } });
      return verification;
    },
  });
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  ui.select([FILE]);
  if (component === "BulkUploader") ui.fire(100);
  else ui.click();
  await flush();

  const [xhr] = ui.requests;
  assert.ok(xhr, "the uploader starts its PUT");
  if (component === "BulkUploader") {
    xhr.upload.onprogress({ lengthComputable: true, loaded: 512, total: 1024 });
    assert.match(ui.text(), /50%/);
  }
  assert.equal(verifications.length, 0);
  xhr.status = status;
  xhr.onload();
  await flush();
  if (verification.code === "TEMPORARY_STORAGE_FAILURE") {
    for (const delay of [2000, 5000]) {
      ui.fire(delay);
      if (component === "BulkUploader") ui.fire(100);
      await flush();
    }
  }
  const result = { puts: ui.puts, verifications, events: ui.events, output: ui.text() };
  ui.unmount();
  return result;
}

const SUCCESS = { success: true, code: "NEWLY_VERIFIED" };
const FAILURE = { success: false, code: "ORIGINAL_METADATA_MISMATCH", message: "Stored metadata differs." };
for (const component of ["BulkUploader", "SingleUploader"]) {
  for (const [status, verification, description, visibleError] of [
    [200, SUCCESS, "successful PUT"],
    [412, SUCCESS, "verified existing original after 412"],
    [412, FAILURE, "metadata mismatch after 412", /stored original does not match/i],
    [412, { success: false, code: "ORIGINAL_NOT_FOUND", message: "Original is missing." }, "missing original after 412", /original could not be found/i],
    [412, { success: false, code: "TEMPORARY_STORAGE_FAILURE", message: "Storage check unavailable." }, "unverifiable original after 412", /automatic upload retries exhausted.*storage is temporarily unavailable/i],
  ]) {
    test(component + " sends signed headers and handles " + description, async () => {
      const result = await runUpload(component, status, verification);
      assert.deepEqual(result.puts, [{ url: PUT_URL, method: "PUT", body: FILE, headers: HEADERS }]);
      const expectedCheck = { photoId: PHOTO, checkStoredOriginal: status === 412, fileMetadata: FILE };
      const checkCount = verification.code === "TEMPORARY_STORAGE_FAILURE" ? 3 : 1;
      assert.deepEqual(result.verifications, Array(checkCount).fill(expectedCheck));
      if (verification.success) {
        assert.match(result.output, /Original uploaded and verified|Successfully uploaded and verified/);
        if (component === "BulkUploader") assert.ok(result.events.includes("photo-uploaded"));
      } else {
        assert.match(result.output, visibleError);
        assert.ok(!result.output.includes(verification.message));
        assert.doesNotMatch(result.output, /Original uploaded and verified|Successfully uploaded and verified/);
        assert.ok(!result.events.includes("photo-uploaded"));
      }
    });
  }
}
