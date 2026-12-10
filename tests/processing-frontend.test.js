/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { harness } = require("./helpers/processing-loader.cjs");
const { fixturePhotos, renderUI } = require("./helpers/processing-ui-fixtures.cjs");
const model = harness().load("src/lib/processing-status.ts");
const policy = harness().load("src/lib/processing-policy.ts");
const EVENT = "11111111-1111-4111-8111-111111111111";
const tick = () => new Promise(setImmediate);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { resolve, reject, promise }; };
const snapshot = (photos) => ({ photos, photosToProcess: photos.filter((p) => p.retry?.eligible).map((p) => ({ id: p.id })), restrictions: { blocked: false, suspended: false } });

test("actual UI renders upload, queue, READY, backoff, exhausted and invalid/expired lease states without raw errors", () => {
  const html = renderUI();
  for (const text of ["Pending upload", "Uploaded · queued", "Processing", "READY", "Waiting for retry backoff", "Waiting for automatic retry", "Retry cycle exhausted", "Interrupted · lease expired", "Needs inspection"]) assert.ok(html.includes(text), text);
  assert.match(html, /1 of 10 photos READY \(10%\)/);
  assert.equal((html.match(/aria-label="Retry processing /g) || []).length, 1);
  assert.match(html, /Cycle 1: 3\/3 attempts · 3 total attempts/);
  assert.match(html, /server-side processing and later recovery are best-effort/);
  assert.doesNotMatch(html, /secret-token-value|credential:password|example\.invalid/);
});
test("READY progress uses actual records and a changing denominator, never upload completion", () => {
  const photos = fixturePhotos();
  assert.equal(model.processingSummary(photos).ready, 1);
  assert.equal(model.processingSummary(photos).readyPercent, 10);
  assert.equal(model.processingSummary([...photos, { ...photos[1], id: "new-upload" }]).readyPercent, 9);
  assert.equal(model.processingSummary(Array.from({ length: 2000 }, (_, n) => ({ ...photos[3], id: String(n), status: n ? "READY" : "UPLOADED" }))).readyPercent, 99);
  assert.equal(model.processingSummary([]).readyPercent, 0);
  const source = fs.readFileSync(path.join(__dirname, "../src/app/dashboard/events/[id]/BulkUploader.tsx"), "utf8");
  assert.match(source, /100% transferred does not mean READY/);
  assert.match(source, /Original uploaded/); assert.match(source, /Retry \{retryableFailedCount\} Failed Uploads/);
});
test("frontend retry/backoff/cycle interpretation agrees with backend policy, including legacy failure zero", () => {
  const now = Date.now();
  for (const attempt of [0, 1, 2, 3, 4, 5, 6, 9]) {
    for (const age of [0, 15000, 60000]) {
      const photo = { ...fixturePhotos(now)[5], processingAttempts: attempt, updatedAt: new Date(now - age).toISOString() };
      const backend = policy.retryDetails({ ...photo, updatedAt: new Date(photo.updatedAt) }, now);
      const state = model.photoProcessingState(photo, now);
      assert.equal(state === "exhausted", backend.exhausted);
      assert.equal(state === "retryable", backend.backoffEligible);
      assert.equal(model.retryPermitted(photo, { blocked: false, suspended: false }), backend.canManualRetry);
    }
  }
  assert.match(model.attemptDescription({ ...fixturePhotos()[1], processingAttempts: 3 }), /Cycle 2: 0\/3 attempts · 3 total/);
});
test("blocked and suspended restrictions disable retry controls; READY and mid-cycle rows never get a retry", () => {
  for (const photo of fixturePhotos()) {
    assert.equal(model.retryPermitted(photo, { blocked: false, suspended: false }), photo.processingAttempts === 3 && photo.status === "FAILED");
    assert.equal(model.retryPermitted(photo, { blocked: true, suspended: false }), false);
    assert.equal(model.retryPermitted(photo, { blocked: false, suspended: true }), false);
  }
  const html = renderUI({ initialBlocked: true });
  assert.match(html, /This event is blocked/); assert.doesNotMatch(html, /aria-label="Retry processing /);
});
test("large events render only 50 processing rows with pagination", () => {
  const photos = Array.from({ length: 2500 }, (_, i) => ({ ...fixturePhotos()[1], id: `p-${i}`, fileName: `photo-${i}.jpg` }));
  const html = renderUI({ initialPhotos: photos });
  assert.equal((html.match(/<li /g) || []).length, 50); assert.match(html, /Page 1 of 50/);
  assert.match(html, /0 of 2500 photos READY/); assert.doesNotMatch(html, /photo-50\.jpg/);
});
test("legacy null/invalid lease is inspection-only, expired lease is interrupted, and neither is healthy active work", () => {
  const photo = fixturePhotos()[2];
  for (const lease of [null, "not-a-date"]) assert.equal(model.photoProcessingState({ ...photo, processingLeaseExpiresAt: lease }), "invalid");
  assert.equal(model.photoProcessingState({ ...photo, processingLeaseExpiresAt: new Date(0).toISOString() }), "expired");
  assert.equal(model.processingSummary(fixturePhotos()).processing, 1);
});

function observerTest(photos, transport) {
  let time = 0, timerId = 0, shown = true;
  const timers = new Map(), calls = [], states = [], restrictions = [], errors = [];
  const fetch = async (url, options) => { calls.push({ url, options }); return transport ? transport(url, options, time) : Response.json(snapshot(photos)); };
  const h = harness();
  const observer = h.load("src/lib/processing-poller.ts").createProcessingPoller(EVENT, {
    onSnapshot: (value) => states.push(value), onRestriction: (value) => restrictions.push(value), onError: () => errors.push(true),
  }, { fetch, now: () => time, visible: () => shown,
    setTimer: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, at: time + delay }); return id; }, clearTimer: (id) => timers.delete(id) });
  return { observer, calls, states, restrictions, errors, timers,
    hide() { shown = false; observer.pause(); }, show() { shown = true; observer.wake(); },
    async step(delta = 0) { time += delta; const due = [...timers].filter(([, t]) => t.at <= time).sort((a, b) => a[1].at - b[1].at)[0];
      if (due) { timers.delete(due[0]); due[1].fn(); } await tick(); },
  };
}
test("polling stops for empty/READY/exhausted/pending-only/null-lease snapshots and resumes on new upload", async () => {
  for (const photos of [[], [fixturePhotos()[0]], [fixturePhotos()[3]], [fixturePhotos()[6]], [fixturePhotos()[8]]]) {
    const t = observerTest(photos); t.observer.wake(); await t.step();
    assert.equal(t.states.length, 1); assert.equal(t.timers.size, 0);
    t.observer.wake(true); await t.step(); assert.equal(t.states.length, 2); t.observer.stop();
  }
});
test("status requests do not overlap; wake during an in-flight request produces one fresh follow-up", async () => {
  const pending = deferred(); let calls = 0;
  const t = observerTest([], () => ++calls === 1 ? pending.promise : Response.json(snapshot([])));
  t.observer.wake(); await t.step(); t.observer.wake(); t.observer.wake(); await t.step(); assert.equal(calls, 1);
  pending.resolve(Response.json(snapshot([]))); await tick(); await t.step(); assert.equal(calls, 2); assert.equal(t.timers.size, 0); t.observer.stop();
});
test("unmount aborts status work, clears timers and suppresses subsequent state writes", async () => {
  const pending = deferred(); const t = observerTest([], () => pending.promise);
  t.observer.wake(); await t.step(); t.observer.stop();
  assert.equal(t.calls[0].options.signal.aborted, true);
  pending.resolve(Response.json(snapshot(fixturePhotos()))); await tick();
  assert.equal(t.states.length, 0); assert.equal(t.errors.length, 0); assert.equal(t.timers.size, 0);
});
test("hidden pages pause polling and visible pages resume", async () => {
  const t = observerTest([fixturePhotos()[1]]); t.observer.wake(); await t.step(); assert.equal(t.timers.size, 1);
  t.hide(); await t.step(10000); assert.equal(t.calls.length, 1);
  t.show(); await t.step(); assert.equal(t.calls.length, 2); t.observer.stop();
});
test("browser recovery waits 30 seconds, uses only owner POST, and never dispatches exhausted/invalid/backoff rows", async () => {
  const photo = { ...fixturePhotos()[1], retry: { eligible: true, canManualRetry: false, retryAt: null } };
  const t = observerTest([photo], (url) => Response.json(url.includes("processing-status") ? snapshot([photo]) : { success: true }));
  t.observer.wake(); await t.step(); assert.equal(t.calls.length, 1);
  await t.step(29999); assert.equal(t.calls.filter((c) => c.options.method === "POST").length, 0);
  await t.step(5000); await t.step(); assert.equal(t.calls.filter((c) => c.options.method === "POST").length, 1);
  assert.ok(t.calls.every((c) => !c.url.includes("internal/") && !c.options.headers)); t.observer.stop();
  for (const wrong of [fixturePhotos()[4], fixturePhotos()[6], fixturePhotos()[8], fixturePhotos()[3]]) {
    const p = { ...wrong, retry: { eligible: true, canManualRetry: true, retryAt: new Date(Date.now() + 60000).toISOString() } };
    const s = observerTest([p]); s.observer.wake(); await s.step(); await s.step(60000);
    assert.equal(s.calls.some((c) => c.options.method === "POST"), false); s.observer.stop();
  }
});
test("supplementary recovery is single in-flight, rate-limited and aborted on unmount", async () => {
  const photo = { ...fixturePhotos()[1], retry: { eligible: true, retryAt: null } }, pending = deferred();
  const t = observerTest([photo], (url) => url.includes("processing-status") ? Response.json(snapshot([photo])) : pending.promise);
  t.observer.wake(); await t.step(); await t.step(30000); await t.step(30000);
  const posts = t.calls.filter((c) => c.options.method === "POST"); assert.equal(posts.length, 1);
  t.observer.stop(); assert.equal(posts[0].options.signal.aborted, true); pending.reject(new Error("Aborted")); await tick(); assert.equal(t.timers.size, 0);
});
test("restrictions stop polling; transient errors back off without exposing transport errors", async () => {
  for (const [status, restriction] of [[401, {}], [403, { blocked: true }], [403, { suspended: true }]]) {
    const t = observerTest([], () => Response.json({ restrictions: restriction }, { status }));
    t.observer.wake(); await t.step(); assert.equal(t.restrictions.length, 1); assert.equal(t.timers.size, 0); t.observer.stop();
  }
  const t = observerTest([], async () => { throw new Error("credential-secret"); }); t.observer.wake(); await t.step();
  assert.equal(t.errors.length, 1); assert.equal([...t.timers.values()][0].at, 5000);
  await t.step(5000); assert.equal([...t.timers.values()][0].at, 15000); t.observer.stop();
});
test("a retryable 500 status response backs off, then polling resumes with the successful snapshot", async () => {
  let requests = 0;
  const ready = { ...fixturePhotos()[0], status: "READY" };
  const t = observerTest([ready], () => ++requests === 1
    ? Response.json({ error: "Unable to load processing status." }, { status: 500 })
    : Response.json(snapshot([ready])));
  t.observer.wake();
  await t.step();
  assert.equal(t.errors.length, 1);
  assert.equal(t.restrictions.length, 0);
  await t.step(4999);
  assert.equal(requests, 1);
  await t.step(1);
  assert.equal(requests, 2);
  assert.equal(t.states[0].photos[0].status, "READY");
  assert.equal(t.timers.size, 0);
  t.observer.stop();
});

function componentTest(photos, retry = async () => ({ success: true }), globals = {}, verifyUpload) {
  let cursor = 0, callbacks, mounted = true, writesAfterUnmount = 0;
  const slots = [], effects = [], listeners = new Map(), cleanup = [], wakeCalls = [];
  const selections = [];
  let routerRefreshes = 0;
  const router = { refresh() { routerRefreshes++; } };
  const react = {
    useState(initial) { const key = cursor++; if (!(key in slots)) slots[key] = typeof initial === "function" ? initial() : initial;
      return [slots[key], (value) => { if (!mounted) writesAfterUnmount++; slots[key] = typeof value === "function" ? value(slots[key]) : value; }]; },
    useRef(initial) { const key = cursor++; if (!(key in slots)) slots[key] = { current: initial }; return slots[key]; },
    useMemo: (fn) => fn(), useEffect(fn) { const key = cursor++; if (!(key in slots)) { slots[key] = true; effects.push(fn); } },
  };
  const eventTarget = {
    addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name) => listeners.delete(name),
    dispatchEvent: (event) => { selections.push(event); return false; },
  };
  const jsx = (type, props) => ({ type, props });
  const h = harness({ react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" }, "lucide-react": {},
    "next/navigation": { useRouter: () => router }, "./actions": { retryPhotoProcessing: retry, verifyUpload },
    "src/lib/processing-poller.ts": { createProcessingPoller: (id, value) => { assert.equal(id, EVENT); callbacks = value; return { wake: (...args) => wakeCalls.push(args), pause() {}, stop() {} }; } },
  }, {}, {
    window: eventTarget, document: { ...eventTarget, visibilityState: "visible" },
    CustomEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    ...globals,
  });
  const Component = h.load("src/app/dashboard/events/[id]/ProcessingDriver.tsx").default;
  return { render() { cursor = 0; const tree = Component({ eventId: EVENT, initialPhotos: photos, initialObservedAt: globals.Date?.now() ?? Date.now() }); while (effects.length) cleanup.push(effects.shift()()); return tree; },
    snapshot(value) { callbacks.onSnapshot(value); }, restriction(value) { callbacks.onRestriction(value); }, error() { callbacks.onError(); },
    unmount() { for (const fn of cleanup) fn?.(); mounted = false; }, listeners, wakeCalls, selections,
    get writesAfterUnmount() { return writesAfterUnmount; }, get routerRefreshes() { return routerRefreshes; } };
}
function nodes(tree, predicate) {
  if (Array.isArray(tree)) return tree.flatMap((child) => nodes(child, predicate));
  if (!tree || typeof tree !== "object") return [];
  return [...(predicate(tree) ? [tree] : []), ...nodes(tree.props?.children, predicate)];
}
const retryButtons = (tree) => nodes(tree, (n) => n.type === "button" && n.props["aria-label"]?.startsWith("Retry processing"));
const uploadCheckButtons = (tree) => nodes(tree, (n) => n.type === "button" && n.props["aria-label"]?.startsWith("Check upload"));
const originalPickers = (tree) => nodes(tree, (n) => n.type === "input" && n.props["aria-label"]?.startsWith("Select original"));
const pendingUpload = () => ({ ...fixturePhotos()[0], canCheckUpload: true });

test("Check upload is only available for eligible pending rows without a local upload or restriction", () => {
  const photo = pendingUpload();
  const c = componentTest([photo, { ...photo, id: "legacy", canCheckUpload: false }, { ...photo, id: "ready", status: "READY" }]);
  assert.equal(uploadCheckButtons(c.render()).length, 1);
  const activity = c.listeners.get("gallery-upload-activity");
  activity({ detail: { eventId: "another-event", photoId: photo.id, active: true } });
  assert.equal(uploadCheckButtons(c.render()).length, 1);
  activity({ detail: { eventId: EVENT, photoId: photo.id, active: true } });
  assert.equal(uploadCheckButtons(c.render()).length, 0);
  assert.match(JSON.stringify(c.render()), /uploader is handling this file/);
  activity({ detail: { eventId: EVENT, photoId: photo.id, active: false } });
  assert.equal(uploadCheckButtons(c.render()).length, 1);
  c.restriction({ blocked: true, suspended: false });
  assert.equal(uploadCheckButtons(c.render()).length, 0);
  c.restriction({ blocked: false, suspended: true });
  assert.equal(uploadCheckButtons(c.render()).length, 0);
  c.unmount();
});

test("Check upload prevents duplicate requests and refreshes status without crediting READY", async () => {
  const photo = pendingUpload(), result = deferred(), checks = [];
  const c = componentTest([photo], undefined, {}, (id) => { checks.push(id); return result.promise; });
  const check = uploadCheckButtons(c.render())[0].props.onClick;
  check(); check();
  assert.deepEqual(checks, [photo.id]);
  assert.equal(uploadCheckButtons(c.render())[0].props.disabled, true);
  assert.match(JSON.stringify(c.render()), /Checking the original in storage/);
  result.resolve({ success: true, code: "NEWLY_VERIFIED" });
  await tick();
  check();
  assert.equal(checks.length, 1);
  assert.deepEqual(c.wakeCalls.at(-1), [true]);
  assert.match(JSON.stringify(c.render()), /Original verified/);
  const progress = nodes(c.render(), (node) => node.props.role === "progressbar")[0];
  assert.equal(progress.props["aria-valuenow"], 0);
  c.snapshot(snapshot([{ ...photo, status: "UPLOADED", canCheckUpload: false }]));
  assert.equal(uploadCheckButtons(c.render()).length, 0);
  assert.match(JSON.stringify(c.render()), /Uploaded · queued/);
  c.unmount();
});

test("only a confirmed missing original offers reselection for the exact pending photo", async () => {
  for (const [code, message] of [
    ["ORIGINAL_NOT_FOUND", /select the original file again/i],
    ["ORIGINAL_METADATA_MISMATCH", /stored original does not match/i],
    ["TEMPORARY_STORAGE_FAILURE", /storage is temporarily unavailable/i],
    ["UNKNOWN_VERIFICATION_FAILURE", /original could not be verified/i],
    ["OPERATION_RESTRICTED", /do not have access/i],
  ]) {
    const photo = pendingUpload();
    const c = componentTest([photo], undefined, {}, async () => ({
      success: false, code, message: "https://secret.invalid/?X-Amz-Signature=opaque",
    }));
    uploadCheckButtons(c.render())[0].props.onClick();
    await tick();
    assert.match(JSON.stringify(c.render()), message);
    assert.doesNotMatch(JSON.stringify(c.render()), /secret\.invalid|X-Amz-Signature/);
    const pickers = originalPickers(c.render());
    assert.equal(pickers.length, code === "ORIGINAL_NOT_FOUND" ? 1 : 0);
    if (pickers.length) {
      const file = { name: photo.fileName, size: 1024, type: "image/jpeg" };
      const currentTarget = { files: [file], value: "original.jpg" };
      pickers[0].props.onChange({ currentTarget });
      assert.equal(currentTarget.value, "");
      assert.equal(c.selections[0].type, "gallery-reselect-pending-upload");
      assert.equal(c.selections[0].cancelable, true);
      assert.deepEqual({ ...c.selections[0].detail }, { eventId: EVENT, photoId: photo.id, file });
      const activity = c.listeners.get("gallery-upload-activity");
      activity({ detail: { eventId: EVENT, photoId: photo.id, active: true } });
      assert.doesNotMatch(JSON.stringify(c.render()), message);
      activity({ detail: { eventId: EVENT, photoId: photo.id, active: false } });
      assert.equal(originalPickers(c.render()).length, 0);
    }
    c.unmount();
  }
});

test("Check upload ignores a result arriving after unmount", async () => {
  const result = deferred();
  const c = componentTest([pendingUpload()], undefined, {}, () => result.promise);
  uploadCheckButtons(c.render())[0].props.onClick();
  c.unmount();
  result.resolve({ success: true, code: "ALREADY_VERIFIED" });
  await tick();
  assert.equal(c.writesAfterUnmount, 0);
  assert.equal(c.wakeCalls.length, 1);
});
test("manual retry prevents duplicate submission, shows pending/accepted states, refreshes polling and never claims READY", async () => {
  const pending = deferred(); let calls = 0;
  const photo = fixturePhotos()[6];
  const c = componentTest([photo], () => { calls++; return pending.promise; });
  let button = retryButtons(c.render())[0]; button.props.onClick(); button.props.onClick();
  assert.equal(calls, 1); assert.equal(retryButtons(c.render())[0].props.disabled, true);
  pending.resolve({ success: true }); await tick();
  assert.match(JSON.stringify(c.render()), /Retry requested\. Processing has not completed yet/);
  c.snapshot(snapshot([photo])); button = retryButtons(c.render())[0]; button.props.onClick(); assert.equal(calls, 1);
  c.snapshot(snapshot([{ ...photo, status: "UPLOADED" }])); assert.equal(retryButtons(c.render()).length, 0);
  c.snapshot(snapshot([{ ...photo, status: "READY", processingAttempts: 4 }]));
  assert.doesNotMatch(JSON.stringify(c.render()), /Retry requested\. Processing has not completed yet/);
  assert.equal(c.wakeCalls.some((args) => args[0] === true), true); c.unmount();
});
test("rejected retry is safe and refreshes restrictions; suspended UI hides photo controls", async () => {
  const c = componentTest([fixturePhotos()[6]], async () => { throw new Error("https://credential:token@example.invalid secret-token-value"); });
  retryButtons(c.render())[0].props.onClick(); await tick();
  let tree = JSON.stringify(c.render()); assert.match(tree, /could not be completed/); assert.doesNotMatch(tree, /secret-token-value|credential:token/);
  c.restriction({ blocked: false, suspended: true }); tree = JSON.stringify(c.render());
  assert.match(tree, /account is suspended/); assert.equal(retryButtons(c.render()).length, 0); c.unmount();
});
test("component removes upload/visibility listeners and suppresses late retry writes after unmount", async () => {
  const pending = deferred(); const c = componentTest([fixturePhotos()[6]], () => pending.promise);
  retryButtons(c.render())[0].props.onClick();
  const upload = c.listeners.get("photo-uploaded"); upload({ detail: { eventId: "other" } }); const before = c.wakeCalls.length;
  upload({ detail: { eventId: EVENT } }); assert.equal(c.wakeCalls.length, before + 1);
  c.listeners.get("photo-upload-started")({ detail: { eventId: EVENT } }); assert.equal(c.wakeCalls.length, before + 2);
  c.unmount(); assert.equal(c.listeners.size, 0); pending.resolve({ success: true }); await tick(); assert.equal(c.writesAfterUnmount, 0);
});
test("gallery keeps READY-only tiles and limits the initial grid to 120", () => {
  const React = require("react"); const { renderToStaticMarkup } = require("react-dom/server");
  const h = harness({ react: React, "react/jsx-runtime": require("react/jsx-runtime"), "lucide-react": require("lucide-react"),
    "@headlessui/react": { Dialog: () => null, DialogBackdrop: () => null, DialogPanel: () => null } });
  const Grid = h.load("src/app/dashboard/events/[id]/GalleryGrid.tsx").default;
  const photos = Array.from({ length: 1001 }, (_, i) => ({ id: `p-${i}`, status: i ? "READY" : "FAILED", fileName: `p-${i}`, thumbKey: "placeholder", webKey: "placeholder" }));
  const html = renderToStaticMarkup(React.createElement(Grid, { eventId: EVENT, photos }));
  assert.equal((html.match(/id="photo-tile-/g) || []).length, 120); assert.match(html, /Show more READY/);
  assert.doesNotMatch(html, /photos\/p-0\/view/);
});
test("browser recovery also refuses an event with two live leases", async () => {
  const photos = fixturePhotos(0);
  const queued = { ...photos[1], retry: { eligible: true, retryAt: null } };
  const t = observerTest([queued, photos[2], { ...photos[2], id: "second-live" }]);
  t.observer.wake(); await t.step(); await t.step(30000);
  assert.equal(t.calls.some((call) => call.options.method === "POST"), false); t.observer.stop();
});
test("a later exhausted cycle permits a new individual request and clears old acceptance text", async () => {
  let calls = 0; const photo = fixturePhotos()[6];
  const c = componentTest([photo], async () => { calls++; return { success: true }; });
  retryButtons(c.render())[0].props.onClick(); await tick();
  c.snapshot(snapshot([{ ...photo, status: "UPLOADED" }])); c.render();
  c.snapshot(snapshot([{ ...photo, processingAttempts: 6 }]));
  const tree = c.render(); assert.match(JSON.stringify(tree), /Cycle 2: 3\/3 attempts · 6 total attempts/);
  assert.doesNotMatch(JSON.stringify(tree), /Retry requested\. Processing has not completed/);
  assert.equal(retryButtons(tree)[0].props.disabled, false);
  retryButtons(tree)[0].props.onClick(); await tick(); assert.equal(calls, 2); c.unmount();
});
test("dashboard client props omit raw errors and unneeded derivative keys from processing metadata", async () => {
  const owner = "33333333-3333-4333-8333-333333333333";
  const photo = { ...fixturePhotos()[6], updatedAt: new Date(), processingError: "Authorization Bearer secret-token-value",
    thumbKey: "private-thumb-key", webKey: "private-web-key", width: null, height: null, fileSize: 1024n };
  const pending = { ...photo, id: "pending-original", status: "PENDING", originalKey: "private-pending-original" };
  const event = { id: EVENT, photographerId: owner, name: "Fixture", publicId: "fixture", isBlocked: false,
    status: "DRAFT", date: new Date(), photos: [photo, pending], photoCount: 0, storageBytes: 0n };
  const jsx = (type, props) => ({ type, props });
  const h = harness({ "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" }, "lucide-react": {}, "next/link": "link",
    "next/navigation": { notFound: () => { throw new Error("Unexpected not found"); } },
    "src/lib/auth-guards.ts": { requireActivePhotographer: async () => ({ id: owner }) },
    "src/lib/db.ts": { prisma: { event: { findUnique: async () => event } } },
    "src/lib/processing-dispatch.ts": { dispatchProcessingTick: async () => ({ accepted: false }) },
    "./BulkUploader": "upload", "./ProcessingDriver": "processing", "./GalleryGrid": "grid", "./PublishToggle": "publish", "./EventDeletion": "deletion" });
  const tree = await h.load("src/app/dashboard/events/[id]/page.tsx").default({ params: Promise.resolve({ id: EVENT }) });
  const [processing, upload] = nodes(tree, (n) => n.type === "processing")[0].props.initialPhotos;
  assert.equal(processing.webKey, undefined); assert.equal(processing.thumbKey, undefined);
  assert.doesNotMatch(JSON.stringify(processing), /secret-token-value/);
  assert.equal(upload.canCheckUpload, true);
  assert.equal(upload.originalKey, undefined);
  assert.doesNotMatch(JSON.stringify(tree, (_, value) => typeof value === "bigint" ? value.toString() : value), /private-pending-original/);
  assert.equal(nodes(tree, (n) => n.type === "grid")[0].props.photos[0].processingError, undefined);
});
test("status responses and unexpected retry errors never forward legacy tokens or SDK strings", async () => {
  const owner = "33333333-3333-4333-8333-333333333333", photoId = "22222222-2222-4222-8222-222222222222";
  const secret = "Authorization: Bearer secret-token-value R2_ACCESS_KEY_ID=fake-key";
  const h = harness({ "src/lib/auth-guards.ts": { requireAuthenticatedUser: async () => ({ id: owner, status: "ACTIVE" }), requireActivePhotographer: async () => ({ id: owner }) },
    "src/lib/db.ts": { prisma: { $queryRaw: async (sql) => sql.join("").includes('FROM "Event" e')
      ? [{ isBlocked: false, needsTerminalSweep: false }] : [
        { ...fixturePhotos()[6], id: photoId, updatedAt: new Date(), processingError: secret, eligible: false, canCheckUpload: false },
        { ...fixturePhotos()[0], updatedAt: new Date(), eligible: false, canCheckUpload: true },
      ] } },
    "src/lib/processing.ts": { sweepExpiredEventLeases: async () => assert.fail("Unexpected lease sweep"),
      retryExhaustedPhoto: async () => { throw new Error(secret); } },
    "@aws-sdk/s3-request-presigner": {} });
  const response = await h.load("src/app/api/events/[id]/processing-status/route.ts").GET({}, { params: Promise.resolve({ id: EVENT }) });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.doesNotMatch(JSON.stringify(body), /secret-token-value|fake-key|private-pending-original/);
  assert.equal(body.photos.find((photo) => photo.status === "PENDING").canCheckUpload, true);
  await assert.rejects(h.load("src/app/dashboard/events/[id]/actions.ts").retryPhotoProcessing(photoId), /Unable to request processing retry/);
  assert.doesNotMatch(JSON.stringify(h.logs), /secret-token-value|fake-key/);
});
test("integration storage safety net rejects an unmocked command before transport", () => {
  const result = spawnSync(process.execPath, ["--require", path.join(__dirname, "helpers/no-storage-requests.cjs"), "-e",
    'const { S3Client, DeleteObjectCommand } = require("@aws-sdk/client-s3"); const client = new S3Client({region:"auto",endpoint:"https://offline.invalid",credentials:{accessKeyId:"offline",secretAccessKey:"offline"}}); client.send(new DeleteObjectCommand({Bucket:"offline",Key:"offline"})).then(()=>process.exit(1)).catch(error=>{ if(!error.message.includes("Live storage requests are disabled"))process.exit(1); });' ], { encoding: "utf8" });
  assert.equal(result.status, 0);
});
test("display-only lease clock marks interruption even when status stalls; it dispatches no work", () => {
  let now = 1000; const timers = new Map();
  class Clock extends Date { static now() { return now; } }
  const c = componentTest([fixturePhotos(now)[2]], undefined, { Date: Clock,
    setTimeout: (fn) => { timers.set(1, fn); return 1; }, clearTimeout: (id) => timers.delete(id) });
  assert.match(JSON.stringify(c.render()), /A worker holds a live processing lease/);
  const wakes = c.wakeCalls.length;
  now = 301001; timers.get(1)();
  assert.match(JSON.stringify(c.render()), /Interrupted · lease expired/);
  assert.equal(c.wakeCalls.length, wakes); c.unmount(); assert.equal(timers.size, 0);
});
test("an unacknowledged READY grid refresh can be retried by a subsequent status refresh", () => {
  const c = componentTest([]); c.render();
  const ready = snapshot([fixturePhotos()[3]]);
  c.snapshot(ready); c.render(); assert.equal(c.routerRefreshes, 1);
  // A request is not proof the new RSC props actually arrived.
  c.snapshot(ready); c.render(); assert.equal(c.routerRefreshes, 2); c.unmount();
});
