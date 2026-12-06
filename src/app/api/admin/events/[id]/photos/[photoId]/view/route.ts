import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, AuthError } from "@/lib/auth-guards";
import { getAdminDerivativeUrl } from "@/lib/derivatives";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; photoId: string }> }
) {
  try {
    try {
      await requireAdmin();
    } catch (authErr) {
      const statusCode = authErr instanceof AuthError ? authErr.httpStatus : 401;
      const message = authErr instanceof Error ? authErr.message : "Unauthorized";
      const response = new NextResponse(message, { status: statusCode });
      response.headers.set("Cache-Control", "private, no-store, max-age=0");
      response.headers.set("Pragma", "no-cache");
      return response;
    }

    const { id: eventId, photoId } = await params;
    const type = request.nextUrl.searchParams.get("type");

    const result = await getAdminDerivativeUrl(eventId, photoId, type);

    if (!result.success) {
      const response = new NextResponse(result.error, { status: result.status });
      response.headers.set("Cache-Control", "private, no-store, max-age=0");
      response.headers.set("Pragma", "no-cache");
      return response;
    }

    const response = NextResponse.redirect(result.url, 307);
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch {
    const response = new NextResponse("Internal Server Error", { status: 500 });
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("Pragma", "no-cache");
    return response;
  }
}

