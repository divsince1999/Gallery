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
      <div className="flex min-h-dvh flex-col bg-gray-100 lg:h-dvh lg:flex-row">
        <aside className="flex shrink-0 flex-wrap items-center justify-between bg-slate-900 text-white shadow-xl lg:w-64 lg:flex-col lg:flex-nowrap lg:items-stretch">
          <div className="px-4 py-3 lg:border-b lg:border-slate-800 lg:p-6">
            <div className="flex items-center space-x-2">
              <Shield className="h-6 w-6 text-purple-400" />
              <h1 className="text-xl font-bold tracking-tight">Admin Portal</h1>
            </div>
            <p className="text-xs text-slate-400 mt-1">Platform Operations V1</p>
          </div>

          <nav aria-label="Administration" className="order-last flex w-full flex-wrap border-t border-slate-800 px-2 lg:order-none lg:mt-4 lg:block lg:flex-1 lg:space-y-1 lg:border-0 lg:px-3">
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

            <div className="lg:mt-4 lg:border-t lg:border-slate-800 lg:pt-4">
              <Link
                href="/dashboard"
                className="flex items-center px-3 py-2.5 text-sm font-medium rounded-lg text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <ArrowLeft className="h-4 w-4 mr-3" />
                Back to Dashboard
              </Link>
            </div>
          </nav>

          <div className="px-4 py-2 lg:border-t lg:border-slate-800 lg:bg-slate-950 lg:p-4">
            <div className="mb-3 hidden flex-col lg:flex">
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

        <main className="min-w-0 flex-1 lg:overflow-y-auto">
          <div className="mx-auto max-w-7xl p-4 sm:p-6 lg:p-8">{children}</div>
        </main>
      </div>
    </Providers>
  );
}

