"use client";
import { useEffect, useState } from "react";
import { CHAT_UNREAD_CHANGED, watchChatForeground } from "./chat";
import { MOBILE_CUSTOMER_CHANGED } from "./customer-session";
import { requestMobileApi } from "./mobile-api";

export function useChatUnread(pathname: string, allowed: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!allowed) { setCount(0); return; }
    let disposed = false;
    let generation = 0;
    let foreground = false;
    let controller: AbortController | undefined;
    const update = () => {
      const current = ++generation;
      controller?.abort();
      if (!foreground) return;
      controller = new AbortController();
      void requestMobileApi<{ count: number }>("/client/chat/unread", { signal: controller.signal })
        .then(data => { if (!disposed && current === generation) setCount(data.count); }).catch(() => undefined);
    };
    const reset = () => { setCount(0); update(); };
    const stop = watchChatForeground(active => {
      if (active === foreground) return;
      foreground = active;
      update();
    });
    window.addEventListener(CHAT_UNREAD_CHANGED, update);
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, reset);
    return () => { disposed = true; ++generation; controller?.abort(); stop(); window.removeEventListener(CHAT_UNREAD_CHANGED, update); window.removeEventListener(MOBILE_CUSTOMER_CHANGED, reset); };
  }, [pathname, allowed]);
  return count;
}
