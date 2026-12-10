/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { harness } = require("./helpers/processing-loader.cjs");

test("quota defaults, exact integer settings and verified/reserved accounting", () => {
  const { eventUploadLimits, summarizeOriginalUsage } = harness().load("src/lib/upload-quota.ts");
  assert.deepEqual({ ...eventUploadLimits({}) }, { originalBytes: 10000000000n, photos: 3000 });
  assert.equal(eventUploadLimits({ GALLERY_EVENT_MAX_ORIGINAL_BYTES: "9007199254740993" }).originalBytes, 9007199254740993n);
  for (const value of ["", "-1", "0", "abc", "3.2", "9223372036854775808"]) {
    assert.throws(() => eventUploadLimits({ GALLERY_EVENT_MAX_ORIGINAL_BYTES: value }), /Invalid/);
  }
  const photos = [["PENDING",0], ["UPLOADING",0], ["UPLOADED",0], ["PROCESSING",1], ["READY",1], ["FAILED",0], ["FAILED",3]]
    .map(([status, processingAttempts]) => ({ status, processingAttempts, originalKey: "object", fileSize: 90n, webSizeBytes: 20n, thumbSizeBytes: 10n }));
  photos.push({ ...photos[4], originalKey: null });
  assert.deepEqual({ ...summarizeOriginalUsage(photos) }, { committedBytes: 360n, reservedBytes: 360n, registeredPhotos: 8 });
});

test("server registration serializes original bytes and photo slots in real PostgreSQL", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  for (const connection of [process.env.DATABASE_URL, process.env.DIRECT_URL].filter(Boolean)) {
    const url = new URL(connection);
    assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
    assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
    assert.equal(url.pathname, "/postgres");
    assert.equal(url.searchParams.has("host") || url.searchParams.has("port"), false);
  }
  const db = new PrismaClient();
  const parallel = new PrismaClient();
  const email = `event-quota-${randomUUID()}@test.internal`;
  const accountId = randomUUID(), otherId = randomUUID();
  const eventIds = [];
  const mimeType = "image/jpeg";
  const file = (name, size) => ({ name: `${name}.jpg`, size, type: mimeType });
  function actions(client, id = accountId, bytes = "1000", photos = "4") {
    return harness({
      "src/lib/db.ts": { prisma: client },
      "src/lib/auth-guards.ts": { AuthError: class extends Error {}, requireActivePhotographer: async () => ({ id, sessionRevision: 0 }) },
      "@aws-sdk/s3-request-presigner": { getSignedUrl: async () => "https://offline.invalid/put?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match" },
    }, { GALLERY_EVENT_MAX_ORIGINAL_BYTES: bytes, GALLERY_EVENT_MAX_PHOTOS: photos }).load("src/app/dashboard/events/[id]/actions.ts");
  }
  async function event(photographerId = accountId) {
    const id = randomUUID();
    eventIds.push(id);
    await db.event.create({ data: { id, publicId: id, photographerId, name: "Disposable quota test", clientName: "Fixture", date: new Date() } });
    return id;
  }
  async function seed(eventId, name, fileSize, status = "PENDING", processingAttempts = 0) {
    const id = randomUUID();
    return db.photo.create({ data: { id, eventId, fileName: file(name, 1).name, fileSize: BigInt(fileSize), mimeType,
      status, processingAttempts, originalKey: `events/${eventId}/originals/${id}` } });
  }
  async function totals(eventId, count, bytes) {
    const found = await db.photo.aggregate({ where: { eventId }, _count: true, _sum: { fileSize: true } });
    assert.equal(found._count, count);
    assert.equal(found._sum.fileSize ?? 0n, BigInt(bytes));
  }

  try {
    await db.photographer.createMany({ data: [{ id: accountId, email, passwordHash: "fixture" }, { id: otherId, email: `other-${email}`, passwordHash: "fixture" }] });
    const register = actions(db).generateUploadUrl;
    const registerConcurrent = actions(parallel).generateUploadUrl;
    const bytes = await event();
    const pending = await seed(bytes, "resume", 400);
    await seed(bytes, "legacy-failure", 300, "FAILED");
    assert.equal((await register(bytes, file("below", 100))).code, "PUT_REQUIRED");
    assert.equal((await register(bytes, file("exact", 200))).code, "PUT_REQUIRED");
    assert.equal((await register(bytes, file("over", 1))).code, "EVENT_PHOTO_LIMIT");
    assert.equal((await register(bytes, file("resume", 400), pending.id)).photoId, pending.id);
    assert.equal((await register(bytes, file("resume", 400))).photoId, pending.id);
    await totals(bytes, 4, 1000);

    const byteRace = await event();
    await seed(byteRace, "base", 600, "FAILED", 2);
    const race = await Promise.all([register(byteRace, file("first", 400)), registerConcurrent(byteRace, file("second", 400))]);
    assert.deepEqual(race.map(result => result.code).sort(), ["EVENT_STORAGE_LIMIT", "PUT_REQUIRED"]);
    assert.equal((await register(byteRace, file("base", 600))).code, "DUPLICATE");
    assert.equal((await register(byteRace, file("excess", 1))).code, "EVENT_STORAGE_LIMIT");
    await totals(byteRace, 2, 1000);

    const photoRace = await event();
    await seed(photoRace, "base", 1);
    const count1 = actions(db, accountId, "1000", "2").generateUploadUrl;
    const count2 = actions(parallel, accountId, "1000", "2").generateUploadUrl;
    const countRace = await Promise.all([count1(photoRace, file("a", 1)), count2(photoRace, file("b", 1))]);
    assert.deepEqual(countRace.map(result => result.code).sort(), ["EVENT_PHOTO_LIMIT", "PUT_REQUIRED"]);
    await totals(photoRace, 2, 2);

    const grandfathered = await event();
    const old = await seed(grandfathered, "old", 1001);
    assert.equal((await register(grandfathered, file("more", 1))).code, "EVENT_STORAGE_LIMIT");
    assert.equal((await register(grandfathered, file("old", 1001), old.id)).photoId, old.id);
    await totals(grandfathered, 1, 1001);

    const independent = await event();
    const foreign = await event(otherId);
    assert.equal((await register(independent, file("independent", 1000))).code, "PUT_REQUIRED");
    assert.equal((await register(foreign, file("not-yours", 1))).code, "OPERATION_RESTRICTED");
    assert.equal((await register(independent, file("old", 1001), old.id)).code, "OPERATION_RESTRICTED");
    await totals(foreign, 0, 0);
  } finally {
    await db.photo.deleteMany({ where: { eventId: { in: eventIds } } });
    await db.event.deleteMany({ where: { id: { in: eventIds }, photographerId: { in: [accountId, otherId] } } });
    await db.photographer.deleteMany({ where: { id: { in: [accountId, otherId] }, email: { in: [email, `other-${email}`] } } });
    assert.equal(await db.photo.count({ where: { eventId: { in: eventIds } } }), 0);
    assert.equal(await db.event.count({ where: { id: { in: eventIds } } }), 0);
    assert.equal(await db.photographer.count({ where: { id: { in: [accountId, otherId] } } }), 0);
    await Promise.all([db.$disconnect(), parallel.$disconnect()]);
  }
});
