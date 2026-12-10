"use client";

import { useState, useEffect, useSyncExternalStore } from "react";
import {
  Globe,
  EyeOff,
  Copy,
  Check,
  ExternalLink,
  Loader2,
  MessageCircle,
  Download,
  QrCode,
} from "lucide-react";
import QRCode from "qrcode";
import { togglePublishEvent } from "./actions";

interface PublishToggleProps {
  eventId: string;
  isPublished: boolean;
  publicId: string;
  eventName: string;
  clientName?: string;
  isExpired: boolean;
  isBlocked: boolean;
  hasReadyPhotos: boolean;
  isPasswordProtected: boolean;
}

const emptySubscribe = () => () => {};

export default function PublishToggle({
  eventId,
  isPublished,
  publicId,
  eventName,
  clientName,
  isExpired,
  isBlocked,
  hasReadyPhotos,
  isPasswordProtected,
}: PublishToggleProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const origin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => ""
  );

  const canShare = isPublished && !isExpired && !isBlocked;
  const canToggle = !isBlocked && (isPublished || (!isExpired && hasReadyPhotos));
  const publicUrl = origin ? `${origin}/gallery/${publicId}` : "";

  // Generate high-resolution QR code encoding public gallery URL
  useEffect(() => {
    if (!canShare || !publicUrl) return;
    let active = true;
    QRCode.toDataURL(publicUrl, {
      width: 400,
      margin: 2,
      color: {
        dark: "#111827",
        light: "#ffffff",
      },
      errorCorrectionLevel: "M",
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch((err) => console.error("Error generating QR code:", err));

    return () => {
      active = false;
    };
  }, [canShare, publicUrl]);

  const handleToggle = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    setCopyStatus("idle");
    const targetStatus = isPublished ? "DRAFT" : "PUBLISHED";

    try {
      const res = await togglePublishEvent(eventId, targetStatus);
      if (!res.success) setErrorMessage(res.message);
    } catch {
      setErrorMessage("Couldn’t change gallery visibility. Refresh the event and try again.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!canShare || !publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  };

  const clientGreeting =
    clientName && clientName.trim() ? `Hi ${clientName.trim()}` : "Hi";
  const whatsappMessage = `${clientGreeting}, your photos for "${eventName}" are ready to view! Check them out here: ${publicUrl}${isPasswordProtected ? " I’ll send the gallery password separately." : ""}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(whatsappMessage)}`;
  const qrFileName = `gallery-qr-${eventName.toLowerCase().replace(/[^a-z0-9_-]/g, "-")}-${publicId.slice(0, 8)}.png`;

  return (
    <section aria-label="Gallery visibility and sharing" className="rounded-lg border border-gray-200 bg-white p-4 shadow sm:p-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div>
            <span className="text-xs font-semibold uppercase tracking-wider text-gray-500">
              Gallery Visibility
            </span>
            <div className="flex items-center space-x-2">
              <span
                id="gallery-status-badge"
                role="status"
                className={`font-semibold text-base ${canShare ? "text-green-700" : "text-gray-800"}`}
              >
                {isBlocked ? "Blocked" : isExpired ? "Expired" : isPublished ? "Published" : "Draft"}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center space-x-3">
          <button
            id="toggle-publish-button"
            type="button"
            disabled={isLoading || !canToggle}
            onClick={handleToggle}
            className={`inline-flex items-center px-4 py-2 border text-sm font-medium rounded-md shadow-sm transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 ${
              isPublished
                ? "border-gray-300 text-gray-700 bg-white hover:bg-gray-50 focus:ring-red-500"
                : "border-transparent text-white bg-green-600 hover:bg-green-700 focus:ring-green-500"
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {isLoading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Updating...
              </>
            ) : isPublished ? (
              <>
                <EyeOff className="w-4 h-4 mr-2 text-gray-500" />
                Unpublish Gallery
              </>
            ) : (
              <>
                <Globe className="w-4 h-4 mr-2" />
                Publish Gallery
              </>
            )}
          </button>
        </div>
      </div>

      {errorMessage && (
        <div role="alert" className="mt-3 text-sm text-red-700">
          {errorMessage}
        </div>
      )}

      {!isBlocked && isExpired && <p className="mt-3 text-sm text-rose-800">Clients can’t open this gallery. Edit the expiry date to make it available again{isPublished ? "." : ", then publish it."}</p>}
      {!isBlocked && !isExpired && !isPublished && (
        <p id="unpublished-warning-banner" className="mt-3 text-sm text-gray-700">
          {hasReadyPhotos ? "Check your gallery preview before publishing. Only ready photos will appear." : "Upload photos and wait for at least one to be ready before publishing."}
        </p>
      )}
      {!isBlocked && !isExpired && <p className="mt-3 text-sm text-gray-700">
        {isPasswordProtected
          ? "Password protected. Clients need the link or QR code and the password to view and download originals. Send the password separately."
          : `${isPublished ? "Anyone" : "Once published, anyone"} with the link or QR code can view and download originals without signing in. Share only with your client’s consent.`}
        {isPublished && " Unpublishing disables the gallery link. Already issued photo links can work briefly, and downloads can’t be recalled."}
      </p>}

      {canShare && publicUrl && (
        <div className="mt-4 pt-4 border-t border-gray-100 space-y-4">
          <div>
            <label
                htmlFor="public-gallery-url-input"
                className="block text-xs font-semibold uppercase tracking-wider text-gray-600"
              >
                Client Gallery Link
            </label>

            {/* URL Input & Direct Copy */}
            <div className="mt-1.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                id="public-gallery-url-input"
                type="text"
                readOnly
                value={publicUrl}
                className="min-w-0 flex-1 text-sm font-mono bg-gray-50 border border-gray-300 text-gray-800 rounded-md px-3 py-2 select-all focus:outline-none focus:ring-2 focus:ring-blue-500"
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
              />
              <button
                id="copy-gallery-link-btn"
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors"
                title="Copy client gallery link"
              >
                {copyStatus === "copied" ? (
                  <>
                    <Check className="w-4 h-4 mr-1.5 text-green-600" />
                    <span className="text-green-600 font-semibold">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 mr-1.5 text-gray-500" />
                    <span>Copy Link</span>
                  </>
                )}
              </button>
            </div>
            <p role="status" className={copyStatus === "failed" ? "mt-2 text-sm text-gray-700" : "sr-only"}>
              {copyStatus === "failed" ? "Couldn’t copy automatically. Select and copy the link above." : copyStatus === "copied" ? "Gallery link copied." : ""}
            </p>
          </div>

          {/* Quick Sharing Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              id="whatsapp-share-btn"
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center px-4 py-2 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-emerald-600 hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-emerald-500 transition-colors"
              title="Share prefilled client message via WhatsApp"
            >
              <MessageCircle className="w-4 h-4 mr-2" />
              <span>Share via WhatsApp</span>
            </a>

            <a
              id="view-public-gallery-link"
              href={`/gallery/${publicId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center px-4 py-2 border border-gray-300 shadow-sm text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors"
              title="Open public gallery in a new tab"
            >
              <ExternalLink className="w-4 h-4 mr-2 text-gray-500" />
              <span>Open Gallery</span>
            </a>
          </div>

          {/* QR Code Section */}
          <div id="qr-code-section" className="pt-4 border-t border-gray-100">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
              {qrDataUrl ? (
                <div className="p-2 bg-white rounded-lg border border-gray-200 shadow-sm flex-shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    id="gallery-qr-code-image"
                    src={qrDataUrl}
                    alt={`QR Code for ${eventName}`}
                    className="w-36 h-36 sm:w-40 sm:h-40 object-contain rounded"
                  />
                </div>
              ) : (
                <div className="w-36 h-36 sm:w-40 sm:h-40 bg-gray-100 rounded-lg animate-pulse flex items-center justify-center text-gray-400">
                  <QrCode className="w-8 h-8" />
                </div>
              )}

              <div className="flex flex-col justify-center text-center sm:text-left space-y-2 flex-1">
                <div>
                  <h4 className="text-sm font-semibold text-gray-900 flex items-center justify-center sm:justify-start gap-1.5">
                    <QrCode className="w-4 h-4 text-gray-600" />
                    Event QR Code
                  </h4>
                  <p className="mt-1 text-xs text-gray-500 max-w-md">
                    Clients and guests can scan this QR code directly from their mobile camera to open the gallery. Download the image to print on welcome boards, event flyers, or table cards.
                  </p>
                </div>

                {qrDataUrl && (
                  <div className="pt-1">
                    <a
                      id="download-qr-btn"
                      href={qrDataUrl}
                      download={qrFileName}
                      className="inline-flex items-center justify-center px-3.5 py-2 border border-gray-300 shadow-sm text-xs font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 transition-colors"
                      title="Download high-resolution QR code PNG"
                    >
                      <Download className="w-4 h-4 mr-1.5 text-gray-500" />
                      Download QR Code (PNG)
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
