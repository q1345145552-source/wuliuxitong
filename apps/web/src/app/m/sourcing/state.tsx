"use client";

import { useState, createContext, useContext, type ReactNode } from "react";
import type { Card, Category } from "../sourcing-data";

type Cache = { key: string; items: Card[]; page: number; total: number; error: boolean };
export const emptyCache = (key: string): Cache => ({ key, items: [], page: 0, total: 0, error: false });
const Context = createContext<{
  categoryId: string; setCategoryId: (id: string) => void;
  categories: Category[] | null; setCategories: (rows: Category[] | null) => void;
  cache: Cache; setCache: (cache: Cache) => void;
  scroll: number; setScroll: (y: number) => void;
  fromList: boolean; setFromList: (value: boolean) => void;
} | null>(null);

export function useSection() {
  const state = useContext(Context);
  if (!state) throw new Error("SourcingProvider required");
  return state;
}

export function SourcingProvider({ children }: { children: ReactNode }) {
  const [categoryId, setCategoryId] = useState("");
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [cache, setCache] = useState(() => emptyCache(""));
  const [scroll, setScroll] = useState(0);
  const [fromList, setFromList] = useState(false);
  return <Context.Provider value={{ categoryId, setCategoryId, categories, setCategories, cache, setCache,
    scroll, setScroll, fromList, setFromList }}>{children}</Context.Provider>;
}
