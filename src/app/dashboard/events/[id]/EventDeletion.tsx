"use client";

import { Dialog, DialogPanel, DialogTitle, Description } from "@headlessui/react";
import { useRef, useState } from "react";
import { deleteEventAction } from "./deletion-action";

const messages = {
  confirmation: "Type DELETE to confirm permanent deletion.",
  restricted: "This event can’t be deleted from this account.",
  writers: "Storage writes may still be able to complete. Gallery keeps the event and its slot until settlement can be verified.",
  more: "A storage batch was verified. Run the next cleanup batch to continue.",
  retry: "Cleanup hasn’t been verified. No slot was released. Try again.",
};

export default function EventDeletion({ id, name, pendingDeletion, awaitingWriters = false, fenced = false, photoRows, readyBytes }: {
  id: string; name: string; pendingDeletion: boolean; awaitingWriters?: boolean; fenced?: boolean; photoRows: number; readyBytes: string;
}) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const busy = useRef(false);

  async function run(text: string) {
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setMessage("");
    try {
      const outcome = await deleteEventAction(id, text);
      setMessage(messages[outcome]);
      if (outcome !== "confirmation" && outcome !== "restricted") setOpen(false);
    } catch {
      setMessage(messages.retry);
    } finally {
      busy.current = false;
      setWorking(false);
    }
  }

  const details = <p className="text-sm text-gray-700">{photoRows} registered photos · {readyBytes} bytes of READY photo storage</p>;
  return (
    <section aria-labelledby="event-deletion-heading" className="space-y-3 rounded-lg border border-red-200 bg-white p-4 sm:p-6">
      <h2 id="event-deletion-heading" className="text-lg font-semibold text-gray-900">{pendingDeletion ? "Deletion pending" : "Permanent deletion"}</h2>
      {details}
      <p className="text-sm text-gray-700">{pendingDeletion
        ? "The gallery is unavailable and new writes are blocked. This event still counts toward your allowance until cleanup is verified."
        : "Unlike unpublishing, deletion cannot be undone. The event slot is released only after verified storage cleanup."}</p>
      {awaitingWriters && !message && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">{messages.writers}</p>}
      {message && !open && <p role="status" className="rounded-md bg-amber-50 p-3 text-sm text-amber-950">{message}</p>}
      {pendingDeletion ? (
        <button type="button" disabled={working} onClick={() => void run("")} className="rounded-md border px-4 py-2 text-sm font-medium text-gray-800 disabled:opacity-60">
          {working ? "Checking cleanup…" : "Retry cleanup"}
        </button>
      ) : (
        <button type="button" disabled={working} onClick={() => { setConfirmation(""); setMessage(""); setOpen(true); }}
          className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-800 hover:bg-red-50 disabled:opacity-60">Delete event permanently</button>
      )}

      <Dialog open={open && !pendingDeletion} onClose={() => { if (!busy.current) setOpen(false); }} className="relative z-50">
        <div className="fixed inset-0 bg-black/50" aria-hidden="true" />
        <div className="fixed inset-0 overflow-y-auto p-4">
          <div className="flex min-h-full items-center justify-center">
            <DialogPanel className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl sm:p-6">
              <DialogTitle className="break-words text-xl font-semibold text-gray-900">Delete {name}?</DialogTitle>
              <Description className="text-sm text-gray-700">This is irreversible. The gallery will close immediately. Photos and the event are removed only after storage writes are settled and cleanup is verified.</Description>
              {fenced && <p className="text-sm text-gray-700">Empty markers will remain in storage to prevent earlier writes from restoring photos.</p>}
              {details}
              <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (confirmation === "DELETE") void run(confirmation); }}>
                <label className="block text-sm font-medium text-gray-900">Type DELETE to confirm
                  <input value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={working} autoComplete="off"
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2" />
                </label>
                {message && <p role="alert" className="text-sm text-red-800">{message}</p>}
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" disabled={working} onClick={() => setOpen(false)} className="rounded-md border px-4 py-2 text-sm">Cancel</button>
                  <button type="submit" disabled={working || confirmation !== "DELETE"} className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                    {working ? "Requesting deletion…" : "Confirm permanent deletion"}
                  </button>
                </div>
              </form>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
