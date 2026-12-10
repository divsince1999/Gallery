import { generateUploadUrl, verifyUpload } from "./actions";
import { MAX_UPLOAD_RETRY_AFTER_MS, UPLOAD_INACTIVITY_MS } from "@/lib/upload-timeouts";

const RETRY_DELAYS = [2000, 5000] as const;
export const MAX_UPLOAD_ATTEMPTS = RETRY_DELAYS.length + 1;

export function uploadRetryDelay(completedAttempt: number, retryNotBefore?: number) {
  const base = RETRY_DELAYS[completedAttempt - 1] as number | undefined;
  if (base === undefined || retryNotBefore === undefined) return base;
  return Math.max(base, Math.min(MAX_UPLOAD_RETRY_AFTER_MS, retryNotBefore - Date.now()));
}

export type UploadResume = {
  photoId: string;
  checkStoredOriginal: boolean;
  resendIfMissing: boolean;
};
export type UploadStage = "REGISTERING" | "UPLOADING" | "VERIFYING";

export type UploadIssue = { message: string; action: string; canRetry: boolean };

type AttemptFailure = {
  kind: "failed";
  issue: UploadIssue;
  retryable: boolean;
  resume?: UploadResume;
  retryNotBefore?: number;
};

type UploadAttemptResult =
  | { kind: "complete"; photoId: string; duplicate: boolean }
  | AttemptFailure
  | { kind: "cancelled" };

type UploadAttempt = {
  eventId: string;
  file: File;
  signal: AbortSignal;
  resume?: UploadResume;
  onStage: (stage: UploadStage) => void;
  onTransfer?: (photoId: string) => void;
  onProgress?: (percent: number, bytes: number) => void;
};

function isTemporaryPutFailure(status: number) {
  return [0, 408, 429, 500, 502, 503, 504].includes(status);
}

function issue(message: string, action: string, canRetry = true): UploadIssue {
  return { message, action, canRetry };
}

type ActionFailureCode = Extract<Awaited<ReturnType<typeof verifyUpload>>, { success: false }>["code"];
const actionIssues: Record<ActionFailureCode, UploadIssue> = {
  EVENT_PHOTO_LIMIT: issue("This event has reached its registered photo limit.", "Only previously registered photos can be recovered without using another slot.", false),
  EVENT_STORAGE_LIMIT: issue("This photo would exceed the event’s original storage allowance.", "Check the remaining storage. You can still recover previously registered photos.", false),
  INVALID_FILE_METADATA: issue("This file does not meet the upload requirements.",
    "Select a JPEG, PNG, or WebP file up to 50 MiB with a name of at most 255 characters.", false),
  RETRY_METADATA_MISMATCH: issue("This file differs from the registered upload.", "Select the original file for this upload.", false),
  OPERATION_RESTRICTED: issue("You do not have access to upload or verify this photo.",
    "Check that you are signed in to the event owner's account and that uploads are allowed.", false),
  INVALID_PHOTO_STATE: issue("This photo cannot be verified in its current state.",
    "Refresh the event status. Contact the platform operator if this persists.", false),
  ORIGINAL_NOT_FOUND: issue("The original could not be found in storage.", "Check the event status before retrying."),
  ORIGINAL_METADATA_MISMATCH: issue("The stored original does not match the registered size or file type.",
    "Contact the platform operator to inspect the existing original.", false),
  TEMPORARY_STORAGE_FAILURE: issue("Storage is temporarily unavailable.", "Use Retry to check the original again."),
  STORAGE_ACCESS_DENIED: issue("Storage refused the original verification.",
    "Contact the platform operator to check storage access.", false),
  TEMPORARY_VERIFICATION_FAILURE: issue("Upload verification is temporarily unavailable.",
    "Use Retry to check the original again."),
  UNKNOWN_VERIFICATION_FAILURE: issue("The original could not be verified.",
    "Use Retry to check the original again."),
  TEMPORARY_REGISTRATION_FAILURE: issue("Upload registration is temporarily unavailable.",
    "Use Retry to register the original again."),
  UNKNOWN_REGISTRATION_FAILURE: issue("The upload could not be registered.", "Use Retry to register the original again."),
};
const networkIssue = issue("The connection was interrupted during upload.", "Check your connection and use Retry.");
const stallIssue = issue("The upload timed out after " + UPLOAD_INACTIVITY_MS / 1000 + " seconds without progress or a response.",
  "Check your connection and use Retry. Gallery will check for the original first.");
const cancelledIssue = issue("The upload was cancelled.", "Use Retry to check the original and continue.");
const unknownIssue = issue("The upload could not be completed.", "Check the event status and use Retry.");

export function uploadIssueForCode(code: ActionFailureCode): UploadIssue {
  return actionIssues[code] ?? unknownIssue;
}

function isTemporaryVerificationFailure(code: ActionFailureCode) {
  return code === "TEMPORARY_STORAGE_FAILURE" || code === "TEMPORARY_VERIFICATION_FAILURE";
}

export function finalUploadIssue(failure: AttemptFailure): UploadIssue {
  if (!failure.retryable) return failure.issue;
  return { ...failure.issue, message: "Automatic upload retries exhausted. " + failure.issue.message };
}

function putResponseIssue(status: number) {
  if (status === 401 || status === 403) {
    return issue("Storage refused the upload.", "Check upload access with the platform operator.", false);
  }
  if (isTemporaryPutFailure(status)) return actionIssues.TEMPORARY_STORAGE_FAILURE;
  return issue("Storage rejected the upload (HTTP " + status + ").",
    "Contact the platform operator before attempting this upload again.", false);
}

function retryAfterDeadline(header: string | null) {
  const value = header?.trim();
  if (!value) return undefined;
  const now = Date.now();
  const delay = /^\d+$/.test(value) ? Number(value) * 1000
    : /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), .+ GMT$/i.test(value) ? Date.parse(value) - now : NaN;
  if (Number.isNaN(delay) || delay <= 0) return undefined;
  return now + Math.min(MAX_UPLOAD_RETRY_AFTER_MS, delay);
}

function isActionNetworkFailure(error: unknown) {
  // Expected action errors already arrive as typed results. Only recognizable
  // browser transport errors are safe to retry when the response itself is lost.
  return error instanceof Error && (error.name === "NetworkError" ||
    (error.name === "TypeError" && /fetch|network|load failed|connection/i.test(error.message)));
}

type PutOutcome =
  | { kind: "response"; status: number; retryNotBefore?: number }
  | { kind: "network" | "stalled" | "cancelled" | "failed" };

function putOriginal(url: string, headers: Record<string, string>, attempt: UploadAttempt) {
  const { signal, file, onProgress } = attempt;
  return new Promise<PutOutcome>((resolve) => {
    const xhr = new XMLHttpRequest();
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let highestLoaded = 0;
    let settled = false;
    function finish(result: PutOutcome, abort = false) {
      if (settled) return;
      settled = true;
      clearTimeout(watchdog);
      signal.removeEventListener("abort", cancel);
      xhr.onload = xhr.onerror = xhr.onabort = xhr.upload.onprogress = null;
      resolve(result);
      if (abort) xhr.abort();
    }
    function cancel() {
      finish({ kind: "cancelled" }, true);
    }
    function armWatchdog() {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => finish({ kind: "stalled" }, true), UPLOAD_INACTIVITY_MS);
    }

    if (signal.aborted) {
      finish({ kind: "cancelled" });
      return;
    }
    try {
      xhr.open("PUT", url, true);
      for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
      xhr.upload.onprogress = (event) => {
        if (settled || signal.aborted || !(event.loaded > highestLoaded)) return;
        highestLoaded = event.loaded;
        // This also arms the response wait after the final bytes are sent.
        armWatchdog();
        if (event.lengthComputable && event.total > 0) {
          onProgress?.(Math.round(event.loaded / event.total * 100), event.loaded);
        }
      };
      xhr.onload = () => {
        if (xhr.status === 0) {
          finish({ kind: "network" });
          return;
        }
        const retryNotBefore = isTemporaryPutFailure(xhr.status)
          ? retryAfterDeadline(xhr.getResponseHeader("Retry-After")) : undefined;
        finish({ kind: "response", status: xhr.status, retryNotBefore });
      };
      xhr.onerror = () => finish({ kind: "network" });
      xhr.onabort = () => finish({ kind: "cancelled" });
      signal.addEventListener("abort", cancel, { once: true });
      armWatchdog();
      xhr.send(file);
    } catch {
      finish({ kind: "failed" });
    }
  });
}

/** Run one attempt and return where recovery should resume after backoff. */
export async function runUploadAttempt(attempt: UploadAttempt): Promise<UploadAttemptResult> {
  const { eventId, file, signal, onStage, onTransfer } = attempt;
  const metadata = { name: file.name, size: file.size, type: file.type };
  let resume = attempt.resume;
  let stage: UploadStage = "REGISTERING";
  let retryNotBefore: number | undefined;
  const cancelled = { kind: "cancelled" } as const;
  const failed = (issue: UploadIssue, retryable = false): AttemptFailure =>
    ({ kind: "failed", issue, retryable, resume, retryNotBefore });
  const checkOriginal = (target: UploadResume) =>
    verifyUpload(target.photoId, { fileMetadata: metadata, checkStoredOriginal: target.checkStoredOriginal });
  if (signal.aborted) return cancelled;

  try {
    if (resume) {
      stage = "VERIFYING";
      onStage(stage);
      const checked = await checkOriginal(resume);
      if (signal.aborted) return cancelled;
      if (checked.success) return { kind: "complete", photoId: resume.photoId, duplicate: false };
      if (checked.code !== "ORIGINAL_NOT_FOUND" || !resume.resendIfMissing) {
        return failed(uploadIssueForCode(checked.code), isTemporaryVerificationFailure(checked.code));
      }
    }

    stage = "REGISTERING";
    onStage(stage);
    // If a registration response was lost without a photo ID, this exact
    // event/file tuple goes through the server's locked deduplication again.
    const registered = await generateUploadUrl(eventId, metadata, resume?.photoId);
    if (signal.aborted) return cancelled;
    if (!registered.success) {
      return failed(actionIssues[registered.code] ?? unknownIssue, registered.code === "TEMPORARY_REGISTRATION_FAILURE");
    }
    if (registered.code !== "PUT_REQUIRED") {
      return { kind: "complete", photoId: registered.photoId, duplicate: registered.code === "DUPLICATE" };
    }

    const { photoId, url, headers } = registered;
    resume = { photoId, checkStoredOriginal: false, resendIfMissing: true };
    stage = "UPLOADING";
    onStage(stage);
    onTransfer?.(photoId);
    const put = await putOriginal(url, headers, attempt);
    if (signal.aborted) return cancelled;
    if (put.kind === "cancelled") return failed(cancelledIssue);
    if (put.kind === "failed") return failed(unknownIssue);
    const status = put.kind === "response" ? put.status : 0;
    retryNotBefore = put.kind === "response" ? put.retryNotBefore : undefined;
    const conflict = status === 412;
    const transferred = status >= 200 && status < 300;
    const transientPutFailure = isTemporaryPutFailure(status);
    const transferIssue = put.kind === "stalled" ? stallIssue : put.kind === "network" ? networkIssue : putResponseIssue(status);
    if (!transferred && !conflict && !transientPutFailure) return failed(transferIssue);

    // A 2xx or 412 already indicates an object was accepted or exists. Those
    // continuations only verify. Ambiguous PUT failures can resend after HEAD
    // confirms absence, with a fresh check after the retry delay.
    resume = { photoId, checkStoredOriginal: conflict, resendIfMissing: transientPutFailure };
    stage = "VERIFYING";
    onStage(stage);
    const checked = await checkOriginal(resume);
    if (signal.aborted) return cancelled;
    if (checked.success) return { kind: "complete", photoId, duplicate: false };
    if (checked.code === "ORIGINAL_NOT_FOUND" && transientPutFailure) return failed(transferIssue, true);
    return failed(uploadIssueForCode(checked.code), isTemporaryVerificationFailure(checked.code));
  } catch (error) {
    if (signal.aborted) return cancelled;
    const network = stage !== "UPLOADING" && isActionNetworkFailure(error);
    return failed(network ? networkIssue : stage === "VERIFYING" ? actionIssues.UNKNOWN_VERIFICATION_FAILURE : unknownIssue, network);
  }
}
