"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle, Loader2, RefreshCw } from "lucide-react";
import { retryPhotoProcessing, verifyUpload } from "./actions";
import { uploadIssueForCode } from "./upload-retry";
import { RESELECT_PENDING_UPLOAD_EVENT, UPLOAD_ACTIVITY_EVENT,
  type PendingUploadSelection, type UploadActivity } from "@/lib/upload-recovery-events";
import { createProcessingPoller } from "@/lib/processing-poller";
import { attemptDescription, photoProcessingState, processingDetail, processingSummary, PROCESSING_LABELS,
  retryPermitted, safeProcessingError, type ProcessingPhoto, type ProcessingSnapshot } from "@/lib/processing-status";

const PAGE_SIZE = 50;
type UploadCheckNotice = { text: string; error: boolean; missing?: boolean };

export default function ProcessingDriver({ eventId, initialPhotos = [], initialBlocked = false, initialObservedAt }: {
  eventId: string; initialPhotos?: ProcessingPhoto[]; initialBlocked?: boolean; initialObservedAt: number;
}) {
  const router = useRouter();
  const [snapshot, setSnapshot] = useState<ProcessingSnapshot>(() => ({ photos: initialPhotos,
    photosToProcess: [], restrictions: { blocked: initialBlocked, suspended: false } }));
  const [statusError, setStatusError] = useState(false);
  const [observedAt, setObservedAt] = useState(initialObservedAt);
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<Record<string, { text: string; error: boolean; attempt: number }>>({});
  const [uploadNotices, setUploadNotices] = useState<Record<string, UploadCheckNotice>>({});
  const [activeUploads, setActiveUploads] = useState<Set<string>>(new Set());
  const pendingRef = useRef(new Set<string>());
  const acceptedRef = useRef(new Map<string, number>());
  const acceptedUploadChecks = useRef(new Set<string>());
  const activeUploadsRef = useRef(new Set<string>());
  const mounted = useRef(false);
  const poller = useRef<ReturnType<typeof createProcessingPoller> | null>(null);
  const renderedReady = useRef(initialPhotos.filter((photo) => photo.status === "READY").length);
  const now = observedAt;
  const summary = processingSummary(snapshot.photos, now);
  const restricted = snapshot.restrictions.blocked || snapshot.restrictions.suspended || snapshot.restrictions.unauthorized;
  const rows = useMemo(() => snapshot.photos.filter((photo) => {
    const state = photoProcessingState(photo, now);
    return filter === "all" || (filter === "attention" ? ["exhausted", "expired", "invalid", "waiting", "retryable"].includes(state) : state !== "ready");
  }), [snapshot.photos, filter, now]);
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  const currentPage = Math.min(page, lastPage);
  const visible = rows.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  useEffect(() => { renderedReady.current = initialPhotos.filter((photo) => photo.status === "READY").length; }, [initialPhotos]);

  useEffect(() => {
    mounted.current = true;
    let lastRefresh = 0;
    const observer = createProcessingPoller(eventId, {
      onSnapshot(data) {
        if (!mounted.current) return;
        setSnapshot(data);
        setObservedAt(Date.now());
        setStatusError(false);
        setMessages((current) => Object.fromEntries(Object.entries(current).filter(([id, message]) => {
          const photo = data.photos.find((row) => row.id === id);
          return photo && photo.status !== "READY" && !(photo.status === "FAILED" && photo.processingAttempts > message.attempt);
        })));
        for (const [id, attempt] of acceptedRef.current) {
          const photo = data.photos.find((row) => row.id === id);
          if (!photo || photo.status !== "FAILED" || photo.processingAttempts > attempt) acceptedRef.current.delete(id);
        }
        const pendingUploadIds = new Set(data.photos.filter((photo) => photo.status === "PENDING").map((photo) => photo.id));
        for (const id of acceptedUploadChecks.current) {
          if (!pendingUploadIds.has(id)) acceptedUploadChecks.current.delete(id);
        }
        setUploadNotices((current) => Object.fromEntries(Object.entries(current).filter(([id]) => pendingUploadIds.has(id))));
        const counts = processingSummary(data.photos);
        // Refresh actual READY tiles, throttled during large events; never infer readiness from upload completion.
        const changed = counts.ready !== renderedReady.current;
        const settled = counts.queued + counts.processing + counts.waiting + counts.retryable + counts.expired === 0;
        if (changed && (Date.now() - lastRefresh >= 15_000 || settled)) {
          lastRefresh = Date.now();
          router.refresh();
        }
      },
      onRestriction(restrictions) {
        if (mounted.current) { setSnapshot((data) => ({ ...data, restrictions })); setObservedAt(Date.now()); setStatusError(false); }
      },
      onError() { if (mounted.current) { setObservedAt(Date.now()); setStatusError(true); } },
    }, { visible: () => document.visibilityState !== "hidden" });
    poller.current = observer;
    const onUpload = (event: Event) => {
      const id = (event as CustomEvent<{ eventId?: string }>).detail?.eventId;
      if (!id || id === eventId) observer.wake(true);
    };
    const onVisibility = () => document.visibilityState === "hidden" ? observer.pause() : observer.wake();
    const onUploadActivity = (event: Event) => {
      const detail = (event as CustomEvent<UploadActivity>).detail;
      if (!detail || detail.eventId !== eventId) return;
      if (detail.active) activeUploadsRef.current.add(detail.photoId);
      else activeUploadsRef.current.delete(detail.photoId);
      setActiveUploads(new Set(activeUploadsRef.current));
      if (detail.active) setUploadNotices((current) => {
        if (!current[detail.photoId]) return current;
        const next = { ...current };
        delete next[detail.photoId];
        return next;
      });
    };
    window.addEventListener("photo-uploaded", onUpload);
    window.addEventListener("photo-upload-started", onUpload);
    window.addEventListener(UPLOAD_ACTIVITY_EVENT, onUploadActivity);
    document.addEventListener("visibilitychange", onVisibility);
    observer.wake();
    return () => {
      mounted.current = false;
      observer.stop();
      poller.current = null;
      window.removeEventListener("photo-uploaded", onUpload);
      window.removeEventListener("photo-upload-started", onUpload);
      window.removeEventListener(UPLOAD_ACTIVITY_EVENT, onUploadActivity);
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // RSC props acknowledge READY tiles above without restarting observation or its recovery grace period.
  }, [eventId, router]);

  useEffect(() => {
    const nextExpiry = Math.min(...snapshot.photos.filter((photo) => photo.status === "PROCESSING")
      .map((photo) => photo.processingLeaseExpiresAt ? Date.parse(photo.processingLeaseExpiresAt) : NaN)
      .filter((expiry) => Number.isFinite(expiry) && expiry > observedAt));
    if (!Number.isFinite(nextExpiry)) return;
    // Display-only clock: a stalled status request must not leave an expired lease
    // looking healthy. This callback never claims, retries, or makes a request.
    const leaseDisplayTimer = setTimeout(() => { if (mounted.current) setObservedAt(Date.now()); }, Math.max(0, nextExpiry - Date.now() + 1));
    return () => clearTimeout(leaseDisplayTimer);
  }, [snapshot.photos, observedAt]);

  async function requestRetry(photo: ProcessingPhoto) {
    if (!retryPermitted(photo, snapshot.restrictions) || pendingRef.current.has(photo.id) || acceptedRef.current.has(photo.id)) return;
    pendingRef.current.add(photo.id);
    setPending(new Set(pendingRef.current));
    setMessages((current) => ({ ...current, [photo.id]: { text: "Requesting another retry cycle…", error: false, attempt: photo.processingAttempts } }));
    try {
      await retryPhotoProcessing(photo.id);
      if (!mounted.current) return;
      acceptedRef.current.set(photo.id, photo.processingAttempts);
      setMessages((current) => ({ ...current, [photo.id]: { text: "Retry requested. Processing has not completed yet.", error: false, attempt: photo.processingAttempts } }));
    } catch (error) {
      if (mounted.current) setMessages((current) => ({ ...current, [photo.id]: { text: safeProcessingError(error), error: true, attempt: photo.processingAttempts } }));
    } finally {
      pendingRef.current.delete(photo.id);
      if (mounted.current) { setPending(new Set(pendingRef.current)); poller.current?.wake(true); }
    }
  }

  function uploadCheckAllowed(photo: ProcessingPhoto) {
    return photo.status === "PENDING" && photo.canCheckUpload === true && !restricted && !statusError &&
      !pendingRef.current.has(photo.id) && !acceptedUploadChecks.current.has(photo.id) && !activeUploadsRef.current.has(photo.id);
  }

  function setUploadNotice(photoId: string, notice: UploadCheckNotice) {
    setUploadNotices((current) => ({ ...current, [photoId]: notice }));
  }

  async function checkUpload(photo: ProcessingPhoto) {
    if (!uploadCheckAllowed(photo)) return;
    pendingRef.current.add(photo.id);
    setPending(new Set(pendingRef.current));
    setUploadNotice(photo.id, { text: "Checking the original in storage…", error: false });
    try {
      const result = await verifyUpload(photo.id);
      if (!mounted.current) return;
      if (result.success) {
        acceptedUploadChecks.current.add(photo.id);
        setUploadNotice(photo.id, { text: "Original verified. Waiting for processing status.", error: false });
        poller.current?.wake(true);
        return;
      }
      const issue = uploadIssueForCode(result.code);
      if (result.code === "ORIGINAL_NOT_FOUND") {
        setUploadNotice(photo.id, { text: issue.message + " Select the original file again to continue this upload.",
          error: true, missing: true });
        return;
      }
      setUploadNotice(photo.id, { text: issue.message + " " + (issue.canRetry ? "Use Check upload to try again." : issue.action),
        error: true });
      if (result.code === "OPERATION_RESTRICTED") poller.current?.wake();
    } catch {
      if (mounted.current) setUploadNotice(photo.id, {
        text: uploadIssueForCode("UNKNOWN_VERIFICATION_FAILURE").message + " Use Check upload to try again.", error: true,
      });
    } finally {
      pendingRef.current.delete(photo.id);
      if (mounted.current) setPending(new Set(pendingRef.current));
    }
  }

  function reselectOriginal(photo: ProcessingPhoto, file: File) {
    if (!uploadCheckAllowed(photo) || !uploadNotices[photo.id]?.missing) return;
    const selection = new CustomEvent<PendingUploadSelection>(RESELECT_PENDING_UPLOAD_EVENT, {
      cancelable: true, detail: { eventId, photoId: photo.id, file },
    });
    if (window.dispatchEvent(selection)) {
      setUploadNotice(photo.id, { text: "The uploader could not queue this file. Wait for any current upload or refresh the page.",
        error: true, missing: true });
    }
  }

  return (
    <section aria-labelledby="processing-heading" className="mt-8 space-y-4 rounded-lg border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="processing-heading" className="text-xl font-semibold text-gray-900">Photo processing</h2>
          <p className="mt-1 text-sm text-gray-600">Original uploads and server processing are separate steps. Only READY photos appear in the gallery.</p>
        </div>
        <button type="button" onClick={() => poller.current?.wake()} className="inline-flex items-center gap-2 rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
          <RefreshCw className="h-4 w-4" /> Refresh status
        </button>
      </div>

      {restricted && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
        {snapshot.restrictions.blocked ? "This event is blocked. Processing and retries are unavailable." : snapshot.restrictions.suspended ? "Your account is suspended. Processing and retries are unavailable." : "Your access could not be verified. Sign in again or refresh the page."}
      </p>}
      {statusError && <p role="alert" className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">Status is temporarily unavailable. These are last known results; active processing cannot be confirmed. Status checks will retry.</p>}

      <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {[ ["Pending upload", summary.pending], ["Uploaded / queued", summary.queued], [restricted || statusError ? "Live leases (last reported)" : "Live processing", summary.processing], ["READY", summary.ready],
          ["Waiting / auto retry", summary.waiting + summary.retryable], ["Cycle exhausted", summary.exhausted], ["Interrupted", summary.expired], ["Needs inspection", summary.invalid] ].map(([label, count]) => (
          <div key={label} className="rounded-md bg-gray-50 px-3 py-2"><p className="text-xs text-gray-600">{label}</p><p className="mt-1 text-lg font-semibold text-gray-900">{count}</p></div>
        ))}
      </div>
      <div>
        <p className="mb-2 text-sm font-medium text-gray-800">{summary.ready} of {summary.total} photos READY ({summary.readyPercent}%)</p>
        <div role="progressbar" aria-label="Photos READY" aria-valuemin={0} aria-valuemax={100} aria-valuenow={summary.readyPercent} aria-valuetext={`${summary.ready} of ${summary.total} photos READY`} className="h-2.5 overflow-hidden rounded-full bg-gray-200">
          <div className="h-full rounded-full bg-blue-600 transition-all" style={{ width: `${summary.readyPercent}%` }} />
        </div>
      </div>
      <p className="rounded-md bg-blue-50 p-3 text-sm text-blue-900">{restricted ? "Processing and retry requests are unavailable until the restriction is resolved. Contact the platform operator." : "Keep this page open until file uploads finish. After originals are uploaded, you may close it; server-side processing and later recovery are best-effort and can be delayed. Reopen this page to check progress or request an eligible retry."}</p>

      {!snapshot.restrictions.suspended && !snapshot.restrictions.unauthorized && <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="text-sm text-gray-700">Show photos <select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }} className="ml-2 rounded-md border border-gray-300 bg-white px-2 py-2">
            <option value="all">All states</option><option value="unfinished">Not READY</option><option value="attention">Failures / interruptions</option>
          </select></label>
          <p className="text-xs text-gray-500">{rows.length ? currentPage * PAGE_SIZE + 1 : 0}–{Math.min((currentPage + 1) * PAGE_SIZE, rows.length)} of {rows.length}</p>
        </div>
        {rows.length === 0 ? <p className="py-4 text-sm text-gray-500">No photos in this view.</p> : <ul className="divide-y divide-gray-200 rounded-md border border-gray-200">
          {visible.map((photo) => {
            const state = photoProcessingState(photo, now);
            const busy = pending.has(photo.id);
            const accepted = acceptedRef.current.has(photo.id);
            const notice = messages[photo.id];
            const uploadNotice = state === "pending" ? uploadNotices[photo.id] : undefined;
            const uploading = activeUploads.has(photo.id);
            const uploadAccepted = acceptedUploadChecks.current.has(photo.id);
            return <li key={photo.id} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="truncate text-sm font-medium text-gray-900" title={photo.fileName}>{photo.fileName}</p>
                <p className={`flex items-center gap-2 text-sm ${["exhausted", "invalid", "expired"].includes(state) ? "text-red-700" : state === "ready" ? "text-green-700" : "text-gray-700"}`}>
                  {state === "processing" && !restricted && !statusError ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : state === "ready" ? <CheckCircle className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
                  {PROCESSING_LABELS[state]}{restricted || statusError ? " (last known)" : ""}
                </p>
                <p className="text-xs text-gray-600">{restricted || statusError ? "Last known state; current processing cannot be confirmed." : processingDetail(photo, now)}</p>
                <p className="text-xs text-gray-500">{attemptDescription(photo)}</p>
                {photo.processingError && <p className="text-xs text-red-700">{safeProcessingError(photo.processingError, "The previous processing attempt did not finish successfully.")}</p>}
                {notice && <p role={notice.error ? "alert" : "status"} className={`text-xs ${notice.error ? "text-red-700" : "text-blue-800"}`}>{notice.text}</p>}
                {uploadNotice && !uploading && <p role={uploadNotice.error ? "alert" : "status"} className={`text-xs ${uploadNotice.error ? "text-red-700" : "text-blue-800"}`}>{uploadNotice.text}</p>}
              </div>
              {retryPermitted(photo, snapshot.restrictions) && <button type="button" disabled={busy || accepted || statusError} onClick={() => { void requestRetry(photo); }} aria-label={`Retry processing ${photo.fileName}`} className="inline-flex shrink-0 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}{busy ? "Requesting…" : accepted ? "Retry requested" : "Retry processing"}
              </button>}
              {state === "pending" && photo.canCheckUpload && !restricted && (
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {uploading ? <p className="text-xs text-gray-600">The uploader is handling this file.</p> : <>
                    <button type="button" disabled={busy || uploadAccepted || statusError}
                      onClick={() => { void checkUpload(photo); }} aria-label={`Check upload for ${photo.fileName}`}
                      className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 disabled:opacity-50">
                      {busy ? "Checking…" : uploadAccepted ? "Original verified" : "Check upload"}
                    </button>
                    {uploadNotice?.missing && !busy && !uploadAccepted && !statusError && (
                      <label className="cursor-pointer rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white focus-within:ring-2 focus-within:ring-blue-400">
                        Select original
                        <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
                          aria-label={`Select original for ${photo.fileName}`}
                          onChange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            if (file) reselectOriginal(photo, file);
                          }} />
                      </label>
                    )}
                  </>}
                </div>
              )}
            </li>;
          })}
        </ul>}
        {rows.length > PAGE_SIZE && <nav aria-label="Processing photo pages" className="flex items-center justify-between gap-3 text-sm">
          <button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="rounded-md border px-3 py-2 disabled:opacity-40">Previous</button>
          <span>Page {currentPage + 1} of {lastPage + 1}</span>
          <button type="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)} className="rounded-md border px-3 py-2 disabled:opacity-40">Next</button>
        </nav>}
      </>}
    </section>
  );
}
