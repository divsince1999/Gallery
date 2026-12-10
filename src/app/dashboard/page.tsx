import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { formatEventDate } from "@/lib/gallery-dates";
import { retainedEventLimit } from "@/lib/photographer-pilot";
import Link from "next/link";
import { Plus, Calendar, User as UserIcon, ShieldAlert } from "lucide-react";
import RetainedEventUsage from "./RetainedEventUsage";
import GettingStarted from "./GettingStarted";

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ deleted?: string }> }) {
  const account = await requireActivePhotographer();
  const { deleted } = await searchParams;

  // Fetch only the events belonging to the authenticated photographer
  const events = await prisma.event.findMany({
    where: {
      photographerId: account.id,
    },
    orderBy: {
      date: "desc",
    },
  });
  // A single request-scoped time keeps expiry labels consistent across the list.
  // eslint-disable-next-line react-hooks/purity
  const observedAt = Date.now();
  const limit = retainedEventLimit();
  const canCreate = limit !== null && events.length < limit;
  const isExpired = (expiry: Date | null) => !!expiry && expiry.getTime() < observedAt;
  const manageable = events.filter((event) => !event.isBlocked && !event.deletionRequestedAt);
  const hasLiveGallery = manageable.some((event) => event.status === "PUBLISHED" && event.photoCount > 0 && !isExpired(event.expiryDate));
  const firstEvent = manageable.find((event) => !isExpired(event.expiryDate)) ?? manageable[0];
  const brandKit = hasLiveGallery ? null : await prisma.brandKit.findUnique({
    where: { photographerId: account.id }, select: { studioName: true },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
        {canCreate && events.length > 0 && <Link
          href="/dashboard/events/new"
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
        >
          <Plus className="-ml-1 mr-2 h-5 w-5" aria-hidden="true" />
          Create event
        </Link>}
      </div>

      {!hasLiveGallery && <GettingStarted branded={Boolean(brandKit?.studioName?.trim())} canCreate={canCreate}
        draft={firstEvent ? { id: firstEvent.id, name: firstEvent.name, photoCount: firstEvent.photoCount, expired: isExpired(firstEvent.expiryDate) } : null} />}
      <RetainedEventUsage retained={events.length} limit={limit} />
      {deleted === "1" && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900">Event permanently deleted. Its retained-event slot has been released.</p>}
      {deleted === "photos" && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900">Event and photos permanently deleted. Empty write-blocking markers remain in storage. Its retained-event slot has been released.</p>}

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-200">
          <h2 className="text-lg leading-6 font-medium text-gray-900">My events</h2>
        </div>
        {events.length === 0 ? (
          <p className="p-6 text-sm text-gray-600">Your events will appear here after you create them.</p>
        ) : (
          <ul className="divide-y divide-gray-200">
            {events.map((event) => (
              <li key={event.id}>
                <Link href={`/dashboard/events/${event.id}`} className="block hover:bg-gray-50">
                  <div className="flex items-start justify-between gap-3 px-4 py-4 sm:px-6">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center space-x-2">
                        <p className="text-sm font-medium text-blue-600 truncate">{event.name}</p>
                        {event.isBlocked && !event.deletionRequestedAt && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">
                            <ShieldAlert className="w-3 h-3 mr-1" />
                            Blocked
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600">
                        <div className="flex min-w-0 items-center">
                          <UserIcon className="flex-shrink-0 mr-1.5 h-4 w-4 text-gray-400" />
                          <span className="break-words [overflow-wrap:anywhere]">{event.clientName}</span>
                        </div>
                        <div className="flex items-center">
                          <Calendar className="flex-shrink-0 mr-1.5 h-4 w-4 text-gray-400" />
                          {formatEventDate(event.date)}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                        {event.deletionRequestedAt ? "Deletion pending" : event.status !== "PUBLISHED" ? "Draft" : isExpired(event.expiryDate) ? "Expired" : "Published"}
                      </span>
                    </div>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
