"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { useDropzone, type FileRejection } from "react-dropzone";
import { useRouter } from "next/navigation";
import { UploadCloud, XCircle, CheckCircle, AlertCircle, RefreshCw, Loader2, Image as ImageIcon } from "lucide-react";
import { finalUploadIssue, MAX_UPLOAD_ATTEMPTS, runUploadAttempt, uploadRetryDelay,
  type UploadIssue, type UploadResume, type UploadStage } from "./upload-retry";
import { RESELECT_PENDING_UPLOAD_EVENT, UPLOAD_ACTIVITY_EVENT,
  type PendingUploadSelection, type UploadActivity } from "@/lib/upload-recovery-events";

type UploadState = UploadStage | "QUEUED" | "RETRYING" | "UPLOADED" | "FAILED" | "DUPLICATE/SKIPPED";

interface QueuedFile {
  id: string; // internal unique id for tracking
  file: File;
  status: UploadState;
  progress: number; // 0-100
  bytesUploaded: number;
  attempt: number;
  resume?: UploadResume;
  issue?: UploadIssue;
}

const MAX_CONCURRENT_UPLOADS = 4;

function uploadInProgress(file: QueuedFile) {
  return !["UPLOADED", "FAILED", "DUPLICATE/SKIPPED"].includes(file.status);
}

export default function BulkUploader({ eventId }: { eventId: string }) {
  const router = useRouter();
  const wasUploading = useRef(false);
  // Authoritative scheduler state
  const filesRef = useRef<QueuedFile[]>([]);
  const activeUploadsRef = useRef<Set<string>>(new Set());
  const activePhotoIdsRef = useRef(new Set<string>());

  // React state purely for rendering
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const [hasRejectedFiles, setHasRejectedFiles] = useState(false);
  const hasInProgress = files.some(uploadInProgress);
  const queueProcessorRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processQueueRef = useRef<(() => void) | null>(null);
  const lifetimeRef = useRef<AbortController | null>(null);
  const retryTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // Stats for the header
  const totalSelected = files.length;
  const totalBytesSelected = files.reduce((acc, f) => acc + f.file.size, 0);
  const totalBytesUploaded = files.reduce((acc, f) => acc + f.bytesUploaded, 0);
  const uploadedCount = files.filter(f => f.status === "UPLOADED").length;
  const failedCount = files.filter(f => f.status === "FAILED").length;
  const retryableFailedCount = files.filter(f => f.status === "FAILED" && f.issue?.canRetry).length;
  const skippedCount = files.filter(f => f.status === "DUPLICATE/SKIPPED").length;
  const uploadingCount = files.filter(f => ["REGISTERING", "UPLOADING", "VERIFYING"].includes(f.status)).length;
  const retryingCount = files.filter(f => f.status === "RETRYING").length;

  const overallProgress = totalBytesSelected > 0 
    ? Math.round((totalBytesUploaded / totalBytesSelected) * 100) 
    : 0;

  // Refresh the server-read quota summary once the batch settles, including
  // batches that reserved an original but could not finish transferring it.
  useEffect(() => {
    if (wasUploading.current && !hasInProgress) router.refresh();
    wasUploading.current = hasInProgress;
  }, [hasInProgress, router]);

  const reportUploadActivity = useCallback((photoId: string, active: boolean) => {
    const ids = activePhotoIdsRef.current;
    if (ids.has(photoId) === active) return;
    if (active) ids.add(photoId);
    else ids.delete(photoId);
    window.dispatchEvent(new CustomEvent<UploadActivity>(UPLOAD_ACTIVITY_EVENT, { detail: { eventId, photoId, active } }));
  }, [eventId]);

  // Prevent leaving while uploading
  useEffect(() => {
    const lifetime = new AbortController();
    lifetimeRef.current = lifetime;
    const retryTimers = retryTimersRef.current;
    const activeUploads = activeUploadsRef.current;
    const activePhotoIds = activePhotoIdsRef.current;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (filesRef.current.some(uploadInProgress)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      lifetime.abort();
      if (queueProcessorRef.current !== null) clearTimeout(queueProcessorRef.current);
      queueProcessorRef.current = null;
      for (const timer of retryTimers.values()) clearTimeout(timer);
      retryTimers.clear();
      activeUploads.clear();
      for (const photoId of activePhotoIds) reportUploadActivity(photoId, false);
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [reportUploadActivity]);

  const updateFile = useCallback((id: string, updates: Partial<QueuedFile>) => {
    filesRef.current = filesRef.current.map(f => f.id === id ? { ...f, ...updates } : f);
    setFiles(filesRef.current);
  }, []);

  const wakeQueue = useCallback(() => {
    if (!lifetimeRef.current || lifetimeRef.current.signal.aborted || queueProcessorRef.current !== null) return;
    queueProcessorRef.current = setTimeout(() => {
      queueProcessorRef.current = null;
      processQueueRef.current?.();
    }, 100);
  }, []);

  const uploadFile = useCallback(async (qf: QueuedFile, signal: AbortSignal) => {
    let activePhotoId = qf.resume?.photoId;
    if (activePhotoId) reportUploadActivity(activePhotoId, true);
    const result = await runUploadAttempt({
      eventId,
      file: qf.file,
      signal,
      resume: qf.resume,
      onStage: (status) => updateFile(qf.id, { status }),
      onTransfer: (photoId) => {
        activePhotoId = photoId;
        reportUploadActivity(photoId, true);
        updateFile(qf.id, { progress: 0, bytesUploaded: 0 });
        window.dispatchEvent(new CustomEvent("photo-upload-started", { detail: { eventId } }));
      },
      onProgress: (progress, bytesUploaded) => updateFile(qf.id, { progress, bytesUploaded }),
    });
    if (signal.aborted || result.kind === "cancelled") return;
    if (result.kind === "complete") {
      if (activePhotoId) reportUploadActivity(activePhotoId, false);
      updateFile(qf.id, {
        status: result.duplicate ? "DUPLICATE/SKIPPED" : "UPLOADED",
        bytesUploaded: qf.file.size, progress: 100, resume: undefined, issue: undefined,
      });
      window.dispatchEvent(new CustomEvent("photo-uploaded", { detail: { eventId } }));
      return;
    }
    const delay = result.retryable ? uploadRetryDelay(qf.attempt, result.retryNotBefore) : undefined;
    if (delay === undefined) {
      if (activePhotoId) reportUploadActivity(activePhotoId, false);
      updateFile(qf.id, { status: "FAILED", resume: result.resume, issue: finalUploadIssue(result) });
      return;
    }

    updateFile(qf.id, { status: "RETRYING", resume: result.resume, issue: undefined });
    const timer = setTimeout(() => {
      if (signal.aborted || retryTimersRef.current.get(qf.id) !== timer) return;
      retryTimersRef.current.delete(qf.id);
      updateFile(qf.id, { status: "QUEUED", attempt: qf.attempt + 1 });
      wakeQueue();
    }, delay);
    retryTimersRef.current.set(qf.id, timer);
  }, [eventId, reportUploadActivity, updateFile, wakeQueue]);

  const processQueue = useCallback(() => {
    const signal = lifetimeRef.current?.signal;
    if (!signal || signal.aborted) return;
    while (activeUploadsRef.current.size < MAX_CONCURRENT_UPLOADS) {
      const next = filesRef.current.find(f => f.status === "QUEUED" && !activeUploadsRef.current.has(f.id));
      if (!next) break;
      activeUploadsRef.current.add(next.id);
      updateFile(next.id, { status: "REGISTERING" });
      void uploadFile(next, signal).finally(() => {
        if (signal.aborted) return;
        activeUploadsRef.current.delete(next.id);
        wakeQueue();
      });
    }
  }, [uploadFile, updateFile, wakeQueue]);

  useEffect(() => {
    processQueueRef.current = processQueue;
  }, [processQueue]);

  useEffect(() => {
    function reselect(event: Event) {
      const detail = (event as CustomEvent<PendingUploadSelection>).detail;
      if (!detail || detail.eventId !== eventId || event.defaultPrevented || !event.cancelable ||
          !lifetimeRef.current || lifetimeRef.current.signal.aborted) return;
      const { photoId, file } = detail;
      const sameUpload = (item: QueuedFile) => item.file.name === file.name && item.file.size === file.size;
      if (activePhotoIdsRef.current.has(photoId) || filesRef.current.some((item) =>
        uploadInProgress(item) && sameUpload(item))) return;

      // A lost registration response can leave a failed item without its photo ID.
      const remaining = filesRef.current.filter((item) => item.resume?.photoId !== photoId &&
        !(item.status === "FAILED" && !item.resume && sameUpload(item)));
      filesRef.current = [...remaining, {
        id: "recovery:" + photoId, file, status: "QUEUED", attempt: 1, progress: 0, bytesUploaded: 0,
        resume: { photoId, checkStoredOriginal: false, resendIfMissing: true },
      }];
      setFiles(filesRef.current);
      reportUploadActivity(photoId, true);
      // The panel uses default prevention to tell whether the queue accepted the file.
      event.preventDefault();
      wakeQueue();
    }
    window.addEventListener(RESELECT_PENDING_UPLOAD_EVENT, reselect);
    return () => window.removeEventListener(RESELECT_PENDING_UPLOAD_EVENT, reselect);
  }, [eventId, reportUploadActivity, wakeQueue]);

  const onDrop = useCallback((acceptedFiles: File[], rejectedFiles: FileRejection[]) => {
    setHasRejectedFiles(rejectedFiles.length > 0);
    const currentSignatures = new Set(filesRef.current.map(f => `${f.file.name}-${f.file.size}`));
    const newFiles: QueuedFile[] = [];
    
    for (const file of acceptedFiles) {
      const sig = `${file.name}-${file.size}`;
      if (!currentSignatures.has(sig)) {
        currentSignatures.add(sig);
        newFiles.push({
          id: Math.random().toString(36).substring(7) + Date.now(),
          file,
          status: "QUEUED",
          attempt: 1,
          progress: 0,
          bytesUploaded: 0
        });
      }
    }
    
    filesRef.current = [...filesRef.current, ...newFiles];
    setFiles(filesRef.current);
    wakeQueue();
  }, [wakeQueue]);

  const handleRetry = () => {
    filesRef.current = filesRef.current.map(f =>
      f.status === "FAILED" && f.issue?.canRetry && (!f.resume || !activePhotoIdsRef.current.has(f.resume.photoId))
        ? { ...f, status: "QUEUED", attempt: 1, issue: undefined } : f
    );
    for (const item of filesRef.current) {
      if (item.status === "QUEUED" && item.resume) reportUploadActivity(item.resume.photoId, true);
    }
    setFiles(filesRef.current);
    wakeQueue();
  };

  const { getRootProps, getInputProps, isDragActive } = useDropzone({ 
    onDrop,
    accept: {
      'image/jpeg': ['.jpg', '.jpeg'],
      'image/png': ['.png'],
      'image/webp': ['.webp']
    }
  });

  return (
    <div id="upload-photos" className="scroll-mt-4 rounded-lg border border-gray-200 bg-white p-4 shadow sm:p-6">
      <h2 className="mb-2 text-xl font-semibold text-gray-900">Upload photos</h2>
      <p className="mb-4 text-sm text-gray-600">Keep this page open until uploads finish. 100% transferred does not mean READY: check <a href="#processing-heading" className="font-medium text-blue-700 underline">Photo processing</a> to see which photos clients can view.</p>
      
      <div 
        {...getRootProps({ role: "button", "aria-label": "Choose photos" })}
        className={`cursor-pointer rounded-lg border-2 border-dashed p-5 text-center transition-colors focus-visible:ring-2 focus-visible:ring-blue-500 sm:p-8 ${
          isDragActive ? 'border-blue-500 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
        }`}
      >
        <input {...getInputProps()} />
        <UploadCloud className="mx-auto h-12 w-12 text-gray-400 mb-3" />
        <p className="font-medium text-blue-700">Choose photos</p>
        <p className="mt-1 text-sm text-gray-600">Or drop JPEG, PNG or WebP photos here · up to 50 MB each</p>
      </div>
      {hasRejectedFiles && (
        <p role="alert" className="mt-2 text-sm text-red-700">Some files could not be added. Select JPEG, PNG, or WebP images.</p>
      )}

      {totalSelected > 0 && (
        <div className="mt-8 space-y-6">
          <div className="bg-gray-50 p-4 rounded-lg border border-gray-200 sticky top-0 z-10 shadow-sm">
            <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h3 className="font-medium text-gray-900">Upload Progress</h3>
                <p className="text-sm text-gray-500">
                  {uploadedCount} / {totalSelected} uploaded • {(totalBytesUploaded / 1024 / 1024).toFixed(1)}MB / {(totalBytesSelected / 1024 / 1024).toFixed(1)}MB
                </p>
              </div>
              <div className="text-right text-sm">
                <div className="text-gray-600">Uploading: {uploadingCount}</div>
                {retryingCount > 0 && <div className="text-amber-700">Retrying: {retryingCount}</div>}
                {failedCount > 0 && <div className="text-red-600 font-medium">Failed: {failedCount}</div>}
                {skippedCount > 0 && <div className="text-orange-600 font-medium">Skipped Duplicates: {skippedCount}</div>}
              </div>
            </div>
            
            <div className="w-full bg-gray-200 rounded-full h-2.5 overflow-hidden">
              <div 
                className="bg-blue-600 h-2.5 transition-all duration-300 ease-out" 
                style={{ width: `${overallProgress}%` }}
              ></div>
            </div>

            {retryableFailedCount > 0 && (
              <button 
                onClick={handleRetry}
                className="mt-4 flex items-center text-sm text-white bg-red-600 hover:bg-red-700 px-4 py-2 rounded-md font-medium shadow-sm transition-colors"
              >
                <RefreshCw className="w-4 h-4 mr-2" />
                Retry {retryableFailedCount} Failed Uploads
              </button>
            )}
          </div>

          <div className="border border-gray-200 rounded-lg overflow-hidden max-h-[600px] overflow-y-auto">
            <ul className="divide-y divide-gray-200">
              {files.map(f => (
                <li key={f.id} className="p-4 flex items-center justify-between hover:bg-gray-50 transition-colors">
                  <div className="flex items-center space-x-3 min-w-0">
                    <ImageIcon className="w-5 h-5 text-gray-400 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-900 truncate" title={f.file.name}>{f.file.name}</p>
                      <p className="text-xs text-gray-500">{(f.file.size / 1024 / 1024).toFixed(2)} MB</p>
                      {f.status !== "UPLOADED" && f.status !== "DUPLICATE/SKIPPED" && (
                        <p className="text-xs text-gray-500">Upload attempt {f.attempt}/{MAX_UPLOAD_ATTEMPTS}</p>
                      )}
                      {f.status === "FAILED" && f.issue && (
                        <div role="alert" className="mt-1 text-xs text-red-700">
                          <p className="font-medium">{f.issue.message}</p>
                          <p>{f.issue.action}</p>
                        </div>
                      )}
                    </div>
                  </div>
                  
                  <div className="ml-2 flex shrink-0 items-center justify-end gap-2 sm:ml-4 sm:w-32">
                    {(f.status === "REGISTERING" || f.status === "UPLOADING" || f.status === "VERIFYING") && (
                      <div className="flex items-center text-blue-600 text-sm">
                        <Loader2 className="w-4 h-4 mr-2 animate-spin flex-shrink-0" />
                        <span className="w-12 text-right">
                          {f.status === "REGISTERING" ? "Preparing" : f.status === "VERIFYING" ? "Verify" : `${f.progress}%`}
                        </span>
                      </div>
                    )}
                    {f.status === "RETRYING" && (
                      <span className="text-xs text-amber-700">{`Retrying ${f.attempt + 1}/${MAX_UPLOAD_ATTEMPTS}`}</span>
                    )}
                    {f.status === "UPLOADED" && (
                      <div className="flex items-center gap-1 text-green-700 text-xs font-medium" title="Original uploaded and verified; processing is separate">
                        <CheckCircle className="h-4 w-4 shrink-0" /> Original uploaded
                      </div>
                    )}
                    {f.status === "DUPLICATE/SKIPPED" && (
                      <div className="flex items-center text-orange-600 text-sm font-medium" title="Skipped (Already exists)">
                        <AlertCircle className="w-5 h-5" />
                      </div>
                    )}
                    {f.status === "FAILED" && (
                      <div className="flex items-center text-red-600 text-sm font-medium" aria-hidden="true">
                        <XCircle className="w-5 h-5" />
                      </div>
                    )}
                    {f.status === "QUEUED" && (
                      <div className="text-gray-400 text-sm font-medium">
                        Queued
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
