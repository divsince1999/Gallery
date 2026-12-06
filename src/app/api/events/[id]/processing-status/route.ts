import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedUser } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { sweepExpiredEventLeases } from "@/lib/processing";
import { PROCESSING_ID, processingEligibility, retryDetails } from "@/lib/processing-policy";
import { dispatchProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { safeProcessingError } from "@/lib/processing-status";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const headers = { "Cache-Control": "private, no-store" };
  try {
    let account;
    try { account = await requireAuthenticatedUser(); }
    catch { return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers }); }
    if (account.status !== "ACTIVE") return NextResponse.json({ error: "Account is suspended", restrictions: { suspended: true } }, { status: 403, headers });
    const { id: eventId } = await params;
    if (!PROCESSING_ID.test(eventId)) return NextResponse.json({ error: "Invalid event" }, { status: 400, headers });
    const event = await prisma.event.findUnique({ where: { id: eventId }, select: { photographerId: true, isBlocked: true } });
    if (!event || event.photographerId !== account.id) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
    if (event.isBlocked) return NextResponse.json({ error: "Event is administratively blocked", restrictions: { blocked: true } }, { status: 403, headers });
    const swept = await sweepExpiredEventLeases(eventId, account.id);
    const eligible = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT p."id" FROM "Photo" p WHERE p."eventId" = ${eventId} AND ${processingEligibility()}
      ORDER BY p."createdAt" ASC, p."id" ASC
    `;
    const eligibleIds = new Set(eligible.map((row) => row.id));
    const photos = await prisma.photo.findMany({ where: { eventId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, status: true, fileName: true, originalKey: true, processingAttempts: true, processingLeaseExpiresAt: true, processingError: true, updatedAt: true } });
    const now = Date.now();
    const liveProcessingCount = photos.filter((photo) => photo.status === "PROCESSING" && photo.processingLeaseExpiresAt !== null && photo.processingLeaseExpiresAt.getTime() > now).length;
    const processingCount = photos.filter((photo) => photo.status === "PROCESSING" && (photo.processingLeaseExpiresAt === null || photo.processingLeaseExpiresAt.getTime() > now)).length;
    const described = photos.map(({ originalKey, ...photo }) => ({ ...photo,
      canCheckUpload: photo.status === "PENDING" && !!originalKey,
      processingError: photo.processingError ? safeProcessingError(photo.processingError, "The previous processing attempt did not finish successfully.") : null,
      retry: { ...retryDetails(photo, now), eligible: eligibleIds.has(photo.id) } }));
    if (swept > 0) {
      processingLog("terminal-sweep", eventId);
      if (eligible.length && liveProcessingCount < 2) await dispatchProcessingTick(eventId);
    }
    return NextResponse.json({
      photosToProcess: liveProcessingCount < 2 ? described.filter((photo) => eligibleIds.has(photo.id)) : [],
      photos: described, restrictions: { blocked: false, suspended: false },
      stats: { pendingCount: photos.filter((photo) => photo.status === "PENDING").length, processingCount, liveProcessingCount,
        readyCount: photos.filter((photo) => photo.status === "READY").length,
        failedCount: photos.filter((photo) => photo.status === "FAILED").length,
        queuedCount: eligible.length, exhaustedCount: described.filter((photo) => photo.retry.exhausted).length },
    }, { headers });
  } catch {
    processingLog("status-read-failed");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500, headers });
  }
}
