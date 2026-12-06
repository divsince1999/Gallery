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
      <div className="flex h-screen bg-gray-100">
        <aside className="w-64 bg-white shadow-md">
          <div className="p-6">
            <h1 className="text-2xl font-bold text-gray-800">Gallery Platform</h1>
          </div>
          <nav className="mt-6">
            <Link
              href="/dashboard"
              className="flex items-center px-6 py-3 text-gray-700 hover:bg-gray-50 hover:text-blue-600"
            >
              <LayoutDashboard className="h-5 w-5 mr-3" />
              Dashboard
            </Link>
            <Link
              href="/dashboard/profile"
              className="flex items-center px-6 py-3 text-gray-700 hover:bg-gray-50 hover:text-blue-600"
            >
              <User className="h-5 w-5 mr-3" />
              Profile
            </Link>
            <Link
              href="/dashboard/brand-kit"
              className="flex items-center px-6 py-3 text-gray-700 hover:bg-gray-50 hover:text-blue-600"
            >
              <Palette className="h-5 w-5 mr-3" />
              Brand Kit
            </Link>
            {account.role === "ADMIN" && (
              <Link
                href="/admin"
                className="flex items-center px-6 py-3 text-purple-700 bg-purple-50 font-medium hover:bg-purple-100"
              >
                <ShieldCheck className="h-5 w-5 mr-3 text-purple-600" />
                Admin Portal
              </Link>
            )}
          </nav>
          <div className="absolute bottom-0 w-64 border-t p-4">
            <div className="flex items-center text-sm mb-4 truncate px-2">
              <span className="text-gray-500">{account.email}</span>
            </div>
            <LogoutButton />
          </div>
        </aside>
        <main className="flex-1 overflow-y-auto">
          <div className="p-8">{children}</div>
        </main>
      </div>
    </Providers>
  );
}
