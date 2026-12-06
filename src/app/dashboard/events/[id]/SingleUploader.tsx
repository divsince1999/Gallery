"use client";

import { useEffect, useRef, useState } from "react";
import { finalUploadIssue, MAX_UPLOAD_ATTEMPTS, runUploadAttempt, uploadRetryDelay,
  type UploadIssue, type UploadResume, type UploadStage } from "./upload-retry";

export default function SingleUploader({ eventId }: { eventId: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<UploadStage | "idle" | "retrying" | "success" | "error">("idle");
  const [errorIssue, setErrorIssue] = useState<UploadIssue | null>(null);
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);
  const resume = useRef<UploadResume | undefined>(undefined);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      if (retryTimer.current !== null) clearTimeout(retryTimer.current);
      retryTimer.current = null;
      busy.current = false;
    };
  }, []);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!busy.current && e.target.files?.length) {
      resume.current = undefined;
      setFile(e.target.files[0]);
      setStatus("idle");
      setErrorIssue(null);
      setAttempt(0);
    }
  };

  const handleUpload = () => {
    const signal = lifetime.current?.signal;
    const canStart = status === "idle" || (status === "error" && errorIssue?.canRetry);
    if (!file || !signal || signal.aborted || busy.current || !canStart) return;
    busy.current = true;
    setErrorIssue(null);

    async function run(cycleFile: File, cycleSignal: AbortSignal, currentAttempt: number) {
      if (cycleSignal.aborted) return;
      setAttempt(currentAttempt);
      const result = await runUploadAttempt({
        eventId, file: cycleFile, signal: cycleSignal, resume: resume.current, onStage: setStatus,
      });
      if (cycleSignal.aborted || result.kind === "cancelled") return;
      if (result.kind === "complete") {
        resume.current = undefined;
        busy.current = false;
        if (result.duplicate) {
          setStatus("error");
          setErrorIssue({ message: "This file already exists in the event.", action: "Select a different file.", canRetry: false });
        } else {
          setStatus("success");
        }
        return;
      }
      resume.current = result.resume;
      const delay = result.retryable ? uploadRetryDelay(currentAttempt, result.retryNotBefore) : undefined;
      if (delay === undefined) {
        busy.current = false;
        setStatus("error");
        setErrorIssue(finalUploadIssue(result));
        return;
      }
      setStatus("retrying");
      retryTimer.current = setTimeout(() => {
        retryTimer.current = null;
        void run(cycleFile, cycleSignal, currentAttempt + 1);
      }, delay);
    }
    return run(file, signal, 1);
  };

  return (
    <div className="mt-8 bg-white p-6 rounded-lg shadow border border-gray-200">
      <h3 className="text-lg font-medium text-gray-900 mb-4">
        Test Single Photo Upload (Foundation)
      </h3>

      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            Select an image
          </label>
          <input
            type="file"
            accept="image/jpeg, image/png, image/webp"
            onChange={handleFileChange}
            disabled={status !== "idle" && status !== "error" && status !== "success"}
            className="block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100"
          />
        </div>

        {file && (
          <div className="text-sm text-gray-600">
            Selected: <span className="font-medium">{file.name}</span> (
            {(file.size / 1024 / 1024).toFixed(2)} MB)
          </div>
        )}

        {attempt > 0 && status !== "success" && (
          <p className="text-xs text-gray-500">Upload attempt {attempt}/{MAX_UPLOAD_ATTEMPTS}</p>
        )}

        {status === "error" && errorIssue && (
          <div role="alert" className="text-sm text-red-700 bg-red-50 p-3 rounded">
            <p className="font-medium">{errorIssue.message}</p>
            <p>{errorIssue.action}</p>
          </div>
        )}

        {status === "success" && (
          <div className="text-sm text-green-600 bg-green-50 p-3 rounded">
            Successfully uploaded and verified!
          </div>
        )}

        <button
          onClick={handleUpload}
          disabled={!file || (status !== "idle" && (status !== "error" || !errorIssue?.canRetry))}
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 disabled:bg-gray-300 disabled:cursor-not-allowed"
        >
          {status === "idle" && "Upload to R2"}
          {status === "REGISTERING" && "Requesting URL..."}
          {status === "UPLOADING" && "Uploading to R2..."}
          {status === "VERIFYING" && "Verifying Upload..."}
          {status === "retrying" && `Retrying ${attempt + 1}/${MAX_UPLOAD_ATTEMPTS}...`}
          {status === "success" && "Upload Complete"}
          {status === "error" && (errorIssue?.canRetry ? "Retry Upload" : "Upload unavailable")}
        </button>
      </div>
    </div>
  );
}
