import { reconcileEventCountersForRead } from "@/lib/event-counters";
import { safeProcessingError } from "@/lib/processing-status";
import { requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { parsePaginationParams } from "@/lib/pagination";
import { notFound } from "next/navigation";
import Link from "next/link";
import EventBlockControl from "./EventBlockControl";
import {
  ArrowLeft,
  Calendar,
  ShieldAlert,
  HardDrive,
  Image as ImageIcon,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
} from "lucide-react";

function formatBytes(bytes: bigint | number): string {
  const b = typeof bytes === "bigint" ? Number(bytes) : bytes;
  if (!b || b === 0) return "0 MB";
  const mb = b / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(2)} MB`;
}

export default async function AdminEventDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const rawParams = await searchParams;
  const { page, limit, skip } = parsePaginationParams(rawParams, 48, 96);

  const [event, totalPhotos, auditLogs] = await Promise.all([
    prisma.event.findUnique({
      where: { id },
      include: {
        photographer: {
          select: {
            id: true,
            email: true,
            name: true,
            status: true,
          },
        },
        photos: {
          skip,
          take: limit,
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            fileName: true,
            fileSize: true,
            mimeType: true,
            status: true,
            thumbKey: true,
            webKey: true,
            width: true,
            height: true,
            processingAttempts: true,
            processingError: true,
            createdAt: true,
          },
        },
      },
    }),
    prisma.photo.count({ where: { eventId: id } }),
    prisma.auditLog.findMany({
      where: { targetType: "EVENT", targetId: id },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  if (!event) {
    notFound();
  }

  if (event.deletionRequestedAt) return (
    <div className="space-y-4">
      <Link href="/admin/events" className="text-sm font-medium text-blue-700 hover:underline">Back to events</Link>
      <h1 className="break-words text-2xl font-bold text-gray-900">{event.name}</h1>
      <p className="rounded-md bg-amber-50 p-4 text-sm text-amber-950">Deletion pending. Publication, storage access and unblocking are disabled. The event still occupies its owner’s slot.</p>
    </div>
  );

  const counters = await reconcileEventCountersForRead(id);
  if (!counters) notFound();
  Object.assign(event, counters);

  const totalPages = Math.ceil(totalPhotos / limit) || 1;

  return (
    <div className="space-y-6">
      {/* Back Link */}
      <div>
        <Link
          href="/admin/events"
          className="inline-flex items-center text-xs font-semibold text-slate-500 hover:text-slate-800 transition"
        >
          <ArrowLeft className="h-4 w-4 mr-1" /> Back to Global Events Catalog
        </Link>
      </div>

      {/* Event Header Card */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
        <div className="flex items-start space-x-4">
          <div className="h-14 w-14 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-600 border border-emerald-100">
            <Calendar className="h-7 w-7" />
          </div>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-gray-900">{event.name}</h1>
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs font-semibold ${
                  event.status === "PUBLISHED" ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-700"
                }`}
              >
                {event.status}
              </span>
              {event.isBlocked && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
                  <ShieldAlert className="h-3 w-3 mr-1" />
                  BLOCKED
                </span>
              )}
            </div>

            <div className="flex items-center space-x-3 text-xs text-gray-500 mt-2">
              <span>Client: {event.clientName}</span>
              <span>·</span>
              <span>Date: {event.date.toLocaleDateString()}</span>
              <span>·</span>
              <span>
                Owner:{" "}
                <Link
                  href={`/admin/photographers/${event.photographer.id}`}
                  className="font-medium text-blue-600 hover:underline"
                >
                  {event.photographer.email}
                </Link>
              </span>
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div>
          <EventBlockControl
            eventId={event.id}
            eventName={event.name}
            isBlocked={event.isBlocked}
          />
        </div>
      </div>

      {/* Administrative Blocking Alert */}
      {event.isBlocked && (
        <div className="bg-rose-50 border-l-4 border-rose-500 p-4 rounded-r-xl">
          <div className="flex items-start">
            <AlertTriangle className="h-5 w-5 text-rose-500 mr-3 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-rose-800">Event is Administratively Blocked</h3>
              <p className="text-xs text-rose-700 mt-1">
                <strong>Blocking Reason:</strong> {event.blockedReason || "No explicit reason recorded"}
              </p>
              {event.blockedAt && (
                <p className="text-xs text-rose-600 mt-0.5 font-mono">
                  Blocked at: {event.blockedAt.toISOString()}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Metrics & Public Link Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-5">
        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between text-gray-500">
            <span className="text-xs font-medium uppercase tracking-wider">Ready Photos</span>
            <ImageIcon className="h-4 w-4 text-purple-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 mt-2">{event.photoCount}</p>
        </div>

        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between text-gray-500">
            <span className="text-xs font-medium uppercase tracking-wider">READY photo storage</span>
            <HardDrive className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 mt-2">{formatBytes(event.storageBytes)}</p>
          <p className="mt-1 text-xs text-gray-600">Originals and derivatives of ready photos only</p>
        </div>

        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm sm:col-span-2">
          <span className="text-xs font-medium uppercase tracking-wider text-gray-500">Public Gallery Access</span>
          <div className="flex items-center justify-between mt-2">
            <div className="truncate pr-2">
              <span className="text-xs font-mono text-gray-700">/gallery/{event.publicId}</span>
              <p className="text-[11px] text-gray-400 mt-0.5">
                {event.isBlocked
                  ? "Currently returns 404 (Administratively Blocked)"
                  : event.status !== "PUBLISHED"
                  ? "Currently returns 404 (Unpublished Draft)"
                  : "Live and accessible"}
              </p>
            </div>
            {!event.isBlocked && event.status === "PUBLISHED" && (
              <a
                href={`/gallery/${event.publicId}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 hover:bg-gray-50"
              >
                Open Gallery <ExternalLink className="h-3 w-3 ml-1" />
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Paginated Photo Inspection Grid */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
          <h2 className="text-base font-bold text-gray-900">
            Photo Assets ({totalPhotos} total, page {page} of {totalPages})
          </h2>
        </div>

        {event.photos.length === 0 ? (
          <div className="p-12 text-center text-sm text-gray-500">
            No photo records found for this event.
          </div>
        ) : (
          <div className="p-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
            {event.photos.map((photo) => (
              <div
                key={photo.id}
                className="group relative bg-gray-50 rounded-xl overflow-hidden border border-gray-200 flex flex-col"
              >
                <div className="aspect-square bg-gray-200 relative overflow-hidden flex items-center justify-center">
                  {photo.thumbKey && photo.status === "READY" ? (
                    <a
                      href={`/api/admin/events/${event.id}/photos/${photo.id}/view?type=web`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full h-full block cursor-pointer"
                      title="Inspect full-size photo"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`/api/admin/events/${event.id}/photos/${photo.id}/view?type=thumb`}
                        alt={photo.fileName}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        loading="lazy"
                      />
                    </a>
                  ) : (
                    <ImageIcon className="h-8 w-8 text-gray-400" />
                  )}
                  <div className="absolute top-1.5 right-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        photo.status === "READY"
                          ? "bg-emerald-600 text-white"
                          : photo.status === "FAILED"
                          ? "bg-rose-600 text-white"
                          : photo.status === "PROCESSING"
                          ? "bg-purple-600 text-white"
                          : "bg-gray-700 text-white"
                      }`}
                    >
                      {photo.status}
                    </span>
                  </div>
                </div>

                <div className="p-2.5 text-xs">
                  <p className="font-semibold text-gray-900 truncate" title={photo.fileName}>
                    {photo.fileName}
                  </p>
                  <p className="text-[11px] text-gray-500 mt-0.5">
                    {formatBytes(photo.fileSize)}
                    {photo.width && photo.height ? ` · ${photo.width}x${photo.height}` : ""}
                  </p>
                  {photo.processingError && (
                    <p className="text-[10px] text-rose-600 mt-1 truncate" title={safeProcessingError(photo.processingError)}>
                      Err: {safeProcessingError(photo.processingError)}
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Bounded Pagination Controls */}
        <div className="px-6 py-4 border-t border-gray-200 flex items-center justify-between text-xs text-gray-500">
          <span>
            Page <strong className="text-gray-900">{page}</strong> of <strong className="text-gray-900">{totalPages}</strong> (
            {totalPhotos} photos)
          </span>

          <div className="flex items-center space-x-2">
            {page > 1 ? (
              <Link
                href={`/admin/events/${event.id}?page=${page - 1}&limit=${limit}`}
                className="px-3 py-1.5 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 flex items-center font-medium"
              >
                <ChevronLeft className="h-3 w-3 mr-1" /> Previous
              </Link>
            ) : (
              <span className="px-3 py-1.5 border border-gray-200 rounded-lg text-gray-300 flex items-center cursor-not-allowed">
                <ChevronLeft className="h-3 w-3 mr-1" /> Previous
              </span>
            )}

            {page < totalPages ? (
              <Link
                href={`/admin/events/${event.id}?page=${page + 1}&limit=${limit}`}
                className="px-3 py-1.5 border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 flex items-center font-medium"
              >
                Next <ChevronRight className="h-3 w-3 ml-1" />
              </Link>
            ) : (
              <span className="px-3 py-1.5 border border-gray-200 rounded-lg text-gray-300 flex items-center cursor-not-allowed">
                Next <ChevronRight className="h-3 w-3 ml-1" />
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Event Administrative Audit History */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-bold text-gray-900">Administrative History ({auditLogs.length})</h2>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No administrative operations recorded for this event.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Timestamp</th>
                  <th className="px-6 py-3 text-left">Actor</th>
                  <th className="px-6 py-3 text-left">Action</th>
                  <th className="px-6 py-3 text-left">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-6 py-3.5 whitespace-nowrap text-xs text-gray-500 font-mono">
                      {log.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap text-xs font-medium text-gray-900">
                      {log.actorEmail}
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap">
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-slate-100 text-slate-800">
                        {log.action}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-xs text-gray-600">{log.reason || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
