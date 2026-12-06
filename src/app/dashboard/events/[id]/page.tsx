import { dispatchProcessingTick } from "@/lib/processing-dispatch";
import { reconcileEventCountersForRead } from "@/lib/event-counters";
import { safeProcessingError } from "@/lib/processing-status";
import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Calendar, User as UserIcon, Clock, ShieldAlert } from "lucide-react";
import BulkUploader from "./BulkUploader";
import ProcessingDriver from "./ProcessingDriver";
import GalleryGrid from "./GalleryGrid";
import PublishToggle from "./PublishToggle";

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
          originalKey: true,
          processingAttempts: true,
          processingLeaseExpiresAt: true,
          processingError: true,
          updatedAt: true,
        },
      },
    },
  });

  // Authorization check: Does the event exist and belong to the current user?
  if (!event || event.photographerId !== account.id) {
    notFound(); // Important: we return 404 to avoid leaking existence of other users' events
  }

  const counters = await reconcileEventCountersForRead(id, account.id);
  if (!counters) notFound();
  Object.assign(event, counters);
  if (!event.isBlocked) await dispatchProcessingTick(id);
  // Request-scoped RSC data: auth above consumes request headers. A serialized
  // observation time keeps initial client hydration deterministic at lease boundaries.
  // eslint-disable-next-line react-hooks/purity
  const initialObservedAt = Date.now();

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <Link href="/dashboard" className="mr-4 text-gray-500 hover:text-gray-700">
            <ArrowLeft className="h-6 w-6" />
          </Link>
          <h1 className="text-3xl font-bold text-gray-900">{event.name}</h1>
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
        initialStatus={event.status as "DRAFT" | "PUBLISHED"}
        publicId={event.publicId}
        eventName={event.name}
        clientName={event.clientName}
        expiryDate={event.expiryDate ? event.expiryDate.toISOString() : null}
        isBlocked={event.isBlocked}
        blockedReason={event.blockedReason}
      />

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-200">
          <h3 className="text-lg leading-6 font-medium text-gray-900">Event Details</h3>
        </div>
        <div className="px-6 py-5">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-8 sm:grid-cols-2">
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <UserIcon className="h-4 w-4 mr-2" /> Client Name
              </dt>
              <dd className="mt-1 text-sm text-gray-900">{event.clientName}</dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <Calendar className="h-4 w-4 mr-2" /> Event Date
              </dt>
              <dd className="mt-1 text-sm text-gray-900">{event.date.toLocaleDateString()}</dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500 flex items-center">
                <Clock className="h-4 w-4 mr-2" /> Gallery Expiry
              </dt>
              <dd className="mt-1 text-sm text-gray-900">
                {event.expiryDate
                  ? `${event.expiryDate.toLocaleDateString()}${
                      new Date() > new Date(event.expiryDate) ? " (Expired)" : ""
                    }`
                  : "No expiration"}
              </dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500">Administrative Status</dt>
              <dd className="mt-1 text-sm text-gray-900">
                {event.isBlocked ? (
                  <span className="text-red-600 font-semibold">Blocked</span>
                ) : (
                  <span className="text-green-600 font-semibold">Normal (Unblocked)</span>
                )}
              </dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500">Internal ID</dt>
              <dd className="mt-1 text-sm text-gray-900 font-mono">{event.id}</dd>
            </div>
            <div className="sm:col-span-1">
              <dt className="text-sm font-medium text-gray-500">Public ID</dt>
              <dd className="mt-1 text-sm text-gray-900 font-mono">{event.publicId}</dd>
            </div>
          </dl>
        </div>
      </div>
      
      <ProcessingDriver key={event.id} eventId={event.id} initialBlocked={event.isBlocked} initialObservedAt={initialObservedAt} initialPhotos={event.photos.map((photo) => ({
        id: photo.id, fileName: photo.fileName, status: photo.status, processingAttempts: photo.processingAttempts,
        canCheckUpload: photo.status === "PENDING" && !!photo.originalKey,
        processingError: photo.processingError ? safeProcessingError(photo.processingError, "The previous processing attempt did not finish successfully.") : null,
        processingLeaseExpiresAt: photo.processingLeaseExpiresAt?.toISOString() ?? null,
        updatedAt: photo.updatedAt.toISOString(),
      }))} />

      {!event.isBlocked && (
        <>
          <div className="bg-blue-50 border-l-4 border-blue-400 p-4">
            <div className="flex">
              <div className="ml-3">
                <p className="text-sm text-blue-700">
                  Bulk Photo Uploader is active.
                </p>
              </div>
            </div>
          </div>

          <BulkUploader key={event.id} eventId={event.id} />
        </>
      )}

      <div className="pt-8 border-t border-gray-200">
        <h2 className="text-2xl font-bold text-gray-900 mb-6">Photographer Gallery</h2>
        <GalleryGrid photos={event.photos.map((photo) => ({ id: photo.id, fileName: photo.fileName, status: photo.status,
          thumbKey: photo.thumbKey, webKey: photo.webKey, width: photo.width, height: photo.height }))} eventId={id} />
      </div>
    </div>
  );
}
