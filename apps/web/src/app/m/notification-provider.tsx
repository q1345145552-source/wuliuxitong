"use client";
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createNotificationStore } from "./notification-store";
import { PUSH_RECEIVED } from "./push";

const Context = createContext<ReturnType<typeof createNotificationStore> | null>(null);
export function NotificationProvider({ allowed, children }: { allowed: boolean; children: ReactNode }) {
  const [store] = useState(createNotificationStore);
  useEffect(() => { if (allowed) return store.start(); }, [allowed, store]);
  // A push that arrives or is opened while the App is in front refreshes the list and badge at once,
  // then once more shortly after in case a poll was already in flight when it arrived.
  useEffect(() => {
    if (!allowed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const received = (event: Event) => {
      if ((event as CustomEvent).detail === "chatReply") return;
      store.retry();
      clearTimeout(timer);
      timer = setTimeout(store.retry, 2000);
    };
    window.addEventListener(PUSH_RECEIVED, received);
    return () => { clearTimeout(timer); window.removeEventListener(PUSH_RECEIVED, received); };
  }, [allowed, store]);
  return <Context.Provider value={store}>{children}</Context.Provider>;
}
export function useNotifications() {
  const store = useContext(Context);
  if (!store) throw new Error("NotificationProvider required");
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...snapshot, markSeen: store.markSeen, retry: store.retry };
}
