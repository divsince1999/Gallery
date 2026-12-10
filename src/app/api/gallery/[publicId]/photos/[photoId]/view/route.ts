import { NextRequest, NextResponse } from "next/server";
import { getPublicDerivativeUrl } from "@/lib/derivatives";
import { galleryCookieName, PRIVATE_GALLERY_CACHE_CONTROL, PUBLIC_GALLERY_ID } from "@/lib/gallery-access";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ publicId: string; photoId: string }> }
) {
  try {
    const { publicId, photoId } = await params;
    const type = request.nextUrl.searchParams.get("type");

    const token = PUBLIC_GALLERY_ID.test(publicId) ? request.cookies.get(galleryCookieName(publicId))?.value : undefined;
    const result = await getPublicDerivativeUrl(publicId, photoId, type, token);

    if (!result.success) {
      const response = new NextResponse(result.error, { status: result.status });
      response.headers.set("Cache-Control", PRIVATE_GALLERY_CACHE_CONTROL);
      response.headers.set("Pragma", "no-cache");
      return response;
    }

    const response = NextResponse.redirect(result.url, 307);
    response.headers.set("Cache-Control", PRIVATE_GALLERY_CACHE_CONTROL);
    response.headers.set("Pragma", "no-cache");
    return response;
  } catch {
    const response = new NextResponse("Internal Server Error", { status: 500 });
    response.headers.set("Cache-Control", PRIVATE_GALLERY_CACHE_CONTROL);
    response.headers.set("Pragma", "no-cache");
    return response;
  }
}

