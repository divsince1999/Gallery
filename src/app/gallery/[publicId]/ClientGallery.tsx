"use client";

import { useState, useCallback, useEffect, useSyncExternalStore } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import Link from "next/link";
import { formatEventDate, formatGalleryExpiry } from "@/lib/gallery-dates";
import { demoGalleryPath } from "@/lib/demo-gallery";
import {
  X,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Calendar,
  Clock,
  User,
  Download,
  Share2,
  Copy,
  Check,
  MessageCircle,
  LockKeyhole,
} from "lucide-react";
import QRCode from "qrcode";

export type ClientPhoto = {
  id: string;
  hasThumbnail: boolean;
  hasPreview: boolean;
  fileName: string;
};

export type ClientBrandKit = {
  studioName: string;
  logoUrl: string | null;
  primaryColor: string;
  accentColor: string | null;
} | null;

export type ClientEvent = {
  name: string;
  clientName: string;
  date: string;
  expiryDate: string | null;
};

type ClientGalleryProps = {
  event: ClientEvent;
  brandKit: ClientBrandKit;
  photos: ClientPhoto[];
} & (
  | { demo: true; publicId?: never; isPasswordProtected?: never }
  | { demo?: false; publicId: string; isPasswordProtected: boolean }
);

const emptySubscribe = () => () => {};

function PhotoPreview({ photo, source }: { photo: ClientPhoto; source: string }) {
  const [status, setStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [attempt, setAttempt] = useState(0);

  if (!photo.hasPreview) return <p className="px-4 text-center text-sm text-neutral-200">No preview is available. You can still download the original.</p>;

  return (
    <div className="relative flex h-full w-full select-none items-center justify-center p-2 sm:p-6">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        key={attempt}
        id="client-lightbox-image"
        src={attempt ? `${source}${source.includes("?") ? "&" : "?"}retry=${attempt}` : source}
        alt={photo.fileName}
        onLoad={() => setStatus("loaded")}
        onError={() => setStatus("error")}
        className={`max-h-full max-w-full object-contain drop-shadow-2xl ${status === "loaded" ? "" : "invisible"}`}
      />
      {status === "loading" && <p role="status" className="absolute text-sm text-neutral-200">Loading photo…</p>}
      {status === "error" && (
        <div className="absolute space-y-2 px-14 text-center text-sm text-neutral-200">
          <p role="alert">This preview couldn’t be loaded.</p>
          <button type="button" onClick={() => { setStatus("loading"); setAttempt((value) => value + 1); }}
            className="min-h-11 rounded-md border border-neutral-500 px-3 font-medium text-white hover:bg-neutral-800">
            Retry preview
          </button>
        </div>
      )}
    </div>
  );
}

export default function ClientGallery({
  demo,
  publicId,
  isPasswordProtected,
  event,
  brandKit,
  photos,
}: ClientGalleryProps) {
  const [selectedPhoto, setSelectedPhoto] = useState<ClientPhoto | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [clientQrDataUrl, setClientQrDataUrl] = useState<string | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [locking, setLocking] = useState(false);
  const [lockError, setLockError] = useState(false);
  useEffect(() => {
    if (!isPasswordProtected) return;
    // Do not restore a captured protected page without making a fresh request.
    const onHide = (event: PageTransitionEvent) => {
      if (event.persisted) document.body.style.visibility = "hidden";
    };
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [isPasswordProtected]);

  async function lockGallery() {
    if (!publicId) return;
    setLocking(true);
    setLockError(false);
    try {
      const response = await fetch(`/api/gallery/${publicId}/access`, { method: "DELETE", cache: "no-store" });
      if (!response.ok) throw new Error("Lock failed");
      window.location.replace(`/gallery/${publicId}`);
    } catch {
      setLockError(true);
      setLocking(false);
    }
  }

  const origin = useSyncExternalStore(
    emptySubscribe,
    () => window.location.origin,
    () => ""
  );

  const shareUrl = origin ? `${origin}${demo ? demoGalleryPath : `/gallery/${publicId}`}` : "";

  function photoUrl(photoId: string, purpose: "thumb" | "web" | "download") {
    return demo ? `/demo-gallery/${photoId}.${purpose === "thumb" ? "webp" : "jpg"}`
      : `/api/gallery/${publicId}/photos/${photoId}/${purpose === "download" ? "download" : `view?type=${purpose}`}`;
  }

  useEffect(() => {
    if (!isShareModalOpen || !shareUrl) return;
    let active = true;
    QRCode.toDataURL(shareUrl, {
      width: 360,
      margin: 2,
      color: {
        dark: "#111827",
        light: "#ffffff",
      },
      errorCorrectionLevel: "M",
    })
      .then((qr) => {
        if (active) setClientQrDataUrl(qr);
      })
      .catch((err) => console.error("Error generating client QR:", err));

    return () => {
      active = false;
    };
  }, [isShareModalOpen, shareUrl]);

  const handleCopyShareUrl = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyFailed(false);
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 2000);
    } catch {
      setCopiedShare(false);
      setCopyFailed(true);
    }
  };

  const studioName = brandKit?.studioName || "Studio Gallery";
  const primaryColor = brandKit?.primaryColor || "#1e293b";

  const selectedIndex = selectedPhoto
    ? photos.findIndex((p) => p.id === selectedPhoto.id)
    : -1;
  const hasPrev = selectedIndex > 0;
  const hasNext = selectedIndex >= 0 && selectedIndex < photos.length - 1;

  const handlePrev = useCallback(() => {
    if (hasPrev) {
      setSelectedPhoto(photos[selectedIndex - 1]);
    }
  }, [hasPrev, photos, selectedIndex]);

  const handleNext = useCallback(() => {
    if (hasNext) {
      setSelectedPhoto(photos[selectedIndex + 1]);
    }
  }, [hasNext, photos, selectedIndex]);

  useEffect(() => {
    if (!selectedPhoto) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") handlePrev();
      if (e.key === "ArrowRight") handleNext();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedPhoto, handlePrev, handleNext]);

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col font-sans selection:bg-neutral-800">
      {demo && (
        <div className="border-b border-neutral-800 bg-neutral-900 px-4 py-3 text-sm text-neutral-200">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-5 gap-y-2 sm:px-2 lg:px-4">
            <p><strong>Sample gallery.</strong> These photographs are synthetic. Studios can require a password for their own galleries.</p>
            <Link href="/" className="shrink-0 font-medium text-amber-200 underline underline-offset-4 hover:text-white">Back to Gallery</Link>
          </div>
        </div>
      )}
      {/* Brand Accent Top Line */}
      <div
        className="flex h-1.5 w-full shrink-0 justify-end"
        style={{ backgroundColor: primaryColor }}
      >
        {brandKit?.accentColor && <span className="w-1/4" style={{ backgroundColor: brandKit.accentColor }} />}
      </div>

      {/* Branded Header */}
      <header className="border-b border-neutral-900 bg-neutral-950/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center space-x-3">
            {brandKit?.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={brandKit.logoUrl}
                alt={studioName}
                className="h-10 w-auto object-contain max-w-[140px]"
              />
            ) : (
              <div
                className="h-9 w-9 rounded-lg flex items-center justify-center font-bold text-white text-sm shadow-inner"
                style={{ backgroundColor: primaryColor }}
              >
                {studioName.charAt(0).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <span className="text-xs uppercase tracking-widest text-neutral-400 font-medium block">
                {studioName}
              </span>
              <h1 className="text-lg sm:text-xl font-semibold text-white tracking-tight">
                {event.name}
              </h1>
            </div>
          </div>

          {/* Event Metadata Badges */}
          <div className="flex items-center flex-wrap gap-2 sm:gap-3 text-xs text-neutral-400">
            <span className="inline-flex min-w-0 items-center px-2.5 py-1 rounded-full bg-neutral-900 border border-neutral-800">
              <User className="w-3.5 h-3.5 mr-1.5 shrink-0 text-neutral-400" />
              <span className="[overflow-wrap:anywhere]">{event.clientName}</span>
            </span>
            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-neutral-900 border border-neutral-800">
              <Calendar className="w-3.5 h-3.5 mr-1.5 text-neutral-400" />
              {formatEventDate(event.date)}
            </span>
            <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-neutral-900 border border-neutral-800 font-medium text-neutral-300">
              {photos.length} {photos.length === 1 ? "Photo" : "Photos"}
            </span>
            <button
              id="client-share-button"
              type="button"
              onClick={() => setIsShareModalOpen(true)}
              className="inline-flex min-h-10 items-center px-3 py-1 rounded-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs font-medium border border-neutral-700 transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-neutral-500"
              title="Share this gallery"
            >
              <Share2 className="w-3.5 h-3.5 mr-1.5 text-neutral-400" />
              Share
            </button>
            {isPasswordProtected && <button type="button" onClick={lockGallery} disabled={locking}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-neutral-700 bg-neutral-800 px-3 font-medium text-neutral-100 hover:bg-neutral-700 disabled:opacity-60">
              <LockKeyhole className="size-4" aria-hidden="true" /> {locking ? "Locking…" : "Lock gallery"}
            </button>}
            {lockError && <p role="alert" className="text-rose-300">Couldn’t lock this gallery. Please try again.</p>}
          </div>
        </div>
      </header>

      {/* Main Gallery Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {event.expiryDate && (
          <p className="mb-5 flex items-start gap-2 text-sm text-neutral-300">
            <Clock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>View and download until {formatGalleryExpiry(event.expiryDate)}.</span>
          </p>
        )}
        {photos.length === 0 ? (
          <div className="border border-dashed border-neutral-800 rounded-2xl p-16 text-center max-w-md mx-auto my-12 bg-neutral-900/30">
            <ImageIcon className="mx-auto h-12 w-12 text-neutral-600 mb-3" />
            <h2 className="text-base font-medium text-neutral-300">
              No photos available
            </h2>
            <p className="mt-1.5 text-sm text-neutral-400">
              Your photographer hasn’t added any photos you can view yet. Check back later or contact them for an update.
            </p>
          </div>
        ) : (
          <div
            id="public-gallery-grid"
            className={`grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4 lg:gap-5 ${demo ? "" : "lg:grid-cols-5"}`}
          >
            {photos.map((photo, idx) => (
              <div
                key={photo.id}
                id={`public-photo-tile-${idx}`}
                className="group relative aspect-square overflow-hidden rounded-xl bg-neutral-900 ring-1 ring-neutral-800/80 hover:ring-2 hover:ring-neutral-400 focus-within:ring-2 focus-within:ring-neutral-300"
              >
                <button type="button" onClick={() => setSelectedPhoto(photo)} aria-label={`Open ${photo.fileName}`}
                  className="block h-full w-full cursor-pointer">
                {photo.hasThumbnail ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={photoUrl(photo.id, "thumb")}
                    alt=""
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-neutral-600">
                    <ImageIcon className="w-8 h-8" />
                  </div>
                )}
                </button>
                <a
                  id={`tile-download-${idx}`}
                  href={photoUrl(photo.id, "download")}
                  download
                  className="absolute bottom-2 right-2 z-10 flex size-11 items-center justify-center rounded-lg bg-black/75 text-white shadow-md backdrop-blur-sm transition-opacity hover:bg-black pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100"
                  aria-label={`Download original photo ${photo.fileName}`}
                  title="Download original photo"
                >
                  <Download className="w-4 h-4" />
                </a>

                {/* Subtle Hover Veil */}
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors pointer-events-none" />
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Lightbox Viewer */}
      <Dialog
        open={!!selectedPhoto}
        onClose={() => setSelectedPhoto(null)}
        className="relative z-50"
      >
        <DialogBackdrop className="fixed inset-0 bg-black/95 backdrop-blur-sm transition-opacity" />
        <div className="fixed inset-0 flex w-screen items-center justify-center p-2 sm:p-6">
          <DialogPanel className="relative flex h-full max-h-[92dvh] w-full max-w-7xl flex-col items-center justify-center bg-transparent">
            <DialogTitle className="sr-only">Photo viewer</DialogTitle>
            <div className="absolute right-2 top-2 z-30 flex gap-2 sm:right-4 sm:top-4">
              {selectedPhoto && (
                <a
                  id="client-lightbox-download"
                  href={photoUrl(selectedPhoto.id, "download")}
                  download
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-neutral-900/90 px-4 text-sm font-medium text-white hover:bg-neutral-800"
                  aria-label="Download original photo"
                >
                  <Download className="size-5" aria-hidden="true" /> Download original
                </a>
              )}
              <button
                id="client-lightbox-close"
                type="button"
                data-autofocus
                onClick={() => setSelectedPhoto(null)}
                className="grid size-11 place-items-center rounded-full bg-neutral-900/90 text-white hover:bg-neutral-800"
                aria-label="Close viewer"
              >
                <X className="size-6" aria-hidden="true" />
              </button>
            </div>

            {/* Previous Button */}
            {hasPrev && (
              <button
                id="client-lightbox-prev"
                onClick={(e) => {
                  e.stopPropagation();
                  handlePrev();
                }}
                className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 grid size-11 place-items-center text-white bg-neutral-900/90 hover:bg-neutral-800 rounded-full transition-colors z-30"
                aria-label="Previous photo"
              >
                <ChevronLeft className="w-6 h-6 sm:w-8 sm:h-8" />
              </button>
            )}

            {/* Next Button */}
            {hasNext && (
              <button
                id="client-lightbox-next"
                onClick={(e) => {
                  e.stopPropagation();
                  handleNext();
                }}
                className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 grid size-11 place-items-center text-white bg-neutral-900/90 hover:bg-neutral-800 rounded-full transition-colors z-30"
                aria-label="Next photo"
              >
                <ChevronRight className="w-6 h-6 sm:w-8 sm:h-8" />
              </button>
            )}

            {selectedPhoto && <PhotoPreview key={selectedPhoto.id} photo={selectedPhoto} source={photoUrl(selectedPhoto.id, "web")} />}

            {/* Image Counter */}
            {selectedIndex >= 0 && (
              <div
                id="client-lightbox-counter"
                role="status"
                aria-label={`Photo ${selectedIndex + 1} of ${photos.length}`}
                className="absolute bottom-3 sm:bottom-6 left-1/2 -translate-x-1/2 px-3.5 py-1.5 bg-black/70 backdrop-blur-md text-white/90 text-xs sm:text-sm font-medium rounded-full pointer-events-none border border-white/10"
              >
                {selectedIndex + 1} / {photos.length}
              </div>
            )}
          </DialogPanel>
        </div>
      </Dialog>

      {/* Share Modal for Clients & Visitors */}
      <Dialog
        open={isShareModalOpen}
        onClose={() => setIsShareModalOpen(false)}
        className="relative z-50"
      >
        <DialogBackdrop className="fixed inset-0 bg-black/80 backdrop-blur-sm transition-opacity" />
        <div className="fixed inset-0 flex w-screen items-center justify-center p-4">
          <DialogPanel className="max-h-[90dvh] w-full max-w-sm space-y-4 overflow-y-auto rounded-2xl border border-neutral-800 bg-neutral-900 p-6 text-neutral-100 shadow-2xl">
            <div className="flex items-center justify-between">
              <DialogTitle className="text-base font-semibold text-white">Share gallery</DialogTitle>
              <button
                id="client-share-modal-close"
                type="button"
                onClick={() => setIsShareModalOpen(false)}
                className="grid size-11 place-items-center rounded-lg text-neutral-300 hover:text-white"
                aria-label="Close sharing"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-neutral-400">
              {isPasswordProtected ? "Recipients also need the gallery password. Send it separately from the link." : <>
                Anyone with this link can view photos in &ldquo;{event.name}&rdquo; and download originals.
              </>}
            </p>

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                id="client-copy-link-btn"
                type="button"
                onClick={handleCopyShareUrl}
                className="flex-1 inline-flex items-center justify-center px-3.5 py-2 bg-neutral-800 hover:bg-neutral-700 text-white rounded-lg text-xs font-medium border border-neutral-700 transition-colors"
              >
                {copiedShare ? (
                  <>
                    <Check className="w-4 h-4 mr-1.5 text-green-400" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 mr-1.5 text-neutral-400" />
                    Copy Link
                  </>
                )}
              </button>

              <a
                id="client-whatsapp-share-btn"
                href={`https://wa.me/?text=${encodeURIComponent(
                  `Check out the photo gallery for "${event.name}": ${shareUrl}`
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 inline-flex items-center justify-center px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-medium transition-colors"
              >
                <MessageCircle className="w-4 h-4 mr-1.5" />
                WhatsApp
              </a>
            </div>

            {copyFailed && (
              <div>
                <label htmlFor="client-gallery-copy-fallback" role="status" className="text-sm text-neutral-300">Couldn’t copy automatically. Select and copy this link.</label>
                <input id="client-gallery-copy-fallback" readOnly value={shareUrl} onFocus={(e) => e.currentTarget.select()}
                  className="mt-2 w-full rounded-md border border-neutral-600 px-2 py-2 text-sm text-white" />
              </div>
            )}

            {/* QR Code */}
            {clientQrDataUrl && (
              <div className="pt-3 border-t border-neutral-800 flex flex-col items-center text-center space-y-2">
                <div className="p-2.5 bg-white rounded-xl shadow-md">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    id="client-qr-image"
                    src={clientQrDataUrl}
                    alt={`QR Code for ${event.name}`}
                    className="w-32 h-32 object-contain"
                  />
                </div>
                <p className="text-[11px] text-neutral-400">
                  Scan with a phone camera to open on mobile
                </p>
              </div>
            )}
          </DialogPanel>
        </div>
      </Dialog>

      {/* Clean Footer */}
      <footer className="border-t border-neutral-900 py-6 text-center text-xs text-neutral-500">
        <p>
          {demo ? "Synthetic photographs for the Gallery demo." : <>Photographs &copy; {new Date().getFullYear()} {studioName}. All rights reserved.</>}
        </p>
      </footer>
    </div>
  );
}
