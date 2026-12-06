import { requireActivePhotographer } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import Link from "next/link";
import { Plus, Calendar, User as UserIcon, ShieldAlert } from "lucide-react";

export default async function DashboardPage() {
  const account = await requireActivePhotographer();

  // Fetch only the events belonging to the authenticated photographer
  const events = await prisma.event.findMany({
    where: {
      photographerId: account.id,
    },
    orderBy: {
      date: "desc",
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h1 className="text-3xl font-bold text-gray-900">Dashboard</h1>
        <Link
          href="/dashboard/events/new"
          className="inline-flex items-center px-4 py-2 border border-transparent text-sm font-medium rounded-md shadow-sm text-white bg-blue-600 hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
        >
          <Plus className="-ml-1 mr-2 h-5 w-5" aria-hidden="true" />
          Create New Event
        </Link>
      </div>

      <div className="bg-white shadow rounded-lg p-6 mb-8">
        <h2 className="text-xl font-semibold mb-4">
          Welcome back, {account.name || account.email}!
        </h2>
        <p className="text-gray-600">
          This is your V1 gallery dashboard. You can manage your profile, configure your brand kit, and create events.
        </p>
      </div>

      <div className="bg-white shadow rounded-lg overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-200">
          <h3 className="text-lg leading-6 font-medium text-gray-900">My Events</h3>
        </div>
        {events.length === 0 ? (
          <div className="p-6 text-center text-gray-500">
            You haven&apos;t created any events yet. Click &quot;Create New Event&quot; to get started.
          </div>
        ) : (
          <ul className="divide-y divide-gray-200">
            {events.map((event) => (
              <li key={event.id}>
                <Link href={`/dashboard/events/${event.id}`} className="block hover:bg-gray-50">
                  <div className="px-6 py-4 flex items-center justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center space-x-2">
                        <p className="text-sm font-medium text-blue-600 truncate">{event.name}</p>
                        {event.isBlocked && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-red-100 text-red-800">
                            <ShieldAlert className="w-3 h-3 mr-1" />
                            Blocked
                          </span>
                        )}
                      </div>
                      <div className="mt-2 flex items-center text-sm text-gray-500 space-x-4">
                        <div className="flex items-center">
                          <UserIcon className="flex-shrink-0 mr-1.5 h-4 w-4 text-gray-400" />
                          {event.clientName}
                        </div>
                        <div className="flex items-center">
                          <Calendar className="flex-shrink-0 mr-1.5 h-4 w-4 text-gray-400" />
                          {event.date.toLocaleDateString()}
                        </div>
                      </div>
                    </div>
                    <div className="ml-5 flex-shrink-0 flex items-center space-x-2">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                        {event.status}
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
