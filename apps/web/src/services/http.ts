import { API_PREFIX } from "@staticcloud/shared";

/** Management API base path ("/api/v1"). */
export const API = API_PREFIX;

export type QueryParamValue = string | number | boolean | undefined | null;

/** Build `?a=1&b=2` skipping undefined/null/empty values. */
export function qs(params: Record<string, QueryParamValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
