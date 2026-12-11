import { Request } from "express";
import { NotFound } from "./errors.js";

export const DEFAULT_PAGE_SIZE = 50;

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export function getPageNumber(req: Request): number {
  const raw = req.query.page;
  if (raw === undefined || raw === null || raw === "") {
    return 1;
  }
  const str = String(raw);
  if (!/^\d+$/.test(str)) {
    throw new NotFound("Invalid page.");
  }
  const page = Number.parseInt(str, 10);
  if (page < 1) {
    throw new NotFound("Invalid page.");
  }
  return page;
}

function buildPageUrl(req: Request, pageNumber: number): string {
  const protocol = req.protocol;
  const host = req.get("host") ?? "localhost";
  const url = new URL(`${protocol}://${host}${req.originalUrl}`);
  if (pageNumber === 1) {
    url.searchParams.delete("page");
  } else {
    url.searchParams.set("page", String(pageNumber));
  }
  return url.toString();
}

export function paginate<T>(
  req: Request,
  totalCount: number,
  page: number,
  results: T[],
  pageSize: number = DEFAULT_PAGE_SIZE
): PaginatedResponse<T> {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  if (page > totalPages) {
    throw new NotFound("Invalid page.");
  }
  return {
    count: totalCount,
    next: page < totalPages ? buildPageUrl(req, page + 1) : null,
    previous: page > 1 ? buildPageUrl(req, page - 1) : null,
    results,
  };
}
