"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";

/**
 * Guards against the browser Back-Forward Cache (bfcache) restoring
 * a protected dashboard page after the user has logged out.
 *
 * When bfcache restores a page it fires a `pageshow` event with
 * `event.persisted === true` — no network request is made, so the
 * live account revision check never runs. A restored page must revalidate.
 */
export default function BfcacheGuard() {
  const { status } = useSession();

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      // `persisted` is true only when the page is restored from bfcache
      if (event.persisted) window.location.reload();
    };

    window.addEventListener("pageshow", handlePageShow);
    return () => window.removeEventListener("pageshow", handlePageShow);
  }, []);

  // Also guard on initial mount — handles the case where the session
  // expires while the user has the dashboard open.
  useEffect(() => {
    if (status === "unauthenticated") {
      window.location.replace("/login");
    }
  }, [status]);

  return null;
}
