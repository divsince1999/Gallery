import { NextRequest, NextResponse } from "next/server";
import { generatePhotoDownloadUrl } from "@/lib/downloads";
import { galleryCookieName, PRIVATE_GALLERY_CACHE_CONTROL, PUBLIC_GALLERY_ID } from "@/lib/gallery-access";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": PRIVATE_GALLERY_CACHE_CONTROL };

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ publicId: string; photoId: string }> }
) {
  try {
    const { publicId, photoId } = await params;

    const token = PUBLIC_GALLERY_ID.test(publicId) ? request.cookies.get(galleryCookieName(publicId))?.value : undefined;
    const result = await generatePhotoDownloadUrl(publicId, photoId, token);

    if (!result) {
      return NextResponse.json(
        { error: "Photo not found or unavailable for download" },
        { status: 404, headers }
      );
    }

    const response = NextResponse.redirect(result.downloadUrl, 302);
    response.headers.set("Cache-Control", PRIVATE_GALLERY_CACHE_CONTROL);
    return response;
  } catch {
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500, headers }
    );
  }
}
