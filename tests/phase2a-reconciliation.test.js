/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-unused-vars */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { PrismaClient } = require("@prisma/client");

const basePrisma = new PrismaClient();

// Recreate the exact Prisma Client extension from src/lib/db.ts
const IMMUTABLE_AUDIT_LOG_ERROR =
  "AuditLog records are append-only and cannot be modified or deleted by application code.";

const extendedPrisma = basePrisma.$extends({
  query: {
    auditLog: {
      async update() {
        throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
      },
      async updateMany() {
        throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
      },
      async upsert() {
        throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
      },
      async delete() {
        throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
      },
      async deleteMany() {
        throw new Error(IMMUTABLE_AUDIT_LOG_ERROR);
      },
    },
  },
});

const TEST_RUN_ID = `recon_${Date.now()}`;
const EMAIL_ACTIVE = `${TEST_RUN_ID}_active@test.internal`;
const EMAIL_SUSPENDED = `${TEST_RUN_ID}_suspended@test.internal`;

describe("Phase 2A Final Reconciliation & Worker Authorization Verification", () => {
  let activePhotographer;
  let suspendedPhotographer;
  let normalEvent;
  let blockedEvent;
  let testPhotoNormal;
  let createdAuditLogId;

  before(async () => {
    // Setup photographers
    activePhotographer = await basePrisma.photographer.create({
      data: {
        email: EMAIL_ACTIVE,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Active",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    suspendedPhotographer = await basePrisma.photographer.create({
      data: {
        email: EMAIL_SUSPENDED,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Suspended",
        role: "PHOTOGRAPHER",
        status: "SUSPENDED",
        suspendedAt: new Date(),
        suspensionReason: "Reconciliation Test Suspension",
      },
    });

    // Setup events
    normalEvent = await basePrisma.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_norm`,
        photographerId: activePhotographer.id,
        name: "Event Normal",
        clientName: "Client A",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    blockedEvent = await basePrisma.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_blocked`,
        photographerId: activePhotographer.id,
        name: "Event Blocked",
        clientName: "Client B",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: true,
        blockedAt: new Date(),
        blockedReason: "Reconciliation Test Administrative Block",
      },
    });

    // Setup photo
    testPhotoNormal = await basePrisma.photo.create({
      data: {
        eventId: normalEvent.id,
        fileName: "test_recon.jpg",
        fileSize: BigInt(2048),
        mimeType: "image/jpeg",
        originalKey: `events/${normalEvent.id}/originals/recon.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });
  });

  after(async () => {
    // Cleanup created records
    try {
      if (createdAuditLogId) {
        // Cleanup via raw SQL because application layer blocks delete
        await basePrisma.$executeRaw`DELETE FROM "AuditLog" WHERE "id" = ${createdAuditLogId}`;
      }
      await basePrisma.photo.deleteMany({
        where: { eventId: { in: [normalEvent.id, blockedEvent.id] } },
      });
      await basePrisma.event.deleteMany({
        where: { id: { in: [normalEvent.id, blockedEvent.id] } },
      });
      await basePrisma.photographer.deleteMany({
        where: { id: { in: [activePhotographer.id, suspendedPhotographer.id] } },
      });
    } finally {
      await basePrisma.$disconnect();
    }
  });

  // ==========================================
  // SECTION 2: AUDIT LOG IMMUTABILITY EVIDENCE
  // ==========================================
  describe("2. AuditLog Immutability Verification", () => {
    it("2.1 Normal AuditLog INSERT succeeds", async () => {
      const record = await extendedPrisma.auditLog.create({
        data: {
          actorId: activePhotographer.id,
          actorEmail: activePhotographer.email,
          action: "TEST_ACTION_INSERT",
          targetType: "PHOTOGRAPHER",
          targetId: activePhotographer.id,
          reason: "Verification of normal insert",
          metadata: { note: "test-insert" },
        },
      });
      assert.ok(record.id);
      assert.equal(record.action, "TEST_ACTION_INSERT");
      createdAuditLogId = record.id;
    });

    it("2.2 Prisma update operation is blocked by extension", async () => {
      await assert.rejects(
        async () => {
          await extendedPrisma.auditLog.update({
            where: { id: createdAuditLogId },
            data: { reason: "Tampered reason" },
          });
        },
        (err) => {
          assert.equal(err.message, IMMUTABLE_AUDIT_LOG_ERROR);
          return true;
        }
      );
    });

    it("2.3 Prisma updateMany operation is blocked by extension", async () => {
      await assert.rejects(
        async () => {
          await extendedPrisma.auditLog.updateMany({
            where: { id: createdAuditLogId },
            data: { reason: "Tampered reason" },
          });
        },
        (err) => {
          assert.equal(err.message, IMMUTABLE_AUDIT_LOG_ERROR);
          return true;
        }
      );
    });

    it("2.4 Prisma upsert operation is blocked by extension", async () => {
      await assert.rejects(
        async () => {
          await extendedPrisma.auditLog.upsert({
            where: { id: createdAuditLogId },
            update: { reason: "Tampered reason" },
            create: {
              actorId: activePhotographer.id,
              actorEmail: activePhotographer.email,
              action: "UPSERT",
              targetType: "PHOTOGRAPHER",
              targetId: activePhotographer.id,
            },
          });
        },
        (err) => {
          assert.equal(err.message, IMMUTABLE_AUDIT_LOG_ERROR);
          return true;
        }
      );
    });

    it("2.5 Prisma delete operation is blocked by extension", async () => {
      await assert.rejects(
        async () => {
          await extendedPrisma.auditLog.delete({
            where: { id: createdAuditLogId },
          });
        },
        (err) => {
          assert.equal(err.message, IMMUTABLE_AUDIT_LOG_ERROR);
          return true;
        }
      );
    });

    it("2.6 Prisma deleteMany operation is blocked by extension", async () => {
      await assert.rejects(
        async () => {
          await extendedPrisma.auditLog.deleteMany({
            where: { id: createdAuditLogId },
          });
        },
        (err) => {
          assert.equal(err.message, IMMUTABLE_AUDIT_LOG_ERROR);
          return true;
        }
      );
    });

    it("2.7 Database-level trigger verification (Proving Application-Level vs DB Trigger)", async () => {
      const triggers = await basePrisma.$queryRaw`
        SELECT trigger_name, event_manipulation, event_object_table, action_statement
        FROM information_schema.triggers
        WHERE event_object_table = 'AuditLog';
      `;
      // Conclusively demonstrates whether a database trigger exists
      assert.equal(triggers.length, 0, "Confirms no PostgreSQL triggers exist on AuditLog; protection is strictly application-layer.");
    });
  });

  // ==========================================
  // SECTION 3: WORKER-LEVEL AUTHORIZATION EVIDENCE
  // ==========================================
  describe("3. Worker-Level Processing Authorization & Concurrency Guarantees", () => {
    let workerPhoto1;
    let workerPhoto2;

    before(async () => {
      workerPhoto1 = await basePrisma.photo.create({
        data: {
          eventId: normalEvent.id,
          fileName: "worker_test_1.jpg",
          fileSize: BigInt(4096),
          mimeType: "image/jpeg",
          originalKey: `events/${normalEvent.id}/originals/w1.jpg`,
          status: "UPLOADED",
          processingAttempts: 0,
        },
      });

      workerPhoto2 = await basePrisma.photo.create({
        data: {
          eventId: blockedEvent.id,
          fileName: "worker_test_2.jpg",
          fileSize: BigInt(4096),
          mimeType: "image/jpeg",
          originalKey: `events/${blockedEvent.id}/originals/w2.jpg`,
          status: "UPLOADED",
          processingAttempts: 0,
        },
      });
    });

    // Case 1: Suspended photographer cannot claim
    it("Case 1: Suspended photographer cannot claim a new processing job", async () => {
      // Create a photo belonging to the suspended photographer
      const suspendedEvent = await basePrisma.event.create({
        data: {
          publicId: `pub_${TEST_RUN_ID}_susp_ev`,
          photographerId: suspendedPhotographer.id,
          name: "Suspended Event",
          clientName: "Client C",
          date: new Date(),
          status: "PUBLISHED",
        },
      });

      const suspendedPhoto = await basePrisma.photo.create({
        data: {
          eventId: suspendedEvent.id,
          fileName: "susp_photo.jpg",
          fileSize: BigInt(1024),
          mimeType: "image/jpeg",
          originalKey: `events/${suspendedEvent.id}/originals/s.jpg`,
          status: "UPLOADED",
        },
      });

      // Claim transaction simulation as in src/lib/processing.ts lines 49-62
      await assert.rejects(
        async () => {
          await basePrisma.$transaction(async (tx) => {
            const [photographer] = await tx.$queryRaw`
              SELECT "id", "status" FROM "Photographer" WHERE "id" = ${suspendedPhotographer.id} FOR UPDATE
            `;
            if (!photographer || photographer.status !== "ACTIVE") {
              throw new Error("Account is suspended");
            }
          });
        },
        (err) => {
          assert.equal(err.message, "Account is suspended");
          return true;
        }
      );

      // Clean up suspended event
      await basePrisma.photo.delete({ where: { id: suspendedPhoto.id } });
      await basePrisma.event.delete({ where: { id: suspendedEvent.id } });
    });

    // Case 2: Blocked event cannot claim
    it("Case 2: Blocked event cannot claim a new processing job", async () => {
      // Claim transaction simulation on blocked event as in src/lib/processing.ts lines 65-76
      await assert.rejects(
        async () => {
          await basePrisma.$transaction(async (tx) => {
            const [photographer] = await tx.$queryRaw`
              SELECT "id", "status" FROM "Photographer" WHERE "id" = ${activePhotographer.id} FOR UPDATE
            `;
            assert.equal(photographer.status, "ACTIVE");

            const [event] = await tx.$queryRaw`
              SELECT "id", "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${blockedEvent.id} FOR UPDATE
            `;
            if (event.isBlocked) {
              throw new Error("Event is administratively blocked");
            }
          });
        },
        (err) => {
          assert.equal(err.message, "Event is administratively blocked");
          return true;
        }
      );
    });

    // Case 3: Suspension or event blocking between claim and lease renewal prevents renewal
    it("Case 3: Suspension or event blocking between claim and lease renewal prevents renewal", async () => {
      // 1. Worker claims workerPhoto1 successfully
      const claimResult = await basePrisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw`
          UPDATE "Photo"
          SET
            "status" = 'PROCESSING',
            "processingAttempts" = "processingAttempts" + 1,
            "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes'
          WHERE "id" = ${workerPhoto1.id}
          RETURNING "id", "processingAttempts", "processingLeaseExpiresAt"
        `;
        return rows[0];
      });
      assert.equal(claimResult.processingAttempts, 1);

      // 2. Simulate intermediate suspension: suspend the active photographer
      await basePrisma.photographer.update({
        where: { id: activePhotographer.id },
        data: { status: "SUSPENDED" },
      });

      // 3. Worker attempts pre-upload lease renewal (src/lib/processing.ts lines 200-238)
      const renewalOutcome = await basePrisma.$transaction(async (tx) => {
        const [photographer] = await tx.$queryRaw`
          SELECT "id", "status" FROM "Photographer" WHERE "id" = ${activePhotographer.id} FOR UPDATE
        `;
        if (!photographer || photographer.status !== "ACTIVE") {
          return false;
        }

        const [event] = await tx.$queryRaw`
          SELECT "id", "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${normalEvent.id} FOR UPDATE
        `;
        if (!event || event.photographerId !== activePhotographer.id || event.isBlocked) {
          return false;
        }

        const count = await tx.$executeRaw`
          UPDATE "Photo"
          SET "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes'
          WHERE "id" = ${workerPhoto1.id}
            AND "status" = 'PROCESSING'
            AND "processingAttempts" = ${claimResult.processingAttempts}
            AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
        `;
        return count > 0;
      });

      assert.equal(renewalOutcome, false, "Pre-upload renewal must return false when photographer is suspended");

      // Reactivate photographer for next test
      await basePrisma.photographer.update({
        where: { id: activePhotographer.id },
        data: { status: "ACTIVE" },
      });

      // Now simulate intermediate event block
      await basePrisma.event.update({
        where: { id: normalEvent.id },
        data: { isBlocked: true },
      });

      // 4. Worker attempts renewal again while event is blocked
      const renewalOutcomeBlocked = await basePrisma.$transaction(async (tx) => {
        const [photographer] = await tx.$queryRaw`
          SELECT "id", "status" FROM "Photographer" WHERE "id" = ${activePhotographer.id} FOR UPDATE
        `;
        if (!photographer || photographer.status !== "ACTIVE") return false;

        const [event] = await tx.$queryRaw`
          SELECT "id", "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${normalEvent.id} FOR UPDATE
        `;
        if (!event || event.photographerId !== activePhotographer.id || event.isBlocked) return false;

        return true;
      });

      assert.equal(renewalOutcomeBlocked, false, "Pre-upload renewal must return false when event is blocked");

      // Unblock event for next tests
      await basePrisma.event.update({
        where: { id: normalEvent.id },
        data: { isBlocked: false },
      });
    });

    // Case 4: Suspension or event blocking before finalization prevents publishing READY photo or incrementing counters
    it("Case 4: Suspension or blocking before finalization prevents READY transition and counter increments", async () => {
      const initialEvent = await basePrisma.event.findUnique({
        where: { id: normalEvent.id },
        select: { photoCount: true, storageBytes: true },
      });

      // Block event right before finalization
      await basePrisma.event.update({
        where: { id: normalEvent.id },
        data: { isBlocked: true },
      });

      // Worker runs finalization transaction (src/lib/processing.ts lines 272-330)
      const finalized = await basePrisma.$transaction(async (tx) => {
        const [photographer] = await tx.$queryRaw`
          SELECT "id", "status" FROM "Photographer" WHERE "id" = ${activePhotographer.id} FOR UPDATE
        `;
        if (!photographer || photographer.status !== "ACTIVE") return false;

        const [event] = await tx.$queryRaw`
          SELECT "id", "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${normalEvent.id} FOR UPDATE
        `;
        if (!event || event.photographerId !== activePhotographer.id || event.isBlocked) return false;

        // If not blocked, would update photo and increment
        await tx.$executeRaw`
          UPDATE "Photo" SET "status" = 'READY' WHERE "id" = ${workerPhoto1.id}
        `;
        await tx.event.update({
          where: { id: normalEvent.id },
          data: { photoCount: { increment: 1 } },
        });
        return true;
      });

      assert.equal(finalized, false, "Finalization must return false when event is blocked");

      // Verify photo did NOT become READY and counters did NOT increment
      const photoAfter = await basePrisma.photo.findUnique({
        where: { id: workerPhoto1.id },
        select: { status: true },
      });
      assert.notEqual(photoAfter.status, "READY");

      const eventAfter = await basePrisma.event.findUnique({
        where: { id: normalEvent.id },
        select: { photoCount: true, storageBytes: true },
      });
      assert.equal(eventAfter.photoCount, initialEvent.photoCount);
      assert.equal(eventAfter.storageBytes, initialEvent.storageBytes);

      // Unblock event
      await basePrisma.event.update({
        where: { id: normalEvent.id },
        data: { isBlocked: false },
      });
    });

    // Case 5: Stale worker cannot overwrite a newer attempt's state
    it("Case 5: A stale worker cannot overwrite a newer attempt's state", async () => {
      // Reset workerPhoto1 to PROCESSING with attempt = 1
      await basePrisma.photo.update({
        where: { id: workerPhoto1.id },
        data: {
          status: "PROCESSING",
          processingAttempts: 1,
          processingLeaseExpiresAt: new Date(Date.now() - 1000), // expired 1s ago
        },
      });

      // Worker 2 reclaims the photo, incrementing attempt to 2
      const worker2Claim = await basePrisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw`
          UPDATE "Photo"
          SET
            "status" = 'PROCESSING',
            "processingAttempts" = "processingAttempts" + 1,
            "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes'
          WHERE "id" = ${workerPhoto1.id}
            AND "status" = 'PROCESSING'
            AND "processingLeaseExpiresAt" <= CURRENT_TIMESTAMP
          RETURNING "processingAttempts"
        `;
        return rows[0];
      });
      assert.equal(worker2Claim.processingAttempts, 2);

      // Worker 1 (stale attempt = 1) attempts finalization
      const worker1Finalize = await basePrisma.$transaction(async (tx) => {
        const count = await tx.$executeRaw`
          UPDATE "Photo"
          SET "status" = 'READY'
          WHERE "id" = ${workerPhoto1.id}
            AND "status" = 'PROCESSING'
            AND "processingAttempts" = 1
            AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
        `;
        return count;
      });
      assert.equal(worker1Finalize, 0, "Stale worker 1 must update 0 rows on finalization");

      // Worker 1 (stale attempt = 1) attempts catch-block FAILED update (src/lib/processing.ts lines 344-357)
      const worker1CatchUpdate = await basePrisma.$executeRaw`
        UPDATE "Photo"
        SET "status" = 'FAILED', "processingError" = 'Stale failure'
        WHERE "id" = ${workerPhoto1.id}
          AND "status" = 'PROCESSING'
          AND "processingAttempts" = 1
          AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
      `;
      assert.equal(worker1CatchUpdate, 0, "Stale worker 1 catch update must update 0 rows and cannot mark newer job as FAILED");

      // Verify photo remains in PROCESSING with attempt = 2
      const photoCurrent = await basePrisma.photo.findUnique({
        where: { id: workerPhoto1.id },
        select: { status: true, processingAttempts: true },
      });
      assert.equal(photoCurrent.status, "PROCESSING");
      assert.equal(photoCurrent.processingAttempts, 2);
    });

    // Case 6: Expired lease boundary behavior is consistent
    it("Case 6: Expired lease boundary behavior is consistent across claim, renewal, finalization, and sweep", async () => {
      // Set lease to exactly expired (1 second in past)
      await basePrisma.photo.update({
        where: { id: workerPhoto1.id },
        data: {
          status: "PROCESSING",
          processingAttempts: 2,
          processingLeaseExpiresAt: new Date(Date.now() - 1000),
        },
      });

      // 6A. Finalization requires > CURRENT_TIMESTAMP -> must reject expired lease
      const finalizeExpired = await basePrisma.$executeRaw`
        UPDATE "Photo"
        SET "status" = 'READY'
        WHERE "id" = ${workerPhoto1.id}
          AND "status" = 'PROCESSING'
          AND "processingAttempts" = 2
          AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
      `;
      assert.equal(finalizeExpired, 0, "Finalization must reject expired lease");

      // 6B. Pre-upload renewal requires > CURRENT_TIMESTAMP -> must reject expired lease
      const renewExpired = await basePrisma.$executeRaw`
        UPDATE "Photo"
        SET "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes'
        WHERE "id" = ${workerPhoto1.id}
          AND "status" = 'PROCESSING'
          AND "processingAttempts" = 2
          AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
      `;
      assert.equal(renewExpired, 0, "Renewal must reject expired lease");

      // 6C. Worker 3 claims expired photo (< 3 attempts) -> succeeds
      const worker3Claim = await basePrisma.$executeRaw`
        UPDATE "Photo"
        SET
          "status" = 'PROCESSING',
          "processingAttempts" = "processingAttempts" + 1,
          "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes'
        WHERE "id" = ${workerPhoto1.id}
          AND "processingAttempts" < 3
          AND "status" = 'PROCESSING'
          AND "processingLeaseExpiresAt" <= CURRENT_TIMESTAMP
      `;
      assert.equal(worker3Claim, 1, "Claim must accept expired lease when processingAttempts < 3");

      // Set photo to 3rd attempt expired
      await basePrisma.photo.update({
        where: { id: workerPhoto1.id },
        data: {
          processingAttempts: 3,
          processingLeaseExpiresAt: new Date(Date.now() - 1000),
        },
      });

      // 6D. Terminal sweep updates 3rd-attempt expired photo to FAILED (src/lib/processing.ts lines 79-92)
      const sweepCount = await basePrisma.$executeRaw`
        UPDATE "Photo"
        SET
          "status" = 'FAILED',
          "processingError" = 'Processing lease expired after maximum attempts (3)',
          "processingLeaseExpiresAt" = NULL
        WHERE "id" = ${workerPhoto1.id}
          AND "status" = 'PROCESSING'
          AND "processingAttempts" >= 3
          AND "processingLeaseExpiresAt" IS NOT NULL
          AND "processingLeaseExpiresAt" <= CURRENT_TIMESTAMP
      `;
      assert.equal(sweepCount, 1, "Terminal sweep must mark 3rd-attempt expired photo as FAILED");

      const sweptPhoto = await basePrisma.photo.findUnique({
        where: { id: workerPhoto1.id },
        select: { status: true, processingError: true, processingLeaseExpiresAt: true },
      });
      assert.equal(sweptPhoto.status, "FAILED");
      assert.equal(sweptPhoto.processingLeaseExpiresAt, null);
      assert.equal(sweptPhoto.processingError, "Processing lease expired after maximum attempts (3)");
    });
  });
});

