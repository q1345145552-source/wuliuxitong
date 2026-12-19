import type { SaveSheet, SheetView } from "../../../../../packages/shared-types/customs-sheet";
import { apiBaseUrl, authHeaders, fetchWithSession, parseApiResponse } from "../../services/core-api";

async function request<T>(path: string, query: Record<string, string>, signal: AbortSignal, body?: SaveSheet) {
  const url = apiBaseUrl() + "/staff/customs-sheets" + path + "?" + new URLSearchParams(query);
  const response = await fetchWithSession(url, {
    signal, cache: "no-store", method: body ? "POST" : "GET",
    headers: { ...authHeaders(), ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return parseApiResponse<T>(response);
}

export function fetchSheet(id: string, version: number, signal: AbortSignal) {
  return request<SheetView>("", { id, ...(version && { version: String(version) }) }, signal);
}

export function saveSheet(id: string, form: SaveSheet, signal: AbortSignal) {
  return request<SheetView>("/save", { id }, signal, form);
}

export async function fetchPhoto(id: string, imageId: string, version: number, signal: AbortSignal) {
  const result = await request<{ base64: string; mime: string }>("/photo", {
    id, imageId, ...(version && { version: String(version) }),
  }, signal);
  return `data:${result.mime};base64,${result.base64}`;
}
