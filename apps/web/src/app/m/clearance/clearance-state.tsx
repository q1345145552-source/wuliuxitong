"use client";

import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { ClearanceCategory, ClearanceItem } from "../clearance-data";

/**
 * Memory for the clearance section only. It lives in clearance/layout.tsx, so going from the list to a product
 * and back keeps the loaded cards, the chosen category and the scroll position. Leaving the section, signing in
 * or switching accounts (CustomerMemoryBoundary) drops it.
 */
export type ClearanceListCache = { key: string; items: ClearanceItem[]; page: number; total: number; error: boolean };
export const emptyClearanceCache = (key: string): ClearanceListCache => ({ key, items: [], page: 0, total: 0, error: false });

type ClearanceState = {
  categoryId: string; setCategoryId: Dispatch<SetStateAction<string>>;
  categories: ClearanceCategory[] | null; setCategories: Dispatch<SetStateAction<ClearanceCategory[] | null>>;
  cache: ClearanceListCache; setCache: Dispatch<SetStateAction<ClearanceListCache>>;
  /** Window scroll to restore when the list is shown again. */
  scroll: number; setScroll: Dispatch<SetStateAction<number>>;
  /** A product was opened from the list, so the list is right underneath it in history. */
  openedFromList: boolean; setOpenedFromList: Dispatch<SetStateAction<boolean>>;
};

const Context = createContext<ClearanceState | null>(null);

export function ClearanceStateProvider({ children }: { children: ReactNode }) {
  const [categoryId, setCategoryId] = useState("");
  const [categories, setCategories] = useState<ClearanceCategory[] | null>(null);
  const [cache, setCache] = useState(() => emptyClearanceCache(""));
  const [scroll, setScroll] = useState(0);
  const [openedFromList, setOpenedFromList] = useState(false);
  return <Context.Provider value={{ categoryId, setCategoryId, categories, setCategories, cache, setCache, scroll, setScroll, openedFromList, setOpenedFromList }}>{children}</Context.Provider>;
}

export function useClearanceState(): ClearanceState {
  const state = useContext(Context);
  if (!state) throw new Error("ClearanceStateProvider required");
  return state;
}
