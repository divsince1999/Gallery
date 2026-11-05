import { NextRequest, NextResponse } from "next/server";
import { requireActivePhotographer } from "@/lib/auth-guards";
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

    const result = await processPhotoCore(photoId, account.id);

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
  } catch (error) {
    console.error("Processing API route error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Internal Server Error" },
      { status: 500 }
    );
  }
}
