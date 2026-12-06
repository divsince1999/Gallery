import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

export async function proxy(request: NextRequest) {
  const token = await getToken({
    req: request,
    secret: process.env.NEXTAUTH_SECRET,
  });

  const { pathname } = request.nextUrl;
  const isDashboardRoute = pathname.startsWith("/dashboard");
  const isAdminRoute = pathname.startsWith("/admin");

  // Preliminary navigation gate only:
  // 1. Unauthenticated requests on protected routes redirect to /login.
  if (isDashboardRoute || isAdminRoute) {
    if (!token) {
      const loginUrl = new URL("/login", request.url);
      const response = NextResponse.redirect(loginUrl);
      response.headers.set("Cache-Control", "no-store, max-age=0");
      return response;
    }
  }

  // 2. Non-admin tokens on /admin routes redirect to /dashboard.
  //    Note: We intentionally do NOT redirect based on token.status here so that
  //    reactivated users with stale SUSPENDED JWT cookies are never trapped.
  if (isAdminRoute && token?.role !== "ADMIN") {
    const dashboardUrl = new URL("/dashboard", request.url);
    const response = NextResponse.redirect(dashboardUrl);
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  }

  // Allow the request through; prevent browser from caching protected pages
  const response = NextResponse.next();
  if (isDashboardRoute || isAdminRoute) {
    response.headers.set("Cache-Control", "no-store, max-age=0");
  }
  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/admin/:path*"],
};
