"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type { HomeBannerMemory } from "./home-banner";

const HomeQueryContext = createContext<{ query: string; setQuery: (value: string) => void; banner: HomeBannerMemory } | null>(null);

/** Round 82: how many carousel pictures the App had last time it was open (this phone only). */
export const HOME_BANNER_COUNT_KEY = "double-h.home-banner-count";
function readBannerCount(): number {
  try { return Math.max(0, Number(window.localStorage.getItem(HOME_BANNER_COUNT_KEY)) || 0); } catch { return 0; }
}
function writeBannerCount(count: number) {
  try { window.localStorage.setItem(HOME_BANNER_COUNT_KEY, String(count)); } catch { /* storage refused: no frame next launch */ }
}

// Layout-scoped memory keeps the draft when returning from a service page, and (round 82) the carousel pictures.
export function HomeQueryProvider({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const [banner] = useState<HomeBannerMemory>(() => ({ slides: null, loads: {}, expected: typeof window === "undefined" ? 0 : readBannerCount(), remember: writeBannerCount }));
  return <HomeQueryContext.Provider value={{ query, setQuery, banner }}>{children}</HomeQueryContext.Provider>;
}

export function useHomeQuery() {
  const value = useContext(HomeQueryContext);
  if (!value) throw new Error("useHomeQuery requires HomeQueryProvider");
  return value;
}
