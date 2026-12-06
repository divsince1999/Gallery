"use client";

import { useState } from "react";
import { blockEventAction, unblockEventAction } from "@/app/admin/actions";
import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import {
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  X,
  Info,
} from "lucide-react";
import { useRouter } from "next/navigation";

interface EventBlockControlProps {
  eventId: string;
  eventName: string;
  isBlocked: boolean;
}

export default function EventBlockControl({
  eventId,
  eventName,
  isBlocked,
}: EventBlockControlProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [actionType, setActionType] = useState<"BLOCK" | "UNBLOCK">("BLOCK");
  const [reason, setReason] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const openModal = (type: "BLOCK" | "UNBLOCK") => {
    setActionType(type);
    setReason("");
    setErrorMessage(null);
    setIsOpen(true);
  };

  const closeModal = () => {
    if (isLoading) return;
    setIsOpen(false);
    setErrorMessage(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmed = reason.trim();
    if (trimmed.length < 5 || trimmed.length > 500) {
      setErrorMessage("Administrative reason must be between 5 and 500 characters.");
      return;
    }

    setIsLoading(true);

    try {
      const result =
        actionType === "BLOCK"
          ? await blockEventAction(eventId, trimmed)
          : await unblockEventAction(eventId, trimmed);

      if (result.error) {
        setErrorMessage(result.error);
        setIsLoading(false);
      } else {
        setIsLoading(false);
        setIsOpen(false);
        router.refresh();
      }
    } catch {
      setErrorMessage("Network error occurred while submitting administrative action.");
      setIsLoading(false);
    }
  };

  return (
    <>
      <div>
        {!isBlocked ? (
          <button
            type="button"
            onClick={() => openModal("BLOCK")}
            className="inline-flex items-center px-4 py-2 border border-transparent rounded-lg text-sm font-semibold shadow-sm text-white bg-rose-600 hover:bg-rose-700 focus:ring-2 focus:ring-rose-500 transition"
          >
            <ShieldAlert className="h-4 w-4 mr-2" />
            Administratively Block Event
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openModal("UNBLOCK")}
            className="inline-flex items-center px-4 py-2 border border-transparent rounded-lg text-sm font-semibold shadow-sm text-white bg-emerald-600 hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-500 transition"
          >
            <CheckCircle2 className="h-4 w-4 mr-2" />
            Unblock Event
          </button>
        )}
      </div>

      {/* Confirmation & Reason Modal */}
      <Dialog open={isOpen} onClose={closeModal} className="relative z-50">
        <DialogBackdrop className="fixed inset-0 bg-black/60 transition-opacity" />

        <div className="fixed inset-0 z-10 w-screen overflow-y-auto">
          <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
            <DialogPanel className="relative transform overflow-hidden rounded-2xl bg-white text-left shadow-2xl transition-all sm:my-8 sm:w-full sm:max-w-xl p-6">
              <div className="flex items-center justify-between pb-4 border-b border-gray-100">
                <div className="flex items-center space-x-2">
                  {actionType === "BLOCK" ? (
                    <div className="p-2 rounded-full bg-rose-100 text-rose-700">
                      <ShieldAlert className="h-5 w-5" />
                    </div>
                  ) : (
                    <div className="p-2 rounded-full bg-emerald-100 text-emerald-700">
                      <CheckCircle2 className="h-5 w-5" />
                    </div>
                  )}
                  <h3 className="text-lg font-bold text-gray-900">
                    {actionType === "BLOCK" ? "Confirm Administrative Event Block" : "Confirm Event Unblock"}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={closeModal}
                  disabled={isLoading}
                  className="text-gray-400 hover:text-gray-600 p-1 rounded-lg"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="mt-4 space-y-4">
                <div className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs text-slate-800">
                  <p>
                    <strong>Target Event:</strong> {eventName} (ID: {eventId})
                  </p>
                </div>

                {actionType === "BLOCK" ? (
                  <div className="space-y-3 text-xs leading-relaxed">
                    <div className="bg-rose-50 border border-rose-200 p-3.5 rounded-lg text-rose-800 space-y-1">
                      <div className="font-bold flex items-center">
                        <AlertTriangle className="h-4 w-4 mr-1 text-rose-600" />
                        IMMEDIATE APPLICATION RESTRICTIONS:
                      </div>
                      <ul className="list-disc list-inside space-y-0.5 text-rose-700">
                        <li>The public client gallery (/gallery/[id]) will return 404 immediately.</li>
                        <li>New original photo download URLs cannot be generated.</li>
                        <li>New photo upload URLs cannot be generated.</li>
                        <li>Verification, claiming, and finalization for photos are blocked.</li>
                      </ul>
                    </div>

                    <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-lg text-amber-900 space-y-1">
                      <div className="font-bold flex items-center">
                        <Info className="h-4 w-4 mr-1 text-amber-700" />
                        STORAGE & CONCURRENCY LIMITATIONS:
                      </div>
                      <ul className="list-disc list-inside space-y-1 text-amber-800">
                        <li>
                          <strong>In-Flight Uploads:</strong> Presigned upload PUT URLs issued in the last 15 minutes may finish in R2, but verification will reject them. Raw originals remain in private R2 under PENDING status and require manual storage cleanup.
                        </li>
                        <li>
                          <strong>Worker Derivative Race:</strong> Derivatives uploaded immediately prior to finalization rejection will be deleted on a best-effort basis, but edge CDN caches are not purged.
                        </li>
                      </ul>
                    </div>
                  </div>
                ) : (
                  <div className="bg-emerald-50 border border-emerald-200 p-3.5 rounded-lg text-xs text-emerald-800">
                    <p className="font-bold">UNBLOCK CONSEQUENCES:</p>
                    <p className="mt-1">
                      Administrative blocking restrictions will be lifted. The event will return to its underlying status (PUBLISHED or DRAFT).
                    </p>
                  </div>
                )}

                {errorMessage && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                    {errorMessage}
                  </div>
                )}

                <div>
                  <label htmlFor="blockReason" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Administrative Reason (Mandatory, 5–500 chars)
                  </label>
                  <textarea
                    id="blockReason"
                    rows={4}
                    required
                    minLength={5}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={
                      actionType === "BLOCK"
                        ? "State the compliance, copyright, or operational reason for blocking this event..."
                        : "State the reason for unblocking this event..."
                    }
                    className="w-full p-3 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 placeholder-gray-400"
                  />
                  <div className="flex justify-between text-xs text-gray-400 mt-1">
                    <span>Minimum 5 characters</span>
                    <span>{reason.trim().length} / 500</span>
                  </div>
                </div>

                <div className="pt-3 border-t border-gray-100 flex items-center justify-end space-x-3">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={closeModal}
                    className="px-4 py-2 border border-gray-300 rounded-lg text-sm font-medium text-gray-700 bg-white hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isLoading || reason.trim().length < 5}
                    className={`inline-flex items-center px-4 py-2 border border-transparent rounded-lg text-sm font-semibold text-white shadow-sm transition ${
                      actionType === "BLOCK"
                        ? "bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300"
                        : "bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300"
                    }`}
                  >
                    {isLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    {actionType === "BLOCK" ? "Confirm Administrative Block" : "Confirm Unblock"}
                  </button>
                </div>
              </form>
            </DialogPanel>
          </div>
        </div>
      </Dialog>
    </>
  );
}

