import { ListObjectsV2Command, type ListObjectsV2CommandOutput } from "@aws-sdk/client-s3";
import { prisma } from "./db";
import { r2Client, R2_BUCKET_NAME, R2_PUBLIC_BUCKET_NAME } from "./r2";
import { derivativeKeys, fencedDerivativeName, originalObjectName } from "./storage-fence-keys";
import { putStorageWriteMarker, storageWriteMarkerPresent } from "./storage-write-marker";

const BATCH = 48;
const PARALLEL = 8;
type Cursor = { phase: "photos"; id: string; next: number } | { phase: "originals" | "derivatives"; after: string };
type Target = { bucket: string; key: string; size?: number };

function readCursor(saved: string | null): Cursor {
  if (saved === null) return { phase: "photos", id: "", next: 0 };
  const cursor: Cursor = JSON.parse(saved);
  if (cursor.phase === "photos" && originalObjectName.test(cursor.id) && Number.isSafeInteger(cursor.next) && cursor.next >= 0) return cursor;
  if ((cursor.phase === "originals" || cursor.phase === "derivatives") && typeof cursor.after === "string") return cursor;
  throw new Error("Invalid deletion fence cursor");
}

/** Only called for restricted events created with the fenced writer protocol. */
export async function fenceEventStorage(eventId: string, saved: string | null): Promise<string | null> {
  if (!originalObjectName.test(eventId)) throw new Error("Invalid event fence scope");
  const prefix = `events/${eventId}/`;
  const abortSignal = AbortSignal.timeout(18_000);
  const targets: Target[] = [];
  let cursor: Cursor | null = readCursor(saved);

  // Enumerate *potential* keys from the monotonic counter before listing any
  // objects. An absent key can still be the destination of an admitted PUT.
  if (cursor.phase === "photos") {
    const from = cursor;
    const photos = await prisma.photo.findMany({ where: { eventId, id: { gte: from.id } }, orderBy: { id: "asc" }, take: BATCH,
      select: { id: true, originalKey: true, webKey: true, thumbKey: true, processingAttempts: true } });
    cursor = { phase: "originals", after: "" };
    for (const photo of photos) {
      if (!originalObjectName.test(photo.id) || photo.processingAttempts < 0) throw new Error("Invalid event photo for fencing");
      const original = `${prefix}originals/${photo.id}`;
      if (photo.originalKey && photo.originalKey !== original) throw new Error("Unexpected original key for fenced event");
      const expected = derivativeKeys(eventId, photo.id, photo.processingAttempts, true);
      if ((photo.webKey && (photo.processingAttempts === 0 || photo.webKey !== expected.webKey)) ||
          (photo.thumbKey && (photo.processingAttempts === 0 || photo.thumbKey !== expected.thumbKey))) {
        throw new Error("Unexpected derivative key for fenced event");
      }
      const total = 1 + 2 * photo.processingAttempts;
      const start = photo.id === from.id ? from.next : 0;
      if (start > total) throw new Error("Invalid photo fence offset");
      const end = Math.min(total, start + BATCH - targets.length);
      for (let index = start; index < end; index++) {
        if (index === 0) targets.push({ bucket: R2_BUCKET_NAME, key: original });
        else {
          const { webKey, thumbKey } = derivativeKeys(eventId, photo.id, Math.ceil(index / 2), true);
          targets.push({ bucket: R2_PUBLIC_BUCKET_NAME, key: index % 2 ? webKey : thumbKey });
        }
      }
      if (targets.length === BATCH) {
        cursor = { phase: "photos", id: photo.id, next: end };
        break;
      }
    }
    // A full page can include the completed photo from a preceding batch.
    if (photos.length === BATCH && cursor.phase !== "photos") {
      const last = photos[photos.length - 1];
      cursor = { phase: "photos", id: last.id, next: 1 + 2 * last.processingAttempts };
    }
  }

  // Examine both namespaces, including orphaned F1 derivatives. Lexical
  // progress is safe: markers aren't removed and known keys are all covered,
  // so late conditional writes cannot add an unvisited key behind the cursor.
  const sameBucket = R2_BUCKET_NAME === R2_PUBLIC_BUCKET_NAME;
  for (const phase of ["originals", "derivatives"] as const) {
    if (cursor?.phase !== phase || targets.length === BATCH) continue;
    const bucket: string = phase === "originals" ? R2_BUCKET_NAME : R2_PUBLIC_BUCKET_NAME;
    const maxKeys = BATCH - targets.length;
    const page: ListObjectsV2CommandOutput = await r2Client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: maxKeys,
      StartAfter: cursor.after || undefined }), { abortSignal });
    if (typeof page.IsTruncated !== "boolean" || (page.Prefix !== undefined && page.Prefix !== prefix)) throw new Error("Unconfirmed fence listing");
    const objects = page.Contents ?? [];
    if (objects.length > maxKeys || (page.IsTruncated && !objects.length)) throw new Error("Invalid fence listing");
    let last: string = cursor.after;
    for (const { Key, Size } of objects) {
      if (!Key?.startsWith(prefix) || Key <= last) throw new Error("Invalid fence listing scope or order");
      const [directory, name, ...tail] = Key.slice(prefix.length).split("/");
      const original = (phase === "originals" || sameBucket) && directory === "originals" && originalObjectName.test(name);
      const derivative = (phase === "derivatives" || sameBucket) && (directory === "web" || directory === "thumbs") && fencedDerivativeName.test(name);
      if (tail.length || !(original || derivative)) throw new Error("Unexpected or legacy object in fenced event");
      targets.push({ bucket, key: Key, size: Size });
      last = Key;
    }
    cursor = page.IsTruncated ? { phase, after: last }
      : phase === "originals" && !sameBucket ? { phase: "derivatives", after: "" } : null;
  }

  const unique = [...new Map(targets.map(target => [`${target.bucket}:${target.key}`, target])).values()];
  for (let index = 0; index < unique.length; index += PARALLEL) {
    // Wait for all this group's outcomes, even if one failed. Retrying a
    // partly completed batch is safe; every accepted fence is the same value.
    const group = await Promise.allSettled(unique.slice(index, index + PARALLEL).map(async ({ bucket, key, size }) => {
      if (size === 0 && await storageWriteMarkerPresent(bucket, key, abortSignal)) return;
      await putStorageWriteMarker(bucket, key, abortSignal);
      if (!await storageWriteMarkerPresent(bucket, key, abortSignal)) throw new Error("Marker verification failed");
    }));
    if (group.some(result => result.status === "rejected")) throw new Error("Storage fencing did not complete");
  }
  return cursor === null ? null : JSON.stringify(cursor);
}
