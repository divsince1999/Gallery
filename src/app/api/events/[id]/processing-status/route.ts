import { NextRequest, NextResponse } from "next/server";
import { AuthError, requireAuthenticatedUser } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { sweepExpiredEventLeases } from "@/lib/processing";
import { PROCESSING_ID, processingEligibility, retryDetails, terminalLeaseExpired } from "@/lib/processing-policy";
import { dispatchProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { safeProcessingError } from "@/lib/processing-status";
import { trackPerformance } from "@/lib/performance-diagnostics";

type StatusPhoto = {
  id: string;
  status: string;
  fileName: string;
  processingAttempts: number;
  processingLeaseExpiresAt: Date | null;
  processingError: string | null;
  updatedAt: Date;
  canCheckUpload: boolean;
  eligible: boolean;
  terminalLeaseExpired: boolean;
};

function readPhotoSnapshot(eventId: string) {
  return prisma.$queryRaw<StatusPhoto[]>`
    SELECT p."id", p."status", p."fileName", p."processingAttempts", p."processingLeaseExpiresAt",
      p."processingError", p."updatedAt",
      p."status" = 'PENDING' AND COALESCE(p."originalKey" <> '', false) AS "canCheckUpload",
      ${processingEligibility()} AS "eligible",
      ${terminalLeaseExpired()} AS "terminalLeaseExpired"
    FROM "Photo" p WHERE p."eventId" = ${eventId}
    ORDER BY p."createdAt" ASC, p."id" ASC
  `;
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  const context: { eventId?: string } = {};
  const timing = trackPerformance("processing-status", context, "authenticate");
  try {
    let account;
    try { account = await requireAuthenticatedUser(timing.enter); }
    catch (error) {
      if (error instanceof AuthError) return NextResponse.json({ error: "Unauthorized" }, { status: error.httpStatus, headers });
      throw error;
    }
    if (account.status !== "ACTIVE") return NextResponse.json({ error: "Account is suspended", restrictions: { suspended: true } }, { status: 403, headers });
    const { id: eventId } = await params;
    if (!PROCESSING_ID.test(eventId)) return NextResponse.json({ error: "Invalid event" }, { status: 400, headers });
    timing.enter("event_lookup");
    const [event] = await prisma.$queryRaw<Array<{ isBlocked: boolean; needsTerminalSweep: boolean }>>`
      SELECT e."isBlocked", CASE WHEN e."isBlocked" THEN false ELSE EXISTS (
        SELECT 1 FROM "Photo" p WHERE p."eventId" = e."id" AND ${terminalLeaseExpired()}
      ) END AS "needsTerminalSweep"
      FROM "Event" e WHERE e."id" = ${eventId} AND e."photographerId" = ${account.id}
    `;
    if (!event) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    if (event.isBlocked) return NextResponse.json({ error: "Event is administratively blocked", restrictions: { blocked: true } }, { status: 403, headers });
    context.eventId = eventId;
    const sweep = () => {
      timing.enter("terminal_sweep");
      return sweepExpiredEventLeases(eventId, account.id);
    };
    let swept = event.needsTerminalSweep ? await sweep() : 0;
    timing.enter("photo_snapshot");
    let photos = await readPhotoSnapshot(eventId);
    // A lease can expire after EXISTS. Use the snapshot's database clock, then
    // refresh both statuses and eligibility after the locked recheck.
    if (!event.needsTerminalSweep && photos.some((photo) => photo.terminalLeaseExpired)) {
      swept = await sweep();
      timing.enter("photo_snapshot");
      photos = await readPhotoSnapshot(eventId);
    }
    const now = Date.now();
    const liveProcessingCount = photos.filter((photo) => photo.status === "PROCESSING" && photo.processingLeaseExpiresAt !== null && photo.processingLeaseExpiresAt.getTime() > now).length;
    const processingCount = photos.filter((photo) => photo.status === "PROCESSING" && (photo.processingLeaseExpiresAt === null || photo.processingLeaseExpiresAt.getTime() > now)).length;
    const described = photos.map((photo) => ({
      id: photo.id, status: photo.status, fileName: photo.fileName, updatedAt: photo.updatedAt,
      processingAttempts: photo.processingAttempts, processingLeaseExpiresAt: photo.processingLeaseExpiresAt,
      canCheckUpload: photo.canCheckUpload,
      processingError: photo.processingError ? safeProcessingError(photo.processingError, "The previous processing attempt did not finish successfully.") : null,
      retry: { ...retryDetails(photo, now), eligible: photo.eligible },
    }));
    const eligible = described.filter((photo) => photo.retry.eligible);
    if (swept > 0) {
      processingLog("terminal-sweep", eventId);
      if (eligible.length && liveProcessingCount < 2) {
        timing.enter("dispatch_processing");
        await dispatchProcessingTick(eventId);
      }
    }
    const response = NextResponse.json({
      photosToProcess: liveProcessingCount < 2 ? eligible : [],
      photos: described, restrictions: { blocked: false, suspended: false },
      stats: { pendingCount: photos.filter((photo) => photo.status === "PENDING").length, processingCount, liveProcessingCount,
        readyCount: photos.filter((photo) => photo.status === "READY").length,
        failedCount: photos.filter((photo) => photo.status === "FAILED").length,
        queuedCount: eligible.length, exhaustedCount: described.filter((photo) => photo.retry.exhausted).length },
    }, { headers });
    timing.success();
    return response;
  } catch (error) {
    timing.failure(error);
    processingLog("status-read-failed");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500, headers });
  }
}
