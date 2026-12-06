import { Prisma } from "@prisma/client";
import { PROCESSING_ID } from "./processing-policy";

const prismaCodes = new Set([
  "P1000", "P1001", "P1002", "P1008", "P1010", "P1012", "P1013", "P1017",
  "P2002", "P2003", "P2010", "P2024", "P2025", "P2028", "P2034",
]);

export function safePrismaCode(error: unknown) {
  const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code
    : error instanceof Prisma.PrismaClientInitializationError ? error.errorCode : undefined;
  return code && prismaCodes.has(code) ? code : undefined;
}

export type PerformanceContext = { eventId?: string; photoId?: string; claimedAttempt?: number };

/** Stage wall times include application, pool and network time. They do not measure lock waiting separately. */
export function trackPerformance(source: string, context: PerformanceContext, firstStage: string) {
  const detailed = process.env.NODE_ENV === "development" && process.env.GALLERY_PERFORMANCE_TIMINGS === "1";
  const startedAt = Date.now();
  let stage = firstStage;
  let stageStartedAt = startedAt;
  const finishedStages: Record<string, number> = {};
  function enter(next: string) {
    const now = Date.now();
    if (detailed) finishedStages[stage] = (finishedStages[stage] ?? 0) + now - stageStartedAt;
    stage = next;
    stageStartedAt = now;
  }
  function log(category: string, prismaCode?: string) {
    const now = Date.now();
    const stageWallMs = now - stageStartedAt;
    const { eventId, photoId, claimedAttempt } = context;
    const fields = {
      source, category, stage, prismaCode, elapsedMs: now - startedAt, stageWallMs,
      eventId: eventId && PROCESSING_ID.test(eventId) ? eventId : undefined,
      photoId: photoId && PROCESSING_ID.test(photoId) ? photoId : undefined,
      attempt: claimedAttempt !== undefined && Number.isSafeInteger(claimedAttempt) && claimedAttempt > 0 ? claimedAttempt : undefined,
      stagesWallMs: detailed ? { ...finishedStages, [stage]: (finishedStages[stage] ?? 0) + stageWallMs } : undefined,
    };
    try {
      if (category === "complete") console.info(JSON.stringify(fields));
      else console.error(JSON.stringify(fields));
    } catch { /* Diagnostics are observational. */ }
  }
  function failure(error: unknown) {
    const code = safePrismaCode(error);
    const category = code === "P2024" ? "pool_timeout" : code === "P2028" ? "transaction_error"
      : code === "P1001" || code === "P1017" ? "database_connection"
      : error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError ||
        error instanceof Prisma.PrismaClientUnknownRequestError ? "database_error" : "unexpected_error";
    log(category, code);
  }
  function success() { if (detailed) log("complete"); }
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    try {
      const result = await operation();
      success();
      return result;
    } catch (error) {
      failure(error);
      throw error;
    }
  }
  return { enter, failure, success, run, problem: (category: string) => log(category) };
}
