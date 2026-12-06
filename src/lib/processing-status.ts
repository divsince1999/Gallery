// Browser-safe presentation contract. No database, storage client or server secrets.
export interface ProcessingPhoto {
  id: string;
  fileName: string;
  status: string;
  processingAttempts: number;
  processingLeaseExpiresAt: string | null;
  processingError: string | null;
  updatedAt: string;
  canCheckUpload?: boolean;
  retry?: { eligible: boolean; retryAt: string | null; canManualRetry: boolean };
}

export interface ProcessingRestrictions {
  blocked: boolean;
  suspended: boolean;
  unauthorized?: boolean;
}

export interface ProcessingSnapshot {
  photos: ProcessingPhoto[];
  photosToProcess: { id: string }[];
  restrictions: ProcessingRestrictions;
}

export type ProcessingState = "pending" | "queued" | "processing" | "ready" | "waiting" | "retryable" | "exhausted" | "expired" | "invalid";

export function photoProcessingState(photo: ProcessingPhoto, now = Date.now()): ProcessingState {
  if (photo.status === "PENDING") return "pending";
  if (photo.status === "UPLOADED") return "queued";
  if (photo.status === "READY") return "ready";
  if (photo.status === "PROCESSING") {
    const expiry = photo.processingLeaseExpiresAt ? Date.parse(photo.processingLeaseExpiresAt) : NaN;
    return !Number.isFinite(expiry) ? "invalid" : expiry <= now ? "expired" : "processing";
  }
  if (photo.status === "FAILED") {
    const attempts = photo.processingAttempts;
    if (attempts >= 3 && attempts % 3 === 0) return "exhausted";
    const delay = attempts % 3 === 1 ? 15_000 : attempts % 3 === 2 ? 60_000 : 0;
    const retryAt = photo.retry?.retryAt ? Date.parse(photo.retry.retryAt) : Date.parse(photo.updatedAt) + delay;
    return Number.isFinite(retryAt) && retryAt <= now ? "retryable" : "waiting";
  }
  return "invalid";
}

export function processingSummary(photos: ProcessingPhoto[], now = Date.now()) {
  const counts: Record<ProcessingState, number> = { pending: 0, queued: 0, processing: 0, ready: 0, waiting: 0, retryable: 0, exhausted: 0, expired: 0, invalid: 0 };
  for (const photo of photos) counts[photoProcessingState(photo, now)]++;
  return { ...counts, total: photos.length,
    readyPercent: photos.length ? Math.floor(counts.ready * 100 / photos.length) : 0 };
}

export function retryPermitted(photo: ProcessingPhoto, restrictions: ProcessingRestrictions) {
  return !restrictions.blocked && !restrictions.suspended && !restrictions.unauthorized &&
    photoProcessingState(photo) === "exhausted" && photo.retry?.canManualRetry !== false;
}

export function attemptDescription(photo: ProcessingPhoto) {
  const attempts = photo.processingAttempts;
  const freshCycle = photo.status === "UPLOADED" && attempts % 3 === 0;
  const cycle = freshCycle ? Math.floor(attempts / 3) + 1 : Math.max(1, Math.ceil(attempts / 3));
  const position = freshCycle || attempts === 0 ? 0 : ((attempts - 1) % 3) + 1;
  return `Cycle ${cycle}: ${position}/3 attempts · ${attempts} total attempts`;
}

export const PROCESSING_LABELS: Record<ProcessingState, string> = {
  pending: "Pending upload", queued: "Uploaded · queued", processing: "Processing",
  ready: "READY", waiting: "Waiting for retry backoff", retryable: "Waiting for automatic retry",
  exhausted: "Retry cycle exhausted", expired: "Interrupted · lease expired", invalid: "Needs inspection · invalid lease or state",
};

export function processingDetail(photo: ProcessingPhoto, now = Date.now()) {
  switch (photoProcessingState(photo, now)) {
    case "pending": return "The original upload has not been verified.";
    case "queued": return "Original uploaded. Server processing has not finished.";
    case "processing": return "A worker holds a live processing lease.";
    case "ready": return "Processed and available in the gallery.";
    case "waiting": return "An automatic attempt failed. Recovery becomes eligible after backoff; its start is not guaranteed.";
    case "retryable": return "Automatic attempts remain. Waiting for a recovery trigger.";
    case "exhausted": return "Processing failed after three attempts in this cycle. You can request another cycle.";
    case "expired": return "The worker lease expired. A later trigger can recover or close this cycle.";
    case "invalid": return "No valid processing lease is available. Contact the platform operator; automatic reset is disabled.";
  }
}

/** Never echo arbitrary server/SDK error text into a user interface. */
export function safeProcessingError(value: unknown, fallback = "The request could not be completed. Refresh status and try again.") {
  const message = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  if (/suspend/i.test(message)) return "Your account is suspended. Contact the platform operator.";
  if (/blocked/i.test(message)) return "This event is blocked. Processing and retries are unavailable.";
  if (/unauthorized|authentication|ownership/i.test(message)) return "Your access could not be verified. Refresh the page or sign in again.";
  if (/exhausted failed/i.test(message)) return "This photo is no longer eligible for manual retry. Refresh its status.";
  if (/lease expired/i.test(message)) return "The previous processing lease expired. Check recovery status.";
  return fallback;
}

export function processingPollDelay(snapshot: ProcessingSnapshot, now = Date.now()): number | null {
  if (snapshot.restrictions.blocked || snapshot.restrictions.suspended || snapshot.restrictions.unauthorized) return null;
  const counts = processingSummary(snapshot.photos, now);
  if (counts.queued + counts.processing + counts.expired + counts.retryable > 0) return 5_000;
  if (counts.waiting > 0) return 15_000;
  // Pending uploads resume via photo-uploaded; exhausted/null-lease rows need a user/operator action.
  return null;
}
