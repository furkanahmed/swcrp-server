export interface PaginationOptions {
  page: number;
  limit: number;
  skip: number;
}

const MAX_LIMIT = 100;

// Shared page/limit parser for list endpoints.
export function getPagination(
  query: Record<string, unknown>,
  defaultLimit = 10
): PaginationOptions {
  const rawPage = Number.parseInt(String(query.page ?? "1"), 10);
  const rawLimit = Number.parseInt(String(query.limit ?? String(defaultLimit)), 10);

  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(rawLimit, MAX_LIMIT)
      : defaultLimit;

  return { page, limit, skip: (page - 1) * limit };
}

export function getTotalPages(total: number, limit: number): number {
  return Math.max(1, Math.ceil(total / limit));
}

// Makes user search text safe to use inside a MongoDB $regex filter.
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
