import { requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { parsePaginationParams } from "@/lib/pagination";
import { publicPhotographerSignupEnabled, retainedEventLimit } from "@/lib/photographer-pilot";
import Link from "next/link";
import { Users, Search, ChevronLeft, ChevronRight, ShieldCheck, User } from "lucide-react";
import type { Prisma } from "@prisma/client";

export default async function AdminPhotographersPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireAdmin();
  const rawParams = await searchParams;
  const { page, limit, skip, search } = parsePaginationParams(rawParams, 25, 100);

  const statusFilter =
    rawParams.status === "ACTIVE" || rawParams.status === "SUSPENDED"
      ? (rawParams.status as "ACTIVE" | "SUSPENDED")
      : undefined;

  const where: Prisma.PhotographerWhereInput = {};
  if (statusFilter) {
    where.status = statusFilter;
  }
  if (search) {
    where.OR = [
      { email: { contains: search, mode: "insensitive" } },
      { name: { contains: search, mode: "insensitive" } },
    ];
  }

  const [photographers, totalCount] = await Promise.all([
    prisma.photographer.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        status: true,
        suspendedAt: true,
        suspensionReason: true,
        createdAt: true,
        _count: {
          select: { events: true },
        },
      },
    }),
    prisma.photographer.count({ where }),
  ]);

  const totalPages = Math.ceil(totalCount / limit) || 1;
  const eventLimit = retainedEventLimit();

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center">
            <Users className="h-6 w-6 mr-2.5 text-blue-600" />
            Photographers Directory
          </h1>
          <p className="text-sm text-gray-500 mt-1">
            Total registered accounts: {totalCount} {search ? `(matching "${search}")` : ""}
          </p>
          <p className="text-sm text-gray-600">Public registration is {publicPhotographerSignupEnabled() ? "open" : "closed"}.</p>
        </div>
        <Link href="/admin/photographers/new" className="self-start rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 sm:self-auto">
          Admit photographer
        </Link>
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
              placeholder="Search by email or name (max 100 chars)..."
              maxLength={100}
              className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
          {statusFilter && <input type="hidden" name="status" value={statusFilter} />}
          <button
            type="submit"
            className="px-4 py-2 bg-slate-800 text-white text-sm font-medium rounded-lg hover:bg-slate-700 transition"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-2 w-full sm:w-auto text-xs font-medium">
          <Link
            href={`/admin/photographers${search ? `?search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              !statusFilter ? "bg-slate-900 text-white border-slate-900" : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            All
          </Link>
          <Link
            href={`/admin/photographers?status=ACTIVE${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              statusFilter === "ACTIVE"
                ? "bg-emerald-600 text-white border-emerald-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Active Only
          </Link>
          <Link
            href={`/admin/photographers?status=SUSPENDED${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              statusFilter === "SUSPENDED"
                ? "bg-rose-600 text-white border-rose-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Suspended Only
          </Link>
        </div>
      </div>

      {/* Directory Table */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        {photographers.length === 0 ? (
          <div className="p-12 text-center text-gray-500 text-sm">
            No photographers found matching the query.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Photographer</th>
                  <th className="px-6 py-3 text-left">Role</th>
                  <th className="px-6 py-3 text-left">Status</th>
                  <th className="px-6 py-3 text-left">Retained events</th>
                  <th className="px-6 py-3 text-left">Created</th>
                  <th className="px-6 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-800">
                {photographers.map((p) => {
                  const isSuspended = p.status === "SUSPENDED";
                  const isAdmin = p.role === "ADMIN";
                  return (
                    <tr key={p.id} className="hover:bg-gray-50/75 transition">
                      <td className="px-6 py-4">
                        <div className="flex flex-col">
                          <span className="font-semibold text-gray-900">{p.name || "Untitled Studio"}</span>
                          <span className="text-xs text-gray-500 font-mono">{p.email}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {isAdmin ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-purple-100 text-purple-800 border border-purple-200">
                            <ShieldCheck className="h-3 w-3 mr-1 text-purple-600" />
                            ADMIN
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700">
                            <User className="h-3 w-3 mr-1 text-gray-500" />
                            PHOTOGRAPHER
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {isSuspended ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-800 border border-rose-200">
                            SUSPENDED
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            ACTIVE
                          </span>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-600">
                        {p._count.events} of {eventLimit ?? "—"}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500">
                        {p.createdAt.toLocaleDateString()}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-right">
                        <Link
                          href={`/admin/photographers/${p.id}`}
                          className="inline-flex items-center px-3 py-1.5 border border-gray-300 rounded-lg text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 shadow-sm"
                        >
                          Inspect & Manage
                        </Link>
                      </td>
                    </tr>
                  );
                })}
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
                href={`/admin/photographers?page=${page - 1}&limit=${limit}${
                  statusFilter ? `&status=${statusFilter}` : ""
                }${search ? `&search=${encodeURIComponent(search)}` : ""}`}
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
                href={`/admin/photographers?page=${page + 1}&limit=${limit}${
                  statusFilter ? `&status=${statusFilter}` : ""
                }${search ? `&search=${encodeURIComponent(search)}` : ""}`}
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

