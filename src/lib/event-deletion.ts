import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { cleanEventStorage } from "./event-cleanup-storage";
import { fenceEventStorage } from "./event-storage-fencing";
import { PROCESSING_ID } from "./processing-policy";

type Owner = { id: string; email: string };
type Outcome = "confirmation" | "restricted" | "writers" | "more" | "retry" | "complete" | "fenced-complete";
type Admission = "restricted" | "confirmation" | "writers" | "eligible" | { cursor: string | null };
type DeletionDb = Pick<typeof prisma, "$queryRaw" | "photo" | "auditLog">;
const transaction = { maxWait: 5_000, timeout: 15_000, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted };

// The existing direct PUT/worker protocols don't prove that an old admitted
// write has finished. Keys and attempts are never cleared by those protocols.
const writerEvidence: Prisma.PhotoWhereInput = { OR: [
  { originalKey: { not: null } }, { webKey: { not: null } }, { thumbKey: { not: null } },
  { status: { not: "PENDING" } }, { processingAttempts: { not: 0 } }, { processingLeaseExpiresAt: { not: null } },
] };

async function lockOwnerEvent(tx: Pick<DeletionDb, "$queryRaw">, ownerId: string, eventId: string) {
  const [owner] = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status" FROM "Photographer" WHERE "id" = ${ownerId} FOR UPDATE
  `;
  if (owner?.status !== "ACTIVE") return null;
  const [event] = await tx.$queryRaw<Array<{ isBlocked: boolean; deletionRequestedAt: Date | null; fencedStorageWrites: boolean; deletionFenceCursor: string | null }>>`
    SELECT "isBlocked", "deletionRequestedAt", "fencedStorageWrites", "deletionFenceCursor" FROM "Event"
    WHERE "id" = ${eventId} AND "photographerId" = ${ownerId} FOR UPDATE
  `;
  return event;
}

function hasWriterEvidence(tx: Pick<DeletionDb, "photo">, eventId: string) {
  return tx.photo.findFirst({ where: { eventId, ...writerEvidence }, select: { id: true } });
}

export async function eventHasWriterHistory(eventId: string) {
  return Boolean(await hasWriterEvidence(prisma, eventId));
}

function record(tx: Pick<DeletionDb, "auditLog">, actor: Owner, eventId: string, action: string, metadata: Prisma.InputJsonObject = {}) {
  return tx.auditLog.create({ data: { actorId: actor.id, actorEmail: actor.email, action,
    targetId: eventId, targetType: "EVENT", metadata }, select: { id: true } });
}

export async function deleteOwnedEvent(actor: Owner, eventId: string, confirmation: string, cleanup = cleanEventStorage, fence = fenceEventStorage): Promise<Outcome> {
  if (typeof eventId !== "string" || !PROCESSING_ID.test(eventId)) return "restricted";

  const admission = await prisma.$transaction(async (tx): Promise<Admission> => {
    const event = await lockOwnerEvent(tx, actor.id, eventId);
    if (!event) return "restricted";
    if (!event.deletionRequestedAt) {
      if (event.isBlocked) return "restricted";
      if (confirmation !== "DELETE") return "confirmation";
      await tx.event.update({ where: { id: eventId }, data: {
        deletionRequestedAt: new Date(), status: "DRAFT", isBlocked: true, galleryAccessRevision: { increment: 1 },
      }, select: { id: true } });
      await record(tx, actor, eventId, "EVENT_DELETION_REQUESTED");
    }
    if (event.fencedStorageWrites) return { cursor: event.deletionFenceCursor };
    return await hasWriterEvidence(tx, eventId) ? "writers" : "eligible";
  }, transaction).catch(() => "retry" as const);

  if (typeof admission === "string" && admission !== "eligible") return admission;
  const fenced = typeof admission !== "string";
  let next: string | null = null;
  try {
    if (fenced) next = await fence(eventId, admission.cursor);
    else if (!await cleanup(eventId)) return "more";
  } catch {
    return "retry";
  }

  return prisma.$transaction(async (tx): Promise<Outcome> => {
    const event = await lockOwnerEvent(tx, actor.id, eventId);
    if (!event?.deletionRequestedAt || !event.isBlocked) return "restricted";
    if (Boolean(event.fencedStorageWrites) !== fenced) return "retry";
    if (fenced) {
      // No R2 work held locks. The cursor only advances from the matching
      // verified checkpoint; overlapping retries cannot skip work.
      if (event.deletionFenceCursor !== admission.cursor) return "more";
      if (next !== null) {
        await tx.event.update({ where: { id: eventId }, data: { deletionFenceCursor: next }, select: { id: true } });
        return "more";
      }
    } else if (await hasWriterEvidence(tx, eventId)) return "writers";
    const removed = await tx.photo.deleteMany({ where: { eventId } });
    await tx.event.delete({ where: { id: eventId }, select: { id: true } });
    await record(tx, actor, eventId, "EVENT_DELETED", { removedPhotoRows: removed.count,
      ...(fenced ? { photographContentRemoved: true, writeMarkersRetained: true } : { storageAbsenceVerified: true }) });
    return fenced ? "fenced-complete" : "complete";
  }, transaction).catch(() => "retry");
}
