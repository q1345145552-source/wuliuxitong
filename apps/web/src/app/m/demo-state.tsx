"use client";

import { createContext, useContext, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import type { OrderFilter } from "./orders-data";

import { emptyPrealert, type PrealertDraft, type PrealertAttempt } from "./prealert-data";
// warehouse (2026-12-01): "" = all warehouses, otherwise a China warehouse id (wh_yiwu_01 …).
type ListState = { query: string; source: string; filter: OrderFilter; warehouse: string; scroll: number };
type DemoState = { attempt: PrealertAttempt | null; setAttempt: Dispatch<SetStateAction<PrealertAttempt | null>>; list: ListState; setList: Dispatch<SetStateAction<ListState>>; draft: PrealertDraft; setDraft: Dispatch<SetStateAction<PrealertDraft>>; parentEntry: string | null; setParentEntry: Dispatch<SetStateAction<string | null>> };
const Context = createContext<DemoState | null>(null);
// Customer memory is cleared on logout/account changes; no business data is stored on disk.
export function DemoStateProvider({ children }: { children: ReactNode }) {
  const [parentEntry, setParentEntry] = useState<string | null>(null);
  const [list, setList] = useState<ListState>({ query: "", source: "", filter: "all", warehouse: "", scroll: 0 });
  const [draft, setDraft] = useState<PrealertDraft>(emptyPrealert);
  const [attempt, setAttempt] = useState<PrealertAttempt | null>(null);
  return <Context.Provider value={{ attempt, setAttempt, list, setList, draft, setDraft, parentEntry, setParentEntry }}>{children}</Context.Provider>;
}
export function useDemoState() {
  const context = useContext(Context);
  if (!context) throw new Error("DemoStateProvider required");
  return context;
}
