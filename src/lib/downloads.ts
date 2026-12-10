import { prisma } from "@/lib/db";
import { r2Client, R2_BUCKET_NAME } from "@/lib/r2";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { canViewGallery, PUBLIC_GALLERY_ID, type GalleryAccessState } from "@/lib/gallery-access";

export interface DownloadResult {
  downloadUrl: string;
  fileName: string;
}

/**
 * Validates public event access, photo readiness, and generates a 5-minute
 * presigned GET URL for the original file in the private R2 bucket.
 * 
 * Returns null if any security check fails (event not found, draft, administratively blocked,
 * owning photographer suspended, expired, photo not found, photo belongs to another event,
 * photo not READY, or missing originalKey).
 */
export async function generatePhotoDownloadUrl(
  publicId: string,
  photoId: string,
  token?: string,
): Promise<DownloadResult | null> {
  if (!PUBLIC_GALLERY_ID.test(publicId) || !photoId || typeof photoId !== "string") return null;

  // Use one snapshot for event admission and photo containment/readiness.
  const [photo] = await prisma.$queryRaw<Array<GalleryAccessState & { originalKey: string | null; fileName: string }>>`
    SELECT ph."originalKey", ph."fileName", e."publicId", e."status" AS "eventStatus",
      e."isBlocked", e."expiryDate", e."galleryAccessRevision",
      e."galleryPasswordHash" IS NOT NULL AS "isPasswordProtected", p."status" AS "photographerStatus"
    FROM "Photo" ph JOIN "Event" e ON ph."eventId" = e."id"
    JOIN "Photographer" p ON e."photographerId" = p."id"
    WHERE ph."id" = ${photoId} AND e."publicId" = ${publicId} AND ph."status" = 'READY'
  `;
  if (!photo?.originalKey || !canViewGallery(photo, token)) return null;

  // 4. Generate 5-minute presigned GET URL with Content-Disposition attachment
  const command = new GetObjectCommand({
    Bucket: R2_BUCKET_NAME,
    Key: photo.originalKey,
    ResponseCacheControl: "private, no-store",
    ResponseContentDisposition: `attachment; filename="${encodeURIComponent(photo.fileName)}"`,
  });

  const downloadUrl = await getSignedUrl(r2Client, command, { expiresIn: 300 });

  return {
    downloadUrl,
    fileName: photo.fileName,
  };
}
