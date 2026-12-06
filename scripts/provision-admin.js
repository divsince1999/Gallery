#!/usr/bin/env node
/* eslint-disable @typescript-eslint/no-require-imports */

/**
 * Gallery Platform Admin V1 - Single-Owner CLI Admin Provisioning Script
 *
 * Promotes an existing ACTIVE photographer to platform administrator.
 * Enforces the V1 single-admin policy and records an immutable AuditLog entry.
 *
 * Usage:
 *   npm run admin -- <email>
 * Example:
 *   npm run admin -- admin@studio.internal
 */

const { PrismaClient } = require("@prisma/client");
const crypto = require("crypto");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function main() {
  const rawArg = process.argv[2];

  if (!rawArg || rawArg.trim().length === 0 || rawArg === "--help" || rawArg === "-h") {
    console.error("Usage: npm run admin -- <email>");
    console.error("Example: npm run admin -- admin@studio.internal");
    process.exit(1);
  }

  const email = rawArg.trim().toLowerCase();

  if (!EMAIL_REGEX.test(email) || email.length > 255) {
    console.error(`[ERROR] Invalid email address format: "${rawArg}".`);
    process.exit(1);
  }

  const prisma = new PrismaClient();

  try {
    const outcome = await prisma.$transaction(
      async (tx) => {
        // 1. Acquire transaction-scoped administrative advisory lock
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;

        // 2. Query target photographer with FOR UPDATE
        const targetRows = await tx.$queryRaw`
          SELECT "id", "email", "name", "role", "status"
          FROM "Photographer"
          WHERE "email" = ${email}
          FOR UPDATE
        `;

        if (targetRows.length === 0) {
          return {
            status: "ERROR_TARGET_NOT_FOUND",
            message: `No account found with email "${email}". The platform owner must first sign up through the standard registration page as an active photographer before elevation.`,
          };
        }

        const target = targetRows[0];

        // Edge Case 2: Target is SUSPENDED
        if (target.status === "SUSPENDED") {
          return {
            status: "ERROR_TARGET_SUSPENDED",
            message: `Account "${email}" is currently SUSPENDED. Admin provisioning requires an ACTIVE photographer account and will not silently reactivate a suspended account. Reactivate the account or resolve its suspension status before provisioning.`,
          };
        }

        // Edge Case 3: Target is already an active ADMIN
        if (target.role === "ADMIN" && target.status === "ACTIVE") {
          return {
            status: "IDEMPOTENT_ALREADY_ADMIN",
            message: `Photographer "${email}" is already an active platform administrator. No changes required.`,
          };
        }

        // Edge Case 4: Verify no other active administrator exists (Single Platform Owner V1 scope)
        const otherAdmins = await tx.$queryRaw`
          SELECT count(*)::int as count
          FROM "Photographer"
          WHERE "role" = 'ADMIN'
            AND "status" = 'ACTIVE'
            AND "email" != ${email}
        `;

        const existingAdminCount = Number(otherAdmins[0]?.count ?? 0);
        if (existingAdminCount > 0) {
          return {
            status: "ERROR_ADMIN_EXISTS",
            message: `An active platform administrator already exists. Admin V1 enforces a single platform administrator. Re-provisioning or multi-admin promotion is not permitted.`,
          };
        }

        // Edge Case 5: Target is active photographer and no other admin exists -> elevate
        await tx.$executeRaw`
          UPDATE "Photographer"
          SET
            "role" = 'ADMIN',
            "updatedAt" = CURRENT_TIMESTAMP
          WHERE "id" = ${target.id}
        `;

        const auditId = crypto.randomUUID();
        await tx.auditLog.create({
          data: {
            id: auditId,
            actorId: "SYSTEM_CLI_BOOTSTRAP",
            actorEmail: "cli@system.internal",
            action: "ADMIN_PROVISIONED",
            targetType: "PHOTOGRAPHER",
            targetId: target.id,
            reason: "Initial platform administrator CLI bootstrap",
            metadata: {
              source: "CLI",
              targetEmail: target.email,
              before: { role: target.role, status: target.status },
              after: { role: "ADMIN", status: "ACTIVE" },
            },
          },
        });

        return {
          status: "SUCCESS",
          message: `Successfully elevated "${email}" to platform administrator. Audit record committed (ID: ${auditId}).`,
        };
      },
      { maxWait: 15000, timeout: 30000 }
    );

    if (outcome.status === "SUCCESS" || outcome.status === "IDEMPOTENT_ALREADY_ADMIN") {
      console.log(`[${outcome.status === "SUCCESS" ? "SUCCESS" : "INFO"}] ${outcome.message}`);
      process.exit(0);
    } else {
      console.error(`[ERROR] ${outcome.message}`);
      process.exit(1);
    }
  } catch (error) {
    console.error("[FATAL] An unexpected error occurred during admin provisioning:", error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
