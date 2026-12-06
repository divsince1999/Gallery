import { requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { parsePaginationParams } from "@/lib/pagination";
import Link from "next/link";
import { ScrollText, Search, ChevronLeft, ChevronRight, Shield, Calendar, User } from "lucide-react";
import type { Prisma } from "@prisma/client";

export default async function AdminAuditLogsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await requireAdmin();
  const rawParams = await searchParams;
  const { page, limit, skip, search } = parsePaginationParams(rawParams, 50, 100);

  const actionFilter = typeof rawParams.action === "string" && rawParams.action ? rawParams.action : undefined;
  const targetTypeFilter =
    rawParams.targetType === "PHOTOGRAPHER" || rawParams.targetType === "EVENT"
      ? (rawParams.targetType as "PHOTOGRAPHER" | "EVENT")
      : undefined;

  const where: Prisma.AuditLogWhereInput = {};
  if (actionFilter) {
    where.action = actionFilter;
  }
  if (targetTypeFilter) {
    where.targetType = targetTypeFilter;
  }
  if (search) {
    where.OR = [
      { actorEmail: { contains: search, mode: "insensitive" } },
      { reason: { contains: search, mode: "insensitive" } },
      { targetId: { contains: search, mode: "insensitive" } },
    ];
  }

  const [logs, totalCount] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
    }),
    prisma.auditLog.count({ where }),
  ]);

  const totalPages = Math.ceil(totalCount / limit) || 1;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center">
          <ScrollText className="h-6 w-6 mr-2.5 text-purple-600" />
          Administrative Audit Logs
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Append-only, immutable record of all administrative state mutations and CLI boots. Total logs: {totalCount}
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
              placeholder="Search by actor email, reason, or target UUID..."
              maxLength={100}
              className="w-full pl-9 pr-4 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
          </div>
          {actionFilter && <input type="hidden" name="action" value={actionFilter} />}
          {targetTypeFilter && <input type="hidden" name="targetType" value={targetTypeFilter} />}
          <button
            type="submit"
            className="px-4 py-2 bg-slate-800 text-white text-sm font-medium rounded-lg hover:bg-slate-700 transition"
          >
            Search
          </button>
        </form>

        <div className="flex items-center gap-2 w-full sm:w-auto text-xs font-medium flex-wrap">
          <Link
            href={`/admin/audit-logs${search ? `?search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              !actionFilter && !targetTypeFilter
                ? "bg-slate-900 text-white border-slate-900"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            All Logs
          </Link>
          <Link
            href={`/admin/audit-logs?targetType=PHOTOGRAPHER${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              targetTypeFilter === "PHOTOGRAPHER"
                ? "bg-purple-600 text-white border-purple-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Photographers
          </Link>
          <Link
            href={`/admin/audit-logs?targetType=EVENT${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              targetTypeFilter === "EVENT"
                ? "bg-emerald-600 text-white border-emerald-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            Events
          </Link>
          <Link
            href={`/admin/audit-logs?action=ADMIN_PROVISIONED${search ? `&search=${encodeURIComponent(search)}` : ""}`}
            className={`px-3 py-1.5 rounded-lg border ${
              actionFilter === "ADMIN_PROVISIONED"
                ? "bg-indigo-600 text-white border-indigo-600"
                : "bg-white text-gray-700 border-gray-300 hover:bg-gray-50"
            }`}
          >
            CLI Bootstrap
          </Link>
        </div>
      </div>

      {/* Audit Logs Table */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        {logs.length === 0 ? (
          <div className="p-12 text-center text-gray-500 text-sm">
            No audit records found matching the query.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Timestamp</th>
                  <th className="px-6 py-3 text-left">Actor</th>
                  <th className="px-6 py-3 text-left">Action</th>
                  <th className="px-6 py-3 text-left">Target</th>
                  <th className="px-6 py-3 text-left">Reason & Metadata Diff</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-800">
                {logs.map((log) => {
                  const isCliBootstrap = log.actorEmail === "cli@system.internal";
                  const targetHref =
                    log.targetType === "PHOTOGRAPHER"
                      ? `/admin/photographers/${log.targetId}`
                      : `/admin/events/${log.targetId}`;

                  return (
                    <tr key={log.id} className="hover:bg-gray-50/75 transition align-top">
                      <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500 font-mono">
                        {log.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        {isCliBootstrap ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-slate-900 text-white">
                            <Shield className="h-3 w-3 mr-1 text-purple-400" />
                            SYSTEM
                          </span>
                        ) : (
                          <div className="flex flex-col">
                            <span className="text-xs font-medium text-gray-900">{log.actorEmail}</span>
                            <span className="text-[10px] text-gray-400 font-mono">{log.actorId.slice(0, 8)}...</span>
                          </div>
                        )}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded text-xs font-semibold ${
                            log.action.includes("SUSPENDED") || log.action.includes("BLOCKED")
                              ? "bg-rose-50 text-rose-700 border border-rose-200"
                              : log.action.includes("REACTIVATED") || log.action.includes("UNBLOCKED")
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-purple-50 text-purple-700 border border-purple-200"
                          }`}
                        >
                          {log.action}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap">
                        <div className="flex items-center space-x-1.5">
                          {log.targetType === "PHOTOGRAPHER" ? (
                            <User className="h-3.5 w-3.5 text-gray-400" />
                          ) : (
                            <Calendar className="h-3.5 w-3.5 text-gray-400" />
                          )}
                          <Link href={targetHref} className="font-mono text-xs text-blue-600 hover:underline">
                            {log.targetId.slice(0, 8)}...
                          </Link>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-xs">
                        <p className="font-medium text-gray-900">{log.reason || "—"}</p>
                        {log.metadata && typeof log.metadata === "object" && Object.keys(log.metadata).length > 0 && (
                          <details className="mt-1.5 text-gray-500 cursor-pointer">
                            <summary className="text-[11px] font-semibold text-purple-600 hover:text-purple-800">
                              View State Diff
                            </summary>
                            <pre className="mt-1 p-2 bg-gray-50 border border-gray-200 rounded text-[11px] font-mono overflow-x-auto text-gray-800">
                              {JSON.stringify(log.metadata, null, 2)}
                            </pre>
                          </details>
                        )}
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
            {totalCount} logs)
          </span>

          <div className="flex items-center space-x-2">
            {page > 1 ? (
              <Link
                href={`/admin/audit-logs?page=${page - 1}&limit=${limit}${
                  actionFilter ? `&action=${actionFilter}` : ""
                }${targetTypeFilter ? `&targetType=${targetTypeFilter}` : ""}${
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
                href={`/admin/audit-logs?page=${page + 1}&limit=${limit}${
                  actionFilter ? `&action=${actionFilter}` : ""
                }${targetTypeFilter ? `&targetType=${targetTypeFilter}` : ""}${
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

