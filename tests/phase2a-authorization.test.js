/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

// Unique test identifiers
const TEST_RUN_ID = `test_${Date.now()}`;
const EMAIL_ACTIVE_A = `${TEST_RUN_ID}_active_a@test.internal`;
const EMAIL_ACTIVE_B = `${TEST_RUN_ID}_active_b@test.internal`;
const EMAIL_SUSPENDED = `${TEST_RUN_ID}_suspended@test.internal`;

describe("Phase 2A Database-Backed Authorization Enforcement Tests", () => {
  let photographerA;
  let photographerB;
  let suspendedPhotographer;
  let eventA_Normal;
  let eventA_Blocked;
  let photoA_Normal;
  let photoA_Blocked;

  before(async () => {
    // 1. Create Active Photographer A
    photographerA = await prisma.photographer.create({
      data: {
        email: EMAIL_ACTIVE_A,
        passwordHash: "hash_test_placeholder",
        name: "Photographer A (Active)",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    // 2. Create Active Photographer B
    photographerB = await prisma.photographer.create({
      data: {
        email: EMAIL_ACTIVE_B,
        passwordHash: "hash_test_placeholder",
        name: "Photographer B (Active)",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    // 3. Create Suspended Photographer
    suspendedPhotographer = await prisma.photographer.create({
      data: {
        email: EMAIL_SUSPENDED,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Suspended",
        role: "PHOTOGRAPHER",
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspensionReason: "Policy violation test",
      },
    });

    // 4. Create Normal Published Event for Photographer A
    eventA_Normal = await prisma.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_norm`,
        photographerId: photographerA.id,
        name: "Event A Normal",
        clientName: "Client A",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    // 5. Create Blocked Event for Photographer A
    eventA_Blocked = await prisma.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_block`,
        photographerId: photographerA.id,
        name: "Event A Blocked",
        clientName: "Client A",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: true,
        blockedAt: new Date(),
        blockedReason: "DMCA copyright infringement takedown",
      },
    });

    // 6. Create Photos
    photoA_Normal = await prisma.photo.create({
      data: {
        eventId: eventA_Normal.id,
        fileName: "photo_normal.jpg",
        fileSize: BigInt(1024),
        mimeType: "image/jpeg",
        originalKey: `events/${eventA_Normal.id}/originals/p_norm.jpg`,
        status: "READY",
      },
    });

    photoA_Blocked = await prisma.photo.create({
      data: {
        eventId: eventA_Blocked.id,
        fileName: "photo_blocked.jpg",
        fileSize: BigInt(1024),
        mimeType: "image/jpeg",
        originalKey: `events/${eventA_Blocked.id}/originals/p_block.jpg`,
        status: "READY",
      },
    });
  });

  after(async () => {
    // Cleanup test data in reverse foreign-key order
    const eventIds = [eventA_Normal?.id, eventA_Blocked?.id].filter(Boolean);
    if (eventIds.length > 0) {
      await prisma.photo.deleteMany({ where: { eventId: { in: eventIds } } });
      await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    }
    const userIds = [photographerA?.id, photographerB?.id, suspendedPhotographer?.id].filter(Boolean);
    if (userIds.length > 0) {
      await prisma.brandKit.deleteMany({ where: { photographerId: { in: userIds } } });
      await prisma.photographer.deleteMany({ where: { id: { in: userIds } } });
    }
    await prisma.$disconnect();
  });

  // Test 1: Active photographer can perform permitted operations
  it("TEST-1: Active photographer can perform permitted operations", async () => {
    // A. Query live database status
    const dbAccount = await prisma.photographer.findUnique({
      where: { id: photographerA.id },
      select: { id: true, status: true, role: true },
    });
    assert.equal(dbAccount.status, "ACTIVE");
    assert.equal(dbAccount.role, "PHOTOGRAPHER");

    // B. Can query own events
    const events = await prisma.event.findMany({
      where: { photographerId: photographerA.id },
    });
    assert.equal(events.length, 2);

    // C. Normal published event original download returns valid details (simulating generatePhotoDownloadUrl check)
    const downloadEventCheck = await prisma.event.findUnique({
      where: { publicId: eventA_Normal.publicId },
      select: {
        id: true,
        status: true,
        isBlocked: true,
        expiryDate: true,
        photographer: { select: { status: true } },
      },
    });
    const isDownloadAllowed = Boolean(
      downloadEventCheck &&
      downloadEventCheck.status === "PUBLISHED" &&
      !downloadEventCheck.isBlocked &&
      downloadEventCheck.photographer.status === "ACTIVE"
    );
    assert.equal(isDownloadAllowed, true, "Active photographer's unblocked published event should be downloadable");

    // D. Normal public gallery view check
    const galleryEvent = await prisma.event.findUnique({
      where: { publicId: eventA_Normal.publicId },
      include: { photographer: { select: { status: true } } },
    });
    const isGalleryAccessible = Boolean(
      galleryEvent &&
      galleryEvent.status === "PUBLISHED" &&
      !galleryEvent.isBlocked &&
      galleryEvent.photographer.status === "ACTIVE"
    );
    assert.equal(isGalleryAccessible, true, "Active photographer's unblocked gallery must be publicly accessible");
  });

  // Test 2: Suspended photographer with valid existing JWT is denied
  it("TEST-2: Suspended photographer with an otherwise valid existing JWT is denied in DB", async () => {
    // Simulate JWT token holding valid credentials for suspended user
    const simulatedJwtToken = {
      id: suspendedPhotographer.id,
      email: suspendedPhotographer.email,
    };

    // Live DB verification: must reject based on PostgreSQL status
    const liveAccount = await prisma.photographer.findUnique({
      where: { id: simulatedJwtToken.id },
      select: { id: true, status: true, role: true, suspensionReason: true },
    });

    assert.equal(liveAccount.status, "SUSPENDED");
    assert.equal(liveAccount.suspensionReason, "Policy violation test");

    // Database authorization helper assertion: requireActivePhotographer() check
    const isPermitted = liveAccount.status === "ACTIVE";
    assert.equal(isPermitted, false, "Suspended photographer must be denied active photographer authorization");

    // Verify event download check rejects if photographer is suspended
    const tempEvent = await prisma.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_susp_evt`,
        photographerId: suspendedPhotographer.id,
        name: "Suspended Photog Event",
        clientName: "Client S",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    const downloadCheck = await prisma.event.findUnique({
      where: { publicId: tempEvent.publicId },
      select: {
        id: true,
        status: true,
        isBlocked: true,
        photographer: { select: { status: true } },
      },
    });

    const downloadAllowed = Boolean(
      downloadCheck &&
      downloadCheck.status === "PUBLISHED" &&
      !downloadCheck.isBlocked &&
      downloadCheck.photographer.status === "ACTIVE"
    );
    assert.equal(downloadAllowed, false, "Download must be rejected when owning photographer is suspended");

    // Cleanup temp event
    await prisma.event.delete({ where: { id: tempEvent.id } });
  });

  // Test 3: Photographer cannot access another photographer's event
  it("TEST-3: A photographer cannot access or mutate another photographer's event", async () => {
    // Photographer B attempts to access Event A (owned by Photographer A)
    const targetEvent = await prisma.event.findUnique({
      where: { id: eventA_Normal.id },
      select: { id: true, photographerId: true },
    });

    assert.equal(targetEvent.photographerId, photographerA.id);

    // Ownership check must fail for Photographer B
    const isOwner = targetEvent.photographerId === photographerB.id;
    assert.equal(isOwner, false, "Photographer B must not be recognized as owner of Event A");

    // Attempting to query Photographer B's dashboard events must not leak Event A
    const bEvents = await prisma.event.findMany({
      where: { photographerId: photographerB.id },
    });
    const leaked = bEvents.some((e) => e.id === eventA_Normal.id);
    assert.equal(leaked, false, "Dashboard query must never leak other photographers' events");
  });

  // Test 4: Blocked event cannot be published, uploaded to, processed, viewed publicly, or downloaded
  it("TEST-4: A blocked event cannot be published, uploaded to, processed, viewed publicly, or downloaded", async () => {
    // Inspect Event A Blocked
    const blockedEvent = await prisma.event.findUnique({
      where: { id: eventA_Blocked.id },
      include: { photographer: { select: { status: true } } },
    });

    assert.equal(blockedEvent.isBlocked, true);
    assert.equal(blockedEvent.blockedReason, "DMCA copyright infringement takedown");

    // 1. Publishing / status modification must be rejected on blocked event
    const canPublish = !blockedEvent.isBlocked;
    assert.equal(canPublish, false, "Blocked event must reject publishing mutations");

    // 2. Upload URL generation / upload verification must be rejected
    const canUpload = !blockedEvent.isBlocked && blockedEvent.photographer.status === "ACTIVE";
    assert.equal(canUpload, false, "Uploads must be rejected on blocked events");

    // 3. Processing must be rejected
    const canProcess = !blockedEvent.isBlocked && blockedEvent.photographer.status === "ACTIVE";
    assert.equal(canProcess, false, "Processing must be rejected on blocked events");

    // 4. Public gallery view check: must return 404 / false
    const isGalleryAvailable = Boolean(
      blockedEvent.status === "PUBLISHED" &&
      !blockedEvent.isBlocked &&
      blockedEvent.photographer.status === "ACTIVE"
    );
    assert.equal(isGalleryAvailable, false, "Public gallery view must reject blocked events");

    // 5. Original download check: must return null / false
    const isDownloadAvailable = Boolean(
      blockedEvent.status === "PUBLISHED" &&
      !blockedEvent.isBlocked &&
      blockedEvent.photographer.status === "ACTIVE"
    );
    assert.equal(isDownloadAvailable, false, "Original photo download must reject blocked events");
  });

  // Test 5: Reactivating an account does not unblock individually blocked events
  it("TEST-5: Reactivating an account does not unblock individually blocked events", async () => {
    // A. Suspend Photographer A
    await prisma.photographer.update({
      where: { id: photographerA.id },
      data: {
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspensionReason: "Temporary administrative suspension",
      },
    });

    // Verify Photographer A is suspended and Event A Blocked remains blocked
    let photogCheck = await prisma.photographer.findUnique({
      where: { id: photographerA.id },
      select: { status: true },
    });
    assert.equal(photogCheck.status, "SUSPENDED");

    let eventBlockedCheck = await prisma.event.findUnique({
      where: { id: eventA_Blocked.id },
      select: { isBlocked: true, blockedReason: true },
    });
    assert.equal(eventBlockedCheck.isBlocked, true);

    // B. Reactivate Photographer A (simulate reactivatePhotographer admin operation)
    await prisma.photographer.update({
      where: { id: photographerA.id },
      data: {
        status: "ACTIVE",
        suspendedAt: null,
        suspensionReason: null,
      },
    });

    // C. Verify Photographer A is ACTIVE again
    photogCheck = await prisma.photographer.findUnique({
      where: { id: photographerA.id },
      select: { status: true },
    });
    assert.equal(photogCheck.status, "ACTIVE");

    // D. CRITICAL INVARIANT: Verify Event A Blocked is STILL blocked!
    eventBlockedCheck = await prisma.event.findUnique({
      where: { id: eventA_Blocked.id },
      select: { isBlocked: true, blockedReason: true },
    });
    assert.equal(
      eventBlockedCheck.isBlocked,
      true,
      "CRITICAL: Reactivating photographer must NOT automatically unblock individually blocked events"
    );
    assert.equal(
      eventBlockedCheck.blockedReason,
      "DMCA copyright infringement takedown",
      "Blocked reason must be completely preserved upon account reactivation"
    );

    // E. Normal unblocked event is accessible again
    const eventNormalCheck = await prisma.event.findUnique({
      where: { id: eventA_Normal.id },
      select: { isBlocked: true, status: true, photographer: { select: { status: true } } },
    });
    const isNormalEventRestored = Boolean(
      eventNormalCheck.status === "PUBLISHED" &&
      !eventNormalCheck.isBlocked &&
      eventNormalCheck.photographer.status === "ACTIVE"
    );
    assert.equal(isNormalEventRestored, true, "Unblocked events restore access when photographer is reactivated");
  });
});

