/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { uploadUI } = require("./helpers/upload-ui-fixture.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const FILE = { name: "original.jpg", type: "image/jpeg", size: 1024 };
const VERIFIED = { success: true, code: "NEWLY_VERIFIED" };
const MISSING = { success: false, code: "ORIGINAL_NOT_FOUND", message: "opaque storage result" };
const FLUSH = () => new Promise((resolve) => setImmediate(resolve));

async function start({ component = "BulkUploader", register, verify, files = [FILE] } = {}) {
  const registrations = [], checks = [];
  const ui = uploadUI(component, {
    eventId: EVENT,
    async generateUploadUrl(_eventId, metadata, photoId) {
      registrations.push({ metadata: { ...metadata }, photoId });
      return register ? register() : {
        success: true, code: "PUT_REQUIRED", photoId: photoId ?? (files.length === 1 ? PHOTO : metadata.name),
        url: "https://offline.invalid/put-" + registrations.length,
        headers: { "Content-Type": metadata.type, "If-None-Match": "*" },
      };
    },
    async verifyUpload(photoId) {
      checks.push(photoId);
      return verify ? verify(photoId, checks.length) : VERIFIED;
    },
  });
  ui.select(files);
  if (component === "BulkUploader") ui.fire(100);
  else ui.click();
  await FLUSH();
  return { ...ui, registrations, checks };
}

function progress(xhr, loaded, lengthComputable = true) {
  xhr.upload.onprogress({ loaded, total: FILE.size, lengthComputable });
}

async function respond(xhr, status, retryAfter) {
  xhr.status = status;
  if (retryAfter !== undefined) xhr.responseHeaders = { "retry-after": retryAfter };
  xhr.onload();
  await FLUSH();
}

function timersFor(ui, delay) {
  return [...ui.timers.values()].filter((timer) => timer.delay === delay);
}

test("slow PUT continues beyond 60 seconds while uploaded bytes increase", async () => {
  const ui = await start();
  const [xhr] = ui.requests;
  await ui.advance(50_000);
  progress(xhr, 128, false); // The byte counter is useful even without a computable total.
  await ui.advance(50_000);
  assert.equal(xhr.aborted, undefined);
  progress(xhr, 512);
  assert.match(ui.text(), /50%/);
  await ui.advance(50_000);
  assert.equal(xhr.aborted, undefined);
  assert.equal(ui.checks.length, 0);
  await respond(xhr, 200);
  assert.equal(timersFor(ui, 60_000).length, 0);
  assert.equal(xhr.upload.onprogress, null);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("a PUT with no initial progress expires exactly once and verifies before retrying", async () => {
  const ui = await start({ verify: (_photoId, count) => count <= 2 ? MISSING : VERIFIED });
  const [xhr] = ui.requests;
  const lateLoad = xhr.onload;
  await ui.advance(59_999);
  progress(xhr, 0);
  assert.equal(xhr.aborted, undefined);
  await ui.advance(1);
  assert.equal(xhr.aborted, true);
  assert.deepEqual(ui.checks, [PHOTO]);
  assert.equal(timersFor(ui, 60_000).length, 0);
  assert.equal(timersFor(ui, 2000).length, 1);
  xhr.status = 200;
  lateLoad();
  await FLUSH();
  assert.equal(ui.checks.length, 1);
  assert.equal(timersFor(ui, 2000).length, 1);
  assert.equal(ui.puts.length, 1);

  await ui.advance(2100);
  assert.deepEqual(ui.checks, [PHOTO, PHOTO]);
  assert.equal(ui.registrations[1].photoId, PHOTO);
  assert.equal(ui.puts.length, 2);
  assert.equal(ui.puts[1].headers["If-None-Match"], "*");
  await respond(ui.requests[1], 200);
  assert.equal(timersFor(ui, 60_000).length, 0);
  ui.unmount();
});

test("duplicate or decreasing progress does not postpone a stall after partial transfer", async () => {
  const ui = await start({ verify: () => MISSING });
  const [xhr] = ui.requests;
  await ui.advance(25_000);
  progress(xhr, 512);
  await ui.advance(59_999);
  progress(xhr, 512);
  progress(xhr, 256);
  assert.equal(xhr.aborted, undefined);
  await ui.advance(1);
  assert.equal(xhr.aborted, true);
  assert.deepEqual(ui.checks, [PHOTO]);
  assert.equal(timersFor(ui, 2000).length, 1);
  ui.unmount();
});

test("100% progress leaves the watchdog armed while waiting for R2's response", async () => {
  const ui = await start({ component: "SingleUploader" });
  const [xhr] = ui.requests;
  await ui.advance(45_000);
  progress(xhr, FILE.size);
  await ui.advance(59_999);
  assert.equal(xhr.aborted, undefined);
  await ui.advance(1);
  assert.equal(xhr.aborted, true);
  assert.deepEqual(ui.checks, [PHOTO]);
  assert.equal(ui.puts.length, 1);
  assert.match(ui.text(), /Successfully uploaded and verified/);
  assert.equal(ui.timers.size, 0);
  ui.unmount();
});

test("intentional XHR abort is visible but does not verify or retry automatically", async () => {
  const ui = await start({ component: "SingleUploader" });
  ui.requests[0].abort();
  await FLUSH();
  assert.match(JSON.stringify(ui.alert()), /upload was cancelled/i);
  assert.match(ui.text(), /Retry Upload/);
  assert.deepEqual(ui.checks, []);
  assert.equal(ui.timers.size, 0);
  ui.unmount();
});

test("watchdog releases a bulk slot and unmount clears active watchdogs and backoff", async () => {
  const files = Array.from({ length: 5 }, (_, index) => ({ ...FILE, name: index + ".jpg" }));
  const ui = await start({ files, verify: () => MISSING });
  assert.equal(ui.puts.length, 4);
  await ui.advance(45_000);
  for (const xhr of ui.requests.slice(1)) progress(xhr, 128);
  await ui.advance(15_100);
  assert.equal(ui.requests[0].aborted, true);
  assert.equal(ui.puts[4].body, files[4]);
  assert.equal(timersFor(ui, 60_000).length, 4);
  assert.equal(timersFor(ui, 2000).length, 1);
  ui.unmount();
  await FLUSH();
  assert.ok(ui.requests.slice(1).every((xhr) => xhr.aborted));
  assert.equal(ui.timers.size, 0);
  assert.deepEqual(ui.checks, [files[0].name]);
});

test("Retry-After accepts seconds and HTTP dates, clamps long waits, and falls back for invalid or inaccessible values", async () => {
  for (const [header, delay] of [
    ["8", 8000],
    ["120", 30_000],
    ["Sat, 28 Nov 2026 12:00:10 GMT", 9900],
    ["1", 2000],
    ["1.5", 2000],
    [undefined, 2000],
  ]) {
    const ui = await start({ verify: () => MISSING });
    await respond(ui.requests[0], 429, header);
    assert.deepEqual([...ui.timers.values()].map((timer) => timer.delay).sort((a, b) => a - b), [100, delay]);
    ui.unmount();
  }
});

test("exhausted transfer failures display distinct timeout and network messages", async () => {
  for (const [failure, expected] of [
    ["stall", /timed out after 60 seconds/i],
    ["network", /connection was interrupted/i],
  ]) {
    const ui = await start({ component: "SingleUploader", verify: () => MISSING });
    for (const [index, delay] of [[0, 2000], [1, 5000], [2, 0]]) {
      if (failure === "stall") ui.fire(60_000);
      else ui.requests[index].onerror();
      await FLUSH();
      if (delay) ui.fire(delay);
      await FLUSH();
    }
    const alert = JSON.stringify(ui.alert());
    assert.match(alert, /Automatic upload retries exhausted/);
    assert.match(alert, expected);
    assert.match(ui.text(), /Retry Upload/);
    assert.equal(ui.puts.length, 3);
    assert.equal(ui.timers.size, 0);
    ui.unmount();
  }
});

test("failed uploads show safe explanations and corrective actions in both uploaders", async () => {
  const raw = "Stack trace: https://signed.invalid/secret?X-Amz-Signature=credential";
  for (const component of ["BulkUploader", "SingleUploader"]) {
    for (const [code, explanation, correction] of [
      ["INVALID_FILE_METADATA", /does not meet the upload requirements/, /Select a JPEG/],
      ["OPERATION_RESTRICTED", /do not have access/, /event owner's account/],
      ["ORIGINAL_METADATA_MISMATCH", /does not match the registered size or file type/, /inspect the existing original/],
      ["UNKNOWN_VERIFICATION_FAILURE", /could not be verified/, /check the original again/],
    ]) {
      const failure = () => ({ success: false, code, message: raw });
      const registrationIssue = code === "INVALID_FILE_METADATA" || code === "OPERATION_RESTRICTED";
      const ui = await start({ component, register: registrationIssue ? failure : undefined, verify: failure });
      if (!registrationIssue) await respond(ui.requests[0], 412);
      const alert = JSON.stringify(ui.alert());
      assert.match(alert, explanation);
      assert.match(alert, correction);
      assert.doesNotMatch(ui.text(), /signed\.invalid|credential|Stack trace/);
      const hasRetry = component === "SingleUploader" ? /Retry Upload/ : /Retry .*Failed Uploads/;
      if (code !== "UNKNOWN_VERIFICATION_FAILURE") assert.doesNotMatch(ui.text(), hasRetry);
      else assert.match(ui.text(), hasRetry);
      ui.unmount();
    }
  }
});
