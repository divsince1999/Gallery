import { dispatchProcessingTick } from "@/lib/processing-dispatch";
import { matchesReadyPhotoCounters, repairOwnerEventCounters } from "@/lib/event-counters";
import { safeProcessingError } from "@/lib/processing-status";
import { formatEventDate, formatGalleryExpiry } from "@/lib/gallery-dates";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { summarizeOriginalUsage } from "@/lib/upload-quota";
import { eventHasWriterHistory } from "@/lib/event-deletion";
import { notFound } from "next/navigation";
import Link from "next/link";
import { Calendar, User as UserIcon, Clock, ShieldAlert } from "lucide-react";
import BulkUploader from "./BulkUploader";
import ProcessingDriver from "./ProcessingDriver";
import GalleryGrid from "./GalleryGrid";
import PublishToggle from "./PublishToggle";
import UploadUsage from "./UploadUsage";
import EventDeletion from "./EventDeletion";

export const maxDuration = 60;

export default async function EventDetailsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const account = await requireActivePhotographer();
  const { id } = await params;

  const event = await prisma.event.findUnique({
    where: { id },
    include: {
      photos: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          status: true,
          thumbKey: true,
          webKey: true,
          width: true,
          height: true,
          fileName: true,
          fileSize: true,
          originalKey: true,
          processingAttempts: true,
          processingLeaseExpiresAt: true,
          processingError: true,
          updatedAt: true,
          originalSizeBytes: true,
          webSizeBytes: true,
          thumbSizeBytes: true,
        },
      },
    },
  });

  // Authorization check: Does the event exist and belong to the current user?
  if (!event || event.photographerId !== account.id) {
    notFound(); // Important: we return 404 to avoid leaking existence of other users' events
  }

  if (event.deletionRequestedAt) {
    const awaitingWriters = !event.fencedStorageWrites && await eventHasWriterHistory(id);
    return (
      <div className="space-y-4">
        <Link href="/dashboard" className="text-sm font-medium text-blue-700 hover:underline">Back to events</Link>
        <h1 className="break-words text-3xl font-bold text-gray-900">{event.name}</h1>
        <EventDeletion id={id} name={event.name} pendingDeletion awaitingWriters={awaitingWriters} fenced={event.fencedStorageWrites} photoRows={event.photos.length} readyBytes={event.storageBytes.toString()} />
      </div>
    );
  }

  if (!matchesReadyPhotoCounters(event, event.photos)) {
    const counters = await repairOwnerEventCounters(id, account.id);
    if (!counters) notFound();
    Object.assign(event, counters);
  }
  if (!event.isBlocked) await dispatchProcessingTick(id);
  // Request-scoped RSC data: auth above consumes request headers. A serialized
  // observation time keeps initial client hydration deterministic at lease boundaries.
  // eslint-disable-next-line react-hooks/purity
  const initialObservedAt = Date.now();
  const isExpired = Boolean(event.expiryDate && event.expiryDate.getTime() < initialObservedAt);

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dashboard" className="text-sm font-medium text-blue-700 hover:underline">Back to events</Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 text-3xl font-bold text-gray-900 [overflow-wrap:anywhere]">{event.name}</h1>
          {!event.isBlocked && (
            <Link href={`/dashboard/events/${id}/edit`} className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
              Edit event details
            </Link>
          )}
        </div>
      </div>

      {event.isBlocked && (
        <div className="bg-red-50 border-l-4 border-red-500 p-4 rounded-md">
          <div className="flex items-start">
            <ShieldAlert className="h-5 w-5 text-red-600 mt-0.5 mr-3 flex-shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-red-800">
                Event Administratively Blocked
              </h3>
              <p className="mt-1 text-xs text-red-700">
                {event.blockedReason || "This event has been administratively restricted by platform administrators."}
              </p>
              <p className="mt-1 text-xs text-red-600">
                While blocked, this event cannot be published, photos cannot be uploaded or processed, and public gallery access is disabled.
              </p>
            </div>
          </div>
        </div>
      )}

      <PublishToggle
        eventId={event.id}
        isPublished={event.status === "PUBLISHED"}
        publicId={event.publicId}
        eventName={event.name}
        clientName={event.clientName}
        isExpired={isExpired}
        hasReadyPhotos={event.photoCount > 0}
        isPasswordProtected={event.galleryPasswordHash !== null}
        isBlocked={event.isBlocked}
      />

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="p-4 sm:px-6">
          <h2 className="sr-only">Event details</h2>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <UserIcon className="h-4 w-4 mr-2" /> Client Name
              </dt>
              <dd className="mt-1 text-sm text-gray-900 [overflow-wrap:anywhere]">{event.clientName}</dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <Calendar className="h-4 w-4 mr-2" /> Event Date
              </dt>
              <dd className="mt-1 text-sm text-gray-900">{formatEventDate(event.date)}</dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <Clock className="h-4 w-4 mr-2" /> Gallery Expiry
              </dt>
              <dd className="mt-1 text-sm text-gray-900">
                {event.expiryDate
                  ? `${formatGalleryExpiry(event.expiryDate)}${isExpired ? " (expired)" : ""}`
                  : "No scheduled expiry"}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      <UploadUsage usage={summarizeOriginalUsage(event.photos)} />
      {!event.isBlocked && <BulkUploader key={`uploads-${event.id}`} eventId={event.id} />}

      <ProcessingDriver key={`processing-${event.id}`} eventId={event.id} initialBlocked={event.isBlocked} initialObservedAt={initialObservedAt} initialPhotos={event.photos.map((photo) => ({
        id: photo.id, fileName: photo.fileName, status: photo.status, processingAttempts: photo.processingAttempts,
        canCheckUpload: photo.status === "PENDING" && !!photo.originalKey,
        processingError: photo.processingError ? safeProcessingError(photo.processingError, "The previous processing attempt did not finish successfully.") : null,
        processingLeaseExpiresAt: photo.processingLeaseExpiresAt?.toISOString() ?? null,
        updatedAt: photo.updatedAt.toISOString(),
      }))} />

      <div className="pt-8 border-t border-gray-200">
        <h2 className="text-2xl font-bold text-gray-900 mb-6">Gallery preview</h2>
        <GalleryGrid photos={event.photos.map((photo) => ({ id: photo.id, fileName: photo.fileName, status: photo.status,
          thumbKey: photo.thumbKey, webKey: photo.webKey, width: photo.width, height: photo.height }))} eventId={id} />
      </div>
      {!event.isBlocked && <EventDeletion id={id} name={event.name} pendingDeletion={false} fenced={event.fencedStorageWrites} photoRows={event.photos.length} readyBytes={event.storageBytes.toString()} />}
    </div>
  );
}
