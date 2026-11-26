"use server";

import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { r2Client, R2_BUCKET_NAME } from "@/lib/r2";
import { PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { revalidatePath } from "next/cache";
import { dispatchProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { retryExhaustedPhoto } from "@/lib/processing";
import { PROCESSING_ID } from "@/lib/processing-policy";

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

export async function generateUploadUrl(
  eventId: string,
  fileMetadata: { name: string; size: number; type: string },
  retryPhotoId?: string
) {
  // 1. Authenticate and enforce active database status
  const account = await requireActivePhotographer();

  // 2. Metadata Validation
  if (!fileMetadata.name || !fileMetadata.size || !fileMetadata.type) {
    throw new Error("Missing required file metadata");
  }
  if (fileMetadata.name.length > 255) {
    throw new Error("Filename too long");
  }
  if (fileMetadata.size > MAX_FILE_SIZE) {
    throw new Error("File size exceeds 50MB limit");
  }
  if (!ALLOWED_MIME_TYPES.includes(fileMetadata.type)) {
    throw new Error("Unsupported file type");
  }

  // 3-8. Transactional serialization following Level 1 (Photographer) -> Level 2 (Event) -> Level 2.5 (upload advisory lock) -> Level 3 (Photo)
  return await prisma.$transaction(async (tx) => {
    // Level 1: Lock Photographer FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      throw new Error("Account is suspended");
    }

    // Level 2: Lock Event FOR UPDATE
    const [event] = await tx.$queryRaw<Array<{ id: string; photographerId: string; isBlocked: boolean }>>`
      SELECT "id", "photographerId", "isBlocked"
      FROM "Event"
      WHERE "id" = ${eventId}
      FOR UPDATE
    `;
    if (!event) {
      throw new Error("Event not found");
    }
    if (event.photographerId !== account.id) {
      throw new Error("Unauthorized to upload to this event");
    }
    if (event.isBlocked) {
      throw new Error("Event is administratively blocked");
    }

    // Level 2.5 & 3: Race-safe find/create with Advisory Lock & Photo insertion
    let photoIdToUse: string;

    if (retryPhotoId) {
      const existing = await tx.photo.findUnique({ where: { id: retryPhotoId } });
      if (!existing || existing.eventId !== event.id || existing.status !== "PENDING") {
        throw new Error("Invalid photo record for retry");
      }
      photoIdToUse = existing.id;
    } else {
      const lockKey = `upload:${event.id}:${fileMetadata.name}:${fileMetadata.size}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      await tx.$executeRaw`
        INSERT INTO "Photo" ("id", "eventId", "fileName", "fileSize", "mimeType", "status", "createdAt", "updatedAt")
        SELECT gen_random_uuid(), ${event.id}, ${fileMetadata.name}, ${fileMetadata.size}, ${fileMetadata.type}, 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        WHERE NOT EXISTS (
          SELECT 1 FROM "Photo"
          WHERE "eventId" = ${event.id}
            AND "fileName" = ${fileMetadata.name}
            AND "fileSize" = ${fileMetadata.size}
            AND "status" IN ('PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED')
        )
      `;
      const existingRecords = await tx.photo.findMany({
        where: {
          eventId: event.id,
          fileName: fileMetadata.name,
          fileSize: fileMetadata.size,
          status: { in: ["PENDING", "UPLOADED", "PROCESSING", "READY", "FAILED"] },
        },
      });
      const progressed = existingRecords.find((r) => r.status !== "PENDING");
      if (progressed) {
        return { duplicate: true as const };
      }
      const pending = existingRecords.find((r) => r.status === "PENDING");
      if (!pending) {
        throw new Error("Failed to create or retrieve photo record");
      }
      photoIdToUse = pending.id;
    }

    const objectKey = `events/${event.id}/originals/${photoIdToUse}`;
    await tx.photo.update({
      where: { id: photoIdToUse },
      data: { originalKey: objectKey },
    });

    // Local CPU-only SigV4 URL signing before commit
    const command = new PutObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: objectKey,
      ContentType: fileMetadata.type,
    });
    const url = await getSignedUrl(r2Client, command, { expiresIn: 900 });

    return {
      url,
      photoId: photoIdToUse,
      duplicate: false as const,
    };
  });
}

export async function verifyUpload(photoId: string) {
  // Phase 1: Authenticate and check active database status
  const account = await requireActivePhotographer();

  // Retrieve Photo and corresponding Event to verify preliminary ownership & unblocked status
  const photo = await prisma.photo.findUnique({
    where: { id: photoId },
    include: {
      event: {
        select: { id: true, photographerId: true, isBlocked: true },
      },
    },
  });

  if (!photo || !photo.originalKey) {
    throw new Error("Photo not found");
  }

  if (photo.event.photographerId !== account.id) {
    throw new Error("Unauthorized");
  }

  if (photo.event.isBlocked) {
    throw new Error("Event is administratively blocked");
  }

  // Phase 2: External R2 HeadObject verification (no DB locks held during network I/O)
  try {
    const command = new HeadObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: photo.originalKey,
    });
    await r2Client.send(command);
  } catch {
    throw new Error("File not found in R2 or upload incomplete");
  }

  // Phase 3: Serialized State-Transition Transaction (Photographer -> Event -> Photo)
  const changed = await prisma.$transaction(async (tx) => {
    // Level 1: Lock Photographer FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      throw new Error("Account is suspended");
    }

    // Level 2: Lock Event FOR UPDATE
    const [event] = await tx.$queryRaw<Array<{ id: string; photographerId: string; isBlocked: boolean }>>`
      SELECT "id", "photographerId", "isBlocked"
      FROM "Event"
      WHERE "id" = ${photo.eventId}
      FOR UPDATE
    `;
    if (!event || event.photographerId !== account.id) {
      throw new Error("Unauthorized");
    }
    if (event.isBlocked) {
      throw new Error("Event is administratively blocked");
    }

    // Level 3: Conditional transition PENDING -> UPLOADED
    const transition = await tx.photo.updateMany({
      where: { id: photoId, eventId: event.id, status: "PENDING" },
      data: { status: "UPLOADED" },
    });
    return transition.count;
  });
  if (changed > 0) await dispatchProcessingTick(photo.eventId);

  return { success: true };
}

export async function togglePublishEvent(
  eventId: string,
  newStatus: "DRAFT" | "PUBLISHED"
) {
  const account = await requireActivePhotographer();

  if (newStatus !== "DRAFT" && newStatus !== "PUBLISHED") {
    throw new Error("Invalid status");
  }

  // Serialized transaction following Level 1 (Photographer) -> Level 2 (Event)
  const updatedEvent = await prisma.$transaction(async (tx) => {
    // Level 1: Lock Photographer FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ status: string }>>`
      SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      throw new Error("Account is suspended");
    }

    // Level 2: Lock Event FOR UPDATE
    const [event] = await tx.$queryRaw<Array<{
      id: string;
      photographerId: string;
      publicId: string;
      isBlocked: boolean;
    }>>`
      SELECT "id", "photographerId", "publicId", "isBlocked"
      FROM "Event"
      WHERE "id" = ${eventId}
      FOR UPDATE
    `;
    if (!event) {
      throw new Error("Event not found");
    }
    if (event.photographerId !== account.id) {
      throw new Error("Unauthorized");
    }
    if (event.isBlocked) {
      throw new Error("Event is administratively blocked and cannot be published or modified");
    }

    // Mutate status while holding locks
    return tx.event.update({
      where: { id: eventId },
      data: { status: newStatus },
    });
  });

  revalidatePath(`/dashboard/events/${eventId}`);
  revalidatePath(`/gallery/${updatedEvent.publicId}`);

  return { success: true, status: updatedEvent.status };
}

export async function retryPhotoProcessing(photoId: string) {
  try {
    const account = await requireActivePhotographer();
    if (!PROCESSING_ID.test(photoId)) throw new Error("Invalid photo ID");
    const result = await retryExhaustedPhoto(photoId, account.id);
    if (!result.retried) throw new Error("Only exhausted failed photos can be retried");
    await dispatchProcessingTick(result.eventId);
    revalidatePath(`/dashboard/events/${result.eventId}`);
    return { success: true };
  } catch (error) {
    const safeMessages = ["Unauthorized", "Authentication required", "Account is suspended", "Invalid photo ID", "Photo not found", "Unauthorized event ownership", "Event is administratively blocked", "Only exhausted failed photos can be retried"];
    if (error instanceof Error && safeMessages.includes(error.message)) throw new Error(error.message);
    processingLog("manual-retry-failed");
    throw new Error("Unable to request processing retry. Refresh status and try again.");
  }
}
