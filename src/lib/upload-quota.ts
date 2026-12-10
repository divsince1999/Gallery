export const MAX_ORIGINAL_FILE_BYTES = 50 * 1024 * 1024;
export const ORIGINAL_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function eventUploadLimits(env = process.env) {
  const originalBytes = positiveInteger(env.GALLERY_EVENT_MAX_ORIGINAL_BYTES, BigInt(10_000_000_000), BigInt("9223372036854775807"));
  const photos = positiveInteger(env.GALLERY_EVENT_MAX_PHOTOS, BigInt(3_000), BigInt(2_147_483_647));
  return { originalBytes, photos: Number(photos) };
}

function positiveInteger(value: string | undefined, fallback: bigint, max: bigint) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d{0,18}$/.test(value)) throw new Error("Invalid event upload limit configuration");
  const result = BigInt(value);
  if (result > max) throw new Error("Invalid event upload limit configuration");
  return result;
}

type Registration = { fileSize: bigint; status: string; originalKey: string | null; processingAttempts: number };

export function hasVerifiedOriginal(photo: Omit<Registration, "fileSize">) {
  if (!photo.originalKey) return false;
  // Processing failures follow a claim. A legacy zero-attempt failure or
  // an UPLOADING row does not establish that the original passed verification.
  return photo.status === "UPLOADED" || photo.status === "PROCESSING" || photo.status === "READY"
    || (photo.status === "FAILED" && photo.processingAttempts > 0);
}

export function summarizeOriginalUsage(photos: Registration[]) {
  let committedBytes = BigInt(0);
  let reservedBytes = BigInt(0);
  for (const photo of photos) {
    if (hasVerifiedOriginal(photo)) committedBytes += photo.fileSize;
    else reservedBytes += photo.fileSize;
  }
  return { committedBytes, reservedBytes, registeredPhotos: photos.length };
}
