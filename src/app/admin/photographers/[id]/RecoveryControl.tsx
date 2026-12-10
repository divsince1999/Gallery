"use client";

import { useState, type FormEvent } from "react";
import { recoveryReasons, RECOVERY_MINUTES } from "@/lib/account-recovery-policy";
import { issueRecoveryAction } from "./recovery-action";

export default function RecoveryControl({ photographerId }: { photographerId: string }) {
  const [reason, setReason] = useState("");
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [issued, setIssued] = useState<{ code: string; expiresAt: string } | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !verified || !reason) return;
    setBusy(true);
    setIssued(null);
    setNotice("");
    setError("");
    try {
      const result = await issueRecoveryAction(photographerId, reason, verified);
      if (result.code && result.expiresAt) {
        setIssued({ code: result.code, expiresAt: result.expiresAt });
        setReason("");
        setVerified(false);
      } else setError(result.error || "Couldn’t issue a recovery code.");
    } catch {
      setError("Couldn’t confirm code issuance. If you try again, any earlier code will stop working.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setNotice("Code copied. Share it only over the verified private channel.");
    } catch {
      setNotice("Clipboard unavailable. Select and copy the code manually.");
    }
  }

  return (
    <section aria-labelledby="recovery-control-title" className="space-y-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
      <h2 id="recovery-control-title" className="text-lg font-semibold text-gray-900">Photographer account recovery</h2>
      <p className="text-sm text-gray-700">Verify the photographer using an established trusted channel before issuing a code. This revokes their account sessions and replaces any earlier code. It does not lift a suspension.</p>
      <form method="post" onSubmit={submit} className="space-y-3">
        <div>
          <label htmlFor="recovery-reason" className="block text-sm font-medium text-gray-900">Recovery reason</label>
          <select id="recovery-reason" required value={reason} onChange={(event) => setReason(event.target.value)} disabled={busy}
            className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm sm:max-w-sm">
            <option value="">Select a non-sensitive reason</option>
            {recoveryReasons.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        <label className="flex max-w-xl items-start gap-2 text-sm text-gray-800">
          <input type="checkbox" required checked={verified} onChange={(event) => setVerified(event.target.checked)} disabled={busy} className="mt-1" />
          I verified this photographer’s identity through a previously established trusted channel.
        </label>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        <button type="submit" disabled={busy || !reason || !verified} className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
          {busy ? "Issuing code…" : "Issue recovery code"}
        </button>
      </form>
      {issued && (
        <div className="space-y-3 rounded-md border border-amber-200 bg-amber-50 p-3">
          <p role="status" className="text-sm font-semibold text-amber-950">Recovery code issued</p>
          <p className="text-sm text-amber-950">Share the recovery page address and the code separately. The code expires at {new Date(issued.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", timeZoneName: "short" })} (within {RECOVERY_MINUTES} minutes). Gallery won’t display it again after you clear it or leave this page.</p>
          <label className="block text-sm font-medium text-gray-900" htmlFor="issued-recovery-code">One-time recovery code</label>
          <input id="issued-recovery-code" value={issued.code} readOnly spellCheck={false} autoComplete="off" onFocus={event => event.target.select()}
            className="w-full rounded-md border border-amber-300 bg-white px-3 py-2 font-mono text-sm" />
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={copy} className="rounded-md border border-amber-300 bg-white px-3 py-2 text-sm">Copy recovery code</button>
            <button type="button" onClick={() => { setIssued(null); setNotice(""); }} className="rounded-md px-3 py-2 text-sm underline">Clear code from screen</button>
          </div>
          {notice && <p role="status" className="text-sm text-amber-950">{notice}</p>}
        </div>
      )}
    </section>
  );
}
