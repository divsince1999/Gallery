/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { uploadUI } = require("./helpers/upload-ui-fixture.cjs");
const { forbidden } = require("./helpers/processing-loader.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const FILE = { name: "original.jpg", size: 1024, type: "image/jpeg" };
const SELECT = "gallery-reselect-pending-upload";
const ACTIVITY = "gallery-upload-activity";
const HEADERS = { "Content-Type": FILE.type, "If-None-Match": "*" };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("explicit file reselection stays on the known pending row and uses the existing conditional upload queue", async () => {
  const calls = [];
  const ui = uploadUI("BulkUploader", {
    eventId: EVENT,
    async verifyUpload(id, options) {
      assert.equal(id, PHOTO);
      assert.deepEqual({ ...options.fileMetadata }, FILE);
      calls.push("verify");
      return calls.length === 1 ? { success: false, code: "ORIGINAL_NOT_FOUND" }
        : { success: true, code: "NEWLY_VERIFIED" };
    },
    async generateUploadUrl(eventId, metadata, id) {
      assert.equal(eventId, EVENT);
      assert.equal(id, PHOTO);
      assert.deepEqual({ ...metadata }, FILE);
      calls.push("register existing");
      return { success: true, code: "PUT_REQUIRED", photoId: PHOTO, url: "https://offline.invalid/put", headers: HEADERS };
    },
  });
  assert.equal(ui.dispatch(SELECT, { eventId: "other-event", photoId: PHOTO, file: FILE }), true);
  assert.equal(ui.dispatch(SELECT, { eventId: EVENT, photoId: PHOTO, file: FILE }), false);
  assert.equal(ui.dispatch(SELECT, { eventId: EVENT, photoId: PHOTO, file: FILE }), true);
  assert.deepEqual(calls, []);
  ui.fire(100);
  await flush();
  assert.deepEqual(calls, ["verify", "register existing"]);
  assert.equal(ui.puts.length, 1);
  assert.deepEqual(ui.puts[0].headers, HEADERS);
  const [request] = ui.requests;
  request.status = 200;
  request.onload();
  await flush();
  assert.deepEqual(calls, ["verify", "register existing", "verify"]);
  assert.match(ui.text(), /Original uploaded and verified/);
  assert.deepEqual(ui.eventDetails.filter(({ type }) => type === ACTIVITY).map(({ detail }) => ({ ...detail })), [
    { eventId: EVENT, photoId: PHOTO, active: true },
    { eventId: EVENT, photoId: PHOTO, active: false },
  ]);
  ui.unmount();
});

test("explicit reselection never transfers on a metadata mismatch, failed check or already-verified original", async () => {
  for (const result of [
    { success: false, code: "RETRY_METADATA_MISMATCH" },
    { success: false, code: "ORIGINAL_METADATA_MISMATCH" },
    { success: false, code: "TEMPORARY_STORAGE_FAILURE" },
    { success: false, code: "UNKNOWN_VERIFICATION_FAILURE" },
    { success: true, code: "ALREADY_VERIFIED" },
  ]) {
    let registrations = 0;
    const ui = uploadUI("BulkUploader", {
      eventId: EVENT,
      generateUploadUrl: () => { registrations++; return forbidden(); },
      async verifyUpload(id) { assert.equal(id, PHOTO); return result; },
    });
    assert.equal(ui.dispatch(SELECT, { eventId: EVENT, photoId: PHOTO, file: FILE }), false);
    ui.fire(100);
    await flush();
    assert.equal(registrations, 0);
    assert.equal(ui.puts.length, 0);
    if (!result.success) assert.doesNotMatch(ui.text(), /Original uploaded and verified/);
    ui.unmount();
  }
});

test("reselecting a pending original replaces an ambiguous failed registration for the same file", async () => {
  const registrations = [];
  const ui = uploadUI("BulkUploader", {
    eventId: EVENT,
    async generateUploadUrl(_eventId, _metadata, id) {
      registrations.push(id);
      return registrations.length === 1
        ? { success: false, code: "UNKNOWN_REGISTRATION_FAILURE" }
        : { success: true, code: "PUT_REQUIRED", photoId: PHOTO, url: "https://offline.invalid/put", headers: HEADERS };
    },
    async verifyUpload(id) {
      assert.equal(id, PHOTO);
      return { success: false, code: "ORIGINAL_NOT_FOUND" };
    },
  });
  ui.select([FILE]);
  ui.fire(100);
  await flush();
  const retryFailedUploads = ui.button();

  assert.equal(ui.dispatch(SELECT, { eventId: EVENT, photoId: PHOTO, file: FILE }), false);
  retryFailedUploads();
  ui.fire(100);
  await flush();
  assert.deepEqual(registrations, [undefined, PHOTO]);
  assert.equal(ui.puts.length, 1);
  ui.unmount();
});
