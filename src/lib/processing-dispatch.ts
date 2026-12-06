import { createHash, timingSafeEqual } from "node:crypto";
import { PROCESSING_ID } from "./processing-policy";

export function processingLog(outcome: string, eventId?: string) {
  // Only source-defined outcome labels and validated entity IDs. No error objects.
  try { console.info(JSON.stringify({ source: "processing", outcome,
    ...(eventId && PROCESSING_ID.test(eventId) ? { eventId } : {}) })); } catch { /* Logging is observational. */ }
}

export function authenticateProcessingTick(header: string | null, secret: string | undefined) {
  if (!secret || !header || header.length > 4096) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

export function processingOrigin(env: NodeJS.ProcessEnv) {
  const value = env.PROCESSING_INTERNAL_ORIGIN || env.NEXTAUTH_URL;
  if (!value) throw new Error("PROCESSING_ORIGIN_MISSING");
  const url = new URL(value);
  const local = env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("PROCESSING_ORIGIN_INVALID");
  }
  return url.origin;
}

/** Await only acceptance. Never propagate a handoff failure into an upload. */
export async function dispatchProcessingTick(eventId?: string, dependencies: {
  env?: NodeJS.ProcessEnv; fetch?: typeof fetch;
} = {}) {
  try {
    const env = dependencies.env ?? process.env;
    if (!env.CRON_SECRET || (eventId !== undefined && !PROCESSING_ID.test(eventId))) throw new Error("CONFIGURATION");
    const url = new URL("/api/internal/processing/tick", processingOrigin(env));
    if (eventId) url.searchParams.set("eventId", eventId);
    const response = await (dependencies.fetch ?? fetch)(url, {
      method: "GET", headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(3000),
    });
    const accepted = response.status === 202;
    await response.body?.cancel();
    if (!accepted) processingLog("tick-dispatch-rejected", eventId);
    return { accepted };
  } catch {
    processingLog("tick-dispatch-failed", eventId);
    return { accepted: false };
  }
}
