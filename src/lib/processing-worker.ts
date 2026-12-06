import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { claimPhotoProcessing, processClaimedPhoto, type DbClient } from "./processing";
import { processingEligibility } from "./processing-policy";
import { dispatchProcessingTick, processingLog } from "./processing-dispatch";

export async function findProcessingCandidate(eventId?: string, db: DbClient = prisma) {
  const rows = await db.$queryRaw(Prisma.sql`
    SELECT p."id", p."eventId", e."photographerId"
    FROM "Photo" p JOIN "Event" e ON e."id" = p."eventId"
    JOIN "Photographer" ph ON ph."id" = e."photographerId"
    WHERE ph."status" = 'ACTIVE' AND e."isBlocked" = false
      ${eventId ? Prisma.sql`AND p."eventId" = ${eventId}` : Prisma.empty}
      AND (SELECT COUNT(*) FROM "Photo" live WHERE live."eventId" = p."eventId"
        AND live."status" = 'PROCESSING' AND live."processingLeaseExpiresAt" > CURRENT_TIMESTAMP) < 2
      AND ${processingEligibility()}
    ORDER BY p."createdAt" ASC, p."id" ASC LIMIT 1
  `) as Array<{ id: string; eventId: string; photographerId: string }>;
  return rows[0] ?? null;
}

/** One selection/claim only. Continuation is a separately accepted HTTP request. */
export async function runProcessingPass(eventId?: string, startedAt = Date.now(), dependencies = {
  db: prisma as DbClient, claim: claimPhotoProcessing, process: processClaimedPhoto,
  dispatch: dispatchProcessingTick, now: Date.now,
}) {
  const candidate = await findProcessingCandidate(eventId, dependencies.db);
  if (!candidate) return { outcome: "empty" };
  if (dependencies.now() - startedAt > 5000) {
    processingLog("selection-budget-exceeded", candidate.eventId);
    return { outcome: "selection-budget-exceeded" };
  }
  const claim = await dependencies.claim(candidate.id, candidate.photographerId, dependencies.db);
  if (!claim.claimed && claim.code !== "terminal-sweep") {
    processingLog(claim.code, candidate.eventId);
    return { outcome: claim.code };
  }
  let outcome: string = "terminal-sweep";
  if (claim.claimed) {
    try {
      const result = await dependencies.process(claim.context);
      outcome = result.skipped ? "interrupted" : result.success ? "ready" : "failed";
    } catch {
      outcome = "interrupted";
    }
  }
  processingLog(outcome, candidate.eventId);
  // Only a claimed photo or a terminal sweep can earn one continuation.
  const next = await findProcessingCandidate(candidate.eventId, dependencies.db);
  const handoff = next ? await dependencies.dispatch(candidate.eventId) : { accepted: false };
  return { outcome, continuationAccepted: handoff.accepted };
}
