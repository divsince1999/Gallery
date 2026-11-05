import { NextRequest, NextResponse } from "next/server";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    let account;
    try {
      account = await requireActivePhotographer();
    } catch {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id: eventId } = await params;

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      select: { photographerId: true, isBlocked: true },
    });

    if (!event || event.photographerId !== account.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (event.isBlocked) {
      return NextResponse.json(
        { error: "Event is administratively blocked" },
        { status: 403 }
      );
    }

    // Terminal cleanup sweep: expired 3rd attempts transition safely to FAILED
    await prisma.$executeRaw`
      UPDATE "Photo"
      SET
        "status" = 'FAILED',
        "processingError" = 'Processing lease expired after maximum attempts (3)',
        "processingLeaseExpiresAt" = NULL,
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE "eventId" = ${eventId}
        AND "status" = 'PROCESSING'
        AND "processingAttempts" >= 3
        AND "processingLeaseExpiresAt" IS NOT NULL
        AND "processingLeaseExpiresAt" <= CURRENT_TIMESTAMP
    `;

    // Find photos that need processing (attempts < 3)
    const photos = await prisma.photo.findMany({
      where: {
        eventId,
        processingAttempts: { lt: 3 },
        OR: [
          { status: "UPLOADED" },
          {
            status: "PROCESSING",
            processingLeaseExpiresAt: { lte: new Date() },
          },
          { status: "FAILED" },
        ],
      },
      select: { id: true, status: true, fileName: true, processingAttempts: true },
    });

    const pendingCount = await prisma.photo.count({
      where: { eventId, status: "PENDING" },
    });

    const processingCount = await prisma.photo.count({
      where: {
        eventId,
        status: "PROCESSING",
        OR: [
          { processingLeaseExpiresAt: { gt: new Date() } },
          { processingLeaseExpiresAt: null },
        ],
      },
    });

    const readyCount = await prisma.photo.count({
      where: { eventId, status: "READY" },
    });

    const failedCount = await prisma.photo.count({
      where: { eventId, status: "FAILED" },
    });

    return NextResponse.json(
      {
        photosToProcess: photos,
        stats: { pendingCount, processingCount, readyCount, failedCount },
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("Processing status API error:", error);
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
