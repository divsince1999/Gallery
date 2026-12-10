import { prisma as defaultPrisma } from "@/lib/db";
import type { AuthenticatedAccount } from "@/lib/auth-guards";
import { randomUUID } from "crypto";
import type { Prisma } from "@prisma/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbClient = any;

export interface AdminMetrics {
  totalPhotographers: number;
  activePhotographers: number;
  suspendedPhotographers: number;
  totalEvents: number;
  publishedEvents: number;
  blockedEvents: number;
  totalPhotos: number;
  readyPhotos: number;
  totalStorageBytes: bigint;
  stalePendingUploads: number;
  failedProcessingCount: number;
}

function validateReason(reason: string): string {
  if (!reason || typeof reason !== "string") {
    throw new Error("Reason must be between 5 and 500 characters");
  }
  const trimmed = reason.trim();
  if (trimmed.length < 5 || trimmed.length > 500) {
    throw new Error("Reason must be between 5 and 500 characters");
  }
  return trimmed;
}

/**
 * Suspends a photographer account.
 * Follows the global locking hierarchy:
 * Advisory Lock -> Sorted Photographer rows FOR UPDATE.
 * Strictly prevents self-suspension and last-active-admin lockout.
 */
export async function suspendPhotographer(
  actor: Pick<AuthenticatedAccount, "id" | "email">,
  targetId: string,
  reason: string,
  db: DbClient = defaultPrisma
) {
  const trimmedReason = validateReason(reason);

  if (actor.id === targetId) {
    throw new Error("Cannot suspend your own account");
  }

  return await db.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // 1. Acquire transaction-scoped administrative advisory lock
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;

      // 2. Lock actor and target rows in consistent sorted UUID order
      const [firstId, secondId] = [actor.id, targetId].sort();

      const [firstRow] = await tx.$queryRaw<
        Array<{ id: string; email: string; role: string; status: string }>
      >`
        SELECT "id", "email", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${firstId}
        FOR UPDATE
      `;

      const [secondRow] = await tx.$queryRaw<
        Array<{ id: string; email: string; role: string; status: string }>
      >`
        SELECT "id", "email", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${secondId}
        FOR UPDATE
      `;

      const actorRow = firstId === actor.id ? firstRow : secondRow;
      const targetRow = firstId === targetId ? firstRow : secondRow;

      if (!actorRow || actorRow.role !== "ADMIN" || actorRow.status !== "ACTIVE") {
        throw new Error("Administrator privileges required");
      }

      if (!targetRow) {
        throw new Error("Target photographer not found");
      }

      if (targetRow.status === "SUSPENDED") {
        throw new Error("Photographer is already suspended");
      }

      // 3. Last active admin lockout check
      if (targetRow.role === "ADMIN" && targetRow.status === "ACTIVE") {
        const adminCountRows = await tx.$queryRaw<Array<{ count: number | bigint }>>`
          SELECT count(*)::int as count
          FROM "Photographer"
          WHERE "role" = 'ADMIN'
            AND "status" = 'ACTIVE'
            AND "id" != ${targetId}
        `;
        const remainingAdmins = Number(adminCountRows[0]?.count ?? 0);
        if (remainingAdmins < 1) {
          throw new Error("Cannot suspend the last active administrator");
        }
      }

      // 4. Update target status
      await tx.$executeRaw`
        UPDATE "Photographer"
        SET
          "status" = 'SUSPENDED',
          "suspendedAt" = CURRENT_TIMESTAMP,
          "suspensionReason" = ${trimmedReason},
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${targetId}
      `;

      // 5. Commit atomic AuditLog record
      const auditLog = await tx.auditLog.create({
        data: {
          id: randomUUID(),
          actorId: actor.id,
          actorEmail: actor.email,
          action: "PHOTOGRAPHER_SUSPENDED",
          targetType: "PHOTOGRAPHER",
          targetId: targetId,
          reason: trimmedReason,
          metadata: {
            targetEmail: targetRow.email,
            before: { status: targetRow.status },
            after: { status: "SUSPENDED" },
          },
        },
      });

      return { success: true, targetId, auditLogId: auditLog.id };
    },
    { maxWait: 15000, timeout: 30000 }
  );
}

/**
 * Reactivates a suspended photographer account.
 * Follows the global locking hierarchy:
 * Advisory Lock -> Sorted Photographer rows FOR UPDATE.
 * Note: Reactivation intentionally preserves Event.isBlocked on all events.
 */
export async function reactivatePhotographer(
  actor: Pick<AuthenticatedAccount, "id" | "email">,
  targetId: string,
  reason: string,
  db: DbClient = defaultPrisma
) {
  const trimmedReason = validateReason(reason);

  return await db.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // 1. Acquire transaction-scoped administrative advisory lock
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;

      // 2. Lock actor and target rows in consistent sorted UUID order
      const [firstId, secondId] = [actor.id, targetId].sort();

      const [firstRow] = await tx.$queryRaw<
        Array<{ id: string; email: string; role: string; status: string }>
      >`
        SELECT "id", "email", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${firstId}
        FOR UPDATE
      `;

      const [secondRow] = await tx.$queryRaw<
        Array<{ id: string; email: string; role: string; status: string }>
      >`
        SELECT "id", "email", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${secondId}
        FOR UPDATE
      `;

      const actorRow = firstId === actor.id ? firstRow : secondRow;
      const targetRow = firstId === targetId ? firstRow : secondRow;

      if (!actorRow || actorRow.role !== "ADMIN" || actorRow.status !== "ACTIVE") {
        throw new Error("Administrator privileges required");
      }

      if (!targetRow) {
        throw new Error("Target photographer not found");
      }

      if (targetRow.status === "ACTIVE") {
        throw new Error("Photographer is already active");
      }

      // 3. Reactivate target
      await tx.$executeRaw`
        UPDATE "Photographer"
        SET
          "status" = 'ACTIVE',
          "suspendedAt" = NULL,
          "suspensionReason" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${targetId}
      `;

      // 4. Commit atomic AuditLog record
      const auditLog = await tx.auditLog.create({
        data: {
          id: randomUUID(),
          actorId: actor.id,
          actorEmail: actor.email,
          action: "PHOTOGRAPHER_REACTIVATED",
          targetType: "PHOTOGRAPHER",
          targetId: targetId,
          reason: trimmedReason,
          metadata: {
            targetEmail: targetRow.email,
            before: { status: targetRow.status },
            after: { status: "ACTIVE" },
          },
        },
      });

      return { success: true, targetId, auditLogId: auditLog.id };
    },
    { maxWait: 15000, timeout: 30000 }
  );
}

/**
 * Administratively blocks an event from public and photographer access.
 * Follows the global locking hierarchy:
 * Advisory Lock -> Photographer(actorId) FOR UPDATE -> Event(eventId) FOR UPDATE.
 */
export async function blockEvent(
  actor: Pick<AuthenticatedAccount, "id" | "email">,
  eventId: string,
  reason: string,
  db: DbClient = defaultPrisma
) {
  const trimmedReason = validateReason(reason);

  return await db.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // 1. Acquire transaction-scoped administrative advisory lock
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;

      // 2. Lock and revalidate actor
      const [actorRow] = await tx.$queryRaw<Array<{ id: string; role: string; status: string }>>`
        SELECT "id", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${actor.id}
        FOR UPDATE
      `;
      if (!actorRow || actorRow.role !== "ADMIN" || actorRow.status !== "ACTIVE") {
        throw new Error("Administrator privileges required");
      }

      // 3. Lock Event row FOR UPDATE
      const [event] = await tx.$queryRaw<
        Array<{
          id: string;
          photographerId: string;
          name: string;
          publicId: string;
          status: string;
          isBlocked: boolean;
        }>
      >`
        SELECT "id", "photographerId", "name", "publicId", "status", "isBlocked"
        FROM "Event"
        WHERE "id" = ${eventId}
        FOR UPDATE
      `;

      if (!event) {
        throw new Error("Target event not found");
      }

      if (event.isBlocked) {
        throw new Error("Event is already blocked");
      }

      // 4. Update Event isBlocked (preserving status DRAFT / PUBLISHED)
      await tx.$executeRaw`
        UPDATE "Event"
        SET
          "isBlocked" = true,
          "galleryAccessRevision" = "galleryAccessRevision" + 1,
          "blockedAt" = CURRENT_TIMESTAMP,
          "blockedReason" = ${trimmedReason},
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${eventId}
      `;

      // 5. Commit atomic AuditLog record
      const auditLog = await tx.auditLog.create({
        data: {
          id: randomUUID(),
          actorId: actor.id,
          actorEmail: actor.email,
          action: "EVENT_BLOCKED",
          targetType: "EVENT",
          targetId: eventId,
          reason: trimmedReason,
          metadata: {
            eventName: event.name,
            publicId: event.publicId,
            photographerId: event.photographerId,
            before: { isBlocked: false, status: event.status },
            after: { isBlocked: true, status: event.status },
          },
        },
      });

      return { success: true, eventId, auditLogId: auditLog.id };
    },
    { maxWait: 15000, timeout: 30000 }
  );
}

/**
 * Administratively unblocks a previously blocked event.
 * Follows the global locking hierarchy:
 * Advisory Lock -> Photographer(actorId) FOR UPDATE -> Event(eventId) FOR UPDATE.
 */
export async function unblockEvent(
  actor: Pick<AuthenticatedAccount, "id" | "email">,
  eventId: string,
  reason: string,
  db: DbClient = defaultPrisma
) {
  const trimmedReason = validateReason(reason);

  return await db.$transaction(
    async (tx: Prisma.TransactionClient) => {
      // 1. Acquire transaction-scoped administrative advisory lock
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('admin_role_membership_lock'))`;

      // 2. Lock and revalidate actor
      const [actorRow] = await tx.$queryRaw<Array<{ id: string; role: string; status: string }>>`
        SELECT "id", "role", "status"
        FROM "Photographer"
        WHERE "id" = ${actor.id}
        FOR UPDATE
      `;
      if (!actorRow || actorRow.role !== "ADMIN" || actorRow.status !== "ACTIVE") {
        throw new Error("Administrator privileges required");
      }

      // 3. Lock Event row FOR UPDATE
      const [event] = await tx.$queryRaw<
        Array<{
          id: string;
          photographerId: string;
          name: string;
          publicId: string;
          status: string;
          isBlocked: boolean;
          deletionRequestedAt: Date | null;
        }>
      >`
        SELECT "id", "photographerId", "name", "publicId", "status", "isBlocked", "deletionRequestedAt"
        FROM "Event"
        WHERE "id" = ${eventId}
        FOR UPDATE
      `;

      if (!event) {
        throw new Error("Target event not found");
      }
      if (event.deletionRequestedAt) throw new Error("Event deletion is pending");

      if (!event.isBlocked) {
        throw new Error("Event is not blocked");
      }

      // 4. Update Event isBlocked (preserving status DRAFT / PUBLISHED)
      await tx.$executeRaw`
        UPDATE "Event"
        SET
          "isBlocked" = false,
          "blockedAt" = NULL,
          "blockedReason" = NULL,
          "updatedAt" = CURRENT_TIMESTAMP
        WHERE "id" = ${eventId}
      `;

      // 5. Commit atomic AuditLog record
      const auditLog = await tx.auditLog.create({
        data: {
          id: randomUUID(),
          actorId: actor.id,
          actorEmail: actor.email,
          action: "EVENT_UNBLOCKED",
          targetType: "EVENT",
          targetId: eventId,
          reason: trimmedReason,
          metadata: {
            eventName: event.name,
            publicId: event.publicId,
            photographerId: event.photographerId,
            before: { isBlocked: true, status: event.status },
            after: { isBlocked: false, status: event.status },
          },
        },
      });

      return { success: true, eventId, auditLogId: auditLog.id };
    },
    { maxWait: 15000, timeout: 30000 }
  );
}

/**
 * Aggregates platform-wide system health, user, event, and storage metrics.
 */
export async function getAdminMetrics(db: DbClient = defaultPrisma): Promise<AdminMetrics> {
  const fifteenMinutesAgo = new Date(Date.now() - 15 * 60 * 1000);

  const [
    totalPhotographers,
    activePhotographers,
    suspendedPhotographers,
    totalEvents,
    publishedEvents,
    blockedEvents,
    totalPhotos,
    readyPhotos,
    storageAgg,
    stalePendingUploads,
    failedProcessingCount,
  ] = await Promise.all([
    db.photographer.count(),
    db.photographer.count({ where: { status: "ACTIVE" } }),
    db.photographer.count({ where: { status: "SUSPENDED" } }),
    db.event.count(),
    db.event.count({ where: { status: "PUBLISHED" } }),
    db.event.count({ where: { isBlocked: true, deletionRequestedAt: null } }),
    db.photo.count(),
    db.photo.count({ where: { status: "READY" } }),
    db.event.aggregate({ _sum: { storageBytes: true } }),
    db.photo.count({
      where: {
        status: "PENDING",
        createdAt: { lt: fifteenMinutesAgo },
      },
    }),
    db.photo.count({ where: { status: "FAILED" } }),
  ]);

  return {
    totalPhotographers,
    activePhotographers,
    suspendedPhotographers,
    totalEvents,
    publishedEvents,
    blockedEvents,
    totalPhotos,
    readyPhotos,
    totalStorageBytes: storageAgg._sum.storageBytes ?? BigInt(0),
    stalePendingUploads,
    failedProcessingCount,
  };
}

