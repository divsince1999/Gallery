import { prisma } from "@/lib/db";
import type { GalleryAccessState } from "@/lib/gallery-access";

type GalleryGate = GalleryAccessState & { id: string; photographerId: string };

// Do not read the password hash or any event details when checking page admission.
export async function readGalleryGate(publicId: string) {
  const [gate] = await prisma.$queryRaw<GalleryGate[]>`
    SELECT e."id", e."photographerId", e."publicId", e."status" AS "eventStatus",
      e."isBlocked", e."expiryDate", e."galleryAccessRevision",
      e."galleryPasswordHash" IS NOT NULL AS "isPasswordProtected", p."status" AS "photographerStatus"
    FROM "Event" e JOIN "Photographer" p ON p."id" = e."photographerId"
    WHERE e."publicId" = ${publicId}
  `;
  return gate;
}
