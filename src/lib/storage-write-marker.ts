import { HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { r2Client } from "./r2";

const contentType = "application/octet-stream";
const metadata = { "gallery-write-fence": "1" };
type Client = Pick<typeof r2Client, "send">;

export async function putStorageWriteMarker(Bucket: string, Key: string, abortSignal: AbortSignal, client: Client = r2Client) {
  // Atomic replacement, never delete-and-recreate. This removes the old body
  // and metadata while all create-only PUTs remain fenced at commit.
  await client.send(new PutObjectCommand({ Bucket, Key, Body: Buffer.alloc(0), ContentLength: 0,
    ContentType: contentType, CacheControl: "no-store", Metadata: metadata }), { abortSignal });
}

export async function storageWriteMarkerPresent(Bucket: string, Key: string, abortSignal: AbortSignal, client: Client = r2Client) {
  const found = await client.send(new HeadObjectCommand({ Bucket, Key }), { abortSignal });
  return found.ContentLength === 0 && found.ContentType === contentType && found.CacheControl === "no-store" &&
    found.Metadata?.["gallery-write-fence"] === "1" && Object.keys(found.Metadata).length === 1 &&
    !found.ContentDisposition && !found.ContentEncoding && !found.ContentLanguage && !found.Expires && !found.WebsiteRedirectLocation;
}
