import { prisma } from "@/lib/db";
import { r2Client, R2_PUBLIC_BUCKET_NAME } from "@/lib/r2";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const PUBLIC_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DERIVATIVE_KEY_REGEX = /^events\/[a-zA-Z0-9_-]+\/(thumbs|web)\/[a-zA-Z0-9_.-]+\.webp$/;

export type DerivativeType = "thumb" | "web";

export function parseDerivativeType(type: string | null): DerivativeType | null {
  if (type === "thumb" || type === "web") {
    return type;
  }
  return null;
}

/**
 * Generates an ephemeral presigned GET URL for a verified derivative storage key.
 * Enforces key structure, private cache header overriding, and a 60-second validity window.
 * Strictly never logs the presigned URL.
 */
export async function signDerivativeKey(key: string): Promise<string> {
  if (!key || typeof key !== "string" || !DERIVATIVE_KEY_REGEX.test(key)) {
    throw new Error("Invalid derivative storage key format");
  }

  const command = new GetObjectCommand({
    Bucket: R2_PUBLIC_BUCKET_NAME,
    Key: key,
    ResponseCacheControl: "private, no-store",
  });

  return getSignedUrl(r2Client, command, { expiresIn: 60 });
}

export type DerivativeResult =
  | { success: true; url: string }
  | { success: false; status: 400 | 401 | 403 | 404 | 500; error: string };

interface PublicAuthorizedPhotoRow {
  photoId: string;
  photoStatus: string;
  thumbKey: string | null;
  webKey: string | null;
  publicId: string;
  eventStatus: string;
  isBlocked: boolean;
  expiryDate: Date | null;
  photographerStatus: string;
}

interface DashboardAuthorizedPhotoRow {
  photoId: string;
  eventId: string;
  photoStatus: string;
  thumbKey: string | null;
  webKey: string | null;
  eventDbId: string;
  photographerId: string;
  photographerStatus: string;
}

interface AdminAuthorizedPhotoRow {
  photoId: string;
  eventId: string;
  photoStatus: string;
  thumbKey: string | null;
  webKey: string | null;
  eventDbId: string;
}

/**
 * Validates public bearer-link access to an event derivative.
 * Executes a single parameterized SQL query joining Photo, Event, and Photographer.
 * Requires:
 * 1. Valid publicId and photoId formats
 * 2. Event is PUBLISHED, not blocked (isBlocked = false), not expired
 * 3. Owning photographer is ACTIVE
 * 4. Photo belongs to the requested Event and is READY
 * 5. Derivative key exists for the requested type
 */
export async function getPublicDerivativeUrl(
  publicId: string,
  photoId: string,
  derivativeType: string | null
): Promise<DerivativeResult> {
  if (!publicId || typeof publicId !== "string" || !PUBLIC_ID_REGEX.test(publicId)) {
    return { success: false, status: 404, error: "Not Found" };
  }
  if (!photoId || typeof photoId !== "string" || !UUID_REGEX.test(photoId)) {
    return { success: false, status: 404, error: "Not Found" };
  }

  const type = parseDerivativeType(derivativeType);
  if (!type) {
    return { success: false, status: 400, error: "Bad Request: Invalid type parameter" };
  }

  try {
    const rows = await prisma.$queryRaw<PublicAuthorizedPhotoRow[]>`
      SELECT 
        ph."id" AS "photoId",
        ph."status" AS "photoStatus",
        ph."thumbKey" AS "thumbKey",
        ph."webKey" AS "webKey",
        e."publicId" AS "publicId",
        e."status" AS "eventStatus",
        e."isBlocked" AS "isBlocked",
        e."expiryDate" AS "expiryDate",
        p."status" AS "photographerStatus"
      FROM "Photo" ph
      INNER JOIN "Event" e ON ph."eventId" = e."id"
      INNER JOIN "Photographer" p ON e."photographerId" = p."id"
      WHERE ph."id" = ${photoId}
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const photo = rows[0];

    // Strict event containment guard
    if (photo.publicId !== publicId) {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Event publication and administrative block guards
    if (photo.eventStatus !== "PUBLISHED" || photo.isBlocked) {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Event expiry guard
    if (photo.expiryDate && new Date() > new Date(photo.expiryDate)) {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Owning photographer status guard
    if (photo.photographerStatus !== "ACTIVE") {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Photo processing readiness guard
    if (photo.photoStatus !== "READY") {
      return { success: false, status: 404, error: "Not Found" };
    }

    const targetKey = type === "thumb" ? photo.thumbKey : photo.webKey;
    if (!targetKey) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const signedUrl = await signDerivativeKey(targetKey);
    return { success: true, url: signedUrl };
  } catch (error) {
    console.error("Public derivative retrieval error:", error instanceof Error ? error.name : "Unknown error");
    return { success: false, status: 500, error: "Internal Server Error" };
  }
}

/**
 * Validates dashboard photographer access to an event derivative.
 * Executes a single parameterized SQL query joining Photo, Event, and Photographer.
 * Requires:
 * 1. Valid eventId and photoId formats
 * 2. Event is owned by photographer (photographerId === accountId)
 * 3. Photo belongs to Event and is READY
 * 4. Derivative key exists for the requested type
 * Note: DRAFT events are explicitly allowed for the owning photographer.
 */
export async function getDashboardDerivativeUrl(
  photographerId: string,
  eventId: string,
  photoId: string,
  derivativeType: string | null
): Promise<DerivativeResult> {
  if (!eventId || typeof eventId !== "string" || eventId.length < 8 || eventId.length > 128) {
    return { success: false, status: 404, error: "Not Found" };
  }
  if (!photoId || typeof photoId !== "string" || !UUID_REGEX.test(photoId)) {
    return { success: false, status: 404, error: "Not Found" };
  }

  const type = parseDerivativeType(derivativeType);
  if (!type) {
    return { success: false, status: 400, error: "Bad Request: Invalid type parameter" };
  }

  try {
    const rows = await prisma.$queryRaw<DashboardAuthorizedPhotoRow[]>`
      SELECT 
        ph."id" AS "photoId",
        ph."eventId" AS "eventId",
        ph."status" AS "photoStatus",
        ph."thumbKey" AS "thumbKey",
        ph."webKey" AS "webKey",
        e."id" AS "eventDbId",
        e."photographerId" AS "photographerId",
        p."status" AS "photographerStatus"
      FROM "Photo" ph
      INNER JOIN "Event" e ON ph."eventId" = e."id"
      INNER JOIN "Photographer" p ON e."photographerId" = p."id"
      WHERE ph."id" = ${photoId}
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const photo = rows[0];

    // Event containment guard
    if (photo.eventId !== eventId) {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Ownership guard: photographer can only view photos from their own events
    if (photo.photographerId !== photographerId) {
      return { success: false, status: 403, error: "Forbidden" };
    }

    // Photo processing readiness guard
    if (photo.photoStatus !== "READY") {
      return { success: false, status: 404, error: "Not Found" };
    }

    const targetKey = type === "thumb" ? photo.thumbKey : photo.webKey;
    if (!targetKey) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const signedUrl = await signDerivativeKey(targetKey);
    return { success: true, url: signedUrl };
  } catch (error) {
    console.error("Dashboard derivative retrieval error:", error instanceof Error ? error.name : "Unknown error");
    return { success: false, status: 500, error: "Internal Server Error" };
  }
}

/**
 * Validates administrator access to an event derivative.
 * Caller MUST be verified as an active administrator via requireAdmin() before calling.
 * Requires:
 * 1. Valid eventId and photoId formats
 * 2. Photo belongs to the requested Event
 * 3. Photo status is READY
 * 4. Derivative key exists and matches safe regex for the requested type
 * Note: Admins CAN inspect events that are BLOCKED, DRAFT, EXPIRED, or belong to SUSPENDED photographers.
 */
export async function getAdminDerivativeUrl(
  eventId: string,
  photoId: string,
  derivativeType: string | null
): Promise<DerivativeResult> {
  if (!eventId || typeof eventId !== "string" || eventId.length < 8 || eventId.length > 128) {
    return { success: false, status: 404, error: "Not Found" };
  }
  if (!photoId || typeof photoId !== "string" || !UUID_REGEX.test(photoId)) {
    return { success: false, status: 404, error: "Not Found" };
  }

  const type = parseDerivativeType(derivativeType);
  if (!type) {
    return { success: false, status: 400, error: "Bad Request: Invalid type parameter" };
  }

  try {
    const rows = await prisma.$queryRaw<AdminAuthorizedPhotoRow[]>`
      SELECT 
        ph."id" AS "photoId",
        ph."eventId" AS "eventId",
        ph."status" AS "photoStatus",
        ph."thumbKey" AS "thumbKey",
        ph."webKey" AS "webKey",
        e."id" AS "eventDbId"
      FROM "Photo" ph
      INNER JOIN "Event" e ON ph."eventId" = e."id"
      WHERE ph."id" = ${photoId}
      LIMIT 1;
    `;

    if (!rows || rows.length === 0) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const photo = rows[0];

    // Strict event containment guard
    if (photo.eventId !== eventId) {
      return { success: false, status: 404, error: "Not Found" };
    }

    // Photo processing readiness guard
    if (photo.photoStatus !== "READY") {
      return { success: false, status: 404, error: "Not Found" };
    }

    const targetKey = type === "thumb" ? photo.thumbKey : photo.webKey;
    if (!targetKey) {
      return { success: false, status: 404, error: "Not Found" };
    }

    const signedUrl = await signDerivativeKey(targetKey);
    return { success: true, url: signedUrl };
  } catch (error) {
    console.error("Admin derivative retrieval error:", error instanceof Error ? error.name : "Unknown error");
    return { success: false, status: 500, error: "Internal Server Error" };
  }
}
