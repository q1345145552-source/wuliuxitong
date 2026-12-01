"use client";
import { createContext, useContext, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import type { MobileOrder } from "./orders-data";
export type OrdersCache = { key: string; items: MobileOrder[]; page: number; total: number; error: boolean };
export const emptyOrdersCache = (key: string): OrdersCache => ({ key, items: [], page: 0, total: 0, error: false });
const Context = createContext<{ cache: OrdersCache; setCache: Dispatch<SetStateAction<OrdersCache>> } | null>(null);
export function OrdersStateProvider({ children }: { children: ReactNode }) {
  const [cache, setCache] = useState(() => emptyOrdersCache(""));
  return <Context.Provider value={{ cache, setCache }}>{children}</Context.Provider>;
}
export function useOrdersState() {
  const value = useContext(Context);
  if (!value) throw new Error("OrdersStateProvider required");
  return value;
}
