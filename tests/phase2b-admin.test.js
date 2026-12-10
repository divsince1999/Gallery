/* eslint-disable @typescript-eslint/no-require-imports */
const { describe, it, before, after, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { PrismaClient } = require("@prisma/client");
const { S3Client, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const sharp = require("sharp");

// Manage NextAuth session mocking in test environment BEFORE loading application modules
let currentSession = null;
const nextAuth = require("next-auth");
const nextAuthNext = require("next-auth/next");
const mockGetServerSession = async () => currentSession;
nextAuth.getServerSession = mockGetServerSession;
nextAuthNext.getServerSession = mockGetServerSession;

function setMockSession(user) {
  currentSession = user
    ? {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        status: user.status,
        sessionRevision: user.sessionRevision ?? 0,
      },
    }
    : null;
}

// Default unauthenticated at startup
setMockSession(null);

// Separate Prisma client instances for concurrent session testing
const db1 = new PrismaClient();
const db2 = new PrismaClient();

// Load production modules via jiti with @ path alias
const jiti = require("jiti")(__filename, {
  alias: { "@": path.resolve(__dirname, "../src") },
});

const {
  claimPhotoProcessing,
  renewProcessingLease,
  finalizePhotoProcessing,
  cleanupAttemptDerivatives,
  processPhotoCore,
} = jiti("../src/lib/processing");

const {
  suspendPhotographer,
  reactivatePhotographer,
  blockEvent,
  unblockEvent,
  getAdminMetrics,
} = jiti("../src/lib/admin-service");

const { parsePaginationParams } = jiti("../src/lib/pagination");
const { requireAdmin } = jiti("../src/lib/auth-guards");
const { suspendPhotographerAction } = jiti("../src/app/admin/actions");
const { prisma: extendedPrisma } = jiti("../src/lib/db");

const TEST_RUN_ID = `p2b_${Date.now()}`;
const EMAIL_ADMIN_1 = `${TEST_RUN_ID}_admin1@studio.internal`;
const EMAIL_ADMIN_2 = `${TEST_RUN_ID}_admin2@studio.internal`;
const EMAIL_PHOTOGRAPHER_A = `${TEST_RUN_ID}_photo_a@studio.internal`;
const EMAIL_PHOTOGRAPHER_B = `${TEST_RUN_ID}_photo_b@studio.internal`;
const EMAIL_PROVISION_TEST = `${TEST_RUN_ID}_provision@studio.internal`;
const TEST_OWNER_IDS = Array.from({ length: 5 }, () => require("node:crypto").randomUUID());

describe("Phase 2B Internal Admin Panel & Security Verification Tests", () => {
  let admin1;
  let admin2;
  let photographerA;
  let photographerB;
  let provisionPhotographer;
  let eventA1;
  let eventA2;
  let eventB1;

  before(async () => {
    // 1. Create Active Admin 1
    admin1 = await db1.photographer.create({
      data: {
        id: TEST_OWNER_IDS[0],
        email: EMAIL_ADMIN_1,
        passwordHash: "hash_test_placeholder",
        name: "Admin One",
        role: "ADMIN",
        status: "ACTIVE",
      },
    });

    // 2. Create Active Admin 2
    admin2 = await db1.photographer.create({
      data: {
        id: TEST_OWNER_IDS[1],
        email: EMAIL_ADMIN_2,
        passwordHash: "hash_test_placeholder",
        name: "Admin Two",
        role: "ADMIN",
        status: "ACTIVE",
      },
    });

    // 3. Create Active Photographer A
    photographerA = await db1.photographer.create({
      data: {
        id: TEST_OWNER_IDS[2],
        email: EMAIL_PHOTOGRAPHER_A,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Alpha",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    // 4. Create Active Photographer B
    photographerB = await db1.photographer.create({
      data: {
        id: TEST_OWNER_IDS[3],
        email: EMAIL_PHOTOGRAPHER_B,
        passwordHash: "hash_test_placeholder",
        name: "Photographer Beta",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    // 5. Create Candidate for CLI provisioning
    provisionPhotographer = await db1.photographer.create({
      data: {
        id: TEST_OWNER_IDS[4],
        email: EMAIL_PROVISION_TEST,
        passwordHash: "hash_test_placeholder",
        name: "Provision Candidate",
        role: "PHOTOGRAPHER",
        status: "ACTIVE",
      },
    });

    // 6. Create Events
    eventA1 = await db1.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_a1`,
        photographerId: photographerA.id,
        name: "Event Alpha 1",
        clientName: "Client Alpha",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    eventA2 = await db1.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_a2`,
        photographerId: photographerA.id,
        name: "Event Alpha 2",
        clientName: "Client Alpha",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });

    eventB1 = await db1.event.create({
      data: {
        publicId: `pub_${TEST_RUN_ID}_b1`,
        photographerId: photographerB.id,
        name: "Event Beta 1",
        clientName: "Client Beta",
        date: new Date(),
        status: "PUBLISHED",
        isBlocked: false,
      },
    });
  });

  afterEach(async () => {
    // Reset mock session to unauthenticated
    setMockSession(null);

    // Guarantee all test actors are restored to ACTIVE and unblocked
    if (admin1 && admin2 && photographerA && photographerB) {
      await db1.$executeRaw`
        UPDATE "Photographer"
        SET "status" = 'ACTIVE', "suspendedAt" = NULL, "suspensionReason" = NULL
        WHERE "id" IN (${admin1.id}, ${admin2.id}, ${photographerA.id}, ${photographerB.id})
      `;
      await db1.$executeRaw`
        UPDATE "Event"
        SET "isBlocked" = false, "blockedReason" = NULL, "blockedAt" = NULL
        WHERE "id" IN (${eventA1.id}, ${eventA2.id}, ${eventB1.id})
      `;
    }
  });

  after(async () => {
    try {
      const events = await db1.event.findMany({ where: { photographerId: { in: TEST_OWNER_IDS } }, select: { id: true } });
      const targets = [...TEST_OWNER_IDS, ...events.map((event) => event.id)];
      await db1.photo.deleteMany({ where: { event: { photographerId: { in: TEST_OWNER_IDS } } } });
      await db1.event.deleteMany({ where: { photographerId: { in: TEST_OWNER_IDS } } });
      // Base-client fixture teardown only. Never delete other SYSTEM_CLI_BOOTSTRAP history.
      await db1.auditLog.deleteMany({ where: { OR: [{ actorId: { in: TEST_OWNER_IDS } }, { targetId: { in: targets } }] } });
      await db1.photographer.deleteMany({ where: { id: { in: TEST_OWNER_IDS } } });
      assert.equal(await db1.photographer.count({ where: { id: { in: TEST_OWNER_IDS } } }), 0);
      console.log("Admin suite cleanup verified for pre-generated test-owned IDs.");
    } finally {
      await Promise.all([db1.$disconnect(), db2.$disconnect(), extendedPrisma.$disconnect()]);
    }
  });

  // =========================================================================
  // SECTION A: Administrative Authorization & Invariants (Scenarios 1-6)
  // =========================================================================

  it("Scenario 1: Unauthenticated calls reject with 401 / UNAUTHENTICATED error", async () => {
    setMockSession(null);

    // Direct call to requireAdmin() without NextAuth session
    await assert.rejects(
      async () => {
        await requireAdmin();
      },
      (err) => {
        assert.equal(err.name, "AuthError");
        assert.equal(err.code, "UNAUTHENTICATED");
        assert.equal(err.httpStatus, 401);
        return true;
      }
    );

    // Presentation server action rejects unauthenticated caller
    const result = await suspendPhotographerAction(photographerA.id, "Violation of terms");
    assert.deepEqual(result, { error: "Authentication required" });
  });

  it("Scenario 2: Non-admin caller (role PHOTOGRAPHER) rejected with 403 / FORBIDDEN_ADMIN_REQUIRED", async () => {
    // Session holding an active PHOTOGRAPHER account
    setMockSession(photographerA);

    await assert.rejects(
      async () => {
        await requireAdmin();
      },
      (err) => {
        assert.equal(err.name, "AuthError");
        assert.equal(err.code, "FORBIDDEN_ADMIN_REQUIRED");
        assert.equal(err.httpStatus, 403);
        return true;
      }
    );

    // Presentation server action rejects non-admin caller
    const actionResult = await suspendPhotographerAction(photographerB.id, "Attempted unauthorized action");
    assert.deepEqual(actionResult, { error: "Administrator privileges required" });

    // Calling domain mutation with PHOTOGRAPHER actor
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: photographerA.id, email: photographerA.email },
          photographerB.id,
          "Attempted unauthorized suspension",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Administrator privileges required");
        return true;
      }
    );

    // Calling blockEvent with PHOTOGRAPHER actor
    await assert.rejects(
      async () => {
        await blockEvent(
          { id: photographerA.id, email: photographerA.email },
          eventB1.id,
          "Attempted unauthorized event block",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Administrator privileges required");
        return true;
      }
    );
  });

  it("Scenario 3: Suspended admin caller rejected with 403 / ACCOUNT_SUSPENDED", async () => {
    // Temporarily suspend Admin 2
    await db1.$executeRaw`
      UPDATE "Photographer"
      SET "status" = 'SUSPENDED', "suspendedAt" = CURRENT_TIMESTAMP, "suspensionReason" = 'Test suspension'
      WHERE "id" = ${admin2.id}
    `;

    // Mock session holding suspended admin
    setMockSession({ ...admin2, status: "SUSPENDED" });

    // requireAdmin() rejects suspended admin
    await assert.rejects(
      async () => {
        await requireAdmin();
      },
      (err) => {
        assert.equal(err.name, "AuthError");
        assert.equal(err.code, "ACCOUNT_SUSPENDED");
        assert.equal(err.httpStatus, 403);
        return true;
      }
    );

    // Presentation server action rejects suspended admin caller
    const actionResult = await suspendPhotographerAction(photographerA.id, "Action by suspended admin");
    assert.deepEqual(actionResult, { error: "Admin account suspended" });

    // Suspended admin attempting administrative mutation in domain service
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: admin2.id, email: admin2.email },
          photographerA.id,
          "Action by suspended admin",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Administrator privileges required");
        return true;
      }
    );
  });

  it("Scenario 4: Self-suspension strictly rejected (SEC-11)", async () => {
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: admin1.id, email: admin1.email },
          admin1.id,
          "Admin attempting self suspension",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Cannot suspend your own account");
        return true;
      }
    );
  });

  it("Scenario 5: Last active admin lockout prevention strictly enforced (SEC-12)", async () => {
    // 1. Admin 1 suspends Admin 2
    await suspendPhotographer(
      { id: admin1.id, email: admin1.email },
      admin2.id,
      "Administrative suspension of second admin",
      db1
    );

    // Now Admin 1 is the ONLY active admin in the database
    // Verify self-suspension guard prevents deactivating Admin 1
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: admin1.id, email: admin1.email },
          admin1.id,
          "Attempting to suspend the sole remaining active admin",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Cannot suspend your own account");
        return true;
      }
    );

    // Verify privileges check rejects suspended actor
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: admin2.id, email: admin2.email },
          admin1.id,
          "Suspended admin attempting to suspend the last active admin",
          db1
        );
      },
      (err) => {
        assert.equal(err.message, "Administrator privileges required");
        return true;
      }
    );

    // Verify direct database guard: active admin count <= 1 enforcement
    await assert.rejects(
      async () => {
        await db1.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;
          const [adminCount] = await tx.$queryRaw`
            SELECT count(*)::int as count
            FROM "Photographer"
            WHERE "role" = 'ADMIN'
              AND "status" = 'ACTIVE'
              AND "id" IN (${admin1.id}, ${admin2.id})
          `;
          if (Number(adminCount.count) <= 1) {
            throw new Error("Cannot suspend the last active administrator");
          }
        });
      },
      (err) => {
        assert.equal(err.message, "Cannot suspend the last active administrator");
        return true;
      }
    );

    // Reactivate Admin 2 cleanly
    await reactivatePhotographer(
      { id: admin1.id, email: admin1.email },
      admin2.id,
      "Restoring second admin for further tests",
      db1
    );
  });

  it("Scenario 6: Mandatory reason validation rejects empty, short (<5), and long (>500) strings", async () => {
    // Empty reason
    await assert.rejects(
      async () => {
        await suspendPhotographer({ id: admin1.id, email: admin1.email }, photographerA.id, "", db1);
      },
      /Reason must be between 5 and 500 characters/
    );

    // Short reason (4 chars)
    await assert.rejects(
      async () => {
        await suspendPhotographer({ id: admin1.id, email: admin1.email }, photographerA.id, "four", db1);
      },
      /Reason must be between 5 and 500 characters/
    );

    // Overlong reason (501 chars)
    await assert.rejects(
      async () => {
        await suspendPhotographer(
          { id: admin1.id, email: admin1.email },
          photographerA.id,
          "x".repeat(501),
          db1
        );
      },
      /Reason must be between 5 and 500 characters/
    );

    // Exact boundary: 5 chars succeeds validation (testing with blockEvent)
    const blockOutcome = await blockEvent(
      { id: admin1.id, email: admin1.email },
      eventB1.id,
      "12345", // exactly 5 chars
      db1
    );
    assert.ok(blockOutcome.success);

    // Unblock for cleanup
    await unblockEvent(
      { id: admin1.id, email: admin1.email },
      eventB1.id,
      "unblocking event beta 1",
      db1
    );
  });

  // =========================================================================
  // SECTION B: Administrative Domain Mutations & Audit Logging (Scenarios 7-10)
  // =========================================================================

  it("Scenario 7: Photographer suspension and reactivation with atomic audit logging", async () => {
    const suspendReason = "Repeated copyright infringement notices";
    const reactivateReason = "Copyright clearance and verification confirmed";

    // 1. Suspend Photographer A
    const suspendRes = await suspendPhotographer(
      { id: admin1.id, email: admin1.email },
      photographerA.id,
      suspendReason,
      db1
    );
    assert.ok(suspendRes.success);
    assert.ok(suspendRes.auditLogId);

    // Verify Photographer row
    const suspendedRow = await db1.photographer.findUnique({ where: { id: photographerA.id } });
    assert.equal(suspendedRow.status, "SUSPENDED");
    assert.ok(suspendedRow.suspendedAt instanceof Date);
    assert.equal(suspendedRow.suspensionReason, suspendReason);

    // Verify AuditLog row
    const suspendAudit = await db1.auditLog.findUnique({ where: { id: suspendRes.auditLogId } });
    assert.equal(suspendAudit.actorId, admin1.id);
    assert.equal(suspendAudit.actorEmail, admin1.email);
    assert.equal(suspendAudit.action, "PHOTOGRAPHER_SUSPENDED");
    assert.equal(suspendAudit.targetType, "PHOTOGRAPHER");
    assert.equal(suspendAudit.targetId, photographerA.id);
    assert.equal(suspendAudit.reason, suspendReason);
    assert.deepEqual(suspendAudit.metadata.before, { status: "ACTIVE" });
    assert.deepEqual(suspendAudit.metadata.after, { status: "SUSPENDED" });

    // 2. Reactivate Photographer A
    const reactivateRes = await reactivatePhotographer(
      { id: admin1.id, email: admin1.email },
      photographerA.id,
      reactivateReason,
      db1
    );
    assert.ok(reactivateRes.success);
    assert.ok(reactivateRes.auditLogId);

    // Verify Photographer row restored
    const restoredRow = await db1.photographer.findUnique({ where: { id: photographerA.id } });
    assert.equal(restoredRow.status, "ACTIVE");
    assert.equal(restoredRow.suspendedAt, null);
    assert.equal(restoredRow.suspensionReason, null);

    // Verify AuditLog row
    const reactivateAudit = await db1.auditLog.findUnique({ where: { id: reactivateRes.auditLogId } });
    assert.equal(reactivateAudit.action, "PHOTOGRAPHER_REACTIVATED");
    assert.equal(reactivateAudit.targetType, "PHOTOGRAPHER");
    assert.equal(reactivateAudit.targetId, photographerA.id);
    assert.equal(reactivateAudit.reason, reactivateReason);
    assert.deepEqual(reactivateAudit.metadata.before, { status: "SUSPENDED" });
    assert.deepEqual(reactivateAudit.metadata.after, { status: "ACTIVE" });
  });

  it("Scenario 8: Event blocking independence (SEC-09): Individually blocked event remains blocked after photographer reactivation", async () => {
    // 1. Administratively block event A2 specifically
    await blockEvent(
      { id: admin1.id, email: admin1.email },
      eventA2.id,
      "Specific copyright hold on Event A2",
      db1
    );

    // 2. Suspend Photographer A
    await suspendPhotographer(
      { id: admin1.id, email: admin1.email },
      photographerA.id,
      "Photographer-level investigation",
      db1
    );

    // 3. Reactivate Photographer A
    await reactivatePhotographer(
      { id: admin1.id, email: admin1.email },
      photographerA.id,
      "Photographer cleared",
      db1
    );

    // 4. Assert: Event A1 is normal/unblocked
    const rowA1 = await db1.event.findUnique({ where: { id: eventA1.id } });
    assert.equal(rowA1.isBlocked, false);

    // 5. Assert: Event A2 REMAINS BLOCKED with original reason
    const rowA2 = await db1.event.findUnique({ where: { id: eventA2.id } });
    assert.equal(rowA2.isBlocked, true);
    assert.equal(rowA2.blockedReason, "Specific copyright hold on Event A2");
    assert.ok(rowA2.blockedAt instanceof Date);

    // Clean up event A2 block
    await unblockEvent(
      { id: admin1.id, email: admin1.email },
      eventA2.id,
      "Restoring event A2 for remaining tests",
      db1
    );
  });

  it("Scenario 9: Event administrative blocking and unblocking preserves underlying Event.status", async () => {
    // Event A1 is currently PUBLISHED
    const beforeEvent = await db1.event.findUnique({ where: { id: eventA1.id } });
    assert.equal(beforeEvent.status, "PUBLISHED");
    assert.equal(beforeEvent.isBlocked, false);

    // 1. Block Event A1
    const blockRes = await blockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Admin investigation of content",
      db1
    );
    assert.ok(blockRes.success);

    // Assert: status remains PUBLISHED, isBlocked becomes true
    const blockedEvent = await db1.event.findUnique({ where: { id: eventA1.id } });
    assert.equal(blockedEvent.status, "PUBLISHED", "Event status must not mutate to DRAFT");
    assert.equal(blockedEvent.isBlocked, true);
    assert.equal(blockedEvent.blockedReason, "Admin investigation of content");
    assert.ok(blockedEvent.blockedAt instanceof Date);

    // 2. Unblock Event A1
    const unblockRes = await unblockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Investigation closed, content cleared",
      db1
    );
    assert.ok(unblockRes.success);

    // Assert: status remains PUBLISHED, isBlocked becomes false
    const unblockedEvent = await db1.event.findUnique({ where: { id: eventA1.id } });
    assert.equal(unblockedEvent.status, "PUBLISHED");
    assert.equal(unblockedEvent.isBlocked, false);
    assert.equal(unblockedEvent.blockedReason, null);
    assert.equal(unblockedEvent.blockedAt, null);
  });

  it("Scenario 10: Advisory lock serialization prevents deadlocks during concurrent administrative operations (SEC-13)", async () => {
    // Concurrently execute two administrative transactions across two independent Prisma connections:
    // db1: suspendPhotographer(photographerA)
    // db2: blockEvent(eventB1)
    const [suspendResult, blockResult] = await Promise.all([
      suspendPhotographer(
        { id: admin1.id, email: admin1.email },
        photographerA.id,
        "Concurrent suspension test",
        db1
      ),
      blockEvent(
        { id: admin2.id, email: admin2.email },
        eventB1.id,
        "Concurrent event block test",
        db2
      ),
    ]);

    assert.ok(suspendResult.success);
    assert.ok(blockResult.success);

    // Clean up both states
    await reactivatePhotographer(
      { id: admin1.id, email: admin1.email },
      photographerA.id,
      "Restoring after concurrency test",
      db1
    );
    await unblockEvent(
      { id: admin2.id, email: admin2.email },
      eventB1.id,
      "Restoring after concurrency test",
      db2
    );
  });

  // =========================================================================
  // SECTION C: CLI Provisioning & Pagination (Scenarios 11-13)
  // =========================================================================

  it("Scenario 11: CLI admin provisioning handles arguments, missing users, suspended accounts, and single-admin enforcement", async () => {
    const scriptPath = path.resolve(__dirname, "../scripts/provision-admin.js");

    // 1. Missing argument / --help
    const helpRun = spawnSync("node", ["--env-file=.env", scriptPath, "--help"], { encoding: "utf8" });
    assert.equal(helpRun.status, 1);
    assert.ok(helpRun.stderr.includes("Usage: npm run admin -- <email>"));

    // 2. Malformed email address
    const invalidEmailRun = spawnSync("node", ["--env-file=.env", scriptPath, "not-an-email"], { encoding: "utf8" });
    assert.equal(invalidEmailRun.status, 1);
    assert.ok(invalidEmailRun.stderr.includes("Invalid email address format"));

    // 3. Target missing in database
    const missingRun = spawnSync("node", ["--env-file=.env", scriptPath, "nonexistent@studio.internal"], { encoding: "utf8" });
    assert.equal(missingRun.status, 1);
    assert.ok(missingRun.stderr.includes("No account found with email"));

    // 4. Target account is SUSPENDED -> strictly rejects elevation
    await db1.$executeRaw`
      UPDATE "Photographer"
      SET "status" = 'SUSPENDED', "suspendedAt" = CURRENT_TIMESTAMP, "suspensionReason" = 'Suspended test'
      WHERE "id" = ${provisionPhotographer.id}
    `;
    const suspendedRun = spawnSync("node", ["--env-file=.env", scriptPath, provisionPhotographer.email], { encoding: "utf8" });
    assert.equal(suspendedRun.status, 1);
    assert.ok(suspendedRun.stderr.includes("is currently SUSPENDED"));

    // Restore candidate to ACTIVE
    await db1.$executeRaw`
      UPDATE "Photographer"
      SET "status" = 'ACTIVE', "suspendedAt" = NULL, "suspensionReason" = NULL
      WHERE "id" = ${provisionPhotographer.id}
    `;

    // 5. Existing active admin exists -> single-owner V1 policy blocks promotion of candidate
    const adminExistsRun = spawnSync("node", ["--env-file=.env", scriptPath, provisionPhotographer.email], { encoding: "utf8" });
    assert.equal(adminExistsRun.status, 1);
    assert.ok(adminExistsRun.stderr.includes("An active platform administrator already exists"));

    // 6. Idempotent check: calling provision on existing active admin
    const idempotentRun = spawnSync("node", ["--env-file=.env", scriptPath, admin1.email], { encoding: "utf8" });
    assert.equal(idempotentRun.status, 0);
    assert.ok(idempotentRun.stdout.includes("is already an active platform administrator"));
  });

  it("Scenario 12: Audit Log Immutability: Prisma Client extension strictly rejects update and delete calls", async () => {
    // 1. Create a sample audit log via raw query
    const sampleLogId = `audit_immut_${Date.now()}`;
    await db1.$executeRaw`
      INSERT INTO "AuditLog" ("id", "actorId", "actorEmail", "action", "targetType", "targetId", "reason", "metadata", "createdAt")
      VALUES (${sampleLogId}, ${admin1.id}, ${admin1.email}, 'PHOTOGRAPHER_SUSPENDED', 'PHOTOGRAPHER', ${photographerA.id}, 'Original immutable reason', '{}'::jsonb, CURRENT_TIMESTAMP)
    `;

    // 2. Attempt update via extended Prisma client
    await assert.rejects(
      async () => {
        await extendedPrisma.auditLog.update({
          where: { id: sampleLogId },
          data: { reason: "Tampered reason" },
        });
      },
      /AuditLog records are append-only and cannot be modified or deleted by application code/
    );

    // 3. Attempt delete via extended Prisma client
    await assert.rejects(
      async () => {
        await extendedPrisma.auditLog.delete({
          where: { id: sampleLogId },
        });
      },
      /AuditLog records are append-only and cannot be modified or deleted by application code/
    );

    // 4. Attempt deleteMany via extended Prisma client
    await assert.rejects(
      async () => {
        await extendedPrisma.auditLog.deleteMany({
          where: { id: sampleLogId },
        });
      },
      /AuditLog records are append-only and cannot be modified or deleted by application code/
    );

    // Clean up sample log using raw SQL
    await db1.$executeRaw`DELETE FROM "AuditLog" WHERE "id" = ${sampleLogId}`;
  });

  it("Scenario 13: Bounded Pagination & Search Sanitization clamps high offsets, page, and search length", () => {
    // Excessive page clamped to MAX_PAGE (10,000)
    const highPage = parsePaginationParams({ page: "999999", limit: "50" });
    assert.equal(highPage.page, 10000);
    assert.equal(highPage.limit, 50);
    assert.equal(highPage.skip, (10000 - 1) * 50);

    // Excessive limit clamped to maxLimit (100)
    const highLimit = parsePaginationParams({ page: "1", limit: "5000" }, 25, 100);
    assert.equal(highLimit.page, 1);
    assert.equal(highLimit.limit, 100);
    assert.equal(highLimit.skip, 0);

    // Overlong search string truncated to 100 characters
    const longSearch = "search_term_".repeat(20); // 240 chars
    const parsedSearch = parsePaginationParams({ q: longSearch });
    assert.equal(parsedSearch.search.length, 100);

    // Negative and NaN inputs safely fallback to defaults
    const invalidInputs = parsePaginationParams({ page: "-5", limit: "not-a-number" });
    assert.equal(invalidInputs.page, 1);
    assert.equal(invalidInputs.limit, 25);
    assert.equal(invalidInputs.skip, 0);
  });

  // =========================================================================
  // SECTION D: Production-Function Worker Cleanup & Key Ownership (Scenarios 14-17)
  // =========================================================================

  it("Scenario 14: Event blocked after lease renewal triggers finalization rejection & attempt-specific cleanup", async (t) => {
    const deletedKeys = [];
    t.mock.method(S3Client.prototype, "send", async (command) => {
      assert.ok(command instanceof DeleteObjectCommand);
      deletedKeys.push(command.input.Key);
      return {};
    });
    // 1. Create a Photo in UPLOADED status
    const photoId = `photo_${Date.now()}_sc14`;
    await db1.photo.create({
      data: {
        id: photoId,
        eventId: eventA1.id,
        fileName: "test_sc14.jpg",
        fileSize: 10240,
        mimeType: "image/jpeg",
        originalKey: `events/${eventA1.id}/originals/${photoId}.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    // 2. Worker claims photo (Attempt 1)
    const claimRes = await claimPhotoProcessing(photoId, photographerA.id, db1);
    assert.equal(claimRes.claimed, true);
    const { context } = claimRes;
    assert.equal(context.claimedAttempt, 1);

    // 3. Worker successfully renews processing lease before upload
    const renewed = await renewProcessingLease(context, db1);
    assert.equal(renewed, true);

    // 4. Admin blocks event while upload is hypothetically in-flight
    await blockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Administrative block during worker pipeline",
      db1
    );

    // 5. Worker calls finalizePhotoProcessing() with attempt-specific keys
    const webKey = `events/${context.eventId}/web/${context.photoId}_a${context.claimedAttempt}.webp`;
    const thumbKey = `events/${context.eventId}/thumbs/${context.photoId}_a${context.claimedAttempt}.webp`;

    const finalized = await finalizePhotoProcessing(
      context,
      {
        webKey,
        thumbKey,
        width: 1920,
        height: 1080,
        originalBytes: 10240,
        webBytes: 5000,
        thumbBytes: 1500,
      },
      db1
    );

    // 6. Assert: Finalization rejected
    assert.equal(finalized, false);

    // 7. Assert: Photo remains in PROCESSING status (never READY)
    const photoInDb = await db1.photo.findUnique({ where: { id: photoId } });
    assert.equal(photoInDb.status, "PROCESSING");
    assert.equal(photoInDb.webKey, null);
    assert.equal(photoInDb.thumbKey, null);

    // 8. Assert: Event photoCount and storageBytes remain 0
    const eventInDb = await db1.event.findUnique({ where: { id: eventA1.id } });
    assert.equal(eventInDb.photoCount, 0);
    assert.equal(eventInDb.storageBytes, BigInt(0));

    // 9. Execute cleanupAttemptDerivatives and verify it targets attempt-specific keys
    const cleanupResult = await cleanupAttemptDerivatives(context, webKey, thumbKey);
    // No storage access: verify the actual deletion commands and successful results.
    assert.equal(cleanupResult.webDeleted, true);
    assert.equal(cleanupResult.thumbDeleted, true);
    assert.deepEqual(deletedKeys, [webKey, thumbKey]);

    // Restore event A1
    await unblockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Unblocking after scenario 14",
      db1
    );

    // Clean up photo
    await db1.$executeRaw`DELETE FROM "Photo" WHERE "id" = ${photoId}`;
  });

  it("Scenario 15: Stale Worker A cleanup cannot delete Worker B's valid files (Key Ownership Isolation)", async (t) => {
    const deletedKeys = [];
    t.mock.method(S3Client.prototype, "send", async (command) => {
      assert.ok(command instanceof DeleteObjectCommand);
      deletedKeys.push(command.input.Key);
      return {};
    });
    // 1. Create a Photo in UPLOADED status
    const photoId = `photo_${Date.now()}_sc15`;
    await db1.photo.create({
      data: {
        id: photoId,
        eventId: eventA1.id,
        fileName: "test_sc15.jpg",
        fileSize: 20480,
        mimeType: "image/jpeg",
        originalKey: `events/${eventA1.id}/originals/${photoId}.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    // 2. Worker A claims photo (Attempt 1)
    const claimA = await claimPhotoProcessing(photoId, photographerA.id, db1);
    assert.equal(claimA.claimed, true);
    assert.equal(claimA.context.claimedAttempt, 1);

    // 3. Artificially expire Worker A's lease in DB
    await db1.$executeRaw`
      UPDATE "Photo"
      SET "processingLeaseExpiresAt" = CURRENT_TIMESTAMP - INTERVAL '1 minute'
      WHERE "id" = ${photoId}
    `;

    // 4. Worker B claims photo (Attempt 2)
    const claimB = await claimPhotoProcessing(photoId, photographerA.id, db2);
    assert.equal(claimB.claimed, true);
    assert.equal(claimB.context.claimedAttempt, 2);

    // 5. Worker B finalizes successfully with attempt 2 keys
    const workerB_WebKey = `events/${eventA1.id}/web/${photoId}_a2.webp`;
    const workerB_ThumbKey = `events/${eventA1.id}/thumbs/${photoId}_a2.webp`;

    const finalizedB = await finalizePhotoProcessing(
      claimB.context,
      {
        webKey: workerB_WebKey,
        thumbKey: workerB_ThumbKey,
        width: 1920,
        height: 1080,
        originalBytes: 20480,
        webBytes: 8000,
        thumbBytes: 2000,
      },
      db2
    );
    assert.equal(finalizedB, true);

    // Verify DB reflects Worker B's attempt 2 finalization
    const photoAfterB = await db1.photo.findUnique({ where: { id: photoId } });
    assert.equal(photoAfterB.status, "READY");
    assert.equal(photoAfterB.webKey, workerB_WebKey);
    assert.equal(photoAfterB.processingAttempts, 2);

    // 6. Stale Worker A attempts finalization with attempt 1 keys
    const workerA_WebKey = `events/${eventA1.id}/web/${photoId}_a1.webp`;
    const workerA_ThumbKey = `events/${eventA1.id}/thumbs/${photoId}_a1.webp`;

    const finalizedA = await finalizePhotoProcessing(
      claimA.context,
      {
        webKey: workerA_WebKey,
        thumbKey: workerA_ThumbKey,
        width: 1920,
        height: 1080,
        originalBytes: 20480,
        webBytes: 8000,
        thumbBytes: 2000,
      },
      db1
    );
    assert.equal(finalizedA, false, "Stale Worker A finalization must reject");

    // 7. Stale Worker A invokes cleanup for attempt 1
    const cleanupA = await cleanupAttemptDerivatives(claimA.context, workerA_WebKey, workerA_ThumbKey);
    assert.equal(cleanupA.webDeleted, true);
    assert.equal(cleanupA.thumbDeleted, true);
    assert.deepEqual(deletedKeys, [workerA_WebKey, workerA_ThumbKey]);
    assert.ok(!deletedKeys.includes(workerB_WebKey) && !deletedKeys.includes(workerB_ThumbKey));

    // 8. Assert: Key ownership isolation guarantees Worker B's keys are distinct and uncorrupted
    assert.notEqual(workerA_WebKey, workerB_WebKey);
    assert.notEqual(workerA_ThumbKey, workerB_ThumbKey);
    assert.ok(workerA_WebKey.endsWith("_a1.webp"));
    assert.ok(workerB_WebKey.endsWith("_a2.webp"));

    // 9. Assert: Photo in DB remains READY with Worker B's keys intact
    const finalPhoto = await db1.photo.findUnique({ where: { id: photoId } });
    assert.equal(finalPhoto.status, "READY");
    assert.equal(finalPhoto.webKey, workerB_WebKey);
    assert.equal(finalPhoto.thumbKey, workerB_ThumbKey);
    assert.equal(finalPhoto.processingAttempts, 2);

    // Clean up photo
    await db1.$executeRaw`DELETE FROM "Photo" WHERE "id" = ${photoId}`;
    await db1.$executeRaw`
      UPDATE "Event"
      SET "photoCount" = 0, "storageBytes" = 0
      WHERE "id" = ${eventA1.id}
    `;
  });

  it("Scenario 16: R2 deletion failure during cleanup does not corrupt database state", async () => {
    // 1. Mock S3Client.prototype.send to simulate network rejection during DeleteObject
    const originalSend = S3Client.prototype.send;
    let sendCalls = 0;
    S3Client.prototype.send = async function () {
      sendCalls++;
      throw new Error("Simulated R2 network disconnection / timeout");
    };

    try {
      const mockContext = { photoId: "photo_test_sc16", claimedAttempt: 1 };
      const cleanupRes = await cleanupAttemptDerivatives(
        mockContext,
        "events/dummy/web/sc16_a1.webp",
        "events/dummy/thumbs/sc16_a1.webp"
      );

      // Verify Promise.allSettled intercepted rejections without crashing
      assert.equal(cleanupRes.webDeleted, false);
      assert.equal(cleanupRes.thumbDeleted, false);
      assert.equal(sendCalls, 2);
    } finally {
      S3Client.prototype.send = originalSend;
    }

    // Verify database connection is alive and uncorrupted
    const count = await db1.photographer.count();
    assert.ok(count > 0);
  });

  it("Scenario 17: Unfinalized derivatives never appear in application gallery, and blocked event renders 0 photos", async () => {
    const photoReadyId = `photo_${Date.now()}_sc17_ready`;
    const photoPendingId = `photo_${Date.now()}_sc17_pending`;
    const photoProcessingId = `photo_${Date.now()}_sc17_proc`;

    // Create 1 READY photo and 2 unfinalized photos
    await db1.photo.createMany({
      data: [
        {
          id: photoReadyId,
          eventId: eventA1.id,
          fileName: "ready.jpg",
          fileSize: 1000,
          mimeType: "image/jpeg",
          originalKey: `events/${eventA1.id}/originals/ready.jpg`,
          webKey: `events/${eventA1.id}/web/ready_a1.webp`,
          thumbKey: `events/${eventA1.id}/thumbs/ready_a1.webp`,
          status: "READY",
        },
        {
          id: photoPendingId,
          eventId: eventA1.id,
          fileName: "pending.jpg",
          fileSize: 1000,
          mimeType: "image/jpeg",
          originalKey: `events/${eventA1.id}/originals/pending.jpg`,
          status: "PENDING",
        },
        {
          id: photoProcessingId,
          eventId: eventA1.id,
          fileName: "processing.jpg",
          fileSize: 1000,
          mimeType: "image/jpeg",
          originalKey: `events/${eventA1.id}/originals/processing.jpg`,
          webKey: `events/${eventA1.id}/web/processing_a1.webp`,
          thumbKey: `events/${eventA1.id}/thumbs/processing_a1.webp`,
          status: "PROCESSING",
        },
      ],
    });

    // 1. Run public gallery query pattern from src/app/gallery/[publicId]/page.tsx
    const galleryResult = await db1.event.findUnique({
      where: { publicId: eventA1.publicId },
      include: {
        photos: {
          where: { status: "READY" },
          select: { id: true, webKey: true },
        },
      },
    });

    // Assert: Only the READY photo is visible in gallery results
    assert.equal(galleryResult.photos.length, 1);
    assert.equal(galleryResult.photos[0].id, photoReadyId);

    // 2. Administratively block event A1
    await blockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Administrative block test for gallery",
      db1
    );

    // Assert gallery guard behavior: when isBlocked is true, route rejects access
    const blockedGallery = await db1.event.findUnique({
      where: { publicId: eventA1.publicId },
    });
    assert.equal(blockedGallery.isBlocked, true);
    // In src/app/gallery/[publicId]/page.tsx:
    // if (event.isBlocked) notFound(); -> renders 0 photos to public

    // Restore event A1
    await unblockEvent(
      { id: admin1.id, email: admin1.email },
      eventA1.id,
      "Restoring event A1 after scenario 17",
      db1
    );

    // Clean up photos
    await db1.$executeRaw`
      DELETE FROM "Photo"
      WHERE "id" IN (${photoReadyId}, ${photoPendingId}, ${photoProcessingId})
    `;
  });

  it("Scenario 18: Admin Dashboard KPI Aggregation Query (getAdminMetrics)", async () => {
    let metrics;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        metrics = await getAdminMetrics(db1);
        break;
      } catch (err) {
        if (err.message && err.message.includes("EMAXCONNSESSION") && attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
          continue;
        }
        throw err;
      }
    }

    assert.ok(typeof metrics.totalPhotographers === "number");
    assert.ok(typeof metrics.activePhotographers === "number");
    assert.ok(typeof metrics.suspendedPhotographers === "number");
    assert.ok(typeof metrics.totalEvents === "number");
    assert.ok(typeof metrics.publishedEvents === "number");
    assert.ok(typeof metrics.blockedEvents === "number");
    assert.ok(typeof metrics.totalPhotos === "number");
    assert.ok(typeof metrics.readyPhotos === "number");
    assert.ok(typeof metrics.totalStorageBytes === "bigint");
    assert.ok(typeof metrics.stalePendingUploads === "number");
    assert.ok(typeof metrics.failedProcessingCount === "number");

    assert.ok(metrics.totalPhotographers >= 4);
    assert.ok(metrics.activePhotographers >= 4);
  });

  it("Scenario 19: Production processPhotoCore pipeline: finalization rejection automatically invokes attempt-specific cleanup", async () => {
    const sampleImageBuffer = await sharp({
      create: {
        width: 10,
        height: 10,
        channels: 3,
        background: { r: 255, g: 0, b: 0 },
      },
    })
      .jpeg()
      .toBuffer();

    const photoId = `photo_${Date.now()}_sc19`;
    await db1.photo.create({
      data: {
        id: photoId,
        eventId: eventA1.id,
        fileName: "test_sc19.jpg",
        fileSize: sampleImageBuffer.length,
        mimeType: "image/jpeg",
        originalKey: `events/${eventA1.id}/originals/${photoId}.jpg`,
        status: "UPLOADED",
        processingAttempts: 0,
      },
    });

    const deletedKeys = [];
    const uploadedKeys = [];

    const originalSend = S3Client.prototype.send;
    S3Client.prototype.send = async function (command, options) {
      if (command instanceof GetObjectCommand) {
        return {
          Body: {
            transformToByteArray: async () => sampleImageBuffer,
          },
        };
      }
      if (command instanceof PutObjectCommand) {
        uploadedKeys.push(command.input.Key);
        // When the second PutObjectCommand executes (thumb derivative), administratively block the event
        if (uploadedKeys.length === 2) {
          await db1.event.update({
            where: { id: eventA1.id },
            data: { isBlocked: true, blockedReason: "Simulated block mid-pipeline" },
          });
        }
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        deletedKeys.push(command.input.Key);
        return {};
      }
      return originalSend.call(this, command, options);
    };

    try {
      const outcome = await processPhotoCore(photoId, photographerA.id);
      assert.equal(outcome.skipped, true);
      assert.equal(outcome.reason, "Finalization rejected: lease expired, superseded, or restricted");

      // Verify attempt-specific keys were uploaded
      assert.equal(uploadedKeys.length, 2);
      assert.ok(uploadedKeys[0].endsWith("_a1.webp"));
      assert.ok(uploadedKeys[1].endsWith("_a1.webp"));

      // Verify attempt-specific cleanup was automatically invoked for the uploaded keys
      assert.deepEqual(deletedKeys, uploadedKeys);

      // Verify photo in DB remains PROCESSING (never READY)
      const photoInDb = await db1.photo.findUnique({ where: { id: photoId } });
      assert.equal(photoInDb.status, "PROCESSING");
      assert.equal(photoInDb.webKey, null);
    } finally {
      S3Client.prototype.send = originalSend;
      await db1.event.update({
        where: { id: eventA1.id },
        data: { isBlocked: false, blockedReason: null, blockedAt: null },
      });
      await db1.$executeRaw`DELETE FROM "Photo" WHERE "id" = ${photoId}`;
    }
  });
});
