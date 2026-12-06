/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { uploadUI } = require("./helpers/upload-ui-fixture.cjs");

const EVENT = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const FILE = { name: "original.jpg", type: "image/jpeg", size: 1024 };
const HEADERS = { "Content-Type": FILE.type, "If-None-Match": "*" };
const MISSING = { success: false, code: "ORIGINAL_NOT_FOUND", message: "Original missing." };
const UNAVAILABLE = { success: false, code: "TEMPORARY_STORAGE_FAILURE", message: "Storage check unavailable." };
const REGISTRATION_UNAVAILABLE = { success: false, code: "TEMPORARY_REGISTRATION_FAILURE", message: "Try again." };
const VERIFICATION_UNAVAILABLE = { success: false, code: "TEMPORARY_VERIFICATION_FAILURE", message: "Try again." };
const VERIFIED = { success: true, code: "NEWLY_VERIFIED" };
const ALREADY_VERIFIED = { success: true, code: "ALREADY_VERIFIED" };
const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup(component = "BulkUploader", { register, verify } = {}) {
  const registrations = [], checks = [];
  const ui = uploadUI(component, {
    eventId: EVENT,
    async generateUploadUrl(eventId, metadata, photoId) {
      registrations.push({ eventId, metadata: { ...metadata }, photoId });
      const result = {
        success: true, code: "PUT_REQUIRED", photoId: photoId ?? PHOTO, headers: HEADERS,
        url: "https://offline.invalid/put-" + registrations.length,
      };
      return register ? register(registrations.at(-1), result) : result;
    },
    async verifyUpload(photoId, options) {
      checks.push({ photoId, ...options, fileMetadata: { ...options.fileMetadata } });
      return verify ? verify(checks.at(-1), checks.length) : VERIFIED;
    },
  });
  return {
    ...ui, registrations, checks,
    async start(files = [FILE]) {
      ui.select(files);
      if (component === "BulkUploader") ui.fire(100);
      else ui.click();
      await flush();
    },
    async finish(index, status) {
      const xhr = ui.requests[index];
      assert.ok(xhr, "expected an upload request");
      if (status === "network") xhr.onerror();
      else {
        xhr.status = status;
        xhr.onload();
      }
      await flush();
    },
    async retryAfter(delay) {
      ui.fire(delay);
      if (component === "BulkUploader") ui.fire(100);
      await flush();
    },
    backoffs: () => [...ui.timers.values()].map(({ delay }) => delay).filter((delay) => delay !== 100 && delay !== 60_000),
  };
}

for (const component of ["BulkUploader", "SingleUploader"]) {
  test(component + " retries temporary verification database failures without signing or sending another PUT", async () => {
    const ui = setup(component, { verify: (_call, count) => count <= 2 ? VERIFICATION_UNAVAILABLE : ALREADY_VERIFIED });
    await ui.start();
    await ui.finish(0, 412);
    assert.deepEqual(ui.backoffs(), [2000]);
    await ui.retryAfter(2000);
    assert.deepEqual(ui.backoffs(), [5000]);
    await ui.retryAfter(5000);
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.puts.length, 1);
    assert.deepEqual(ui.checks, Array(3).fill({ photoId: PHOTO, checkStoredOriginal: true, fileMetadata: FILE }));
    assert.match(ui.text(), /Original uploaded and verified|Successfully uploaded and verified/);
    ui.unmount();
  });

  test(component + " exhausts verification-only retries without asking for another original", async () => {
    const ui = setup(component, { verify: () => VERIFICATION_UNAVAILABLE });
    await ui.start();
    await ui.finish(0, 200);
    await ui.retryAfter(2000);
    await ui.retryAfter(5000);
    assert.equal(ui.checks.length, 3);
    assert.ok(ui.checks.every(({ photoId }) => photoId === PHOTO));
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.puts.length, 1);
    assert.deepEqual(ui.backoffs(), []);
    assert.match(ui.text(), /Automatic upload retries exhausted.*Upload verification is temporarily unavailable/);
    ui.unmount();
  });

  test(component + " retries a temporary registration failure with the same file identity", async () => {
    let registrations = 0;
    const ui = setup(component, { register: (_call, result) => ++registrations === 1 ? REGISTRATION_UNAVAILABLE : result });
    await ui.start();
    assert.equal(ui.puts.length, 0);
    assert.deepEqual(ui.backoffs(), [2000]);
    assert.match(ui.text(), /Retrying 2\/3/);
    await ui.retryAfter(2000);
    assert.deepEqual(ui.registrations[0], ui.registrations[1]);
    assert.deepEqual(ui.puts[0].headers, HEADERS);
    await ui.finish(0, 200);
    assert.equal(ui.checks[0].photoId, PHOTO);
    assert.match(ui.text(), /Original uploaded and verified|Successfully uploaded and verified/);
    ui.unmount();
  });

  test(component + " bounds temporary registration failures to three attempts", async () => {
    const ui = setup(component, { register: () => REGISTRATION_UNAVAILABLE });
    await ui.start();
    assert.deepEqual(ui.backoffs(), [2000]);
    await ui.retryAfter(2000);
    assert.deepEqual(ui.backoffs(), [5000]);
    await ui.retryAfter(5000);
    assert.equal(ui.registrations.length, 3);
    assert.equal(ui.puts.length, 0);
    assert.equal(ui.checks.length, 0);
    assert.deepEqual(ui.backoffs(), []);
    assert.match(ui.text(), /Automatic upload retries exhausted.*Upload registration is temporarily unavailable/);
    ui.unmount();
  });

  test(component + " keeps unknown registration failures out of automatic retry", async () => {
    const ui = setup(component, { register: () => ({ success: false, code: "UNKNOWN_REGISTRATION_FAILURE" }) });
    await ui.start();
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.puts.length, 0);
    assert.deepEqual(ui.backoffs(), []);
    assert.match(ui.text(), /The upload could not be registered/);
    ui.unmount();
  });

  test(component + " retries a lost registration response before sending any bytes", async () => {
    let first = true;
    const ui = setup(component, { register: (_call, result) => {
      if (first) {
        first = false;
        throw new TypeError("Failed to fetch");
      }
      return result;
    } });
    await ui.start();
    assert.equal(ui.puts.length, 0);
    assert.deepEqual(ui.backoffs(), [2000]);
    await ui.retryAfter(2000);
    assert.deepEqual(ui.registrations[0], ui.registrations[1]);
    await ui.finish(0, 200);
    assert.equal(ui.puts.length, 1);
    assert.equal(ui.checks[0].photoId, PHOTO);
    ui.unmount();
  });

  test(component + " retries a reset only after absence, preserving photo ID and signed headers", async () => {
    const ui = setup(component, { verify: (_call, count) => count <= 2 ? MISSING : VERIFIED });
    await ui.start();
    await ui.finish(0, "network");
    assert.equal(ui.checks.length, 1);
    assert.equal(ui.puts.length, 1);
    assert.deepEqual(ui.backoffs(), [2000]);
    assert.match(ui.text(), /Retrying 2\/3/);

    await ui.retryAfter(2000);
    assert.equal(ui.checks.length, 2, "recheck absence after backoff");
    assert.match(ui.text(), /Upload attempt.*2.*3/);
    assert.deepEqual(ui.registrations, [
      { eventId: EVENT, metadata: FILE, photoId: undefined },
      { eventId: EVENT, metadata: FILE, photoId: PHOTO },
    ]);
    assert.notEqual(ui.puts[0].url, ui.puts[1].url);
    for (const put of ui.puts) assert.deepEqual(put.headers, HEADERS);
    await ui.finish(1, 200);
    assert.equal(ui.checks.length, 3);
    assert.ok(ui.checks.every(({ photoId }) => photoId === PHOTO));
    assert.match(ui.text(), /Original uploaded and verified|Successfully uploaded and verified/);
    assert.deepEqual(ui.backoffs(), []);
    ui.unmount();
  });

  test(component + " unmount cancels pending retry timers and ignores stale callbacks", async () => {
    const ui = setup(component, { verify: () => MISSING });
    await ui.start();
    await ui.finish(0, 429);
    const pending = [...ui.timers.values()];
    assert.deepEqual(ui.backoffs(), [2000]);
    ui.unmount();
    assert.equal(ui.timers.size, 0);
    for (const { callback } of pending) callback();
    await flush();
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.puts.length, 1);
    assert.equal(ui.timers.size, 0);
  });
}

test("a PUT that committed before the connection reset needs no second transfer", async () => {
  const ui = setup("BulkUploader", { verify: () => ALREADY_VERIFIED });
  await ui.start();
  await ui.finish(0, "network");
  assert.equal(ui.puts.length, 1);
  assert.equal(ui.checks.length, 1);
  assert.deepEqual(ui.backoffs(), []);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("an original that appears during backoff is verified without a second PUT", async () => {
  const ui = setup("BulkUploader", { verify: (_call, count) => count === 1 ? MISSING : VERIFIED });
  await ui.start();
  await ui.finish(0, 503);
  await ui.retryAfter(2000);
  assert.equal(ui.checks.length, 2);
  assert.equal(ui.registrations.length, 1);
  assert.equal(ui.puts.length, 1);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("temporary verification failure after successful PUT retries HEAD without another transfer", async () => {
  const ui = setup("BulkUploader", { verify: (_call, count) => count === 1 ? UNAVAILABLE : VERIFIED });
  await ui.start();
  await ui.finish(0, 200);
  assert.deepEqual(ui.backoffs(), [2000]);
  await ui.retryAfter(2000);
  assert.equal(ui.registrations.length, 1);
  assert.equal(ui.puts.length, 1);
  assert.equal(ui.checks.length, 2);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("after a 412, temporary errors retry strict verification only", async () => {
  for (const finalCheck of [ALREADY_VERIFIED, MISSING]) {
    const ui = setup("BulkUploader", { verify: (_call, count) => count === 1 ? UNAVAILABLE : finalCheck });
    await ui.start();
    await ui.finish(0, 412);
    await ui.retryAfter(2000);
    assert.equal(ui.puts.length, 1);
    assert.deepEqual(ui.checks.map(({ checkStoredOriginal }) => checkStoredOriginal), [true, true]);
    assert.deepEqual(ui.backoffs(), []);
    if (finalCheck.success) assert.match(ui.text(), /Original uploaded and verified/);
    else {
      assert.match(ui.text(), /original could not be found in storage/i);
      assert.doesNotMatch(ui.text(), /Original uploaded and verified/);
    }
    ui.unmount();
  }
});

test("automatic attempts stop at three and manual retry starts a fresh cycle", async () => {
  let stored = false;
  const ui = setup("BulkUploader", { verify: () => stored ? VERIFIED : MISSING });
  await ui.start();
  await ui.finish(0, 429);
  await ui.retryAfter(2000);
  await ui.finish(1, 503);
  assert.deepEqual(ui.backoffs(), [5000]);
  await ui.retryAfter(5000);
  await ui.finish(2, 502);
  assert.equal(ui.puts.length, 3);
  assert.deepEqual(ui.backoffs(), []);
  assert.match(ui.text(), /Retry .*Failed Uploads/);
  const retry = ui.button();
  retry();
  // Clicking the same control before the queue runs cannot create two transfers.
  retry();
  ui.fire(100);
  await flush();
  assert.equal(ui.puts.length, 4);
  assert.equal(ui.registrations.at(-1).photoId, PHOTO);
  assert.match(ui.text(), /Upload attempt.*1.*3/);
  stored = true;
  await ui.finish(3, 200);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("403 and non-transient PUT errors do not sign fresh URLs or retry automatically", async () => {
  for (const status of [400, 403, 501]) {
    const ui = setup("BulkUploader");
    await ui.start();
    await ui.finish(0, status);
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.checks.length, 0);
    assert.deepEqual(ui.backoffs(), []);
    assert.match(ui.text(), /Storage refused|Storage rejected/);
    assert.doesNotMatch(ui.text(), /Retry .*Failed Uploads/);
    ui.unmount();
  }
});

test("structured validation, access and mismatch failures stop the automatic cycle", async () => {
  for (const code of ["INVALID_FILE_METADATA", "OPERATION_RESTRICTED", "RETRY_METADATA_MISMATCH"]) {
    const ui = setup("BulkUploader", { register: () => ({ success: false, code, message: "Upload rejected." }) });
    await ui.start();
    assert.equal(ui.registrations.length, 1);
    assert.equal(ui.puts.length, 0);
    assert.deepEqual(ui.backoffs(), []);
    ui.unmount();
  }
  const ui = setup("BulkUploader", {
    verify: () => ({ success: false, code: "ORIGINAL_METADATA_MISMATCH", message: "Stored metadata differs." }),
  });
  await ui.start();
  await ui.finish(0, "network");
  assert.equal(ui.puts.length, 1);
  assert.deepEqual(ui.backoffs(), []);
  assert.match(ui.text(), /stored original does not match/i);
  ui.unmount();
});

test("temporary registration failure after confirmed absence retains the known photo ID", async () => {
  let registrations = 0;
  const ui = setup("BulkUploader", {
    register: (_call, result) => ++registrations === 2 ? REGISTRATION_UNAVAILABLE : result,
    verify: (_call, count) => count <= 3 ? MISSING : VERIFIED,
  });
  await ui.start();
  await ui.finish(0, "network");
  await ui.retryAfter(2000);
  assert.equal(ui.puts.length, 1);
  assert.equal(ui.registrations[1].photoId, PHOTO);
  assert.deepEqual(ui.backoffs(), [5000]);
  await ui.retryAfter(5000);
  assert.equal(ui.registrations[2].photoId, PHOTO);
  assert.equal(ui.checks.length, 3, "recheck the original before signing and resending");
  await ui.finish(1, 200);
  assert.match(ui.text(), /Original uploaded and verified/);
  ui.unmount();
});

test("single uploader ignores duplicate clicks during active work and backoff", async () => {
  const ui = setup("SingleUploader", { verify: () => MISSING });
  ui.select([FILE]);
  ui.click();
  ui.click();
  await flush();
  assert.equal(ui.puts.length, 1);
  await ui.finish(0, "network");
  ui.click();
  await flush();
  assert.equal(ui.puts.length, 1);
  assert.deepEqual(ui.backoffs(), [2000]);
  await ui.retryAfter(2000);
  assert.equal(ui.puts.length, 2);
  ui.unmount();
  assert.equal(ui.requests[1].aborted, true);
  await flush();
  assert.equal(ui.checks.length, 2, "unmount does not verify the aborted PUT");
  assert.equal(ui.timers.size, 0);
});

test("bulk backoff releases its slot and a due retry still waits behind four active uploads", async () => {
  const batch = Array.from({ length: 6 }, (_, index) => ({ ...FILE, name: index + ".jpg" }));
  const ui = setup("BulkUploader", {
    register: ({ metadata, photoId }, result) => ({ ...result, photoId: photoId ?? metadata.name }),
    verify: ({ photoId }) => photoId === batch[0].name ? MISSING : VERIFIED,
  });
  await ui.start(batch);
  assert.deepEqual(ui.puts.map(({ body }) => body), batch.slice(0, 4));
  await ui.finish(0, "network");
  ui.fire(100);
  await flush();
  assert.equal(ui.puts[4].body, batch[4]);
  assert.deepEqual(ui.backoffs(), [2000]);
  await ui.finish(1, 200);
  ui.fire(100);
  await flush();
  assert.equal(ui.puts[5].body, batch[5]);

  await ui.retryAfter(2000);
  assert.equal(ui.puts.length, 6, "all four active slots are occupied");
  await ui.finish(2, 200);
  ui.fire(100);
  await flush();
  assert.equal(ui.puts.length, 7);
  assert.equal(ui.puts[6].body, batch[0]);
  assert.equal(ui.registrations.at(-1).photoId, batch[0].name);
  ui.unmount();
});

test("bulk releases a registration slot during backoff and caps active transfers at four", async () => {
  const batch = Array.from({ length: 5 }, (_, index) => ({ ...FILE, name: index + ".jpg" }));
  let first = true;
  const ui = setup("BulkUploader", { register: ({ metadata }, result) => {
    if (metadata.name === batch[0].name && first) {
      first = false;
      return REGISTRATION_UNAVAILABLE;
    }
    return result;
  } });
  await ui.start(batch);
  assert.equal(ui.registrations.length, 4);
  ui.fire(100);
  await flush();
  assert.deepEqual(ui.puts.map(({ body }) => body), batch.slice(1));
  await ui.retryAfter(2000);
  assert.equal(ui.registrations.length, 5, "the due retry waits behind four active transfers");
  await ui.finish(0, 200);
  ui.fire(100);
  await flush();
  assert.deepEqual(ui.registrations[5], ui.registrations[0]);
  assert.equal(ui.puts[4].body, batch[0]);
  ui.unmount();
});
