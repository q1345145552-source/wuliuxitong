"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

const HomeQueryContext = createContext<{ query: string; setQuery: (value: string) => void } | null>(null);

// Layout-scoped memory keeps the draft when returning from a service page.
export function HomeQueryProvider({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  return <HomeQueryContext.Provider value={{ query, setQuery }}>{children}</HomeQueryContext.Provider>;
}

export function useHomeQuery() {
  const value = useContext(HomeQueryContext);
  if (!value) throw new Error("useHomeQuery requires HomeQueryProvider");
  return value;
}
