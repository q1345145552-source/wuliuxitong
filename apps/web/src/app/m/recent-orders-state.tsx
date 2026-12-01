"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { fetchRecentOrders, type RecentOrder } from "./recent-orders-data";

type RecentState = { items: RecentOrder[] | null; error: boolean };
const Context = createContext<(RecentState & { retry: () => void }) | null>(null);

// Lives under CustomerMemoryBoundary: back navigation retains cards; account changes discard them.
export function RecentOrdersProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [state, setState] = useState<RecentState>({ items: null, error: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (pathname !== "/m") return;
    const controller = new AbortController();
    // Keep previous cards (or the empty state) visible throughout a background refresh.
    setState(previous => ({ ...previous, error: false }));
    void fetchRecentOrders(controller.signal).then(items => {
      if (!controller.signal.aborted) setState({ items, error: false });
    }).catch(() => {
      if (!controller.signal.aborted) setState(previous => ({ ...previous, error: true }));
    });
    return () => controller.abort();
  }, [pathname, attempt]);
  return <Context.Provider value={{ ...state, retry: () => setAttempt(value => value + 1) }}>{children}</Context.Provider>;
}

export function useRecentOrders() {
  const state = useContext(Context);
  if (!state) throw new Error("RecentOrdersProvider required");
  return state;
}
