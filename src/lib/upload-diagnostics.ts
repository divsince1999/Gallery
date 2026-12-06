import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { safePrismaCode, trackPerformance } from "./performance-diagnostics";
import { UPLOAD_TRANSACTION_OPTIONS } from "./upload-timeouts";

type UploadStage = "authenticate" | "lookup_photographer" | "validate" | "start_transaction" | "lock_photographer" | "lock_event"
  | "insert_pending" | "read_photo" | "assign_original_key" | "sign"
  | "lookup_verification_target" | "head_original" | "transition_uploaded" | "read_verification_fallback"
  | "commit" | "dispatch_processing";
type UploadTransaction = Pick<typeof prisma, "$queryRaw" | "photo">;

export function classifyUploadError(error: unknown, stage: UploadStage, transactionDeadlineReached = false) {
  const known = error instanceof Prisma.PrismaClientKnownRequestError;
  const initialization = error instanceof Prisma.PrismaClientInitializationError;
  const prismaCode = safePrismaCode(error);
  if (stage === "sign") return { category: "signing_error", prismaCode, retryable: false };

  if (prismaCode === "P1001" || prismaCode === "P1017") {
    return { category: "database_connection", prismaCode, retryable: true };
  }
  if (prismaCode === "P2024") return { category: "pool_timeout", prismaCode, retryable: true };
  if (prismaCode === "P1002" || prismaCode === "P1008") {
    return { category: "database_timeout", prismaCode, retryable: true };
  }
  if (known && prismaCode === "P2028") {
    // The Prisma 5.22 engine supplies the reason under meta.error as well as
    // a formatted message. Neither is safe to log.
    const reasons = [error.meta?.error, error.message];
    const has = (text: string) => reasons.some((reason) => typeof reason === "string" && reason.includes(text));
    if (stage === "start_transaction" && has("Unable to start a transaction in the given time.")) {
      return { category: "transaction_start_timeout", prismaCode, retryable: true };
    }
    if (has("expired transaction. The timeout for this transaction was")) {
      return { category: "transaction_expired", prismaCode, retryable: true };
    }
    // Prisma removes expiring transactions from its active map before it
    // finishes rollback and records the expiry. Retry this ambiguous result
    // only on our own started transaction after its wall-clock budget elapsed.
    if (transactionDeadlineReached && has("Transaction not found.")) {
      return { category: "transaction_not_found_at_deadline", prismaCode, retryable: true };
    }
  }
  const state = known && prismaCode === "P2010" ? error.meta?.code : undefined;
  const sqlState = state === "40001" || state === "40P01" || state === "55P03" ? state : undefined;
  if (prismaCode === "P2034" || sqlState) {
    return { category: "database_contention", prismaCode, sqlState, retryable: true };
  }
  return { category: known || initialization ? "database_error" : "unexpected_error", prismaCode, retryable: false };
}

type DiagnosticContext = { eventId?: string; photoId?: string; explicitRetry?: boolean };
type DiagnosticOutcome = { category: string; retryable: boolean; prismaCode?: string; sqlState?: string; outcome?: string };

export function trackUploadAction(source: "upload-registration" | "upload-verification", context: DiagnosticContext) {
  const performance = trackPerformance(source, context, "authenticate");
  const startedAt = Date.now();
  let stage: UploadStage = "authenticate";
  let stageStartedAt = startedAt;
  let transactionStartedAt: number | undefined;
  let transactionAcquireMs: number | undefined;
  let transactionFinishedAt: number | undefined;

  function enter(next: UploadStage) {
    performance.enter(next);
    stage = next;
    stageStartedAt = Date.now();
  }

  async function transaction<T>(run: (tx: UploadTransaction) => Promise<T>): Promise<T> {
    enter("start_transaction");
    const transactionStart = stageStartedAt;
    transactionStartedAt = transactionStart;
    try {
      return await prisma.$transaction(async (tx) => {
        transactionAcquireMs = Date.now() - transactionStart;
        const result = await run(tx);
        enter("commit");
        return result;
      }, UPLOAD_TRANSACTION_OPTIONS);
    } finally {
      transactionFinishedAt = Date.now();
    }
  }

  function logFailure(failure: DiagnosticOutcome) {
    const now = Date.now();
    const transactionMs = transactionStartedAt === undefined
      ? undefined : (transactionFinishedAt ?? now) - transactionStartedAt;
    try {
      console.error(JSON.stringify({
        source, ...context, stage, ...failure, elapsedMs: now - startedAt,
        stageMs: now - stageStartedAt, transactionMs, transactionAcquireMs,
      }));
    } catch { /* Logging is observational. */ }
  }

  function logException(error: unknown) {
    const deadlineReached = transactionAcquireMs !== undefined && transactionStartedAt !== undefined &&
      transactionFinishedAt !== undefined && stage !== "dispatch_processing" &&
      transactionFinishedAt - transactionStartedAt >= UPLOAD_TRANSACTION_OPTIONS.timeout;
    const failure = classifyUploadError(error, stage, deadlineReached);
    logFailure(failure);
    return failure.retryable;
  }

  return { enter, transaction, logFailure, logException, success: performance.success };
}
