"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";

const inputClass = "mt-1 block w-full min-w-0 rounded-md border border-gray-300 px-3 py-2 text-gray-900 shadow-sm focus:border-blue-500 focus:ring-blue-500 sm:text-sm";

type Details = { name: string; clientName: string; date: Date; expiryDate: Date | null; isPasswordProtected: boolean };

export default function EventForm({ action, event, backTo }: {
  action: (formData: FormData) => Promise<{ error?: string } | void>;
  event?: Details;
  backTo: string;
}) {
  const [mode, setMode] = useState(event && !event.isPasswordProtected ? "link" : "password");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [pending, startTransition] = useTransition();

  function selectMode(value: "link" | "password") {
    setMode(value);
    setPassword("");
    setVisible(false);
    setConfirmed(false);
    setError("");
  }

  function generatePassword() {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    setPassword(btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_"));
    setVisible(true);
  }

  function submit(submission: FormEvent<HTMLFormElement>) {
    submission.preventDefault();
    if (pending) return;
    setError("");
    const values = new FormData(submission.currentTarget);
    startTransition(async () => {
      try {
        const result = await action(values);
        if (result?.error) setError(result.error);
      } catch {
        setError("Couldn’t save this event. Check your connection and try again.");
      }
    });
  }

  return (
    <form method="post" onSubmit={submit} className="space-y-5 rounded-lg bg-white p-4 shadow sm:p-6">
      <div>
        <label htmlFor="name" className="block text-sm font-medium text-gray-700">Event Name</label>
        <input id="name" name="name" required pattern=".*\S.*" defaultValue={event?.name}
          placeholder="e.g. Aarav & Meera’s wedding" className={inputClass} />
      </div>
      <div>
        <label htmlFor="clientName" className="block text-sm font-medium text-gray-700">Client Name</label>
        <input id="clientName" name="clientName" required pattern=".*\S.*" defaultValue={event?.clientName}
          placeholder="e.g. Aarav & Meera" className={inputClass} aria-describedby="client-name-help" />
        <p id="client-name-help" className="mt-1 text-sm text-gray-600">This name appears in the gallery and your WhatsApp message.</p>
      </div>
      <div>
        <label htmlFor="date" className="block text-sm font-medium text-gray-700">Event Date</label>
        <input id="date" name="date" type="date" required defaultValue={event?.date.toISOString().slice(0, 10)}
          className={inputClass} />
      </div>
      <div>
        <label htmlFor="expiryDate" className="block text-sm font-medium text-gray-700">
          Gallery Expiry Date <span className="font-normal">(optional)</span>
        </label>
        <input id="expiryDate" name="expiryDate" type="date" defaultValue={event?.expiryDate?.toISOString().slice(0, 10)}
          className={inputClass} aria-describedby="gallery-expiry-help" />
        <p id="gallery-expiry-help" className="mt-1 text-sm text-gray-600">
          A new expiry date cuts off access at 5:30 am IST on that date. Leave it blank for no scheduled expiry. Expiry does not delete your photos.
        </p>
      </div>
      <fieldset className="min-w-0 space-y-3 rounded-lg border border-gray-300 p-3 sm:p-4">
        <legend className="px-1 text-base font-semibold text-gray-900">Gallery Access</legend>
        <label className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-gray-50">
          <input type="radio" name="galleryAccessMode" value="password" checked={mode === "password"}
            onChange={() => selectMode("password")} className="mt-1 shrink-0 accent-blue-600" />
          <span>
            <span className="block text-sm font-medium text-gray-900">Password protected</span>
            <span className="block text-sm text-gray-600">Recommended. Clients need both the gallery link and password. No account is required.</span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-gray-50">
          <input type="radio" name="galleryAccessMode" value="link" checked={mode === "link"}
            onChange={() => selectMode("link")} className="mt-1 shrink-0 accent-blue-600" />
          <span>
            <span className="block text-sm font-medium text-gray-900">Anyone with the link</span>
            <span className="block text-sm text-gray-600">Anyone who receives the link can view and download originals without a password.</span>
          </span>
        </label>
        {mode === "password" && (
          <div className="space-y-2 px-2">
            <label htmlFor="event-gallery-password" className="block text-sm font-medium text-gray-900">
              {event?.isPasswordProtected ? "New gallery password (optional)" : "Gallery password"}
            </label>
            <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-stretch">
              <div className="flex w-full min-w-0 items-center rounded-md border border-gray-300 shadow-sm focus-within:ring-2 focus-within:ring-blue-500 sm:w-auto sm:flex-1">
                <input id="event-gallery-password" name="galleryPassword" type={visible ? "text" : "password"}
                  value={password} onChange={(input) => setPassword(input.target.value)} required={!event?.isPasswordProtected}
                  minLength={10} maxLength={72} autoComplete="new-password" autoCapitalize="none" spellCheck={false}
                  aria-describedby="event-gallery-password-help" className="min-h-11 min-w-0 flex-1 px-3 text-sm text-gray-900 outline-none" />
                <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? "Hide password" : "Show password"}
                  className="grid size-11 shrink-0 place-items-center rounded-md text-gray-700 hover:bg-gray-50">
                  {visible ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                </button>
              </div>
              <button type="button" onClick={generatePassword} className="inline-flex min-h-11 items-center gap-2 rounded-md border border-gray-300 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">
                <KeyRound className="size-4" aria-hidden="true" /> Generate password
              </button>
            </div>
            <p id="event-gallery-password-help" className="text-sm text-gray-600">
              {event?.isPasswordProtected ? "Leave blank to keep the current password. If you replace it, clients need the new password to reopen the gallery. " : "Use at least 10 characters (up to 72 UTF-8 bytes). "}
              Save the password somewhere safe and send it separately from the link.
            </p>
          </div>
        )}
        {mode === "link" && event?.isPasswordProtected && (
          <label className="flex gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-950">
            <input type="checkbox" name="confirmGalleryLinkAccess" value="yes" required checked={confirmed}
              onChange={(input) => setConfirmed(input.target.checked)} className="mt-0.5 shrink-0 accent-blue-600" />
            I understand that switching off protection lets anyone with the existing link view and download photos once the gallery is published.
          </label>
        )}
      </fieldset>
      {error && <p role="alert" className="rounded-md bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      <div className="flex flex-wrap justify-end gap-3">
        <Link href={backTo} className="rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">Cancel</Link>
        <button type="submit" disabled={pending} className="rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60">
          {pending ? (event ? "Saving changes…" : "Creating event…") : event ? "Save changes" : "Create Event"}
        </button>
      </div>
    </form>
  );
}
