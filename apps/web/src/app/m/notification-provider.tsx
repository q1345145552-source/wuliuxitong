"use client";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createNotificationStore } from "./notification-store";

const Context = createContext<ReturnType<typeof createNotificationStore> | null>(null);
export function NotificationProvider({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  const [store] = useState(createNotificationStore);
  useEffect(() => { if (allowed) return store.start(); }, [allowed, store]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
export function useNotifications() {
  const store = useContext(Context);
  if (!store) throw new Error("NotificationProvider required");
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...snapshot, markSeen: store.markSeen, retry: store.retry };
}
