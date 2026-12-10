import { createHmac, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { prisma } from "@/lib/db";

export const GALLERY_RETRY_SECONDS = 15 * 60;
const PER_GALLERY_SOURCE = 6;
const PER_SOURCE = 30;

export function galleryRequestSource(headers: Headers, hostname: string, env = process.env) {
  if (env.VERCEL !== "1") {
    return env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? "loopback" : null;
  }

  const ip = headers.get("x-vercel-forwarded-for")?.trim();
  if (!ip || ip.includes("%")) return null;
  const family = isIP(ip);
  if (family === 4) return ip;
  if (family !== 6) return null;

  const canonical = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f\d]+):([a-f\d]+)$/.exec(canonical);
  if (mapped) {
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }

  const [left, right] = canonical.split("::");
  const leading = left ? left.split(":") : [];
  const trailing = right ? right.split(":") : [];
  const expanded = right === undefined ? leading : [...leading, ...Array<string>(8 - leading.length - trailing.length).fill("0"), ...trailing];
  return `v6:${expanded.slice(0, 4).join(":")}/64`;
}

export async function reserveGalleryPasswordAttempt(publicId: string, source: string, secret: string) {
  const key = (scope: string) => createHmac("sha256", secret).update(`gallery-rate:v1:${scope}:${source}`).digest("hex");

  // An over-budget source cannot allocate new gallery keys. Atomic row updates
  // bound concurrent guesses even across independent application instances.
  const admitted = await prisma.$queryRaw<Array<{ admitted: boolean }>>`
    WITH source_attempt AS (
      INSERT INTO "GalleryPasswordAttempt" AS a ("key", "attempts", "resetAt")
      VALUES (${key("source")}, 1, statement_timestamp() + make_interval(secs => ${GALLERY_RETRY_SECONDS}))
      ON CONFLICT ("key") DO UPDATE SET
        "attempts" = CASE WHEN a."resetAt" <= statement_timestamp() THEN 1 ELSE a."attempts" + 1 END,
        "resetAt" = CASE WHEN a."resetAt" <= statement_timestamp() THEN EXCLUDED."resetAt" ELSE a."resetAt" END
      WHERE a."resetAt" <= statement_timestamp() OR a."attempts" < ${PER_SOURCE}
      RETURNING 1
    )
    INSERT INTO "GalleryPasswordAttempt" AS a ("key", "attempts", "resetAt")
    SELECT ${key(`gallery:${publicId}`)}, 1, statement_timestamp() + make_interval(secs => ${GALLERY_RETRY_SECONDS})
    FROM source_attempt
    ON CONFLICT ("key") DO UPDATE SET
      "attempts" = CASE WHEN a."resetAt" <= statement_timestamp() THEN 1 ELSE a."attempts" + 1 END,
      "resetAt" = CASE WHEN a."resetAt" <= statement_timestamp() THEN EXCLUDED."resetAt" ELSE a."resetAt" END
    WHERE a."resetAt" <= statement_timestamp() OR a."attempts" < ${PER_GALLERY_SOURCE}
    RETURNING true AS "admitted"
  `;

  // No scheduler needed. Prune only a bounded number of expired counters.
  if (randomInt(16) === 0) {
    await prisma.$executeRaw`
      DELETE FROM "GalleryPasswordAttempt" WHERE "key" IN (
        SELECT "key" FROM "GalleryPasswordAttempt"
        WHERE "resetAt" < statement_timestamp() - interval '1 day'
        ORDER BY "resetAt" LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    `.catch(() => undefined);
  }
  return admitted.length > 0;
}
