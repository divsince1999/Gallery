import { requireAuthenticatedUser } from "@/lib/auth-guards";
import { redirect } from "next/navigation";
import Link from "next/link";
import { User, LayoutDashboard, Palette, ShieldCheck } from "lucide-react";
import LogoutButton from "./LogoutButton";
import BfcacheGuard from "./BfcacheGuard";
import Providers from "./Providers";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  let account;
  try {
    account = await requireAuthenticatedUser();
  } catch {
    redirect("/login");
  }

  // Database-backed enforcement: suspended accounts are redirected to /suspended
  if (account.status === "SUSPENDED") {
    redirect("/suspended");
  }

  return (
    <Providers>
      {/* Detects bfcache restoration and redirects to login if session is gone */}
      <BfcacheGuard />
      <div className="flex min-h-dvh flex-col bg-gray-100 lg:h-dvh lg:flex-row">
        <aside className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 border-b border-gray-200 bg-white px-3 shadow-sm sm:px-5 lg:w-64 lg:flex-col lg:flex-nowrap lg:items-stretch lg:justify-start lg:border-b-0 lg:px-0">
          <div className="py-3 lg:p-6">
            <Link href="/" className="text-xl font-bold text-gray-800 lg:text-2xl">Gallery</Link>
          </div>
          <nav aria-label="Photographer navigation" className="order-last flex w-full flex-wrap border-t border-gray-100 lg:order-0 lg:mt-6 lg:block lg:border-0">
            <Link
              href="/dashboard"
              className="flex items-center gap-1.5 rounded-md px-2 py-3 text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 lg:gap-3 lg:px-6 lg:text-base"
            >
              <LayoutDashboard className="size-4 lg:size-5" aria-hidden="true" />
              Dashboard
            </Link>
            <Link
              href="/dashboard/profile"
              className="flex items-center gap-1.5 rounded-md px-2 py-3 text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 lg:gap-3 lg:px-6 lg:text-base"
            >
              <User className="size-4 lg:size-5" aria-hidden="true" />
              Profile
            </Link>
            <Link
              href="/dashboard/brand-kit"
              className="flex items-center gap-1.5 rounded-md px-2 py-3 text-sm text-gray-700 hover:bg-gray-50 hover:text-blue-600 lg:gap-3 lg:px-6 lg:text-base"
            >
              <Palette className="size-4 lg:size-5" aria-hidden="true" />
              Brand Kit
            </Link>
            {account.role === "ADMIN" && (
              <Link
                href="/admin"
                className="flex items-center gap-1.5 rounded-md px-2 py-3 text-sm font-medium text-purple-700 bg-purple-50 hover:bg-purple-100 lg:gap-3 lg:px-6 lg:text-base"
              >
                <ShieldCheck className="size-4 text-purple-600 lg:size-5" aria-hidden="true" />
                Admin Portal
              </Link>
            )}
          </nav>
          <div className="my-2 lg:mb-0 lg:mt-auto lg:border-t lg:border-gray-200 lg:p-4">
            <div className="mb-4 hidden truncate px-2 text-sm text-gray-500 lg:block">
              {account.email}
            </div>
            <LogoutButton />
          </div>
        </aside>
        <main className="min-w-0 flex-1 lg:overflow-y-auto">
          <div className="p-4 sm:p-6 lg:p-8">{children}</div>
        </main>
      </div>
    </Providers>
  );
}
