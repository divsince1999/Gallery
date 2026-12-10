import { requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { parsePaginationParams } from "@/lib/pagination";
import Link from "next/link";
import { Calendar, Search, ChevronLeft, ChevronRight, ShieldAlert } from "lucide-react";
import type { Prisma } from "@prisma/client";

function formatBytes(bytes: bigint | number): string {
  const b = typeof bytes === "bigint" ? Number(bytes) : bytes;
  if (!b || b === 0) return "0 MB";
  const mb = b / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(2)} MB`;
}

export default async function AdminEventsCatalogPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireAdmin();
  const rawParams = await searchParams;
  const { page, limit, skip, search } = parsePaginationParams(rawParams, 25, 100);

  const statusFilter =
    rawParams.status === "PUBLISHED" || rawParams.status === "DRAFT"
      ? (rawParams.status as "PUBLISHED" | "DRAFT")
      : undefined;

  const blockedFilter =
    rawParams.blocked === "true" ? true : rawParams.blocked === "false" ? false : undefined;

  const where: Prisma.EventWhereInput = {};
  if (statusFilter) {
    where.status = statusFilter;
  }
  if (blockedFilter !== undefined) {
    where.isBlocked = blockedFilter;
    where.deletionRequestedAt = null;
  }
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { clientName: { contains: search, mode: "insensitive" } },
      { photographer: { email: { contains: search, mode: "insensitive" } } },
    ];
  }

  const [events, totalCount] = await Promise.all([
    prisma.event.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        photographer: {
          select: {
            id: true,
            email: true,
            name: true,
            status: true,
          },
        },
      },
    }),
    prisma.event.count({ where }),
  ]);

  const totalPages = Math.ceil(totalCount / limit) || 1;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center">
          <Calendar className="h-6 w-6 mr-2.5 text-emerald-600" />
          Global Events Catalog
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Total platform events: {totalCount} {search ? `(matching "${search}")` : ""}
        </p>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-sm flex flex-col sm:flex-row gap-4 items-center justify-between">
        <form className="flex-1 w-full flex items-center gap-2" method="GET">
          <div className="relative flex-1">
            <Search className="h-4 w-4 absolute left-3 top-3 text-gray-400" />
            <input
              type="text"
              name="search"
              defaultValue={search || ""}
              placeholder="Search by event, client, or photographer email..."
              maxLength={100}
              className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          {statusFilter && <input type="hidden" name="status" value={statusFilter} />}
          {blockedFilter !== undefined && <input type="hidden" name="blocked" value={String(blockedFilter)} />}
          <button
            type="submit"
            className="px-4 py-2 bg-slate-800 text-white text-sm font-medium rounded-lg hover:bg-slate-700 transition"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-2 w-full sm:w-auto text-xs font-medium flex-wrap">
          <Link
            href={`/admin/events${search ? `?search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              !statusFilter && blockedFilter === undefined
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            All
          </Link>
          <Link
            href={`/admin/events?status=PUBLISHED${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              statusFilter === "PUBLISHED" && blockedFilter === undefined
                ? "bg-emerald-600 text-white border-emerald-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Published
          </Link>
          <Link
            href={`/admin/events?blocked=true${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              blockedFilter === true
                ? "bg-rose-600 text-white border-rose-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Blocked Only
          </Link>
        </div>
      </div>

      {/* Events Table */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        {events.length === 0 ? (
          <div className="p-12 text-center text-gray-500 text-sm">
            No events found matching the query.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Event</th>
                  <th className="px-6 py-3 text-left">Photographer</th>
                  <th className="px-6 py-3 text-left">Status</th>
                  <th className="px-6 py-3 text-left">Photos</th>
                  <th className="px-6 py-3 text-left">READY photo storage</th>
                  <th className="px-6 py-3 text-left">Date</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-800">
                {events.map((e) => (
                  <tr key={e.id} className="hover:bg-gray-50/75 transition">
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-semibold text-gray-900">{e.name}</span>
                        <span className="text-xs text-gray-500">Client: {e.clientName}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <Link
                          href={`/admin/photographers/${e.photographer.id}`}
                          className="font-medium text-blue-600 hover:underline text-xs"
                        >
                          {e.photographer.email}
                        </Link>
                        {e.photographer.status === "SUSPENDED" && (
                          <span className="text-[10px] font-bold text-rose-600 uppercase">
                            Owner Suspended
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="flex items-center space-x-1.5">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold ${
                            e.status === "PUBLISHED" ? "bg-emerald-50 text-emerald-700" : "bg-gray-100 text-gray-700"
                          }`}
                        >
                          {e.status}
                        </span>
                        {e.deletionRequestedAt ? (
                          <span className="rounded bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900">Deletion pending</span>
                        ) : e.isBlocked && (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
                            <ShieldAlert className="h-3 w-3 mr-1" />
                            BLOCKED
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                      {e.photoCount}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-600">
                      {formatBytes(e.storageBytes)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500">
                      {e.date.toLocaleDateString()}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-right">
                      <Link
                        href={`/admin/events/${e.id}`}
                        className="inline-flex items-center px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 shadow-sm"
                      >
                        Inspect Event
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Bounded Pagination Controls */}
        <div className="px-6 py-4 border-t border-gray-200 flex items-center justify-between text-xs text-gray-500">
          <span>
            Page <strong className="text-gray-900">{page}</strong> of <strong className="text-gray-900">{totalPages}</strong> (
            {totalCount} total)
          </span>

          <div className="flex items-center space-x-2">
            {page > 1 ? (
              <Link
                href={`/admin/events?page=${page - 1}&limit=${limit}${
                  statusFilter ? `&status=${statusFilter}` : ""
                }${blockedFilter !== undefined ? `&blocked=${blockedFilter}` : ""}${
                  search ? `&search=${encodeURIComponent(search)}` : ""
                }`}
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
                href={`/admin/events?page=${page + 1}&limit=${limit}${
                  statusFilter ? `&status=${statusFilter}` : ""
                }${blockedFilter !== undefined ? `&blocked=${blockedFilter}` : ""}${
                  search ? `&search=${encodeURIComponent(search)}` : ""
                }`}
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
    </div>
  );
}
