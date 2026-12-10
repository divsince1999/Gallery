/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const event = "11111111-1111-4111-8111-111111111111";
const photo = "22222222-2222-4222-8222-222222222222";
const prefix = `events/${event}/`;

function storageFixture({ legacy = false, fail = false } = {}) {
  const state = new Map();
  const key = (bucket, suffix) => `${bucket}:${prefix}${suffix}`;
  const originals = "offline-private", derivatives = "offline-public";
  const orphan = `web/${photo}_f1_a95.webp`;
  state.set(key(derivatives, orphan), 100);
  if (legacy) state.set(key(derivatives, `web/${photo}_a1.webp`), 100);
  // Bigger than two batches to cover both the attempt offset and the bounded
  // listing cursor. Only one derivative exists; all other writes are potential.
  const rows = [{ id: photo, originalKey: null, webKey: null, thumbKey: null, processingAttempts: legacy ? 1 : 52 }];
  class ListObjectsV2Command { constructor(input) { this.input = input; } }
  const h = harness({
    "src/lib/db.ts": { prisma: { photo: { findMany: async () => rows } } },
    "@aws-sdk/client-s3": { ListObjectsV2Command },
    "src/lib/r2.ts": { R2_BUCKET_NAME: originals, R2_PUBLIC_BUCKET_NAME: derivatives, r2Client: { send: async (command) => {
      const { Bucket, Prefix, StartAfter, MaxKeys } = command.input;
      assert.equal(Prefix, prefix);
      assert.ok(MaxKeys > 0 && MaxKeys <= 48);
      const keys = [...state.keys()].filter(k => k.startsWith(`${Bucket}:${Prefix}`)).map(k => k.slice(Bucket.length + 1))
        .filter(Key => !StartAfter || Key > StartAfter).sort();
      return { IsTruncated: keys.length > MaxKeys, Contents: keys.slice(0, MaxKeys).map(Key => ({ Key, Size: state.get(`${Bucket}:${Key}`) })) };
    } } },
    "src/lib/storage-write-marker.ts": { putStorageWriteMarker: async (bucket, Key) => {
      assert.ok(Key.startsWith(prefix));
      if (fail && Key.endsWith("_f1_a1.webp")) { fail = false; throw new Error("injected PUT error"); }
      state.set(`${bucket}:${Key}`, 0);
    }, storageWriteMarkerPresent: async (bucket, Key) => state.get(`${bucket}:${Key}`) === 0 },
  });
  return { fence: h.load("src/lib/event-storage-fencing.ts").fenceEventStorage, state, key, originals, derivatives, orphan };
}

test("fencing checkpoints potential missing keys and all listing pages; a failed batch can restart", async () => {
  const { fence, state, key, originals, derivatives, orphan } = storageFixture({ fail: true });
  await assert.rejects(fence(event, null), /did not complete/);
  let checkpoint = null, steps = 0;
  do { checkpoint = await fence(event, checkpoint); } while (checkpoint !== null && ++steps < 10);
  assert.equal(checkpoint, null);
  assert.ok(steps >= 3);
  assert.equal(state.size, 106);
  assert.equal(state.get(key(originals, `originals/${photo}`)), 0);
  assert.equal(state.get(key(derivatives, `thumbs/${photo}_f1_a52.webp`)), 0);
  assert.equal(state.get(key(derivatives, orphan)), 0);
  assert.ok([...state.values()].every(size => size === 0));
});

test("a legacy derivative found under a fenced event is not silently certified", async () => {
  const { fence, state, key, derivatives } = storageFixture({ legacy: true });
  await assert.rejects(fence(event, null), /legacy object/);
  assert.equal(state.get(key(derivatives, `web/${photo}_a1.webp`)), 100);
});

test("real PostgreSQL: checkpoints, retry and exactly one release for a fenced gallery", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  const url = new URL(process.env.DATABASE_URL);
  assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
  assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
  const db = new PrismaClient();
  const actor = { id: randomUUID(), email: `fence-${randomUUID()}@test.internal` };
  const ids = [randomUUID(), randomUUID(), randomUUID()];
  const registeredPhoto = randomUUID();
  function service(client) {
    return harness({ "src/lib/db.ts": { prisma: client }, "src/lib/event-cleanup-storage.ts": { cleanEventStorage: forbidden },
      "src/lib/event-storage-fencing.ts": { fenceEventStorage: forbidden } }).load("src/lib/event-deletion.ts").deleteOwnedEvent;
  }
  const deleteEvent = service(db);
  const count = () => db.event.count({ where: { photographerId: actor.id } });
  const check = () => db.event.findUnique({ where: { id: ids[0] } });
  const cursor = '{"phase":"derivatives","after":""}';
  try {
    await db.photographer.create({ data: { ...actor, passwordHash: "fixture" } });
    await db.event.createMany({ data: ids.map(id => ({ id, publicId: id, name: "Disposable fencing DB test", clientName: "Fixture",
      date: new Date(), photographerId: actor.id, fencedStorageWrites: true, status: "PUBLISHED" })) });
    await db.photo.create({ data: { id: registeredPhoto, eventId: ids[0], fileName: "fixture.jpg", mimeType: "image/jpeg", fileSize: 10n,
      originalKey: `events/${ids[0]}/originals/${registeredPhoto}`, status: "READY", processingAttempts: 1 } });
    assert.equal(await deleteEvent(actor, ids[0], "DELETE", forbidden, async () => { throw new Error("partial storage failure"); }), "retry");
    assert.equal((await check()).deletionFenceCursor, null);
    assert.ok((await check()).isBlocked);
    assert.equal(await count(), 3);
    assert.equal(await deleteEvent(actor, ids[0], "", forbidden, async (_, input) => { assert.equal(input, null); return cursor; }), "more");
    assert.equal((await check()).deletionFenceCursor, cursor);
    const failed = { $transaction: (fn, options) => db.$transaction(tx => fn({ $queryRaw: tx.$queryRaw.bind(tx),
      photo: tx.photo, event: tx.event, auditLog: { create: () => { throw new Error("injected final audit failure"); } } }), options) };
    assert.equal(await service(failed)(actor, ids[0], "", forbidden, async () => null), "retry");
    assert.equal((await check()).deletionFenceCursor, cursor);
    assert.equal(await db.photo.count({ where: { id: registeredPhoto } }), 1);
    const outcomes = await Promise.all([1,2].map(() => deleteEvent(actor, ids[0], "", forbidden, async () => null)));
    assert.equal(outcomes.filter(value => value === "fenced-complete").length, 1);
    assert.equal(await count(), 2);
    const logs = await db.auditLog.findMany({ where: { targetId: ids[0], action: "EVENT_DELETED" } });
    assert.equal(logs.length, 1);
    assert.deepEqual(logs[0].metadata, { removedPhotoRows: 1, photographContentRemoved: true, writeMarkersRetained: true });
  } finally {
    await db.auditLog.deleteMany({ where: { actorId: actor.id, targetId: { in: ids } } });
    await db.photo.deleteMany({ where: { eventId: { in: ids }, event: { photographerId: actor.id } } });
    await db.event.deleteMany({ where: { id: { in: ids }, photographerId: actor.id } });
    await db.photographer.deleteMany({ where: { id: actor.id, email: actor.email } });
    assert.equal(await db.event.count({ where: { id: { in: ids } } }), 0);
    assert.equal(await db.auditLog.count({ where: { actorId: actor.id } }), 0);
    assert.equal(await db.photo.count({ where: { id: registeredPhoto } }), 0);
    assert.equal(await db.photographer.count({ where: { id: actor.id } }), 0);
    await db.$disconnect();
  }
});
