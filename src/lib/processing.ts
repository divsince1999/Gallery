import { prisma as defaultPrisma } from "@/lib/db";
import { r2Client, R2_BUCKET_NAME, R2_PUBLIC_BUCKET_NAME } from "@/lib/r2";
import { GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import { processingEligibility, terminalLeaseExpired } from "./processing-policy";
import { reconcileEventCounters } from "./event-counters";
import { processingLog } from "./processing-dispatch";
import { trackPerformance, type PerformanceContext } from "./performance-diagnostics";
import { derivativeKeys, fencedDerivativeName } from "./storage-fence-keys";
import { putStorageWriteMarker } from "./storage-write-marker";

export interface ClaimedPhotoContext {
  photoId: string;
  eventId: string;
  photographerId: string;
  originalKey: string;
  claimedAttempt: number;
  leaseExpiresAt: Date;
  fencedStorageWrites?: boolean;
}

export interface FinalizationData {
  webKey: string;
  thumbKey: string;
  width: number;
  height: number;
  originalBytes: number;
  webBytes: number;
  thumbBytes: number;
}

export type ProcessingResult =
  | { skipped: true; reason: string; outcome: "lost-race" | "concurrency-limit" | "terminal-sweep" | "interrupted" }
  | { skipped?: false; success: true }
  | { skipped?: false; success: false; error: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type DbClient = any;

function processingTransaction<T>(
  db: DbClient,
  timing: ReturnType<typeof trackPerformance>,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  timing.enter("start_transaction");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    timing.enter("lock_photographer");
    const result = await work(tx);
    timing.enter("commit");
    return result;
  }, { maxWait: 15000, timeout: 30000 });
}

/**
 * Level 1-3 Serialized Claim Operation (Photographer -> Event -> Photo)
 * Checks photographer status, event blocking, sweeps expired cycle boundaries,
 * and claims the photo with an incremented fencing token and 5-minute lease.
 */
export async function claimPhotoProcessing(
  photoId: string,
  callerPhotographerId: string,
  db: DbClient = defaultPrisma
): Promise<
  | { claimed: true; context: ClaimedPhotoContext }
  | { claimed: false; reason: string; code: "lost-race" | "concurrency-limit" | "terminal-sweep" }
> {
  const diagnosticContext: PerformanceContext = { photoId };
  const timing = trackPerformance("processing-claim", diagnosticContext, "read_photo_event");
  const [target]: Array<{ eventId: string; photographerId: string; isBlocked: boolean; photographerStatus: string }> =
    await db.$queryRaw`
      SELECT p."eventId", e."photographerId", e."isBlocked", ph."status" AS "photographerStatus"
      FROM "Photo" p
      JOIN "Event" e ON e."id" = p."eventId"
      JOIN "Photographer" ph ON ph."id" = e."photographerId"
      WHERE p."id" = ${photoId}
    `.catch((error: unknown) => {
      timing.failure(error);
      throw error;
    });
  diagnosticContext.eventId = target?.eventId;

  if (!target || target.photographerId !== callerPhotographerId) {
    throw new Error("Unauthorized or not found");
  }

  if (target.photographerStatus !== "ACTIVE") {
    throw new Error("Account is suspended");
  }

  if (target.isBlocked) {
    throw new Error("Event is administratively blocked");
  }

  // 2. Short Serialized Claim Transaction (Photographer -> Event -> Photo)
  return timing.run(() => processingTransaction(db, timing,
    async (tx: Prisma.TransactionClient): Promise<
      | { claimed: true; context: ClaimedPhotoContext }
      | { claimed: false; reason: string; code: "lost-race" | "concurrency-limit" | "terminal-sweep" }
    > => {
    // Level 1: Lock owning Photographer row FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT "id", "status"
      FROM "Photographer"
      WHERE "id" = ${target.photographerId}
      FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      throw new Error("Account is suspended");
    }

    // Level 2: Lock Event row FOR UPDATE
    timing.enter("lock_event");
    const [event] = await tx.$queryRaw<Array<{ id: string; photographerId: string; isBlocked: boolean; fencedStorageWrites: boolean }>>`
      SELECT "id", "photographerId", "isBlocked", "fencedStorageWrites"
      FROM "Event"
      WHERE "id" = ${target.eventId}
      FOR UPDATE
    `;
    if (!event || event.photographerId !== photographer.id) {
      throw new Error("Unauthorized event ownership");
    }
    if (event.isBlocked) {
      throw new Error("Event is administratively blocked");
    }

    // Level 3A: Terminal recovery at an expired three-attempt cycle boundary.
    timing.enter("terminal_sweep");
    const swept = await tx.$executeRaw`
      UPDATE "Photo" p
      SET
        "status" = 'FAILED',
        "processingError" = 'Processing lease expired after retry cycle (3 attempts)',
        "processingLeaseExpiresAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE p."id" = ${photoId}
        AND p."eventId" = ${event.id}
        AND ${terminalLeaseExpired()}
    `;

    if (swept > 0) return { claimed: false, code: "terminal-sweep", reason: "Expired cycle-boundary lease swept" };

    // The existing Event lock serializes this count with all claims on the event.
    timing.enter("count_live_leases");
    const [live] = await tx.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::integer AS "count" FROM "Photo"
      WHERE "eventId" = ${event.id} AND "status" = 'PROCESSING'
        AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
    `;
    if (live.count >= 2) return { claimed: false, code: "concurrency-limit", reason: "Event has two live processing leases" };

    // Level 3B: Conditional atomic claim
    timing.enter("claim_photo");
    const claimedRows = await tx.$queryRaw<Array<{
      id: string;
      eventId: string;
      originalKey: string | null;
      processingAttempts: number;
      processingLeaseExpiresAt: Date;
    }>>`
      UPDATE "Photo" p
      SET
        "status" = 'PROCESSING',
        "processingAttempts" = p."processingAttempts" + 1,
        "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes',
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE p."id" = ${photoId}
        AND p."eventId" = ${event.id}
        AND ${processingEligibility()}
      RETURNING
        p."id",
        p."eventId",
        p."originalKey",
        p."processingAttempts",
        p."processingLeaseExpiresAt"
    `;

    if (claimedRows.length === 0) {
      return { claimed: false, code: "lost-race", reason: "Photo not in a claimable state or attempts exhausted" };
    }

    const row = claimedRows[0];
    diagnosticContext.claimedAttempt = row.processingAttempts;
    if (!row.originalKey) {
      throw new Error("Missing originalKey on claimed photo");
    }

    return {
      claimed: true,
      context: {
        photoId: row.id,
        eventId: row.eventId,
        photographerId: photographer.id,
        originalKey: row.originalKey,
        claimedAttempt: row.processingAttempts,
        leaseExpiresAt: row.processingLeaseExpiresAt,
        ...(event.fencedStorageWrites ? { fencedStorageWrites: true } : {}),
      },
    };
  }));
}

/**
 * Level 1-3 Serialized Pre-Upload Lease Renewal Operation (Photographer -> Event -> Photo)
 * Verifies photographer is ACTIVE and event is NOT blocked, and renews the 5-minute lease
 * matching the exact worker attempt token and currently active lease.
 */
export async function renewProcessingLease(
  context: Pick<ClaimedPhotoContext, "photoId" | "eventId" | "photographerId" | "claimedAttempt">,
  db: DbClient = defaultPrisma
): Promise<boolean> {
  const timing = trackPerformance("processing-renewal", context, "start_transaction");
  return timing.run(() => processingTransaction(db, timing, async (tx): Promise<boolean> => {
    // Level 1: Lock Photographer FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT "id", "status"
      FROM "Photographer"
      WHERE "id" = ${context.photographerId}
      FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      return false;
    }

    // Level 2: Lock Event FOR UPDATE
    timing.enter("lock_event");
    const [event] = await tx.$queryRaw<Array<{ id: string; photographerId: string; isBlocked: boolean }>>`
      SELECT "id", "photographerId", "isBlocked"
      FROM "Event"
      WHERE "id" = ${context.eventId}
      FOR UPDATE
    `;
    if (!event || event.photographerId !== context.photographerId || event.isBlocked) {
      return false;
    }

    // Level 3: Conditionally renew Photo lease matching exact fencing token and unexpired lease
    timing.enter("renew_lease");
    const renewedCount = await tx.$executeRaw`
      UPDATE "Photo"
      SET
        "processingLeaseExpiresAt" = CURRENT_TIMESTAMP + INTERVAL '5 minutes',
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${context.photoId}
        AND "eventId" = ${context.eventId}
        AND "status" = 'PROCESSING'
        AND "processingAttempts" = ${context.claimedAttempt}
        AND "processingLeaseExpiresAt" IS NOT NULL
        AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
    `;

    return renewedCount > 0;
  }));
}

/**
 * Level 1-3 Serialized Finalization Operation (Photographer -> Event -> Photo)
 * Verifies photographer is ACTIVE and event is NOT blocked, atomically finalizes Photo to READY,
 * clears the lease, and reconciles Event counters from READY photos.
 */
export async function finalizePhotoProcessing(
  context: ClaimedPhotoContext,
  data: FinalizationData,
  db: DbClient = defaultPrisma
): Promise<boolean> {
  const timing = trackPerformance("processing-finalization", context, "start_transaction");
  return timing.run(() => processingTransaction(db, timing, async (tx): Promise<boolean> => {
    // Level 1: Lock Photographer FOR UPDATE
    const [photographer] = await tx.$queryRaw<Array<{ id: string; status: string }>>`
      SELECT "id", "status"
      FROM "Photographer"
      WHERE "id" = ${context.photographerId}
      FOR UPDATE
    `;
    if (!photographer || photographer.status !== "ACTIVE") {
      return false;
    }

    // Level 2: Lock Event FOR UPDATE
    timing.enter("lock_event");
    const [event] = await tx.$queryRaw<Array<{ id: string; photographerId: string; isBlocked: boolean }>>`
      SELECT "id", "photographerId", "isBlocked"
      FROM "Event"
      WHERE "id" = ${context.eventId}
      FOR UPDATE
    `;
    if (!event || event.photographerId !== context.photographerId || event.isBlocked) {
      return false;
    }

    // Level 3: Atomically finalize Photo matching exact fencing token AND unexpired lease
    timing.enter("finalize_photo");
    const finalizeCount = await tx.$executeRaw`
      UPDATE "Photo"
      SET 
        "status" = 'READY',
        "webKey" = ${data.webKey},
        "thumbKey" = ${data.thumbKey},
        "width" = ${data.width},
        "height" = ${data.height},
        "originalSizeBytes" = ${data.originalBytes},
        "webSizeBytes" = ${data.webBytes},
        "thumbSizeBytes" = ${data.thumbBytes},
        "processingError" = NULL,
        "processingLeaseExpiresAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${context.photoId}
        AND "eventId" = ${context.eventId}
        AND "status" = 'PROCESSING'
        AND "processingAttempts" = ${context.claimedAttempt}
        AND "processingLeaseExpiresAt" IS NOT NULL
        AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
    `;

    if (finalizeCount > 0) {
      timing.enter("counter_reconciliation");
      await reconcileEventCounters(context.eventId, tx);
      return true;
    }

    return false;
  }));
}

/**
 * Level 3 Conditional Failure Operation
 * Marks the photo as FAILED only if the worker still holds an active, unexpired lease
 * with its assigned fencing token.
 */
export async function markProcessingFailed(
  context: Pick<ClaimedPhotoContext, "photoId" | "eventId" | "claimedAttempt">,
  errorMessage: string,
  db: DbClient = defaultPrisma
): Promise<number> {
  const timing = trackPerformance("processing-failure-update", context, "mark_failed");
  return timing.run(async () => {
    const count = await db.$executeRaw`
      UPDATE "Photo"
      SET
        "status" = 'FAILED',
        "processingError" = ${errorMessage},
        "processingLeaseExpiresAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${context.photoId}
        AND "eventId" = ${context.eventId}
        AND "status" = 'PROCESSING'
        AND "processingAttempts" = ${context.claimedAttempt}
        AND "processingLeaseExpiresAt" IS NOT NULL
        AND "processingLeaseExpiresAt" > CURRENT_TIMESTAMP
    `;
    if (count === 0) timing.problem("fence_not_current");
    return count;
  });
}

/**
 * Best-effort cleanup of orphaned public WebP derivatives for a specific processing attempt.
 * Inspects individual deletion results, logs detailed errors on failure, and guarantees
 * zero impact on database transactions or overall worker error handling.
 */
export async function cleanupAttemptDerivatives(
  context: Pick<ClaimedPhotoContext, "photoId" | "claimedAttempt">,
  webKey: string,
  thumbKey: string
): Promise<{ webDeleted: boolean; thumbDeleted: boolean }> {
  function removeAttemptContent(key: string) {
    // Fenced namespace objects must never be deleted, including by a worker
    // whose finalization failed before or after event deletion.
    if (fencedDerivativeName.test(key.slice(key.lastIndexOf("/") + 1))) {
      return putStorageWriteMarker(R2_PUBLIC_BUCKET_NAME, key, AbortSignal.timeout(10_000));
    }
    return r2Client.send(new DeleteObjectCommand({ Bucket: R2_PUBLIC_BUCKET_NAME, Key: key }));
  }
  const results = await Promise.allSettled([
    removeAttemptContent(webKey),
    removeAttemptContent(thumbKey),
  ]);

  const [webResult, thumbResult] = results;
  const webDeleted = webResult.status === "fulfilled";
  const thumbDeleted = thumbResult.status === "fulfilled";

  if (!webDeleted) {
    console.error(
      `[WorkerCleanupError] Failed to delete orphaned web derivative: key="${webKey}", photoId="${context.photoId}", attempt=${context.claimedAttempt}`,
      "Storage deletion failed"
    );
  }

  if (!thumbDeleted) {
    console.error(
      `[WorkerCleanupError] Failed to delete orphaned thumb derivative: key="${thumbKey}", photoId="${context.photoId}", attempt=${context.claimedAttempt}`,
      "Storage deletion failed"
    );
  }

  return { webDeleted, thumbDeleted };
}

/**
 * Main worker pipeline for photo processing
 */
export async function processPhotoCore(photoId: string, callerPhotographerId: string): Promise<ProcessingResult> {
  // 1. Atomic claim via production function
  const claimOutcome = await claimPhotoProcessing(photoId, callerPhotographerId, defaultPrisma);
  if (!claimOutcome.claimed) {
    processingLog(claimOutcome.code);
    return { skipped: true, reason: claimOutcome.reason, outcome: claimOutcome.code };
  }

  return processClaimedPhoto(claimOutcome.context);
}

/** Only called with the context returned by the authoritative claim. No re-claim. */
export async function processClaimedPhoto(context: ClaimedPhotoContext): Promise<ProcessingResult> {
  let originalBytes = 0;
  let webBytes = 0;
  let thumbBytes = 0;
  let width = 0;
  let height = 0;
  let stage = "download";
  const timing = trackPerformance("processing-worker", context, stage);
  function enter(next: string) {
    stage = next;
    timing.enter(next);
  }

  try {
    // 2. Download from private R2 with 45s I/O abort signal
    const getCommand = new GetObjectCommand({
      Bucket: R2_BUCKET_NAME,
      Key: context.originalKey,
    });

    const getResponse = await r2Client.send(getCommand, {
      abortSignal: AbortSignal.timeout(45_000),
    });

    if (!getResponse.Body) {
      throw new Error("Empty body from R2");
    }

    const imageBuffer = Buffer.from(await getResponse.Body.transformToByteArray());
    originalBytes = imageBuffer.length;

    // 3. Process with Sharp bounded by 100MP ceiling
    enter("transform");
    const sharpInstance = sharp(imageBuffer, { limitInputPixels: 100_000_000 }).rotate();
    const metadata = await sharpInstance.metadata();
    width = metadata.width || 0;
    height = metadata.height || 0;

    const webBuffer = await sharpInstance
      .clone()
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    webBytes = webBuffer.length;

    const thumbBuffer = await sharpInstance
      .clone()
      .resize({ width: 480, height: 480, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
    thumbBytes = thumbBuffer.length;

    // 4. Pre-Upload Conditional Lease Renewal Transaction via production function
    enter("renew");
    const renewed = await renewProcessingLease(context, defaultPrisma);
    if (!renewed) {
      timing.problem("lease_renewal_rejected");
      return {
        skipped: true,
        outcome: "interrupted",
        reason: "Pre-upload lease renewal failed: lease expired, superseded, or restricted",
      };
    }

    // 5. Upload derivatives to public R2 with 45s I/O abort signal
    // Attempt-specific keys prevent cross-worker deletion hazards on superseded attempts
    const { webKey, thumbKey } = derivativeKeys(context.eventId, context.photoId, context.claimedAttempt, Boolean(context.fencedStorageWrites));
    const writeCondition = context.fencedStorageWrites ? { IfNoneMatch: "*" } : {};

    enter("web-upload");
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_PUBLIC_BUCKET_NAME,
        Key: webKey,
        Body: webBuffer,
        ContentType: "image/webp",
        ...writeCondition,
      }),
      { abortSignal: AbortSignal.timeout(45_000) }
    );

    enter("thumb-upload");
    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_PUBLIC_BUCKET_NAME,
        Key: thumbKey,
        Body: thumbBuffer,
        ContentType: "image/webp",
        ...writeCondition,
      }),
      { abortSignal: AbortSignal.timeout(45_000) }
    );

    // 6. Serialized Finalization Transaction via production function
    enter("finalize");
    const finalized = await finalizePhotoProcessing(
      context,
      {
        webKey,
        thumbKey,
        width,
        height,
        originalBytes,
        webBytes,
        thumbBytes,
      },
      defaultPrisma
    );

    if (!finalized) {
      timing.problem("finalization_rejected");
      // Safe, observable attempt-specific derivative cleanup
      await cleanupAttemptDerivatives(context, webKey, thumbKey);
      return {
        skipped: true,
        outcome: "interrupted",
        reason: "Finalization rejected: lease expired, superseded, or restricted",
      };
    }

    timing.success();
    return { success: true };
  } catch (error) {
    timing.failure(error);
    const errorMessage = "Image processing failed; retry or contact the photographer";
    processingLog(`photo-processing-failed-${stage}`, context.eventId);

    // 7. Error Handling Guard via production function
    await markProcessingFailed(context, errorMessage, defaultPrisma);

    return { success: false, error: errorMessage };
  }
}

/** Shared lock order for manual retry and status recovery; no storage operations. */
async function lockOwnedEvent(tx: Prisma.TransactionClient, eventId: string, ownerId: string,
  enter?: (stage: "lock_event") => void) {
  const [account] = await tx.$queryRaw<Array<{ status: string }>>`
    SELECT "status" FROM "Photographer" WHERE "id" = ${ownerId} FOR UPDATE
  `;
  if (!account || account.status !== "ACTIVE") throw new Error("Account is suspended");
  enter?.("lock_event");
  const [event] = await tx.$queryRaw<Array<{ photographerId: string; isBlocked: boolean }>>`
    SELECT "photographerId", "isBlocked" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE
  `;
  if (!event || event.photographerId !== ownerId) throw new Error("Unauthorized event ownership");
  if (event.isBlocked) throw new Error("Event is administratively blocked");
}

export async function retryExhaustedPhoto(photoId: string, ownerId: string, db: DbClient = defaultPrisma) {
  const photo = await db.photo.findUnique({ where: { id: photoId }, select: { eventId: true } });
  if (!photo) throw new Error("Photo not found");
  return db.$transaction(async (tx: Prisma.TransactionClient) => {
    await lockOwnedEvent(tx, photo.eventId, ownerId);
    const count = await tx.$executeRaw`
      UPDATE "Photo" SET "status" = 'UPLOADED', "processingError" = NULL,
        "processingLeaseExpiresAt" = NULL, "updatedAt" = CURRENT_TIMESTAMP
      WHERE "id" = ${photoId} AND "eventId" = ${photo.eventId}
        AND "status" = 'FAILED' AND "processingAttempts" >= 3 AND "processingAttempts" % 3 = 0
    `;
    return { retried: count === 1, eventId: photo.eventId };
  }, { maxWait: 15000, timeout: 30000 });
}

export async function sweepExpiredEventLeases(eventId: string, ownerId: string, db: DbClient = defaultPrisma) {
  const timing = trackPerformance("processing-terminal-sweep", { eventId }, "start_transaction");
  return timing.run(() => processingTransaction(db, timing, async (tx) => {
    await lockOwnedEvent(tx, eventId, ownerId, timing.enter);
    timing.enter("terminal_sweep");
    return tx.$executeRaw`
      UPDATE "Photo" p SET "status" = 'FAILED',
        "processingError" = 'Processing lease expired after retry cycle (3 attempts)',
        "processingLeaseExpiresAt" = NULL, "updatedAt" = CURRENT_TIMESTAMP
      WHERE p."eventId" = ${eventId} AND ${terminalLeaseExpired()}
    `;
  }));
}
