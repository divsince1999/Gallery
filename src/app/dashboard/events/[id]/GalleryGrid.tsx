"use client";

import { useState, useCallback, useEffect } from "react";
import { Dialog, DialogBackdrop, DialogPanel } from "@headlessui/react";
import { X, Image as ImageIcon, ChevronLeft, ChevronRight } from "lucide-react";

type GalleryPhoto = {
  id: string;
  status: string;
  thumbKey: string | null;
  webKey: string | null;
  width: number | null;
  height: number | null;
  fileName: string;
};

export default function GalleryGrid({ photos, eventId }: { photos: GalleryPhoto[]; eventId: string }) {
  const [selectedPhoto, setSelectedPhoto] = useState<GalleryPhoto | null>(null);
  const [visibleCount, setVisibleCount] = useState(120);

  const readyPhotos = photos.filter((p) => p.status === "READY");
  
  
  const selectedIndex = selectedPhoto
    ? readyPhotos.findIndex((p) => p.id === selectedPhoto.id)
    : -1;
  const hasPrev = selectedIndex > 0;
  const hasNext = selectedIndex >= 0 && selectedIndex < readyPhotos.length - 1;

  const handlePrev = useCallback(() => {
    if (hasPrev) {
      setSelectedPhoto(readyPhotos[selectedIndex - 1]);
    }
  }, [hasPrev, readyPhotos, selectedIndex]);

  const handleNext = useCallback(() => {
    if (hasNext) {
      setSelectedPhoto(readyPhotos[selectedIndex + 1]);
    }
  }, [hasNext, readyPhotos, selectedIndex]);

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
    <div className="space-y-6">
      {/* Main Gallery Grid */}
      {readyPhotos.length === 0 ? (
        <div className="bg-white border-2 border-dashed border-gray-300 rounded-lg p-12 text-center">
          <ImageIcon className="mx-auto h-12 w-12 text-gray-400" />
          <h3 className="mt-2 text-sm font-semibold text-gray-900">No ready photos</h3>
          <p className="mt-1 text-sm text-gray-500">
            READY photos appear here after server processing. Check processing status above for uploads, queued, failed or interrupted photos.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
          {readyPhotos.slice(0, visibleCount).map((photo, idx) => (
            <div
              key={photo.id}
              id={`photo-tile-${idx}`}
              className="group relative aspect-square bg-gray-100 rounded-lg overflow-hidden cursor-pointer hover:ring-2 hover:ring-blue-500 transition-all"
              onClick={() => setSelectedPhoto(photo)}
            >
              {photo.thumbKey ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/events/${eventId}/photos/${photo.id}/view?type=thumb`}
                  alt={photo.fileName}
                  className="w-full h-full object-cover"
                  loading="lazy"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-gray-400">
                  <ImageIcon className="w-8 h-8" />
                </div>
              )}
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors pointer-events-none" />
            </div>
          ))}
        </div>
      )}

      {readyPhotos.length > visibleCount && <button type="button" onClick={() => setVisibleCount((count) => count + 120)} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
        Show more READY photos ({Math.min(visibleCount, readyPhotos.length)} of {readyPhotos.length} shown)
      </button>}

      {/* Full Screen Photo Viewer Modal */}
      <Dialog open={!!selectedPhoto} onClose={() => setSelectedPhoto(null)} className="relative z-50">
        <DialogBackdrop className="fixed inset-0 bg-black/90 transition-opacity" />
        <div className="fixed inset-0 flex w-screen items-center justify-center p-4">
          <DialogPanel className="relative flex max-w-7xl w-full h-full max-h-[90vh] flex-col bg-transparent items-center justify-center">
            {/* Close Button */}
            <button
              id="lightbox-close"
              onClick={() => setSelectedPhoto(null)}
              className="absolute top-2 right-2 sm:top-4 sm:right-4 p-2 text-white/70 hover:text-white bg-black/50 hover:bg-black/80 rounded-full transition-colors z-30"
              aria-label="Close viewer"
            >
              <X className="w-6 h-6" />
            </button>

            {/* Previous Button */}
            {hasPrev && (
              <button
                id="lightbox-prev"
                onClick={(e) => {
                  e.stopPropagation();
                  handlePrev();
                }}
                className="absolute left-2 sm:left-4 top-1/2 -translate-y-1/2 p-2 sm:p-3 text-white/70 hover:text-white bg-black/50 hover:bg-black/80 rounded-full transition-colors z-30"
                aria-label="Previous photo"
              >
                <ChevronLeft className="w-6 h-6 sm:w-8 sm:h-8" />
              </button>
            )}

            {/* Next Button */}
            {hasNext && (
              <button
                id="lightbox-next"
                onClick={(e) => {
                  e.stopPropagation();
                  handleNext();
                }}
                className="absolute right-2 sm:right-4 top-1/2 -translate-y-1/2 p-2 sm:p-3 text-white/70 hover:text-white bg-black/50 hover:bg-black/80 rounded-full transition-colors z-30"
                aria-label="Next photo"
              >
                <ChevronRight className="w-6 h-6 sm:w-8 sm:h-8" />
              </button>
            )}

            {/* Photo Viewer */}
            {selectedPhoto && selectedPhoto.webKey && (
              <div className="relative w-full h-full flex items-center justify-center p-4 sm:p-8">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  id="lightbox-image"
                  src={`/api/events/${eventId}/photos/${selectedPhoto.id}/view?type=web`}
                  alt={selectedPhoto.fileName}
                  className="max-w-full max-h-full object-contain"
                />
              </div>
            )}

            {/* Counter */}
            {selectedIndex >= 0 && (
              <div
                id="lightbox-counter"
                className="absolute bottom-2 sm:bottom-4 left-1/2 -translate-x-1/2 px-3 py-1 bg-black/60 text-white/80 text-xs sm:text-sm rounded-full pointer-events-none"
              >
                {selectedIndex + 1} / {readyPhotos.length}
              </div>
            )}
          </DialogPanel>
        </div>
      </Dialog>
    </div>
  );
}
