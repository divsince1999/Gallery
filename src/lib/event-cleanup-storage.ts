import { DeleteObjectsCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { r2Client, R2_BUCKET_NAME, R2_PUBLIC_BUCKET_NAME } from "./r2";
import { PROCESSING_ID } from "./processing-policy";

const BATCH_SIZE = 100;
const photoId = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const eventObject = new RegExp(`^(?:originals/${photoId}|(?:web|thumbs)/${photoId}(?:_a[1-9][0-9]*)?\\.webp)$`, "i");

/** Requires a restricted event with a verified absence of application writers. */
export async function cleanEventStorage(eventId: string, client: Pick<typeof r2Client, "send"> = r2Client) {
  if (!PROCESSING_ID.test(eventId)) throw new Error("Invalid event cleanup scope");
  const prefix = `events/${eventId}/`;
  const buckets = [...new Set([R2_BUCKET_NAME, R2_PUBLIC_BUCKET_NAME])];
  const abortSignal = AbortSignal.timeout(18_000);

  async function list(bucket: string, maxKeys: number) {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: maxKeys }), { abortSignal });
    if (typeof page.IsTruncated !== "boolean" || (page.Prefix !== undefined && page.Prefix !== prefix)) {
      throw new Error("Unconfirmed event listing");
    }
    const objects = (page.Contents ?? []).map(({ Key }) => {
      if (!Key?.startsWith(prefix) || !eventObject.test(Key.slice(prefix.length))) {
        throw new Error("Unrecognized object in event cleanup scope");
      }
      return { Key };
    });
    if (objects.length > maxKeys || (page.IsTruncated && !objects.length)) throw new Error("Invalid event listing");
    return { objects, more: page.IsTruncated };
  }

  // Validate all listed keys before sending any delete. Drain the first page on
  // each retry rather than carrying a continuation token over a changing list.
  const batches = await Promise.all(buckets.map(async (bucket) => ({ bucket, ...await list(bucket, BATCH_SIZE) })));
  await Promise.all(batches.map(async ({ bucket, objects }) => {
    if (!objects.length) return;
    const result = await client.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: objects, Quiet: true } }), { abortSignal });
    if (result.Errors?.length) throw new Error("Event object deletion was not complete");
  }));

  const verified = await Promise.all(buckets.map((bucket) => list(bucket, 1)));
  return verified.every(({ objects, more }) => objects.length === 0 && !more);
}
