export interface BoundedPaginationParams {
  page: number;
  limit: number;
  skip: number;
  search?: string;
}

export const MAX_PAGE = 10_000;
export const MAX_SEARCH_LENGTH = 100;

/**
 * Universal pagination and query input sanitizer.
 * Safely parses and clamps page, limit, and search parameters to prevent
 * integer overflow, high-offset query degradation, and ReDoS risks.
 */
export function parsePaginationParams(
  searchParams: Record<string, string | string[] | undefined> | URLSearchParams | undefined,
  defaultLimit: number = 25,
  maxLimit: number = 100
): BoundedPaginationParams {
  let rawPage: number | undefined;
  let rawLimit: number | undefined;
  let rawSearch: string | undefined;

  if (searchParams instanceof URLSearchParams) {
    const pageVal = searchParams.get("page");
    const limitVal = searchParams.get("limit");
    const searchVal = searchParams.get("search") ?? searchParams.get("q");
    rawPage = pageVal ? Number(pageVal) : undefined;
    rawLimit = limitVal ? Number(limitVal) : undefined;
    rawSearch = searchVal ?? undefined;
  } else if (searchParams && typeof searchParams === "object") {
    const p = searchParams.page;
    const l = searchParams.limit;
    const s = searchParams.search ?? searchParams.q;
    rawPage = typeof p === "string" ? Number(p) : typeof p === "number" ? p : undefined;
    rawLimit = typeof l === "string" ? Number(l) : typeof l === "number" ? l : undefined;
    rawSearch = typeof s === "string" ? s : Array.isArray(s) && s.length > 0 ? s[0] : undefined;
  }

  const page =
    rawPage !== undefined && Number.isInteger(rawPage) && rawPage > 0
      ? Math.min(rawPage, MAX_PAGE)
      : 1;

  const limit =
    rawLimit !== undefined && Number.isInteger(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, maxLimit)
      : defaultLimit;

  // With page <= 10_000 and limit <= 100, max skip is 999_900 (well within 32-bit signed int max of 2,147,483,647)
  const skip = (page - 1) * limit;

  let search: string | undefined = undefined;
  if (typeof rawSearch === "string") {
    const trimmed = rawSearch.trim().slice(0, MAX_SEARCH_LENGTH);
    if (trimmed.length > 0) {
      search = trimmed;
    }
  }

  return { page, limit, skip, search };
}

