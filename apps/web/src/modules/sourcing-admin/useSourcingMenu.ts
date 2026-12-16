"use client";

import { useEffect, useState } from "react";
import type { AuthSession } from "../../auth/auth-session";
import { subscribeRealtime } from "../../services/realtime";
import { pending, permissions } from "../../services/sourcing-admin-api";
import { canOpen, pages, type Permission } from "./rules";

const event = "dh-sourcing-menu-refresh";
export function refreshMenu() {
  window.dispatchEvent(new Event(event));
}

export function useSourcingMenu(session: AuthSession | null, path: string) {
  const role = session?.role ?? "";
  const key = JSON.stringify([session?.companyId, session?.userId, role]);
  const [state, setState] = useState<{ key: string; grants: Permission[]; pending: number }>();
  useEffect(() => {
    if (role !== "staff" && role !== "admin") return;
    let sequence = 0;
    async function load() {
      const ticket = ++sequence;
      try {
        const grants = await permissions();
        const count = canOpen(role, grants, "review") ? await pending(1, 1).then(r => r.total, () => 0) : 0;
        if (ticket === sequence) setState({ key, grants, pending: count });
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
  const hidden = pages.filter(page => !canOpen(role, current?.grants ?? [], page)).map(page => `${role}-func-sourcing-${page}`);
  return { hidden, pending: current?.pending ?? 0 };
}
