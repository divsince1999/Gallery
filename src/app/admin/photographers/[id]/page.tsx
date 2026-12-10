import { requireAdmin } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import { retainedEventLimit } from "@/lib/photographer-pilot";
import { notFound } from "next/navigation";
import Link from "next/link";
import PhotographerStatusControl from "./PhotographerStatusControl";
import RecoveryControl from "./RecoveryControl";
import {
  ArrowLeft,
  User,
  ShieldCheck,
  Calendar,
  Image as ImageIcon,
  HardDrive,
  Palette,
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

export default async function PhotographerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ admitted?: string }>;
}) {
  const adminAccount = await requireAdmin();
  const { id } = await params;
  const { admitted } = await searchParams;

  const [photographer, auditLogs] = await Promise.all([
    prisma.photographer.findUnique({
      where: { id },
      include: {
        brandKit: true,
        events: {
          orderBy: { date: "desc" },
        },
      },
    }),
    prisma.auditLog.findMany({
      where: { targetType: "PHOTOGRAPHER", targetId: id },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  if (!photographer) {
    notFound();
  }

  const isSelf = adminAccount.id === photographer.id;
  const isSuspended = photographer.status === "SUSPENDED";

  const totalPhotoCount = photographer.events.reduce((sum, e) => sum + e.photoCount, 0);
  const totalStorageBytes = photographer.events.reduce((sum, e) => sum + e.storageBytes, BigInt(0));
  const limit = retainedEventLimit();

  return (
    <div className="space-y-6">
      {/* Back Link */}
      <div>
        <Link
          href="/admin/photographers"
          className="inline-flex items-center text-xs font-semibold text-slate-500 hover:text-slate-800 transition"
        >
          <ArrowLeft className="h-4 w-4 mr-1" /> Back to Photographers Directory
        </Link>
      </div>

      {admitted === "1" && <p role="status" className="rounded-md bg-green-50 p-3 text-sm text-green-900">Photographer admitted. They can now sign in.</p>}

      {/* Profile Header Card */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
        <div className="flex items-start space-x-4">
          <div className="h-14 w-14 rounded-full bg-slate-100 flex items-center justify-center text-slate-600 border border-slate-200">
            <User className="h-7 w-7" />
          </div>
          <div>
            <div className="flex items-center space-x-3">
              <h1 className="text-2xl font-bold text-gray-900">{photographer.name || "Untitled Studio"}</h1>
              {photographer.role === "ADMIN" ? (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded text-xs font-bold bg-purple-100 text-purple-800 border border-purple-200">
                  <ShieldCheck className="h-3 w-3 mr-1 text-purple-600" />
                  ADMIN
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded text-xs font-medium bg-gray-100 text-gray-700">
                  PHOTOGRAPHER
                </span>
              )}
              {isSuspended ? (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-800 border border-rose-200">
                  SUSPENDED
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                  ACTIVE
                </span>
              )}
            </div>
            <p className="text-sm text-gray-500 font-mono mt-1">{photographer.email}</p>
            <p className="text-xs text-gray-400 mt-1">
              Member since {photographer.createdAt.toLocaleDateString()} · ID: {photographer.id}
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div>
          <PhotographerStatusControl
            photographerId={photographer.id}
            email={photographer.email}
            currentStatus={photographer.status as "ACTIVE" | "SUSPENDED"}
            isSelf={isSelf}
          />
        </div>
      </div>

      {/* Suspension Alert if Suspended */}
      {isSuspended && (
        <div className="bg-rose-50 border-l-4 border-rose-500 p-4 rounded-r-xl">
          <div className="flex items-start">
            <AlertTriangle className="h-5 w-5 text-rose-500 mr-3 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-rose-800">Account is Administratively Suspended</h3>
              <p className="text-xs text-rose-700 mt-1">
                <strong>Suspension Reason:</strong> {photographer.suspensionReason || "No explicit reason recorded"}
              </p>
              {photographer.suspendedAt && (
                <p className="text-xs text-rose-600 mt-0.5 font-mono">
                  Suspended at: {photographer.suspendedAt.toISOString()}
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Aggregated Usage Overview */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between text-gray-500">
            <span className="text-xs font-medium uppercase tracking-wider">Retained events</span>
            <Calendar className="h-4 w-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 mt-2">{photographer.events.length} of {limit ?? "—"}</p>
          {limit !== null && <p className="mt-1 text-xs text-gray-600">{Math.max(0, limit - photographer.events.length)} slots remaining</p>}
        </div>
        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between text-gray-500">
            <span className="text-xs font-medium uppercase tracking-wider">Ready Photos</span>
            <ImageIcon className="h-4 w-4 text-purple-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 mt-2">{totalPhotoCount}</p>
        </div>
        <div className="bg-white p-5 rounded-xl border border-gray-200 shadow-sm">
          <div className="flex items-center justify-between text-gray-500">
            <span className="text-xs font-medium uppercase tracking-wider">READY photo storage</span>
            <HardDrive className="h-4 w-4 text-indigo-600" />
          </div>
          <p className="text-2xl font-bold text-gray-900 mt-2">{formatBytes(totalStorageBytes)}</p>
          <p className="mt-1 text-xs text-gray-600">READY originals and derivatives; excludes upload reservations.</p>
        </div>
      </div>

      {/* Brand Kit Card */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 p-6">
        <div className="flex items-center space-x-2 pb-4 border-b border-gray-100">
          <Palette className="h-5 w-5 text-slate-700" />
          <h2 className="text-base font-bold text-gray-900">Brand Kit Configuration</h2>
        </div>
        {photographer.brandKit ? (
          <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <div>
              <span className="text-xs font-medium text-gray-500 uppercase">Studio Name</span>
              <p className="text-sm font-semibold text-gray-900 mt-1">{photographer.brandKit.studioName}</p>
            </div>
            <div>
              <span className="text-xs font-medium text-gray-500 uppercase">Primary Color</span>
              <div className="flex items-center space-x-2 mt-1">
                <div
                  className="h-5 w-5 rounded border border-gray-300"
                  style={{ backgroundColor: photographer.brandKit.primaryColor }}
                />
                <span className="text-xs font-mono">{photographer.brandKit.primaryColor}</span>
              </div>
            </div>
            <div>
              <span className="text-xs font-medium text-gray-500 uppercase">Logo URL</span>
              <p className="text-xs text-gray-600 truncate mt-1">
                {photographer.brandKit.logoUrl || "None configured"}
              </p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-500 mt-4">No custom brand kit configured yet.</p>
        )}
      </div>

      {photographer.role === "PHOTOGRAPHER" && <RecoveryControl photographerId={photographer.id} />}

      {/* Photographer's Events Table */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-bold text-gray-900">Events Catalog ({photographer.events.length})</h2>
        </div>

        {photographer.events.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            This photographer has not created any events yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50 text-gray-500 text-xs font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-6 py-3 text-left">Event Name</th>
                  <th className="px-6 py-3 text-left">Client</th>
                  <th className="px-6 py-3 text-left">Date</th>
                  <th className="px-6 py-3 text-left">Status</th>
                  <th className="px-6 py-3 text-left">Photos</th>
                  <th className="px-6 py-3 text-left">READY photo storage</th>
                  <th className="px-6 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 text-gray-800">
                {photographer.events.map((e) => (
                  <tr key={e.id} className="hover:bg-gray-50/75 transition">
                    <td className="px-6 py-4 font-semibold text-gray-900">{e.name}</td>
                    <td className="px-6 py-4 text-gray-600">{e.clientName}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500">
                      {e.date.toLocaleDateString()}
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
                            BLOCKED
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-gray-600">{e.photoCount}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-gray-600">{formatBytes(e.storageBytes)}</td>
                    <td className="px-6 py-4 whitespace-nowrap text-right">
                      <Link
                        href={`/admin/events/${e.id}`}
                        className="inline-flex items-center px-3 py-1 border border-gray-300 rounded text-xs font-semibold text-gray-700 bg-white hover:bg-gray-50 shadow-sm"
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
      </div>

      {/* Photographer Audit Trail History */}
      <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-bold text-gray-900">Administrative History ({auditLogs.length})</h2>
        </div>
        {auditLogs.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No administrative operations recorded for this photographer account.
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

