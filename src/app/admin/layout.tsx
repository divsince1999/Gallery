import { requireAdmin, AuthError } from "@/lib/auth-guards";
import { redirect } from "next/navigation";
import Link from "next/link";
import {
  LayoutDashboard,
  Users,
  Calendar,
  ScrollText,
  ArrowLeft,
  Shield,
} from "lucide-react";
import LogoutButton from "@/app/dashboard/LogoutButton";
import BfcacheGuard from "@/app/dashboard/BfcacheGuard";
import Providers from "@/app/dashboard/Providers";

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let account;
  try {
    account = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) {
      if (error.code === "UNAUTHENTICATED") {
        redirect("/login");
      }
      if (error.code === "ACCOUNT_SUSPENDED") {
        redirect("/suspended");
      }
      if (error.code === "FORBIDDEN_ADMIN_REQUIRED") {
        redirect("/dashboard");
      }
    }
    redirect("/dashboard");
  }

  return (
    <Providers>
      <BfcacheGuard />
      <div className="flex h-screen bg-gray-100">
        <aside className="w-64 bg-slate-900 text-white shadow-xl flex flex-col">
          <div className="p-6 border-b border-slate-800">
            <div className="flex items-center space-x-2">
              <Shield className="h-6 w-6 text-purple-400" />
              <h1 className="text-xl font-bold tracking-tight">Admin Portal</h1>
            </div>
            <p className="text-xs text-slate-400 mt-1">Platform Operations V1</p>
          </div>

          <nav className="mt-4 flex-1 space-y-1 px-3">
            <Link
              href="/admin"
              className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-200 hover:bg-slate-800 hover:text-white"
            >
              <LayoutDashboard className="h-4 w-4 mr-3 text-slate-400" />
              Platform Overview
            </Link>
            <Link
              href="/admin/photographers"
              className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-200 hover:bg-slate-800 hover:text-white"
            >
              <Users className="h-4 w-4 mr-3 text-slate-400" />
              Photographers
            </Link>
            <Link
              href="/admin/events"
              className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-200 hover:bg-slate-800 hover:text-white"
            >
              <Calendar className="h-4 w-4 mr-3 text-slate-400" />
              Events Catalog
            </Link>
            <Link
              href="/admin/audit-logs"
              className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-200 hover:bg-slate-800 hover:text-white"
            >
              <ScrollText className="h-4 w-4 mr-3 text-slate-400" />
              Audit Logs
            </Link>

            <div className="pt-4 mt-4 border-t border-slate-800">
              <Link
                href="/dashboard"
                className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <ArrowLeft className="h-4 w-4 mr-3" />
                Back to Dashboard
              </Link>
            </div>
          </nav>

          <div className="p-4 border-t border-slate-800 bg-slate-950">
            <div className="flex flex-col mb-3">
              <span className="text-xs font-semibold text-purple-400 uppercase tracking-wider">
                Logged in Administrator
              </span>
              <span className="text-sm text-slate-300 truncate" title={account.email}>
                {account.email}
              </span>
            </div>
            <LogoutButton />
          </div>
        </aside>

        <main className="flex-1 overflow-y-auto">
          <div className="p-8 max-w-7xl mx-auto">{children}</div>
        </main>
      </div>
    </Providers>
  );
}

