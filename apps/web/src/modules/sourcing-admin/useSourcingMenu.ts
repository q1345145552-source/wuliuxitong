"use client";

import { useEffect, useState } from "react";
import type { AuthSession } from "../../auth/auth-session";
import { subscribeRealtime } from "../../services/realtime";
import { badge } from "../../services/sourcing-workbench-api";
import { pending } from "../../services/sourcing-admin-api";
import { canOpen, pages } from "./rules";

const event = "dh-sourcing-menu-refresh";
export function refreshMenu() {
  window.dispatchEvent(new Event(event));
}

export function useSourcingMenu(session: AuthSession | null, path: string) {
  const role = session?.role ?? "";
  const key = JSON.stringify([session?.companyId, session?.userId, role]);
  const [state, setState] = useState<{ key: string; pending: number; inquiries: number }>();
  useEffect(() => {
    if (role !== "staff" && role !== "admin") return;
    let sequence = 0;
    async function load() {
      const ticket = ++sequence;
      try {
        const [count, inquiries] = await Promise.all([pending(1, 1).then(r => r.total, () => null), badge().catch(() => null)]);
        if (ticket === sequence) setState(prev => {
          const last = prev?.key === key ? prev : undefined;
          return { key, pending: count ?? last?.pending ?? 0,
            inquiries: inquiries?.count ?? last?.inquiries ?? 0 };
        });
      } catch { /* 网络异常时保留最近一次成功结果 */ }
    }
    const visible = () => { if (!document.hidden) void load(); };
    void load();
    const unsubscribe = subscribeRealtime(["sourcing"], load);
    const timer = window.setInterval(visible, 60000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener(event, load);
    return () => {
      ++sequence;
      unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener(event, load);
    };
  }, [key, role, path]);
  const current = state?.key === key ? state : null;
  const hidden = pages.filter(page => !canOpen(role, page)).map(page => `${role}-func-sourcing-${page}`);
  return { hidden, inquiries: current?.inquiries ?? 0, pending: current?.pending ?? 0 };
}
