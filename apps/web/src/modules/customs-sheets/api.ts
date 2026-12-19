import type { SaveSheet, SheetView } from "../../../../../packages/shared-types/customs-sheet";
import { apiBaseUrl, authHeaders, fetchWithSession, parseApiResponse } from "../../services/core-api";

/** 这份报关资料挂在哪（2026-12-20）：柜子（?id=）或预装柜清单（?preload=） */
export type SheetScope = { kind: "container" | "preload"; id: string };
const target = (scope: SheetScope): Record<string, string> => scope.kind === "preload" ? { preload: scope.id } : { id: scope.id };

async function request<T>(path: string, query: Record<string, string>, signal: AbortSignal, body?: SaveSheet) {
  const url = apiBaseUrl() + "/staff/customs-sheets" + path + "?" + new URLSearchParams(query);
  const response = await fetchWithSession(url, {
    signal, cache: "no-store", method: body ? "POST" : "GET",
    headers: { ...authHeaders(), ...(body && { "Content-Type": "application/json" }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return parseApiResponse<T>(response);
}

export function fetchSheet(scope: SheetScope, version: number, signal: AbortSignal) {
  return request<SheetView>("", { ...target(scope), ...(version && { version: String(version) }) }, signal);
}

export function saveSheet(scope: SheetScope, form: SaveSheet, signal: AbortSignal) {
  return request<SheetView>("/save", target(scope), signal, form);
}

export async function fetchPhoto(scope: SheetScope, imageId: string, version: number, signal: AbortSignal) {
  const result = await request<{ base64: string; mime: string }>("/photo", {
    ...target(scope), imageId, ...(version && { version: String(version) }),
  }, signal);
  return `data:${result.mime};base64,${result.base64}`;
}
