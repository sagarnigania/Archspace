import { addDays, todayStr } from "./helpers.js";

export interface PaginationResult<T> {
  items: T[];
  page: number;
  per_page: number;
  total_items: number;
  total_pages: number;
  start_idx: number;
  end_idx: number;
  has_prev: boolean;
  has_next: boolean;
  pages: number[];
}

export function parsePerPage(raw: unknown, fallback = 15): number {
  const n = parseInt(String(raw ?? ""), 10);
  if ([10, 12, 15, 25, 50, 100].includes(n)) return n;
  return fallback;
}

export function parsePage(raw: unknown): number {
  const n = parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) && n >= 1 ? n : 1;
}

export function paginate<T>(allItems: T[], rawPage: unknown, rawPerPage: unknown, defaultPerPage = 15): PaginationResult<T> {
  const per_page = parsePerPage(rawPerPage, defaultPerPage);
  const total_items = allItems.length;
  const total_pages = Math.max(1, Math.ceil(total_items / per_page));
  const requestedPage = parsePage(rawPage);
  const page = Math.min(requestedPage, total_pages);
  const offset = (page - 1) * per_page;
  const items = allItems.slice(offset, offset + per_page);
  const start_idx = total_items === 0 ? 0 : offset + 1;
  const end_idx = Math.min(offset + items.length, total_items);

  // Build compact page window around current page
  const pages: number[] = [];
  const winStart = Math.max(1, page - 2);
  const winEnd = Math.min(total_pages, page + 2);
  for (let i = winStart; i <= winEnd; i++) pages.push(i);

  return {
    items,
    page,
    per_page,
    total_items,
    total_pages,
    start_idx,
    end_idx,
    has_prev: page > 1,
    has_next: page < total_pages,
    pages,
  };
}

export type DateRangeKey = "" | "today" | "7d" | "30d" | "90d" | "this_month" | "this_year" | "all";

export const DATE_RANGE_OPTIONS: Array<{ value: DateRangeKey; label: string }> = [
  { value: "", label: "All Time" },
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 Days" },
  { value: "30d", label: "Last 30 Days" },
  { value: "90d", label: "Last 90 Days" },
  { value: "this_month", label: "This Month" },
  { value: "this_year", label: "This Year" },
];

export function resolveDateRangeWindow(rangeRaw: unknown): { key: DateRangeKey; from: string; to: string } {
  const key = String(rangeRaw ?? "").trim() as DateRangeKey;
  const today = todayStr();
  switch (key) {
    case "today":
      return { key, from: today, to: today };
    case "7d":
      return { key, from: addDays(today, -6), to: today };
    case "30d":
      return { key, from: addDays(today, -29), to: today };
    case "90d":
      return { key, from: addDays(today, -89), to: today };
    case "this_month":
      return { key, from: `${today.slice(0, 7)}-01`, to: today };
    case "this_year":
      return { key, from: `${today.slice(0, 4)}-01-01`, to: today };
    default:
      return { key: "", from: "", to: "" };
  }
}

export function buildQueryHref(basePath: string, params: Record<string, string | number | null | undefined>, overrides: Record<string, string | number | null | undefined>): string {
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...params, ...overrides })) {
    if (v === undefined || v === null || v === "") continue;
    merged[k] = String(v);
  }
  const qs = new URLSearchParams(merged).toString();
  return qs ? `${basePath}?${qs}` : basePath;
}
