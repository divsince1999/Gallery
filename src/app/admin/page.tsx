import { requireAdmin } from "@/lib/auth-guards";
import { getAdminMetrics } from "@/lib/admin-service";
import { prisma } from "@/lib/db";
import Link from "next/link";
import {
  Users,
  Calendar,
  Image as ImageIcon,
  HardDrive,
  ClockAlert,
  AlertTriangle,
  ArrowRight,
  ShieldCheck,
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

export default async function AdminDashboardPage() {
  await requireAdmin();

  const [metrics, recentLogs] = await Promise.all([
    getAdminMetrics(),
    prisma.auditLog.findMany({
      take: 8,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return (
    <div className="space-y-8">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Platform Overview</h1>
        <p className="text-sm text-gray-500 mt-1">
          Internal administrative monitoring, system metrics, and operational visibility.
        </p>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {/* Photographers */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Photographers</span>
            <Users className="h-5 w-5 text-blue-600" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-gray-900">
              {metrics.totalPhotographers}
            </span>
            <span className="text-xs font-medium text-gray-500">
              {metrics.activePhotographers} active · {metrics.suspendedPhotographers} suspended
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <Link
              href="/admin/photographers"
              className="text-xs font-semibold text-blue-600 hover:text-blue-800 flex items-center"
            >
              View directory <ArrowRight className="h-3 w-3 ml-1" />
            </Link>
          </div>
        </div>

        {/* Events */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Events</span>
            <Calendar className="h-5 w-5 text-emerald-600" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-gray-900">
              {metrics.totalEvents}
            </span>
            <span className="text-xs font-medium text-gray-500">
              {metrics.publishedEvents} published · {metrics.blockedEvents} blocked
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <Link
              href="/admin/events"
              className="text-xs font-semibold text-emerald-600 hover:text-emerald-800 flex items-center"
            >
              View events catalog <ArrowRight className="h-3 w-3 ml-1" />
            </Link>
          </div>
        </div>

        {/* Photos */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Photos</span>
            <ImageIcon className="h-5 w-5 text-purple-600" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-gray-900">
              {metrics.totalPhotos}
            </span>
            <span className="text-xs font-medium text-gray-500">
              {metrics.readyPhotos} ready
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <span className="text-xs text-gray-400">Total catalogued assets</span>
          </div>
        </div>

        {/* Storage Accounting */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Accounted Storage</span>
            <HardDrive className="h-5 w-5 text-indigo-600" />
          </div>
          <div className="mt-3">
            <span className="text-3xl font-extrabold text-gray-900">
              {formatBytes(metrics.totalStorageBytes)}
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <span className="text-xs text-gray-400">Aggregated from READY event photo bytes</span>
          </div>
        </div>

        {/* Stale Pending Uploads */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Stale Pending Uploads</span>
            <ClockAlert className="h-5 w-5 text-amber-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-gray-900">
              {metrics.stalePendingUploads}
            </span>
            <span className="text-xs font-medium text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full">
              &gt;15 min old
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <p className="text-xs text-gray-500 leading-relaxed">
              Unverified PENDING records older than upload URL window. Does not reflect verified R2 bytes.
            </p>
          </div>
        </div>

        {/* Processing Failures */}
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-500">Processing Failures</span>
            <AlertTriangle className="h-5 w-5 text-rose-500" />
          </div>
          <div className="mt-3 flex items-baseline justify-between">
            <span className="text-3xl font-extrabold text-gray-900">
              {metrics.failedProcessingCount}
            </span>
            <span className="text-xs font-medium text-rose-600 bg-rose-50 px-2 py-0.5 rounded-full">
              FAILED status
            </span>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <span className="text-xs text-gray-400">Photos that exceeded retry ceiling</span>
          </div>
        </div>
      </div>

      {/* Recent Audit Trail Preview */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <ShieldCheck className="h-5 w-5 text-slate-700" />
            <h2 className="text-base font-semibold text-gray-900">Recent Administrative Audit Trail</h2>
          </div>
          <Link
            href="/admin/audit-logs"
            className="text-xs font-semibold text-purple-600 hover:text-purple-800 flex items-center"
          >
            View all logs <ArrowRight className="h-3 w-3 ml-1" />
          </Link>
        </div>

        {recentLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No administrative operations recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-medium uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Timestamp</th>
                  <th className="px-6 py-3 text-left">Actor</th>
                  <th className="px-6 py-3 text-left">Action</th>
                  <th className="px-6 py-3 text-left">Target</th>
                  <th className="px-6 py-3 text-left">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-700">
                {recentLogs.map((log) => {
                  const isCliBootstrap = log.actorEmail === "cli@system.internal";
                  return (
                    <tr key={log.id} className="hover:bg-gray-50/75">
                      <td className="px-6 py-3.5 whitespace-nowrap text-xs text-gray-500 font-mono">
                        {log.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                      </td>
                      <td className="px-6 py-3.5 whitespace-nowrap">
                        {isCliBootstrap ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-slate-800 text-white">
                            SYSTEM
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-gray-900">{log.actorEmail}</span>
                        )}
                      </td>
                      <td className="px-6 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold ${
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
                      <td className="px-6 py-3.5 whitespace-nowrap text-xs text-gray-600">
                        <span className="font-mono text-gray-500 mr-1.5">{log.targetType}:</span>
                        <span className="font-mono">{log.targetId.slice(0, 8)}...</span>
                      </td>
                      <td className="px-6 py-3.5 text-xs text-gray-600 max-w-xs truncate" title={log.reason || ""}>
                        {log.reason || "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
