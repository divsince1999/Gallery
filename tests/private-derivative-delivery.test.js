/* eslint-disable @typescript-eslint/no-require-imports */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { PrismaClient } = require("@prisma/client");

const capturedQueries = [];
const prisma = new PrismaClient({
  log: [{ level: "query", emit: "event" }],
});
prisma.$on("query", (e) => {
  capturedQueries.push(e.query);
});
globalThis.prisma = prisma;

// Use jiti to import TypeScript modules with path aliases
const jiti = require("jiti")(__filename, {
  alias: { "@": path.resolve(__dirname, "../src") },
});

const {
  getPublicDerivativeUrl,
  getDashboardDerivativeUrl,
  getAdminDerivativeUrl,
  signDerivativeKey,
} = jiti("../src/lib/derivatives");

const { generatePhotoDownloadUrl } = jiti("../src/lib/downloads");
const { createGallerySession } = jiti("../src/lib/gallery-access");
const { R2_BUCKET_NAME } = jiti("../src/lib/r2");

const TEST_RUN_ID = `test_pdd_${Date.now()}`;
const EMAIL_ACTIVE_A = `${TEST_RUN_ID}_active_a@test.internal`;
const EMAIL_ACTIVE_B = `${TEST_RUN_ID}_active_b@test.internal`;
const EMAIL_SUSPENDED = `${TEST_RUN_ID}_suspended@test.internal`;

describe("Private Derivative Delivery Authorization & Security Test Suite", () => {
  let userA, userB, userSuspended;
  let eventA_Published, eventA_Draft, eventA_Blocked, eventA_Expired;
  let eventB_Published;
  let photoA_Ready, photoA_Processing, photoA_Draft, photoA_Blocked, photoA_Expired;
  let photoB_Ready;

  before(async () => {
    // 1. Create test photographers
    userA = await prisma.photographer.create({
      data: {
        email: EMAIL_ACTIVE_A,
        passwordHash: "hash_test_placeholder",
        name: "Photographer A (Active)",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    userB = await prisma.photographer.create({
      data: {
        email: EMAIL_ACTIVE_B,
        passwordHash: "hash_test_placeholder",
        name: "Photographer B (Active)",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    userSuspended = await prisma.photographer.create({
      data: {
        email: EMAIL_SUSPENDED,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Suspended",
        role: "PHOTOGRAPHER",
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspensionReason: "Automated test suspension",
      },
    });

    // 2. Create Events with required date field
    eventA_Published = await prisma.event.create({
      data: {
        name: "Event A Published",
        clientName: "Client A",
        date: new Date(),
        photographerId: userA.id,
        publicId: `pub_${TEST_RUN_ID}_a_pub`,
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    eventA_Draft = await prisma.event.create({
      data: {
        name: "Event A Draft",
        clientName: "Client A",
        date: new Date(),
        photographerId: userA.id,
        publicId: `pub_${TEST_RUN_ID}_a_draft`,
        status: "DRAFT",
        isBlocked: false,
      },
    });

    eventA_Blocked = await prisma.event.create({
      data: {
        name: "Event A Blocked",
        clientName: "Client A",
        date: new Date(),
        photographerId: userA.id,
        publicId: `pub_${TEST_RUN_ID}_a_blocked`,
        status: "PUBLISHED",
        isBlocked: true,
        blockedReason: "Administrative test block",
      },
    });

    eventA_Expired = await prisma.event.create({
      data: {
        name: "Event A Expired",
        clientName: "Client A",
        date: new Date(),
        photographerId: userA.id,
        publicId: `pub_${TEST_RUN_ID}_a_expired`,
        status: "PUBLISHED",
        isBlocked: false,
        expiryDate: new Date(Date.now() - 1000 * 60 * 60 * 24), // Expired yesterday
      },
    });

    eventB_Published = await prisma.event.create({
      data: {
        name: "Event B Published",
        clientName: "Client B",
        date: new Date(),
        photographerId: userB.id,
        publicId: `pub_${TEST_RUN_ID}_b_pub`,
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    // 3. Create Photos with valid derivative key patterns and required fields
    photoA_Ready = await prisma.photo.create({
      data: {
        eventId: eventA_Published.id,
        fileName: "photoA_ready.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        originalKey: `events/${eventA_Published.id}/originals/test_orig_a.jpg`,
        thumbKey: `events/${eventA_Published.id}/thumbs/test_thumb_a.webp`,
        webKey: `events/${eventA_Published.id}/web/test_web_a.webp`,
      },
    });

    photoA_Processing = await prisma.photo.create({
      data: {
        eventId: eventA_Published.id,
        fileName: "photoA_proc.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "PROCESSING",
        originalKey: `events/${eventA_Published.id}/originals/test_orig_proc.jpg`,
      },
    });

    photoA_Draft = await prisma.photo.create({
      data: {
        eventId: eventA_Draft.id,
        fileName: "photoA_draft.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        originalKey: `events/${eventA_Draft.id}/originals/test_orig_draft.jpg`,
        thumbKey: `events/${eventA_Draft.id}/thumbs/test_thumb_draft.webp`,
        webKey: `events/${eventA_Draft.id}/web/test_web_draft.webp`,
      },
    });

    photoA_Blocked = await prisma.photo.create({
      data: {
        eventId: eventA_Blocked.id,
        fileName: "photoA_blocked.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        originalKey: `events/${eventA_Blocked.id}/originals/test_orig_blocked.jpg`,
        thumbKey: `events/${eventA_Blocked.id}/thumbs/test_thumb_blocked.webp`,
        webKey: `events/${eventA_Blocked.id}/web/test_web_blocked.webp`,
      },
    });

    photoA_Expired = await prisma.photo.create({
      data: {
        eventId: eventA_Expired.id,
        fileName: "photoA_expired.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        originalKey: `events/${eventA_Expired.id}/originals/test_orig_expired.jpg`,
        thumbKey: `events/${eventA_Expired.id}/thumbs/test_thumb_expired.webp`,
        webKey: `events/${eventA_Expired.id}/web/test_web_expired.webp`,
      },
    });

    photoB_Ready = await prisma.photo.create({
      data: {
        eventId: eventB_Published.id,
        fileName: "photoB_ready.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        originalKey: `events/${eventB_Published.id}/originals/test_orig_b.jpg`,
        thumbKey: `events/${eventB_Published.id}/thumbs/test_thumb_b.webp`,
        webKey: `events/${eventB_Published.id}/web/test_web_b.webp`,
      },
    });
  });

  after(async () => {
    // Clean up test data
    const eventIds = [
      eventA_Published?.id,
      eventA_Draft?.id,
      eventA_Blocked?.id,
      eventA_Expired?.id,
      eventB_Published?.id,
    ].filter(Boolean);

    await prisma.photo.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.event.deleteMany({ where: { id: { in: eventIds } } });
    await prisma.photographer.deleteMany({
      where: { id: { in: [userA?.id, userB?.id, userSuspended?.id].filter(Boolean) } },
    });
    await prisma.$disconnect();
  });

  it("TC-01: Published, unblocked gallery with active photographer returns valid presigned URL", async () => {
    const thumbResult = await getPublicDerivativeUrl(eventA_Published.publicId, photoA_Ready.id, "thumb");
    assert.equal(thumbResult.success, true);
    assert.ok(thumbResult.url.includes("X-Amz-Signature"));
    assert.ok(thumbResult.url.includes("response-cache-control=private%2C%20no-store"));
    assert.ok(thumbResult.url.includes("X-Amz-Expires=60"));

    const webResult = await getPublicDerivativeUrl(eventA_Published.publicId, photoA_Ready.id, "web");
    assert.equal(webResult.success, true);
    assert.ok(webResult.url.includes("X-Amz-Signature"));
    assert.ok(webResult.url.includes("test_web_a.webp"));
  });

  it("TC-02: Suspended photographer public access returns 404 Not Found", async () => {
    const suspendedEvent = await prisma.event.create({
      data: {
        name: "Suspended Event",
        clientName: "Client S",
        date: new Date(),
        photographerId: userSuspended.id,
        publicId: `pub_${TEST_RUN_ID}_susp`,
        status: "PUBLISHED",
        isBlocked: false,
      },
    });
    const suspendedPhoto = await prisma.photo.create({
      data: {
        eventId: suspendedEvent.id,
        fileName: "susp.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        thumbKey: `events/${suspendedEvent.id}/thumbs/susp.webp`,
        webKey: `events/${suspendedEvent.id}/web/susp.webp`,
      },
    });

    const res = await getPublicDerivativeUrl(suspendedEvent.publicId, suspendedPhoto.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);

    // Clean up sub-test objects
    await prisma.photo.delete({ where: { id: suspendedPhoto.id } });
    await prisma.event.delete({ where: { id: suspendedEvent.id } });
  });

  it("TC-03: Administratively blocked event returns 404 Not Found", async () => {
    const res = await getPublicDerivativeUrl(eventA_Blocked.publicId, photoA_Blocked.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-04: Unpublished DRAFT event returns 404 Not Found on public route", async () => {
    const res = await getPublicDerivativeUrl(eventA_Draft.publicId, photoA_Draft.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-05: Expired event returns 404 Not Found", async () => {
    const res = await getPublicDerivativeUrl(eventA_Expired.publicId, photoA_Expired.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-06: Photo belonging to a different event (cross-event mismatch) returns 404 Not Found", async () => {
    // Requesting Event A's publicId with Photo B's ID
    const res = await getPublicDerivativeUrl(eventA_Published.publicId, photoB_Ready.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-07: Photo with non-READY status returns 404 Not Found", async () => {
    const res = await getPublicDerivativeUrl(eventA_Published.publicId, photoA_Processing.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-08: Invalid derivative type parameter returns 400 Bad Request", async () => {
    const invalidTypes = ["original", "raw", "../../../etc/passwd", "png", "", null];
    for (const type of invalidTypes) {
      const res = await getPublicDerivativeUrl(eventA_Published.publicId, photoA_Ready.id, type);
      assert.equal(res.success, false);
      assert.equal(res.status, 400);
    }
  });

  it("TC-09 & TC-10: Dashboard cross-tenant inspection returns 403 Forbidden", async () => {
    // User A attempts to view User B's photo
    const res = await getDashboardDerivativeUrl(userA.id, eventB_Published.id, photoB_Ready.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 403);
    assert.equal(res.error, "Forbidden");
  });

  it("TC-11: Dashboard access to own DRAFT event succeeds for owning photographer", async () => {
    const res = await getDashboardDerivativeUrl(userA.id, eventA_Draft.id, photoA_Draft.id, "thumb");
    assert.equal(res.success, true);
    assert.ok(res.url.includes("X-Amz-Signature"));
    assert.ok(res.url.includes("test_thumb_draft.webp"));
  });

  it("TC-12: Key safety validation strictly rejects arbitrary user keys", async () => {
    await assert.rejects(
      async () => {
        await signDerivativeKey("events/../../../etc/passwd");
      },
      /Invalid derivative storage key format/
    );

    await assert.rejects(
      async () => {
        await signDerivativeKey("random_bucket_key.webp");
      },
      /Invalid derivative storage key format/
    );
  });

  it("TC-13: Presigned URL contains response-cache-control=private, no-store", async () => {
    const signedUrl = await signDerivativeKey(`events/${eventA_Published.id}/thumbs/sample.webp`);
    assert.ok(signedUrl.includes("response-cache-control=private%2C%20no-store"));
  });

  it("TC-14: Original download pipeline remains unaffected and isolated to private originals bucket", async () => {
    const download = await generatePhotoDownloadUrl(eventA_Published.publicId, photoA_Ready.id);
    assert.ok(download);
    assert.equal(download.fileName, "photoA_ready.jpg");
    assert.ok(download.downloadUrl.includes(R2_BUCKET_NAME));
    assert.ok(download.downloadUrl.includes("response-content-disposition=attachment"));
  });

  it("TC-15: Public authorization executes exactly one SQL SELECT statement joining Photo, Event, and Photographer", async () => {
    capturedQueries.length = 0;
    const res = await getPublicDerivativeUrl(eventA_Published.publicId, photoA_Ready.id, "thumb");
    assert.equal(res.success, true);
    const selectQueries = capturedQueries.filter((q) => q.includes("FROM \"Photo\""));
    assert.equal(selectQueries.length, 1, `Expected exactly 1 SELECT query, got ${selectQueries.length}`);
    assert.ok(selectQueries[0].includes("INNER JOIN \"Event\""));
    assert.ok(selectQueries[0].includes("INNER JOIN \"Photographer\""));
  });

  it("TC-16: Dashboard authorization executes exactly one SQL SELECT statement joining Photo, Event, and Photographer", async () => {
    capturedQueries.length = 0;
    const res = await getDashboardDerivativeUrl(userA.id, eventA_Draft.id, photoA_Draft.id, "thumb");
    assert.equal(res.success, true);
    const selectQueries = capturedQueries.filter((q) => q.includes("FROM \"Photo\""));
    assert.equal(selectQueries.length, 1, `Expected exactly 1 SELECT query, got ${selectQueries.length}`);
    assert.ok(selectQueries[0].includes("INNER JOIN \"Event\""));
    assert.ok(selectQueries[0].includes("INNER JOIN \"Photographer\""));
  });

  it("TC-17: Admin can view thumbnails and full-size images for normal published events", async () => {
    const thumbRes = await getAdminDerivativeUrl(eventA_Published.id, photoA_Ready.id, "thumb");
    assert.equal(thumbRes.success, true);
    assert.ok(thumbRes.url.includes("X-Amz-Signature"));
    assert.ok(thumbRes.url.includes("response-cache-control=private%2C%20no-store"));
    assert.ok(thumbRes.url.includes("X-Amz-Expires=60"));

    const webRes = await getAdminDerivativeUrl(eventA_Published.id, photoA_Ready.id, "web");
    assert.equal(webRes.success, true);
    assert.ok(webRes.url.includes("X-Amz-Signature"));
    assert.ok(webRes.url.includes("test_web_a.webp"));
  });

  it("TC-18: Admin can inspect blocked events and events belonging to suspended photographers", async () => {
    // 1. Admin inspecting an individually blocked event
    const blockedRes = await getAdminDerivativeUrl(eventA_Blocked.id, photoA_Blocked.id, "thumb");
    assert.equal(blockedRes.success, true, "Admin must be able to inspect blocked events");
    assert.ok(blockedRes.url.includes("test_thumb_blocked.webp"));

    // 2. Admin inspecting an event owned by a suspended photographer
    const suspEvent = await prisma.event.create({
      data: {
        name: "Admin Audit Suspended Event",
        clientName: "Client S",
        date: new Date(),
        photographerId: userSuspended.id,
        publicId: `pub_admin_susp_${Date.now()}`,
        status: "PUBLISHED",
        isBlocked: false,
      },
    });
    const suspPhoto = await prisma.photo.create({
      data: {
        eventId: suspEvent.id,
        fileName: "susp_admin.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        status: "READY",
        thumbKey: `events/${suspEvent.id}/thumbs/susp_admin.webp`,
        webKey: `events/${suspEvent.id}/web/susp_admin.webp`,
      },
    });

    // Admin access succeeds
    const adminSuspRes = await getAdminDerivativeUrl(suspEvent.id, suspPhoto.id, "thumb");
    assert.equal(adminSuspRes.success, true, "Admin must be able to inspect photos belonging to suspended photographers");

    // Public access fails closed with 404
    const pubSuspRes = await getPublicDerivativeUrl(suspEvent.publicId, suspPhoto.id, "thumb");
    assert.equal(pubSuspRes.success, false);
    assert.equal(pubSuspRes.status, 404, "Public access must remain denied for suspended photographers");

    // Clean up
    await prisma.photo.delete({ where: { id: suspPhoto.id } });
    await prisma.event.delete({ where: { id: suspEvent.id } });
  });

  it("TC-19: Admin access with cross-event photo ID strictly returns 404 Not Found", async () => {
    // Attempting to access Photo B using Event A's ID
    const res = await getAdminDerivativeUrl(eventA_Published.id, photoB_Ready.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-20: Admin access with invalid derivative type parameter returns 400 Bad Request", async () => {
    const invalidTypes = ["raw", "original", "../../../etc/passwd", "png", "", null];
    for (const type of invalidTypes) {
      const res = await getAdminDerivativeUrl(eventA_Published.id, photoA_Ready.id, type);
      assert.equal(res.success, false);
      assert.equal(res.status, 400);
    }
  });

  it("TC-21: Admin access to non-READY photo returns 404 Not Found", async () => {
    const res = await getAdminDerivativeUrl(eventA_Published.id, photoA_Processing.id, "thumb");
    assert.equal(res.success, false);
    assert.equal(res.status, 404);
  });

  it("TC-22: Admin authorization executes exactly one SQL SELECT statement joining Photo and Event", async () => {
    capturedQueries.length = 0;
    const res = await getAdminDerivativeUrl(eventA_Published.id, photoA_Ready.id, "thumb");
    assert.equal(res.success, true);
    const selectQueries = capturedQueries.filter((q) => q.includes("FROM \"Photo\""));
    assert.equal(selectQueries.length, 1, `Expected exactly 1 SELECT query, got ${selectQueries.length}`);
    assert.ok(selectQueries[0].includes("INNER JOIN \"Event\""));
  });

  it("TC-23: Protected previews and originals require the same current gallery credential; owner and admin still have access", async () => {
    const previous = process.env.NEXTAUTH_SECRET;
    process.env.NEXTAUTH_SECRET = require("node:crypto").randomUUID();
    const publicId = eventA_Published.publicId;
    const photoId = photoA_Ready.id;
    try {
      const changed = await prisma.event.update({
        where: { id: eventA_Published.id },
        data: { galleryPasswordHash: "$2b$12$" + "A".repeat(53), galleryAccessRevision: { increment: 1 } },
        select: { galleryAccessRevision: true },
      });
      const { value } = createGallerySession({
        publicId, eventStatus: "PUBLISHED", isBlocked: false, expiryDate: null,
        photographerStatus: "ACTIVE", isPasswordProtected: true, ...changed,
      });
      const denied = await getPublicDerivativeUrl(publicId, photoId, "thumb");
      assert.equal(denied.status, 404);
      assert.equal(await generatePhotoDownloadUrl(publicId, photoId), null);
      assert.equal((await getPublicDerivativeUrl(publicId, photoId, "web", value)).success, true);
      assert.ok(await generatePhotoDownloadUrl(publicId, photoId, value));
      assert.equal((await getPublicDerivativeUrl(eventB_Published.publicId, photoId, "web", value)).status, 404);
      assert.equal(await generatePhotoDownloadUrl(eventB_Published.publicId, photoId, value), null);

      await prisma.event.update({ where: { id: eventA_Published.id }, data: { galleryAccessRevision: { increment: 1 } } });
      assert.equal((await getPublicDerivativeUrl(publicId, photoId, "web", value)).status, 404);
      assert.equal(await generatePhotoDownloadUrl(publicId, photoId, value), null);
      assert.equal((await getDashboardDerivativeUrl(userA.id, eventA_Published.id, photoId, "web")).success, true);
      assert.equal((await getAdminDerivativeUrl(eventA_Published.id, photoId, "web")).success, true);
    } finally {
      if (previous === undefined) delete process.env.NEXTAUTH_SECRET;
      else process.env.NEXTAUTH_SECRET = previous;
    }
  });
});
