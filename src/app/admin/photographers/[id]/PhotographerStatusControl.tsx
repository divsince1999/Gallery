"use client";

import { useState } from "react";
import {
  suspendPhotographerAction,
  reactivatePhotographerAction,
} from "@/app/admin/actions";
import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import {
  AlertTriangle,
  CheckCircle,
  Loader2,
  X,
  ShieldAlert,
} from "lucide-react";
import { useRouter } from "next/navigation";

interface PhotographerStatusControlProps {
  photographerId: string;
  email: string;
  currentStatus: "ACTIVE" | "SUSPENDED";
  isSelf: boolean;
}

export default function PhotographerStatusControl({
  photographerId,
  email,
  currentStatus,
  isSelf,
}: PhotographerStatusControlProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [actionType, setActionType] = useState<"SUSPEND" | "REACTIVATE">("SUSPEND");
  const [reason, setReason] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const openModal = (type: "SUSPEND" | "REACTIVATE") => {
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
        actionType === "SUSPEND"
          ? await suspendPhotographerAction(photographerId, trimmed)
          : await reactivatePhotographerAction(photographerId, trimmed);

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
      <div className="flex items-center space-x-3">
        {currentStatus === "ACTIVE" ? (
          <button
            type="button"
            disabled={isSelf}
            onClick={() => openModal("SUSPEND")}
            className={`inline-flex items-center px-4 py-2 border rounded-lg text-sm font-semibold shadow-sm transition ${
              isSelf
                ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed"
                : "bg-rose-600 text-white border-transparent hover:bg-rose-700 focus:ring-2 focus:ring-rose-500"
            }`}
            title={isSelf ? "You cannot suspend your own administrator account" : "Suspend photographer account"}
          >
            <AlertTriangle className="h-4 w-4 mr-2" />
            Suspend Account
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openModal("REACTIVATE")}
            className="inline-flex items-center px-4 py-2 border border-transparent rounded-lg text-sm font-semibold shadow-sm text-white bg-emerald-600 hover:bg-emerald-700 focus:ring-2 focus:ring-emerald-500 transition"
          >
            <CheckCircle className="h-4 w-4 mr-2" />
            Reactivate Account
          </button>
        )}
      </div>

      {isSelf && currentStatus === "ACTIVE" && (
        <p className="text-xs text-gray-500 mt-2">
          Self-suspension is prevented by platform security policy.
        </p>
      )}

      {/* Confirmation & Reason Modal */}
      <Dialog open={isOpen} onClose={closeModal} className="relative z-50">
        <DialogBackdrop className="fixed inset-0 bg-black/60 transition-opacity" />

        <div className="fixed inset-0 z-10 w-screen overflow-y-auto">
          <div className="flex min-h-full items-end justify-center p-4 text-center sm:items-center sm:p-0">
            <DialogPanel className="relative transform overflow-hidden rounded-2xl bg-white text-left shadow-2xl transition-all sm:my-8 sm:w-full sm:max-w-lg p-6">
              <div className="flex items-center justify-between pb-4 border-b border-gray-100">
                <div className="flex items-center space-x-2">
                  {actionType === "SUSPEND" ? (
                    <div className="p-2 rounded-full bg-rose-100 text-rose-700">
                      <ShieldAlert className="h-5 w-5" />
                    </div>
                  ) : (
                    <div className="p-2 rounded-full bg-emerald-100 text-emerald-700">
                      <CheckCircle className="h-5 w-5" />
                    </div>
                  )}
                  <h3 className="text-lg font-bold text-gray-900">
                    {actionType === "SUSPEND" ? "Suspend Photographer Account" : "Reactivate Photographer Account"}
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
                <div className="bg-slate-50 p-3.5 rounded-lg border border-slate-200 text-xs text-slate-700 space-y-1">
                  <p>
                    <strong>Target Photographer:</strong> {email}
                  </p>
                  {actionType === "SUSPEND" ? (
                    <p className="text-rose-700">
                      <strong>Consequences:</strong> The photographer will be redirected to the suspension notice page on next request. All public galleries and original download links will return 404. No existing photos or R2 objects are deleted.
                    </p>
                  ) : (
                    <p className="text-emerald-700">
                      <strong>Consequences:</strong> Photographer login and dashboard access will be restored. Note: Any individually blocked events will remain strictly blocked.
                    </p>
                  )}
                </div>

                {errorMessage && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700">
                    {errorMessage}
                  </div>
                )}

                <div>
                  <label htmlFor="reason" className="block text-xs font-bold text-gray-700 uppercase tracking-wider mb-1">
                    Administrative Reason (Mandatory, 5–500 chars)
                  </label>
                  <textarea
                    id="reason"
                    rows={4}
                    required
                    minLength={5}
                    maxLength={500}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder={
                      actionType === "SUSPEND"
                        ? "State the operational or compliance reason for suspending this account..."
                        : "State the reason for account reactivation..."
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
                      actionType === "SUSPEND"
                        ? "bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300"
                        : "bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300"
                    }`}
                  >
                    {isLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    {actionType === "SUSPEND" ? "Confirm Suspension" : "Confirm Reactivation"}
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

