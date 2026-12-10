/* eslint-disable @typescript-eslint/no-require-imports */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { PrismaClient } = require("@prisma/client");
const { harness, forbidden } = require("./helpers/processing-loader.cjs");

const id = "11111111-1111-4111-8111-111111111111";
const photo = "22222222-2222-4222-8222-222222222222";
const prefix = `events/${id}/`;
class ListObjectsV2Command { constructor(input) { this.input = input; } }
class DeleteObjectsCommand { constructor(input) { this.input = input; } }

function cleanupModule() {
  return harness({ "@aws-sdk/client-s3": { ListObjectsV2Command, DeleteObjectsCommand } }).load("src/lib/event-cleanup-storage.ts");
}

test("exact event cleanup drains bounded batches and checks fresh listings before claiming absence", async () => {
  const originals = new Set([prefix + "originals/" + photo]);
  const derivatives = new Set(Array.from({ length: 101 }, (_, i) => prefix + `web/${photo}_a${i + 1}.webp`));
  const lists = { "offline-private": originals, "offline-public": derivatives };
  let deletes = 0;
  const client = { async send(command) {
    const input = command.input;
    const objects = lists[input.Bucket];
    if (command instanceof ListObjectsV2Command) {
      assert.equal(input.Prefix, prefix);
      assert.ok([1, 100].includes(input.MaxKeys));
      return { Prefix: prefix, IsTruncated: objects.size > input.MaxKeys,
        Contents: [...objects].slice(0, input.MaxKeys).map(Key => ({ Key })) };
    }
    deletes++;
    assert.ok(input.Delete.Objects.length <= 100);
    input.Delete.Objects.forEach(({ Key }) => assert.ok(objects.delete(Key)));
    return {};
  } };
  const { cleanEventStorage } = cleanupModule();
  assert.equal(await cleanEventStorage(id, client), false);
  assert.equal(derivatives.size, 1);
  assert.equal(await cleanEventStorage(id, client), true);
  assert.equal(deletes, 3);
  assert.equal(await cleanEventStorage(id, client), true);
  assert.equal(deletes, 3);
});

test("scope violations, per-object failures and failed verification never prove absence", async () => {
  const { cleanEventStorage } = cleanupModule();
  await assert.rejects(cleanEventStorage("../brand/logos", { send: forbidden }), /scope/);
  for (const unsafe of [`events/${id}-sibling/originals/${photo}`, prefix + "brand/logo.png", prefix + "../originals/" + photo]) {
    await assert.rejects(cleanEventStorage(id, { async send(command) {
      assert.ok(command instanceof ListObjectsV2Command);
      return { IsTruncated: false, Contents: [{ Key: unsafe }] };
    } }), /Unrecognized/);
  }
  for (const mode of ["partial", "unconfirmed-list", "list-error"]) {
    const client = { async send(command) {
      if (command instanceof DeleteObjectsCommand) return mode === "partial" ? { Errors: [{ Code: "AccessDenied" }] } : {};
      if (command.input.MaxKeys === 100) return { IsTruncated: false, Contents: [{ Key: prefix + "thumbs/" + photo + ".webp" }] };
      if (mode === "unconfirmed-list") return {};
      if (mode === "list-error") throw new Error("verification network failure");
      return { IsTruncated: false };
    } };
    await assert.rejects(cleanEventStorage(id, client), /not complete|Unconfirmed|verification/);
  }
});

test("real development DB: deletion protects ownership, pending slots, stale writers and finalization retry", {
  skip: process.env.GALLERY_RUN_DEV_DB_TESTS !== "1",
}, async () => {
  for (const target of [process.env.DATABASE_URL, process.env.DIRECT_URL].filter(Boolean)) {
    const url = new URL(target);
    assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
    assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
    assert.equal(url.pathname, "/postgres");
    assert.equal(url.searchParams.has("host") || url.searchParams.has("port"), false);
  }
  const db = new PrismaClient();
  const actor = { id: randomUUID(), email: `deletion-${randomUUID()}@test.internal` };
  const other = { id: randomUUID(), email: `deletion-${randomUUID()}@test.internal` };
  const ids = [];
  const successfulRedirect = new Error("redirected");
  const sign = async () => "https://offline.invalid/put?X-Amz-SignedHeaders=content-length%3Bcontent-type%3Bhost%3Bif-none-match";
  function app(client, account = actor) {
    return harness({ "src/lib/db.ts": { prisma: client },
      "src/lib/event-cleanup-storage.ts": { cleanEventStorage: forbidden },
      "src/lib/auth-guards.ts": { AuthError: class extends Error {}, requireActivePhotographer: async () => ({ ...account, sessionRevision: 0 }),
        requireSessionIdentity: async () => ({ id: account.id, sessionRevision: 0 }), PHOTOGRAPHER_ROLES: ["PHOTOGRAPHER", "ADMIN"] },
      "next/navigation": { redirect: () => { throw successfulRedirect; } },
      "@aws-sdk/s3-request-presigner": { getSignedUrl: sign }, bcryptjs: {}, crypto: require("node:crypto"),
    });
  }
  function seed(attributes = {}) {
    const id = randomUUID(); ids.push(id);
    return db.event.create({ data: { id, name: "Synthetic deletion test", publicId: id, clientName: "Fixture",
      photographerId: actor.id, date: new Date(), ...attributes } });
  }
  const eventForm = new FormData();
  for (const [key,value] of Object.entries({name:"Replacement fixture",clientName:"Fixture",date:"2026-12-09",galleryAccessMode:"link"})) eventForm.set(key,value);
  const file = { name: "not-written.jpg", size: 500, type: "image/jpeg" };
  const recordCount = (id, action) => db.auditLog.count({ where: { targetId: id, action } });
  try {
    await db.photographer.createMany({ data: [actor, other].map(owner=>({...owner,passwordHash:"fixture"})) });
    const clean = await seed();
    const held = await seed({ status: "PUBLISHED", galleryAccessRevision: 7 });
    const neighbor = await seed({ photoCount: 1, storageBytes: 9200n });
    const pristine = await db.photo.create({ data: { eventId: clean.id, fileName: "unissued.jpg", fileSize: 25n, mimeType: "image/jpeg" } });
    const h = app(db);
    const { deleteOwnedEvent } = h.load("src/lib/event-deletion.ts");
    const mutations = h.load("src/app/dashboard/events/[id]/actions.ts");
    assert.equal(await deleteOwnedEvent(other, clean.id, "DELETE"), "restricted");
    assert.equal(await deleteOwnedEvent(actor, clean.id, "delete"), "confirmation");
    const registered = await mutations.generateUploadUrl(held.id, file);
    assert.equal(registered.code, "PUT_REQUIRED");
    const leased = await db.photo.create({ data: { eventId: held.id, status: "PROCESSING", fileName: "lease.jpg",
      fileSize: 25n, mimeType: "image/jpeg", originalKey: `events/${held.id}/originals/${randomUUID()}`,
      processingAttempts: 1, processingLeaseExpiresAt: new Date(Date.now() + 60_000) } });
    assert.equal(await deleteOwnedEvent(actor, held.id, "DELETE"), "writers");
    assert.equal(await deleteOwnedEvent(actor, held.id, "DELETE"), "writers");
    assert.equal(await recordCount(held.id,"EVENT_DELETION_REQUESTED"), 1);
    const closed = await db.event.findUnique({ where: { id: held.id } });
    assert.ok(closed.deletionRequestedAt && closed.isBlocked);
    assert.equal(closed.status, "DRAFT");
    assert.equal(closed.galleryAccessRevision, 8);
    await assert.rejects(db.event.update({ where: { id: held.id }, data: { isBlocked: false } }));
    assert.equal((await mutations.generateUploadUrl(held.id,file,registered.photoId)).code, "OPERATION_RESTRICTED");
    assert.equal((await mutations.verifyUpload(registered.photoId)).code, "OPERATION_RESTRICTED");
    await assert.rejects(mutations.togglePublishEvent(held.id,"PUBLISHED"), /blocked/);
    const processing = h.load("src/lib/processing.ts");
    const context = { eventId: held.id, photographerId: actor.id, photoId: leased.id, claimedAttempt: 1 };
    await assert.rejects(processing.claimPhotoProcessing(leased.id, actor.id, db), /blocked/);
    assert.equal(await processing.renewProcessingLease(context,db),false);
    assert.equal(await processing.finalizePhotoProcessing(context,{},db),false);
    await db.photo.update({where:{id:leased.id},data:{processingLeaseExpiresAt:new Date(0)}});
    await db.event.update({where:{id:held.id},data:{deletionRequestedAt:new Date(0)}});
    assert.equal(await deleteOwnedEvent(actor, held.id, ""), "writers");
    assert.match((await h.load("src/app/dashboard/events/actions.ts").createEvent(eventForm)).error,/retained-event limit/);

    assert.equal(await deleteOwnedEvent(actor, clean.id, "DELETE", async () => false), "more");
    assert.equal(await deleteOwnedEvent(actor, clean.id, "", async () => { throw new Error("listed storage failed"); }), "retry");
    assert.equal(await db.event.count({where:{photographerId:actor.id}}),3);
    const failedDatabase = { $transaction: (fn, options) => db.$transaction(tx => fn({
      $queryRaw: tx.$queryRaw.bind(tx), photo: tx.photo, event: tx.event,
      auditLog: { create: (args) => {
        if (args.data.action === "EVENT_DELETED") throw new Error("injected final audit/write failure");
        return tx.auditLog.create(args);
      } },
    }),options) };
    assert.equal(await app(failedDatabase).load("src/lib/event-deletion.ts").deleteOwnedEvent(actor, clean.id, "", async () => true), "retry");
    assert.ok(await db.photo.findUnique({where:{id:pristine.id}}));
    assert.ok(await db.event.findUnique({where:{id:clean.id}}));
    assert.equal(await recordCount(clean.id,"EVENT_DELETED"),0);
    const outcomes = await Promise.all([1,2].map(() => deleteOwnedEvent(actor,clean.id,"",async () => true)));
    assert.equal(outcomes.filter(result=>result==="complete").length,1);
    assert.equal(await recordCount(clean.id,"EVENT_DELETED"),1);
    assert.equal(await db.photo.count({where:{id:pristine.id}}),0);
    assert.equal((await db.event.findUnique({where:{id:neighbor.id}})).storageBytes,9200n);
    await assert.rejects(h.load("src/app/dashboard/events/actions.ts").createEvent(eventForm), successfulRedirect);
    assert.equal(await db.event.count({where:{photographerId:actor.id}}),3);
  } finally {
    const owners=[actor.id,other.id];
    await db.auditLog.deleteMany({where:{actorId:{in:owners},targetId:{in:ids},action:{in:["EVENT_DELETED","EVENT_DELETION_REQUESTED"]}}});
    await db.photo.deleteMany({where:{event:{photographerId:{in:owners}}}});
    await db.event.deleteMany({where:{photographerId:{in:owners}}});
    await db.photographer.deleteMany({where:{id:{in:owners},email:{in:[actor.email,other.email]}}});
    assert.equal(await db.photographer.count({where:{id:{in:owners}}}),0);
    assert.equal(await db.event.count({where:{photographerId:{in:owners}}}),0);
    assert.equal(await db.auditLog.count({where:{actorId:{in:owners}}}),0);
    await db.$disconnect();
  }
});
