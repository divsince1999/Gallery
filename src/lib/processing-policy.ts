import { Prisma } from "@prisma/client";

export const PROCESSING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isExhausted(attempts: number) {
  return attempts >= 3 && attempts % 3 === 0;
}

/** The Photo row is aliased as p by callers. */
export function terminalLeaseExpired() {
  return Prisma.sql`(
    p."status" = 'PROCESSING'
    AND p."processingAttempts" >= 3 AND p."processingAttempts" % 3 = 0
    AND p."processingLeaseExpiresAt" IS NOT NULL
    AND p."processingLeaseExpiresAt" <= CURRENT_TIMESTAMP
  )`;
}

/** Shared by candidate discovery, status work lists, and the locked claim. */
export function processingEligibility() {
  return Prisma.sql`(
    p."status" = 'UPLOADED'
    OR (p."status" = 'FAILED'
      AND NOT (p."processingAttempts" >= 3 AND p."processingAttempts" % 3 = 0)
      AND (p."processingAttempts" = 0
        OR (p."processingAttempts" % 3 = 1 AND p."updatedAt" <= CURRENT_TIMESTAMP - INTERVAL '15 seconds')
        OR (p."processingAttempts" % 3 = 2 AND p."updatedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 seconds')))
    OR (p."status" = 'PROCESSING' AND p."processingLeaseExpiresAt" IS NOT NULL
      AND p."processingLeaseExpiresAt" <= CURRENT_TIMESTAMP)
  )`;
}

export function retryDetails(photo: {
  status: string; processingAttempts: number; processingLeaseExpiresAt: Date | null; updatedAt: Date;
}, now = Date.now()) {
  const attempts = photo.processingAttempts;
  const exhausted = photo.status === "FAILED" && isExhausted(attempts);
  const delay = attempts % 3 === 1 ? 15_000 : attempts % 3 === 2 ? 60_000 : 0;
  const retryAt = photo.status === "FAILED" && !exhausted ? new Date(photo.updatedAt.getTime() + delay) : null;
  const leaseExpired = photo.status === "PROCESSING" && photo.processingLeaseExpiresAt !== null && photo.processingLeaseExpiresAt.getTime() <= now;
  const eligible = photo.status === "UPLOADED" || leaseExpired ||
    (photo.status === "FAILED" && !exhausted && retryAt !== null && retryAt.getTime() <= now);
  return {
    cycle: photo.status === "UPLOADED" ? Math.floor(attempts / 3) + 1 : Math.max(1, Math.ceil(attempts / 3)),
    cyclePosition: photo.status === "UPLOADED" && attempts % 3 === 0 ? 0 : attempts === 0 ? 0 : ((attempts - 1) % 3) + 1,
    exhausted, canManualRetry: exhausted, retryAt: retryAt?.toISOString() ?? null,
    backoffEligible: photo.status === "FAILED" && !exhausted && eligible,
    leaseExpired, terminalRecoveryPending: leaseExpired && isExhausted(attempts), eligible,
  };
}
