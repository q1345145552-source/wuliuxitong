import { useEffect, useState } from "react";
import { AUTH_SESSION_STORAGE_KEY, getOptionalSession, type AuthSession } from "../../auth/auth-session";
import type { CustomerBillsResponse } from "../../../../../packages/shared-types/customer-bills";

export type LoadStatement = (signal: AbortSignal) => Promise<CustomerBillsResponse>;
type View = CustomerBillsResponse | { state: "loading" };

function isCurrent(owner: AuthSession): boolean {
  const current = getOptionalSession();
  return current?.role === "client" && current.userId === owner.userId &&
    current.companyId === owner.companyId && current.token === owner.token;
}

/** 不落本地缓存。切号时清空旧账，不在上一位客户的工作台里自动展示下一户。 */
export function useStatement(load: LoadStatement, sessionEvent?: string) {
  const [view, setView] = useState<View>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const owner = getOptionalSession();
    if (!owner || owner.role !== "client") {
      setView({ state: "unavailable" });
      return;
    }
    const controller = new AbortController();
    const fail = () => {
      controller.abort();
      setView({ state: "unavailable" });
    };
    const timeout = window.setTimeout(fail, 16_000);
    const changed = () => { if (!isCurrent(owner)) fail(); };
    const storage = (event: StorageEvent) => {
      if (event.key === null || event.key === AUTH_SESSION_STORAGE_KEY || event.key === "mock_session_v1") changed();
    };
    const hide = () => {
      clearTimeout(timeout);
      controller.abort();
      setView({ state: "loading" });
    };
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      if (isCurrent(owner)) setAttempt(n => n + 1);
      else fail();
    };
    window.addEventListener("storage", storage);
    window.addEventListener("focus", changed);
    document.addEventListener("visibilitychange", changed);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    if (sessionEvent) window.addEventListener(sessionEvent, changed);

    async function read(session: AuthSession) {
      try {
        const data = await load(controller.signal);
        if (controller.signal.aborted) return;
        if (!isCurrent(session) || !data || (data.state !== "ok" && data.state !== "empty")) return fail();
        if (data.state === "ok" && (data.mark.trim().toLowerCase() !== session.userId.trim().toLowerCase() ||
            !data.summary || !Array.isArray(data.bills) || !Array.isArray(data.payments))) return fail();
        setView(data);
      } catch {
        if (!controller.signal.aborted) fail();
      } finally {
        clearTimeout(timeout);
      }
    }
    void read(owner);
    return () => {
      clearTimeout(timeout);
      controller.abort();
      window.removeEventListener("storage", storage);
      window.removeEventListener("focus", changed);
      document.removeEventListener("visibilitychange", changed);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      if (sessionEvent) window.removeEventListener(sessionEvent, changed);
    };
  }, [load, attempt, sessionEvent]);

  return { view, retry: () => { setView({ state: "loading" }); setAttempt(n => n + 1); } };
}
