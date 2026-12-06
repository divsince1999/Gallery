/* eslint-disable @typescript-eslint/no-require-imports */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// Fail closed before constructing clients or importing production modules. This
// file performs real writes; it is intentionally NOT part of offline validation.
if (process.env.GALLERY_RUN_DEV_DB_TESTS !== "1") {
  console.log("SKIPPED: worker integration tests require explicit isolated-development opt-in.");
  process.exit(0);
}
function assertDevelopmentTarget(value) {
  try {
    const url = new URL(value);
    assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
    assert.equal(url.hostname, "aws-0-ap-northeast-2.pooler.supabase.com");
    assert.equal(decodeURIComponent(url.username), "postgres.ctakeggqzevyvnijwayy");
    assert.ok(["5432", "6543"].includes(url.port));
    assert.equal(url.pathname, "/postgres");
    assert.ok(!url.searchParams.has("host") && !url.searchParams.has("port"));
  } catch {
    throw new Error("Refusing integration tests: isolated development database target not verified");
  }
}
assertDevelopmentTarget(process.env.DATABASE_URL);
if (process.env.DIRECT_URL) assertDevelopmentTarget(process.env.DIRECT_URL);
const { PrismaClient } = require("@prisma/client");

// Separate database connection pools to guarantee real concurrent database sessions
const worker1Db = new PrismaClient();
const worker2Db = new PrismaClient();

// Load the actual production functions extracted from src/lib/processing.ts using jiti
const jiti = require("jiti")(__filename, {
  alias: { "@": path.resolve(__dirname, "../src") },
});
const {
  claimPhotoProcessing,
  renewProcessingLease,
  finalizePhotoProcessing,
  markProcessingFailed,
  retryExhaustedPhoto,
} = jiti("../src/lib/processing");
const { reconcileEventCounters } = jiti("../src/lib/event-counters");
const { findProcessingCandidate } = jiti("../src/lib/processing-worker");

const TEST_RUN_ID = `worker_test_${Date.now()}`;
const EMAIL_ACTIVE = `${TEST_RUN_ID}_active@test.internal`;
const EMAIL_SUSPENDED = `${TEST_RUN_ID}_suspended@test.internal`;
const TEST_OWNER_IDS = [randomUUID(), randomUUID()];
console.log("Disposable worker-test photographer IDs:", TEST_OWNER_IDS.join(", "));

const DUMMY_FINALIZATION_DATA = {
  webKey: "events/web/dummy.webp",
  thumbKey: "events/thumbs/dummy.webp",
  width: 1920,
  height: 1080,
  originalBytes: 5000,
  webBytes: 2000,
  thumbBytes: 500,
};

describe("Phase 2A Production Worker Functions & Concurrency Enforcement Tests", () => {
  let activePhotographer;
  let suspendedPhotographer;
  let normalEvent;
  let blockedEvent;

  before(async () => {
    activePhotographer = await worker1Db.photographer.create({
      data: {
        id: TEST_OWNER_IDS[0],
        email: EMAIL_ACTIVE,
        passwordHash: "hash_test_placeholder",
        name: "Active Photographer",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    suspendedPhotographer = await worker1Db.photographer.create({
      data: {
        id: TEST_OWNER_IDS[1],
        email: EMAIL_SUSPENDED,
        passwordHash: "hash_test_placeholder",
        name: "Suspended Photographer",
        role: "PHOTOGRAPHER",
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspensionReason: "Controlled Worker Concurrency Test Suspension",
      },
    });

    normalEvent = await worker1Db.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_norm`,
        photographerId: activePhotographer.id,
        name: "Normal Event",
        clientName: "Client Normal",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    blockedEvent = await worker1Db.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_blocked`,
        photographerId: activePhotographer.id,
        name: "Blocked Event",
        clientName: "Client Blocked",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: true,
        blockedAt: new Date(),
        blockedReason: "Administrative Block Test",
      },
    });
  });

  after(async () => {
    try {
      await worker1Db.photo.deleteMany({
        where: { event: { photographerId: { in: TEST_OWNER_IDS } } },
      });
      await worker1Db.event.deleteMany({
        where: { photographerId: { in: TEST_OWNER_IDS } },
      });
      await worker1Db.photographer.deleteMany({
        where: { id: { in: TEST_OWNER_IDS } },
      });
      assert.equal(await worker1Db.photographer.count({ where: { id: { in: TEST_OWNER_IDS } } }), 0);
      assert.equal(await worker1Db.event.count({ where: { photographerId: { in: TEST_OWNER_IDS } } }), 0);
      console.log("Cleanup verified: zero test-owned photographers/events remain (photos deleted first).");
    } finally {
      await Promise.all([worker1Db.$disconnect(), worker2Db.$disconnect()]);
    }
  });

  // =========================================================================
  // Scenario 1: Suspended photographer cannot claim a processing job
  // =========================================================================
  it("Scenario 1: Suspended photographer cannot claim a processing job via claimPhotoProcessing", async () => {
    const suspendedEvent = await worker1Db.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_susp_ev`,
        photographerId: suspendedPhotographer.id,
        name: "Suspended Event",
        clientName: "Client Susp",
        date: new Date(),
        status: "PUBLISHED",
      },
    });

    const photo = await worker1Db.photo.create({
      data: {
        eventId: suspendedEvent.id,
        fileName: "susp_claim.jpg",
        fileSize: BigInt(1024),
        mimeType: "image/jpeg",
        originalKey: `events/${suspendedEvent.id}/originals/susp.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    await assert.rejects(
      async () => {
        await claimPhotoProcessing(photo.id, suspendedPhotographer.id, worker1Db);
      },
      (err) => {
        assert.match(err.message, /Account is suspended/);
        return true;
      }
    );

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "UPLOADED");
    assert.equal(photoDb.processingAttempts, 0);
    assert.equal(photoDb.processingLeaseExpiresAt, null);
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: suspendedEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker1Db.photo.delete({ where: { id: photo.id } });
    await worker1Db.event.delete({ where: { id: suspendedEvent.id } });
  });

  // =========================================================================
  // Scenario 2: Blocked event cannot claim a processing job
  // =========================================================================
  it("Scenario 2: Blocked event cannot claim a processing job via claimPhotoProcessing", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: blockedEvent.id,
        fileName: "blocked_claim.jpg",
        fileSize: BigInt(1024),
        mimeType: "image/jpeg",
        originalKey: `events/${blockedEvent.id}/originals/blocked.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    await assert.rejects(
      async () => {
        await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
      },
      (err) => {
        assert.match(err.message, /Event is administratively blocked/);
        return true;
      }
    );

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "UPLOADED");
    assert.equal(photoDb.processingAttempts, 0);
    assert.equal(photoDb.processingLeaseExpiresAt, null);
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: blockedEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 3: Photographer suspended after claim: actual lease renewal rejects
  // =========================================================================
  it("Scenario 3: Photographer suspended after claim: actual renewProcessingLease rejects", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen3.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen3.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimRes.claimed, true);
    const initialLease = claimRes.context.leaseExpiresAt;

    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "SUSPENDED" },
    });

    const renewed = await renewProcessingLease(claimRes.context, worker1Db);
    assert.equal(renewed, false, "renewProcessingLease must return false when photographer is suspended");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 1);
    assert.equal(photoDb.processingLeaseExpiresAt.getTime(), initialLease.getTime(), "Lease was not extended");
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "ACTIVE" },
    });

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 4: Event blocked after claim: actual lease renewal rejects
  // =========================================================================
  it("Scenario 4: Event blocked after claim: actual renewProcessingLease rejects", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen4.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen4.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimRes.claimed, true);
    const initialLease = claimRes.context.leaseExpiresAt;

    await worker2Db.event.update({
      where: { id: normalEvent.id },
      data: { isBlocked: true },
    });

    const renewed = await renewProcessingLease(claimRes.context, worker1Db);
    assert.equal(renewed, false, "renewProcessingLease must return false when event is blocked");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 1);
    assert.equal(photoDb.processingLeaseExpiresAt.getTime(), initialLease.getTime());
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker2Db.event.update({
      where: { id: normalEvent.id },
      data: { isBlocked: false },
    });

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 5: Photographer suspended before finalization: actual finalization rejects
  // =========================================================================
  it("Scenario 5: Photographer suspended before finalization: actual finalizePhotoProcessing rejects, photo is not READY, counters do not increment", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen5.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen5.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimRes.claimed, true);

    const initialEvent = await worker1Db.event.findUnique({
      where: { id: normalEvent.id },
      select: { photoCount: true, storageBytes: true },
    });

    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "SUSPENDED" },
    });

    const finalized = await finalizePhotoProcessing(claimRes.context, DUMMY_FINALIZATION_DATA, worker1Db);
    assert.equal(finalized, false, "finalizePhotoProcessing must return false when photographer is suspended");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING", "Photo must not transition to READY");
    assert.equal(photoDb.webKey, null);
    assert.equal(photoDb.thumbKey, null);
    assert.equal(photoDb.processingAttempts, 1);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, initialEvent.photoCount, "photoCount must not increment");
    assert.equal(eventDb.storageBytes, initialEvent.storageBytes, "storageBytes must not increment");

    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "ACTIVE" },
    });

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 6: Event blocked before finalization: actual finalization rejects
  // =========================================================================
  it("Scenario 6: Event blocked before finalization: actual finalizePhotoProcessing rejects and counters do not increment", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen6.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen6.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimRes.claimed, true);

    const initialEvent = await worker1Db.event.findUnique({
      where: { id: normalEvent.id },
      select: { photoCount: true, storageBytes: true },
    });

    await worker2Db.event.update({
      where: { id: normalEvent.id },
      data: { isBlocked: true },
    });

    const finalized = await finalizePhotoProcessing(claimRes.context, DUMMY_FINALIZATION_DATA, worker1Db);
    assert.equal(finalized, false, "finalizePhotoProcessing must return false when event is blocked");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING", "Photo must not transition to READY");
    assert.equal(photoDb.webKey, null);
    assert.equal(photoDb.thumbKey, null);
    assert.equal(photoDb.processingAttempts, 1);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, initialEvent.photoCount, "photoCount must not increment");
    assert.equal(eventDb.storageBytes, initialEvent.storageBytes, "storageBytes must not increment");

    await worker2Db.event.update({
      where: { id: normalEvent.id },
      data: { isBlocked: false },
    });

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 7: Stale attempt cannot finalize or mark FAILED after a newer attempt has claimed
  // =========================================================================
  it("Scenario 7: Stale attempt cannot finalize or mark FAILED after a newer attempt has claimed the photo", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen7.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen7.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const worker1Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(worker1Claim.claimed, true);
    assert.equal(worker1Claim.context.claimedAttempt, 1);
    const staleContext1 = worker1Claim.context;

    await worker1Db.photo.update({
      where: { id: photo.id },
      data: { processingLeaseExpiresAt: new Date(Date.now() - 5000) },
    });

    const worker2Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
    assert.equal(worker2Claim.claimed, true);
    assert.equal(worker2Claim.context.claimedAttempt, 2, "Worker 2 claimed with incremented attempt 2");

    const staleFinalized = await finalizePhotoProcessing(staleContext1, DUMMY_FINALIZATION_DATA, worker1Db);
    assert.equal(staleFinalized, false, "Stale worker finalizePhotoProcessing must return false");

    const rowsMarkedFailed = await markProcessingFailed(staleContext1, "Stale worker error", worker1Db);
    assert.equal(rowsMarkedFailed, 0, "Stale worker markProcessingFailed must update 0 rows");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING", "Photo remains in PROCESSING owned by Worker 2");
    assert.equal(photoDb.processingAttempts, 2, "Photo attempts counter remains 2");
    assert.equal(photoDb.processingError, null, "Photo error was not overwritten by stale worker");
    assert.ok(photoDb.processingLeaseExpiresAt > new Date(), "Worker 2 active lease is preserved");

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 8: Active lease cannot be reclaimed
  // =========================================================================
  it("Scenario 8: Active lease cannot be reclaimed via production claimPhotoProcessing", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen8.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen8.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const worker1Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(worker1Claim.claimed, true);
    const worker1Lease = worker1Claim.context.leaseExpiresAt;

    const worker2Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
    assert.equal(worker2Claim.claimed, false);
    assert.equal(worker2Claim.reason, "Photo not in a claimable state or attempts exhausted");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 1, "Attempt count was not incremented");
    assert.equal(photoDb.processingLeaseExpiresAt.getTime(), worker1Lease.getTime());
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 9: Expired lease can be reclaimed when attempts remain
  // =========================================================================
  it("Scenario 9: Expired lease can be reclaimed when attempts remain via production claimPhotoProcessing", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen9.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen9.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const worker1Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(worker1Claim.claimed, true);

    await worker1Db.photo.update({
      where: { id: photo.id },
      data: { processingLeaseExpiresAt: new Date(Date.now() - 5000) },
    });

    const worker2Claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
    assert.equal(worker2Claim.claimed, true);
    assert.equal(worker2Claim.context.claimedAttempt, 2);

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 2);
    assert.ok(photoDb.processingLeaseExpiresAt > new Date(), "Lease extended by 5 minutes");
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 10: Third expired attempt is terminally failed
  // =========================================================================
  it("Scenario 10: Third expired attempt is terminally failed by production claimPhotoProcessing sweep", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen10.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen10.jpg`,
        status: "PROCESSING",
        processingAttempts: 3,
        processingLeaseExpiresAt: new Date(Date.now() - 5000),
      },
    });

    const claimResult = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimResult.claimed, false);
    assert.equal(claimResult.code, "terminal-sweep");
    assert.equal(claimResult.reason, "Expired cycle-boundary lease swept");

    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "FAILED", "Photo must be terminally transitioned to FAILED");
    assert.equal(photoDb.processingAttempts, 3);
    assert.equal(photoDb.processingLeaseExpiresAt, null, "Lease expiration cleared");
    assert.equal(photoDb.processingError, "Processing lease expired after retry cycle (3 attempts)");

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 11: Already-expired lease test via production functions
  // =========================================================================
  it("Scenario 11: Already-expired lease: renewal and finalization reject via production functions, and claim successfully reclaims", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen11_expired.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen11_exp.jpg`,
        status: "PROCESSING",
        processingAttempts: 1,
        processingLeaseExpiresAt: new Date(Date.now() - 10000), // explicitly 10s in past
      },
    });

    const context = {
      photoId: photo.id,
      eventId: normalEvent.id,
      photographerId: activePhotographer.id,
      originalKey: `events/${normalEvent.id}/originals/scen11_exp.jpg`,
      claimedAttempt: 1,
      leaseExpiresAt: new Date(Date.now() - 10000),
    };

    // 1. Production renewProcessingLease rejects already-expired lease
    const renewed = await renewProcessingLease(context, worker1Db);
    assert.equal(renewed, false, "renewProcessingLease must reject already-expired lease");

    // 2. Production finalizePhotoProcessing rejects already-expired lease
    const finalized = await finalizePhotoProcessing(context, DUMMY_FINALIZATION_DATA, worker1Db);
    assert.equal(finalized, false, "finalizePhotoProcessing must reject already-expired lease");

    // Assert photo still in PROCESSING with attempt 1
    let photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 1);

    // 3. Production claimPhotoProcessing reclaims already-expired lease
    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
    assert.equal(claimRes.claimed, true, "claimPhotoProcessing must reclaim already-expired lease");
    assert.equal(claimRes.context.claimedAttempt, 2);

    photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 2);
    assert.ok(photoDb.processingLeaseExpiresAt > new Date());
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0);
    assert.equal(eventDb.storageBytes, BigInt(0));

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 12: SQL predicate-semantics test of boundary expressions (> CURRENT_TIMESTAMP vs <= CURRENT_TIMESTAMP)
  // NOTE: This test evaluates SQL comparison semantics of the complementary expressions.
  // Exact equality against the production Photo.processingLeaseExpiresAt column is NOT tested
  // because PostgreSQL columns of type timestamp(3) store millisecond precision while CURRENT_TIMESTAMP
  // provides microsecond precision, preventing exact comparison-time equality without precision truncation.
  // Physical lease expiration against production models is verified via Scenario 11.
  // =========================================================================
  it("Scenario 12: SQL predicate-semantics test of boundary expressions (> CURRENT_TIMESTAMP vs <= CURRENT_TIMESTAMP)", async () => {
    // Direct evaluation of PostgreSQL comparison semantics for the boundary predicates at identical timestamps:
    const [evalRow] = await worker1Db.$queryRaw`
      SELECT
        (ts > ts) AS active_match,
        (ts <= ts) AS expired_match
      FROM (SELECT CURRENT_TIMESTAMP AS ts) q
    `;

    assert.equal(evalRow.active_match, false, "SQL semantics: (ts > ts) evaluates strictly to false");
    assert.equal(evalRow.expired_match, true, "SQL semantics: (ts <= ts) evaluates strictly to true");
  });

  // =========================================================================
  // Scenario 13: Simultaneous claim race test using production claimPhotoProcessing
  // =========================================================================
  it("Scenario 13: Simultaneous claim race between two concurrent workers using production claimPhotoProcessing() and independent Prisma clients", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen13_race.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen13_r.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    // Synchronize two concurrent claim attempts using an execution barrier
    let releaseBarrier;
    const barrier = new Promise((resolve) => {
      releaseBarrier = resolve;
    });

    const task1 = (async () => {
      await barrier;
      return await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    })();

    const task2 = (async () => {
      await barrier;
      return await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
    })();

    // Release both workers simultaneously
    releaseBarrier();
    const [claimResult1, claimResult2] = await Promise.all([task1, task2]);

    // Exactly one claim succeeds; exactly one claim fails
    const successes = [claimResult1, claimResult2].filter((r) => r.claimed === true);
    const failures = [claimResult1, claimResult2].filter((r) => r.claimed === false);

    assert.equal(successes.length, 1, "Exactly one concurrent worker must claim the photo");
    assert.equal(failures.length, 1, "Exactly one concurrent worker must fail to claim");
    assert.equal(failures[0].reason, "Photo not in a claimable state or attempts exhausted");

    // Assert database state after simultaneous claim race
    const photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "PROCESSING");
    assert.equal(photoDb.processingAttempts, 1, "processingAttempts must equal exactly 1 (no duplicate increments)");
    assert.ok(photoDb.processingLeaseExpiresAt > new Date(), "Winning lease remains valid");
    assert.equal(photoDb.processingError, null);

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0, "No premature photoCount mutation");
    assert.equal(eventDb.storageBytes, BigInt(0), "No premature storageBytes mutation");

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });

  // =========================================================================
  // Scenario 14: markProcessingFailed() intentional failure cleanup behavior
  // =========================================================================
  it("Scenario 14: markProcessingFailed() allows failure cleanup after suspension/blocking while strictly rejecting stale attempts", async () => {
    const photo = await worker1Db.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "scen14_fail.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/scen14_f.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    // 1. Worker 1 claims photo
    const claimRes = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
    assert.equal(claimRes.claimed, true);

    // 2. Suspend photographer concurrently
    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "SUSPENDED" },
    });

    // 3. Worker 1 encounters an error and calls markProcessingFailed()
    const rowsUpdated = await markProcessingFailed(
      claimRes.context,
      "Simulated failure after photographer suspension",
      worker1Db
    );

    // Concurrency Verification: Failure recording succeeds without parent locks
    assert.equal(rowsUpdated, 1, "markProcessingFailed must update 1 row for active attempt");

    let photoDb = await worker1Db.photo.findUnique({ where: { id: photo.id } });
    assert.equal(photoDb.status, "FAILED", "Photo transitioned to FAILED");
    assert.equal(photoDb.processingAttempts, 1);
    assert.equal(photoDb.processingLeaseExpiresAt, null, "Lease was cleanly cleared");
    assert.equal(photoDb.processingError, "Simulated failure after photographer suspension");

    const eventDb = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
    assert.equal(eventDb.photoCount, 0, "Counters must not be modified");
    assert.equal(eventDb.storageBytes, BigInt(0));

    // 4. Stale Attempt Rejection:
    // Calling markProcessingFailed with stale attempt = 1 on an already cleared lease must update 0 rows
    const staleRowsUpdated = await markProcessingFailed(
      claimRes.context,
      "Second stale call",
      worker1Db
    );
    assert.equal(staleRowsUpdated, 0, "Stale worker cannot modify Photo once lease is cleared or superseded");

    // Restore photographer
    await worker2Db.photographer.update({
      where: { id: activePhotographer.id },
      data: { status: "ACTIVE" },
    });

    await worker1Db.photo.delete({ where: { id: photo.id } });
  });
  // All scenarios 1-14 above retain their behavioral assertions. Additional V1
  // scenarios exercise the same production helpers against disposable dev rows.
  async function fixture(data = {}) {
    return worker1Db.photo.create({ data: { eventId: normalEvent.id, fileName: `${randomUUID()}.jpg`,
      fileSize: 1024n, mimeType: "image/jpeg", originalKey: "offline-integration-placeholder",
      status: "UPLOADED", ...data } });
  }
  async function reconcile() {
    return worker1Db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${normalEvent.id} FOR UPDATE`;
      return reconcileEventCounters(normalEvent.id, tx);
    });
  }

  it("Scenario 15: three concurrent photos on one event yield exactly two live leases", async () => {
    const photos = await Promise.all([fixture(), fixture(), fixture()]);
    try {
      const results = await Promise.all(photos.map((photo, index) =>
        claimPhotoProcessing(photo.id, activePhotographer.id, index % 2 ? worker2Db : worker1Db)));
      assert.equal(results.filter((r) => r.claimed).length, 2);
      assert.equal(results.filter((r) => r.code === "concurrency-limit").length, 1);
      const rows = await worker1Db.photo.findMany({ where: { id: { in: photos.map((p) => p.id) } } });
      assert.equal(rows.reduce((sum, p) => sum + p.processingAttempts, 0), 2);
      assert.equal(rows.filter((p) => p.processingLeaseExpiresAt > new Date()).length, 2);
      assert.equal(await findProcessingCandidate(normalEvent.id, worker1Db), null);
    } finally { await worker1Db.photo.deleteMany({ where: { id: { in: photos.map((p) => p.id) } } }); }
  });

  it("Scenario 16: expired attempt 4 -> 5; expired attempt 6 -> exhausted FAILED with no increment", async () => {
    for (const attempt of [4, 6]) {
      const photo = await fixture({ status: "PROCESSING", processingAttempts: attempt, processingLeaseExpiresAt: new Date(Date.now() - 5000) });
      try {
        assert.equal((await findProcessingCandidate(normalEvent.id, worker1Db)).id, photo.id);
        const result = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
        const row = await worker1Db.photo.findUnique({ where: { id: photo.id } });
        assert.equal(result.claimed, attempt === 4);
        assert.equal(row.processingAttempts, attempt === 4 ? 5 : 6);
        assert.equal(row.status, attempt === 4 ? "PROCESSING" : "FAILED");
        if (attempt === 6) { assert.equal(result.code, "terminal-sweep"); assert.equal(row.processingLeaseExpiresAt, null); }
      } finally { await worker1Db.photo.delete({ where: { id: photo.id } }); }
    }
  });

  it("Scenario 17: exhausted cycles require explicit retry, preserving tokens/keys; next claim is token 4", async () => {
    const photo = await fixture({ status: "FAILED", processingAttempts: 3, webKey: "old_a3", thumbKey: "old_thumb_a3", processingError: "previous failure" });
    try {
      assert.equal(await findProcessingCandidate(normalEvent.id, worker1Db), null);
      assert.equal((await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db)).claimed, false);
      assert.equal((await retryExhaustedPhoto(photo.id, activePhotographer.id, worker1Db)).retried, true);
      const row = await worker1Db.photo.findUnique({ where: { id: photo.id } });
      assert.equal(row.status, "UPLOADED"); assert.equal(row.processingAttempts, 3);
      assert.equal(row.webKey, "old_a3"); assert.equal(row.thumbKey, "old_thumb_a3");
      assert.equal(row.originalKey, photo.originalKey); assert.equal(row.processingError, null); assert.equal(row.processingLeaseExpiresAt, null);
      assert.equal((await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db)).context.claimedAttempt, 4);
    } finally { await worker1Db.photo.delete({ where: { id: photo.id } }); }
  });

  it("Scenario 18: manual retry rejects READY, PROCESSING, mid-cycle FAILED, other-owner and restricted events", async () => {
    for (const [status, attempts] of [["READY", 3], ["PROCESSING", 3], ["FAILED", 4], ["UPLOADED", 3]]) {
      const photo = await fixture({ status, processingAttempts: attempts });
      try {
        assert.equal((await retryExhaustedPhoto(photo.id, activePhotographer.id, worker1Db)).retried, false);
        assert.equal((await worker1Db.photo.findUnique({ where: { id: photo.id } })).status, status);
      } finally { await worker1Db.photo.delete({ where: { id: photo.id } }); }
    }
    const photo = await fixture({ status: "FAILED", processingAttempts: 6 });
    try {
      await assert.rejects(retryExhaustedPhoto(photo.id, suspendedPhotographer.id, worker1Db), /suspended|ownership/);
      await worker1Db.event.update({ where: { id: normalEvent.id }, data: { isBlocked: true } });
      await assert.rejects(retryExhaustedPhoto(photo.id, activePhotographer.id, worker1Db), /blocked/);
      await worker1Db.event.update({ where: { id: normalEvent.id }, data: { isBlocked: false } });
      await worker1Db.photographer.update({ where: { id: activePhotographer.id }, data: { status: "SUSPENDED" } });
      await assert.rejects(retryExhaustedPhoto(photo.id, activePhotographer.id, worker1Db), /suspended/);
      assert.equal((await worker1Db.photo.findUnique({ where: { id: photo.id } })).processingAttempts, 6);
    } finally {
      await worker1Db.event.update({ where: { id: normalEvent.id }, data: { isBlocked: false } });
      await worker1Db.photographer.update({ where: { id: activePhotographer.id }, data: { status: "ACTIVE" } });
      await worker1Db.photo.delete({ where: { id: photo.id } });
    }
  });

  it("Scenario 19: discovery and authoritative claim agree on both FAILED backoff windows", async () => {
    for (const [attempt, seconds] of [[1, 15], [2, 60], [4, 15], [5, 60]]) {
      const photo = await fixture({ status: "FAILED", processingAttempts: attempt });
      try {
        assert.equal(await findProcessingCandidate(normalEvent.id, worker1Db), null);
        assert.equal((await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db)).claimed, false);
        await worker1Db.photo.update({ where: { id: photo.id }, data: { updatedAt: new Date(Date.now() - (seconds + 2) * 1000) } });
        assert.equal((await findProcessingCandidate(normalEvent.id, worker1Db)).id, photo.id);
        assert.equal((await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db)).context.claimedAttempt, attempt + 1);
      } finally { await worker1Db.photo.delete({ where: { id: photo.id } }); }
    }
  });

  it("Scenario 20: stale token cannot renew after the next worker owns attempt 5", async () => {
    const photo = await fixture({ status: "PROCESSING", processingAttempts: 4, processingLeaseExpiresAt: new Date(Date.now() - 5000) });
    try {
      const stale = { photoId: photo.id, eventId: normalEvent.id, photographerId: activePhotographer.id, claimedAttempt: 4 };
      const result = await claimPhotoProcessing(photo.id, activePhotographer.id, worker2Db);
      assert.equal(result.context.claimedAttempt, 5);
      assert.equal(await renewProcessingLease(stale, worker1Db), false);
      assert.equal(await finalizePhotoProcessing(stale, DUMMY_FINALIZATION_DATA, worker1Db), false);
      assert.equal(await markProcessingFailed(stale, "stale", worker1Db), 0);
      assert.equal((await worker1Db.photo.findUnique({ where: { id: photo.id } })).processingAttempts, 5);
    } finally { await worker1Db.photo.delete({ where: { id: photo.id } }); }
  });

  it("Scenario 21: reconciliation repairs wrong counters, excludes non-READY, handles nulls and empty events", async () => {
    const rows = await Promise.all([
      fixture({ status: "READY", originalSizeBytes: 100n, webSizeBytes: 20n, thumbSizeBytes: 5n }),
      fixture({ status: "READY", originalSizeBytes: null, webSizeBytes: 7n, thumbSizeBytes: null }),
      fixture({ status: "FAILED", originalSizeBytes: 999n, processingAttempts: 3 }),
    ]);
    try {
      await worker1Db.event.update({ where: { id: normalEvent.id }, data: { photoCount: 500, storageBytes: 999999n } });
      const first = await reconcile();
      assert.equal(first.photoCount, 2); assert.equal(first.storageBytes, 132n);
      const again = await reconcile(); assert.deepEqual(again, first);
    } finally { await worker1Db.photo.deleteMany({ where: { id: { in: rows.map((p) => p.id) } } }); }
    const empty = await reconcile(); assert.equal(empty.photoCount, 0); assert.equal(empty.storageBytes, 0n);
  });

  it("Scenario 22: accepted finalization repairs drift atomically; repeated stale finalization cannot change counters", async () => {
    const photo = await fixture();
    try {
      const claim = await claimPhotoProcessing(photo.id, activePhotographer.id, worker1Db);
      assert.equal(claim.claimed, true);
      await worker1Db.event.update({ where: { id: normalEvent.id }, data: { photoCount: 100, storageBytes: 999999n } });
      assert.equal(await finalizePhotoProcessing(claim.context, DUMMY_FINALIZATION_DATA, worker1Db), true);
      const finalized = await worker1Db.photo.findUnique({ where: { id: photo.id } });
      assert.equal(finalized.status, "READY"); assert.equal(finalized.processingAttempts, 1);
      assert.equal(finalized.processingLeaseExpiresAt, null);
      const event = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
      assert.equal(event.photoCount, 1); assert.equal(event.storageBytes, 7500n);
      assert.equal(await finalizePhotoProcessing(claim.context, DUMMY_FINALIZATION_DATA, worker2Db), false);
      const unchanged = await worker1Db.event.findUnique({ where: { id: normalEvent.id } });
      assert.equal(unchanged.photoCount, 1); assert.equal(unchanged.storageBytes, 7500n);
    } finally {
      await worker1Db.photo.delete({ where: { id: photo.id } });
      await reconcile();
    }
  });

});
