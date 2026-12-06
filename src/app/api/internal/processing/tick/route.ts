import { after, NextRequest, NextResponse } from "next/server";
import { authenticateProcessingTick, processingLog } from "@/lib/processing-dispatch";
import { PROCESSING_ID } from "@/lib/processing-policy";
import { runProcessingPass } from "@/lib/processing-worker";

export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Authorization" };
  if (!authenticateProcessingTick(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  const hints = request.nextUrl.searchParams.getAll("eventId");
  if (hints.length > 1 || (hints[0] !== undefined && !PROCESSING_ID.test(hints[0]))) {
    return NextResponse.json({ error: "Invalid event hint" }, { status: 400, headers });
  }
  const startedAt = Date.now();
  after(async () => {
    try { await runProcessingPass(hints[0], startedAt); }
    catch { processingLog("processing-pass-failed", hints[0]); }
  });
  return NextResponse.json({ accepted: true }, { status: 202, headers });
}
