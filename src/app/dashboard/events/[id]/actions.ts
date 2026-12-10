"use server";

import { AuthError, PHOTOGRAPHER_ROLES, requireActivePhotographer, requireSessionIdentity } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { r2Client, R2_BUCKET_NAME } from "@/lib/r2";
import { PutObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { revalidatePath } from "next/cache";
import { dispatchProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { retryExhaustedPhoto } from "@/lib/processing";
import { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { PROCESSING_ID } from "@/lib/processing-policy";
import { trackUploadAction } from "@/lib/upload-diagnostics";
import { UPLOAD_VERIFICATION_HEAD_MS } from "@/lib/upload-timeouts";
import { eventUploadLimits, hasVerifiedOriginal, MAX_ORIGINAL_FILE_BYTES, ORIGINAL_IMAGE_TYPES } from "@/lib/upload-quota";

const uploadErrors = {
  INVALID_FILE_METADATA: "Select a JPEG, PNG, or WebP file up to 50 MiB with a name of at most 255 characters.",
  RETRY_METADATA_MISMATCH: "The selected file does not match the registered upload.",
  OPERATION_RESTRICTED: "You do not have access to upload or verify this photo.",
  INVALID_PHOTO_STATE: "This photo cannot be verified from its current upload state.",
  EVENT_PHOTO_LIMIT: "This event has reached its registered photo limit.",
  EVENT_STORAGE_LIMIT: "This photo would exceed this event’s original storage allowance.",
  ORIGINAL_NOT_FOUND: "The original is missing. Retry the upload with the same file.",
  ORIGINAL_METADATA_MISMATCH: "The stored original does not match the registered size or file type.",
  TEMPORARY_STORAGE_FAILURE: "Storage is temporarily unavailable. Try verifying again.",
  STORAGE_ACCESS_DENIED: "The original could not be checked. Contact the platform operator if this persists.",
  TEMPORARY_VERIFICATION_FAILURE: "Upload verification is temporarily unavailable. Try verifying again.",
  UNKNOWN_VERIFICATION_FAILURE: "The original could not be verified. Try verifying again.",
  TEMPORARY_REGISTRATION_FAILURE: "Upload registration is temporarily unavailable. Try again.",
  UNKNOWN_REGISTRATION_FAILURE: "The upload could not be registered. Try again.",
} as const;

type UploadErrorCode = keyof typeof uploadErrors;
type UploadFileMetadata = { name: string; size: number; type: string };
type UploadHeaders = { "Content-Type": string; "If-None-Match": "*" };
type UploadFailure = { success: false; code: UploadErrorCode; message: string };
type VerificationResult = UploadFailure | { success: true; code: "NEWLY_VERIFIED" | "ALREADY_VERIFIED" };
type RegistrationResult = UploadFailure
  | { success: true; code: "PUT_REQUIRED"; photoId: string; url: string; headers: UploadHeaders }
  | { success: true; code: "DUPLICATE" | "ALREADY_VERIFIED"; photoId: string };

const verificationPhotoFields = {
  eventId: true, status: true, originalKey: true, fileName: true, fileSize: true, mimeType: true, processingAttempts: true,
} satisfies Prisma.PhotoSelect;
type VerificationPhoto = Prisma.PhotoGetPayload<{ select: typeof verificationPhotoFields }>;

function uploadFailure(code: UploadErrorCode): UploadFailure {
  return { success: false, code, message: uploadErrors[code] };
}

function isValidUploadMetadata(file: UploadFileMetadata) {
  return !!file && typeof file.name === "string" && !!file.name.trim() && file.name.length <= 255 &&
    Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_ORIGINAL_FILE_BYTES &&
    ORIGINAL_IMAGE_TYPES.includes(file.type);
}

function matchesUploadMetadata(photo: { fileName: string; fileSize: bigint; mimeType: string }, file: UploadFileMetadata) {
  return photo.fileName === file.name && photo.fileSize === BigInt(file.size) && photo.mimeType === file.type;
}

function classifyHeadError(error: unknown): UploadFailure {
  const failure = error as {
    name?: string;
    code?: string;
    Code?: string;
    cause?: { code?: string };
    $metadata?: { httpStatusCode?: number };
  } | null | undefined;
  const status = failure?.$metadata?.httpStatusCode;
  const codes = [failure?.name, failure?.code, failure?.Code, failure?.cause?.code];
  const has = (...recognized: string[]) => recognized.some((code) => codes.includes(code));
  if (status === 401 || status === 403 || has("AccessDenied", "Forbidden", "InvalidAccessKeyId", "SignatureDoesNotMatch")) {
    return uploadFailure("STORAGE_ACCESS_DENIED");
  }
  if (status === 408 || status === 429 || (status !== undefined && status >= 500 && status < 600) ||
      has("TimeoutError", "RequestTimeout", "RequestTimeoutException", "AbortError", "NetworkingError",
        "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "EAI_AGAIN", "SlowDown", "Throttling", "ThrottlingException")) {
    return uploadFailure("TEMPORARY_STORAGE_FAILURE");
  }
  // HEAD can return a bare HTTP 404 for an absent key in the configured bucket.
  if (!has("NoSuchBucket") && (status === 404 || (status === undefined && has("NotFound", "NoSuchKey")))) {
    return uploadFailure("ORIGINAL_NOT_FOUND");
  }
  return uploadFailure("UNKNOWN_VERIFICATION_FAILURE");
}

async function headOriginalWithDeadline(key: string) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error("Upload verification HEAD deadline exceeded"), { name: "TimeoutError" }));
        controller.abort();
      }, UPLOAD_VERIFICATION_HEAD_MS);
    });
    // Use the same signal for the whole SDK call, and stop waiting even if its
    // retry middleware is sleeping or does not reject immediately on abort.
    return await Promise.race([
      r2Client.send(new HeadObjectCommand({ Bucket: R2_BUCKET_NAME, Key: key }), { abortSignal: controller.signal }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function lockUploadEvent(tx: Pick<Prisma.TransactionClient, "$queryRaw">, account: { id: string; sessionRevision: number }, eventId: string,
  enter: (stage: "lock_photographer" | "lock_event") => void) {
  enter("lock_photographer");
  const [photographer] = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status" FROM "Photographer" WHERE "id" = ${account.id} AND "sessionRevision" = ${account.sessionRevision} FOR UPDATE
  `;
  if (photographer?.status !== "ACTIVE") return false;

  enter("lock_event");
  const [event] = await tx.$queryRaw<Array<{ photographerId: string; isBlocked: boolean }>>`
    SELECT "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
  `;
  return !!event && event.photographerId === account.id && !event.isBlocked;
}

function originalUploadKey(eventId: string, photoId: string) {
  return `events/${eventId}/originals/${photoId}`;
}

export async function generateUploadUrl(
  eventId: string,
  fileMetadata: UploadFileMetadata,
  retryPhotoId?: string
): Promise<RegistrationResult> {
  const context: { eventId?: string; explicitRetry: boolean } = { explicitRetry: retryPhotoId !== undefined };
  const diagnostic = trackUploadAction("upload-registration", context);

  try {
    const account = await requireActivePhotographer(diagnostic.enter);
    diagnostic.enter("validate");
    if (typeof eventId !== "string" || !PROCESSING_ID.test(eventId) ||
        (retryPhotoId !== undefined && (typeof retryPhotoId !== "string" || !PROCESSING_ID.test(retryPhotoId)))) {
      return uploadFailure("OPERATION_RESTRICTED");
    }
    context.eventId = eventId;
    if (!isValidUploadMetadata(fileMetadata)) return uploadFailure("INVALID_FILE_METADATA");
    const fileSize = BigInt(fileMetadata.size);

    const result = await diagnostic.transaction(async (tx): Promise<RegistrationResult> => {
      if (!await lockUploadEvent(tx, account, eventId, diagnostic.enter)) return uploadFailure("OPERATION_RESTRICTED");

      let uploadPhoto: { id: string; originalKey: string | null };
      if (retryPhotoId !== undefined) {
        diagnostic.enter("read_photo");
        const existing = await tx.photo.findUnique({ where: { id: retryPhotoId } });
        if (!existing || existing.eventId !== eventId) return uploadFailure("OPERATION_RESTRICTED");
        if (!matchesUploadMetadata(existing, fileMetadata)) return uploadFailure("RETRY_METADATA_MISMATCH");
        if (hasVerifiedOriginal(existing)) return { success: true, code: "ALREADY_VERIFIED", photoId: existing.id };
        if (existing.status !== "PENDING") return uploadFailure("INVALID_PHOTO_STATE");
        uploadPhoto = existing;
      } else {
        // The Event lock serializes quota admission, deduplication and commit.
        // Count every registration, regardless of processing or upload outcome.
        const limits = eventUploadLimits();
        const candidateId = randomUUID();
        const candidateKey = originalUploadKey(eventId, candidateId);
        diagnostic.enter("insert_pending");
        const [inserted] = await tx.$queryRaw<Array<{ id: string; originalKey: string }>>`
          INSERT INTO "Photo" ("id", "eventId", "fileName", "fileSize", "mimeType", "originalKey", "status", "createdAt", "updatedAt")
          SELECT ${candidateId}, ${eventId}, ${fileMetadata.name}, ${fileSize}, ${fileMetadata.type}, ${candidateKey}, 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
          WHERE NOT EXISTS (
            SELECT 1 FROM "Photo"
            WHERE "eventId" = ${eventId}
              AND "fileName" = ${fileMetadata.name}
              AND "fileSize" = ${fileSize}
              AND "status" IN ('PENDING', 'UPLOADED', 'PROCESSING', 'READY', 'FAILED')
          )
          AND (
            SELECT COUNT(*) < ${limits.photos} AND COALESCE(SUM("fileSize"), 0) + ${fileSize} <= ${limits.originalBytes}
            FROM "Photo" WHERE "eventId" = ${eventId}
          )
          RETURNING "id", "originalKey"
        `;
        if (inserted) {
          uploadPhoto = inserted;
        } else {
          diagnostic.enter("read_photo");
          const existingRecords = await tx.photo.findMany({
            where: {
              eventId,
              fileName: fileMetadata.name,
              fileSize,
              status: { in: ["PENDING", "UPLOADED", "PROCESSING", "READY", "FAILED"] },
            },
          });
          const progressed = existingRecords.find(hasVerifiedOriginal);
          if (progressed) return { success: true, code: "DUPLICATE", photoId: progressed.id };
          const pending = existingRecords.find((row) => row.status === "PENDING");
          if (!existingRecords.length) {
            const usage = await tx.photo.aggregate({ where: { eventId }, _count: true });
            return uploadFailure(usage._count >= limits.photos ? "EVENT_PHOTO_LIMIT" : "EVENT_STORAGE_LIMIT");
          }
          if (!pending) return uploadFailure("INVALID_PHOTO_STATE");
          if (pending.mimeType !== fileMetadata.type) return uploadFailure("RETRY_METADATA_MISMATCH");
          uploadPhoto = pending;
        }
      }

      const photoId = uploadPhoto.id;
      const objectKey = originalUploadKey(eventId, photoId);
      if (uploadPhoto.originalKey && uploadPhoto.originalKey !== objectKey) {
        return uploadFailure("INVALID_PHOTO_STATE");
      }
      if (!uploadPhoto.originalKey) {
        diagnostic.enter("assign_original_key");
        await tx.photo.update({ where: { id: photoId }, data: { originalKey: objectKey } });
      }
      diagnostic.enter("sign");
      const headers: UploadHeaders = { "Content-Type": fileMetadata.type, "If-None-Match": "*" };
      const command = new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: objectKey,
        ContentType: headers["Content-Type"],
        ContentLength: fileMetadata.size,
        IfNoneMatch: headers["If-None-Match"],
      });
      const url = await getSignedUrl(r2Client, command, {
        expiresIn: 900,
        signableHeaders: new Set(["content-length", "content-type", "if-none-match"]),
      });
      const signedHeaders = new URL(url).searchParams.get("X-Amz-SignedHeaders")?.split(";");
      if (!["content-length", "content-type", "if-none-match"].every((header) => signedHeaders?.includes(header))) {
        // Throw inside the transaction to roll back registration if signing is unsafe.
        throw new Error("Required upload headers were not signed");
      }
      return { success: true, code: "PUT_REQUIRED", photoId, url, headers };
    });
    if (result.success) diagnostic.success();
    return result;
  } catch (error) {
    if (error instanceof AuthError) return uploadFailure("OPERATION_RESTRICTED");
    return uploadFailure(diagnostic.logException(error) ? "TEMPORARY_REGISTRATION_FAILURE" : "UNKNOWN_REGISTRATION_FAILURE");
  }
}

export async function verifyUpload(photoId: string, options?: {
  checkStoredOriginal?: boolean;
  fileMetadata?: UploadFileMetadata;
}): Promise<VerificationResult> {
  const context: { photoId?: string; eventId?: string } = {};
  const diagnostic = trackUploadAction("upload-verification", context);
  try {
    const identity = await requireSessionIdentity(diagnostic.enter);
    diagnostic.enter("validate");
    if (typeof photoId !== "string" || !PROCESSING_ID.test(photoId)) return uploadFailure("OPERATION_RESTRICTED");
    context.photoId = photoId;

    diagnostic.enter("lookup_verification_target");
    const [photo] = await prisma.$queryRaw<VerificationPhoto[]>`
      SELECT p."eventId", p."status", p."originalKey", p."fileName", p."fileSize", p."mimeType", p."processingAttempts"
      FROM "Photo" p
      JOIN "Event" e ON e."id" = p."eventId"
      JOIN "Photographer" ph ON ph."id" = e."photographerId"
      WHERE p."id" = ${photoId} AND ph."id" = ${identity.id}
        AND ph."status" = 'ACTIVE' AND ph."role" IN (${Prisma.join(PHOTOGRAPHER_ROLES)})
        AND ph."sessionRevision" = ${identity.sessionRevision}
        AND NOT e."isBlocked"
    `;
    if (!photo) return uploadFailure("OPERATION_RESTRICTED");
    context.eventId = photo.eventId;
    const { fileMetadata } = options ?? {};
    if (fileMetadata !== undefined && !isValidUploadMetadata(fileMetadata)) return uploadFailure("INVALID_FILE_METADATA");
    if (fileMetadata !== undefined && !matchesUploadMetadata(photo, fileMetadata)) {
      return uploadFailure("RETRY_METADATA_MISMATCH");
    }
    const originalKey = photo.originalKey;
    if (!originalKey || (!hasVerifiedOriginal(photo) && photo.status !== "PENDING")) {
      return uploadFailure("INVALID_PHOTO_STATE");
    }

    // A PUT conflict requires fresh evidence even if another request already
    // verified the row. HEAD checks metadata only, outside the transaction.
    const checkStoredOriginal = options?.checkStoredOriginal === true;
    let headFailure: UploadFailure | undefined;
    if (photo.status === "PENDING" || checkStoredOriginal) {
      diagnostic.enter("head_original");
      try {
        const head = await headOriginalWithDeadline(originalKey);
        const mediaType = head.ContentType?.split(";", 1)[0].trim().toLowerCase();
        if (head.ContentLength === undefined || !Number.isSafeInteger(head.ContentLength) ||
            head.ContentLength <= 0 || BigInt(head.ContentLength) !== photo.fileSize ||
            !ORIGINAL_IMAGE_TYPES.includes(photo.mimeType) || mediaType !== photo.mimeType) {
          headFailure = uploadFailure("ORIGINAL_METADATA_MISMATCH");
        }
      } catch (error) {
        headFailure = classifyHeadError(error);
        if (headFailure.code !== "ORIGINAL_NOT_FOUND") {
          diagnostic.logFailure({ category: "storage_error", outcome: headFailure.code,
            retryable: headFailure.code === "TEMPORARY_STORAGE_FAILURE" });
        }
      }
    }

    const result = await diagnostic.transaction(async (tx): Promise<VerificationResult> => {
      if (!await lockUploadEvent(tx, identity, photo.eventId, diagnostic.enter)) return uploadFailure("OPERATION_RESTRICTED");
      if (photo.status === "PENDING" && !headFailure) {
        // Bind the transition to exactly the registration whose original passed HEAD.
        diagnostic.enter("transition_uploaded");
        const { count } = await tx.photo.updateMany({
          where: {
            id: photoId, eventId: photo.eventId, status: "PENDING", originalKey,
            fileName: photo.fileName, fileSize: photo.fileSize, mimeType: photo.mimeType,
          },
          data: { status: "UPLOADED" },
        });
        if (count === 1) return { success: true, code: "NEWLY_VERIFIED" };
      }

      diagnostic.enter("read_verification_fallback");
      const current = await tx.photo.findUnique({ where: { id: photoId }, select: verificationPhotoFields });
      if (!current || current.eventId !== photo.eventId) return uploadFailure("OPERATION_RESTRICTED");
      if (fileMetadata !== undefined && !matchesUploadMetadata(current, fileMetadata)) {
        return uploadFailure("RETRY_METADATA_MISMATCH");
      }
      const alreadyVerified = hasVerifiedOriginal(current);
      if (alreadyVerified && !checkStoredOriginal) return { success: true, code: "ALREADY_VERIFIED" };
      if ((!alreadyVerified && (current.status !== "PENDING" || photo.status !== "PENDING" ||
          current.fileName !== photo.fileName)) ||
          current.originalKey !== photo.originalKey || current.fileSize !== photo.fileSize ||
          current.mimeType !== photo.mimeType) return uploadFailure("INVALID_PHOTO_STATE");
      if (headFailure) return headFailure;
      if (alreadyVerified) return { success: true, code: "ALREADY_VERIFIED" };

      return uploadFailure("UNKNOWN_VERIFICATION_FAILURE");
    });
    if (result.success && result.code === "NEWLY_VERIFIED") {
      diagnostic.enter("dispatch_processing");
      await dispatchProcessingTick(photo.eventId);
    }
    if (result.success) diagnostic.success();
    return result;
  } catch (error) {
    if (error instanceof AuthError) return uploadFailure("OPERATION_RESTRICTED");
    return uploadFailure(diagnostic.logException(error) ? "TEMPORARY_VERIFICATION_FAILURE" : "UNKNOWN_VERIFICATION_FAILURE");
  }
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
      expiryDate: Date | null;
      galleryPasswordHash: string | null;
    }>>`
      SELECT "id", "photographerId", "publicId", "isBlocked", "expiryDate", "galleryPasswordHash"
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
    if (newStatus === "PUBLISHED") {
      if (event.galleryPasswordHash != null && !/^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/.test(event.galleryPasswordHash)) {
        return { success: false, message: "Set a valid gallery password before publishing." } as const;
      }
      if (event.expiryDate && event.expiryDate < new Date()) {
        return { success: false, message: "Edit the gallery expiry date before publishing." } as const;
      }
      const readyPhoto = await tx.photo.findFirst({
        where: { eventId, status: "READY" },
        select: { id: true },
      });
      if (!readyPhoto) {
        return { success: false, message: "Wait for at least one photo to be ready before publishing." } as const;
      }
    }

    // Mutate status while holding locks
    const updated = await tx.event.update({
      where: { id: eventId },
      data: { status: newStatus, ...(newStatus === "DRAFT" ? { galleryAccessRevision: { increment: 1 } } : {}) },
      select: { status: true, publicId: true },
    });
    return { success: true, ...updated } as const;
  });

  if (!updatedEvent.success) return updatedEvent;
  revalidatePath("/dashboard");
  revalidatePath(`/dashboard/events/${eventId}`);
  revalidatePath(`/gallery/${updatedEvent.publicId}`);

  return { success: true, status: updatedEvent.status } as const;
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
