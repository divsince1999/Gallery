import { NextRequest, NextResponse } from "next/server";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { findProcessingCandidate } from "@/lib/processing-worker";
import { dispatchProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { PROCESSING_ID } from "@/lib/processing-policy";
import { processPhotoCore } from "@/lib/processing";

// Configure maximum duration for serverless function (Vercel)
export const maxDuration = 60;

export async function POST(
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

    const { id: photoId } = await params;

    if (!PROCESSING_ID.test(photoId)) return NextResponse.json({ error: "Invalid photo" }, { status: 400 });
    const result = await processPhotoCore(photoId, account.id);

    if (!result.skipped || result.outcome === "terminal-sweep" || result.outcome === "interrupted") {
      // Same continuation rule as the system pass; never trust a caller's event.
      try {
        const photo = await prisma.photo.findFirst({ where: { id: photoId, event: { photographerId: account.id } }, select: { eventId: true } });
        if (photo && await findProcessingCandidate(photo.eventId)) await dispatchProcessingTick(photo.eventId);
      } catch { processingLog("owner-continuation-failed"); }
    }

    if (result.skipped) {
      return NextResponse.json(
        { message: "Skipped", reason: result.reason },
        { status: 200 }
      );
    }

    if (!result.success) {
      return NextResponse.json({ error: result.error }, { status: 500 });
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch {
    processingLog("owner-processing-failed");
    return NextResponse.json(
      { error: "Internal Server Error" },
      { status: 500 }
    );
  }
}
