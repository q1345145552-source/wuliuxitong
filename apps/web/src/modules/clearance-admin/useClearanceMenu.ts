"use client";

/**
 * 左边菜单「尾货清仓」这一组（尾货清仓第 71 轮）：谁看得到哪几项、「审核」旁边的待审核数量。
 *
 * - 权限每次现问后端（/staff/clearance-permissions/mine），不放进登录信息：管理员在「员工管理」里一取消，
 *   那个员工刷新页面（或换页、或收到实时推送）就看不到对应菜单。
 * - 待审核数量：有审核权限才问；进来、换页、切回这个标签页、收到「clearance 变了」的实时推送时问，另外 60 秒兜底一次。
 * - 询单工作台的数字（第 74 轮）：所有员工和管理员都问（/staff/clearance-inquiries/badge 的 count = 待接单 + 有未读的询单，
 *   同一张两样都占只算一次），时机同上；工作台里标了已读、接了单会发 CLEARANCE_MENU_EVENT，菜单马上重问。
 * - 只给 admin / staff；客户、代理不问（接口会 403）。
 * - 晚回来的旧结果不盖新的（request-gate）。问不到就保持原样，不打扰人。
 */
import { useEffect, useRef, useState } from "react";
import type { AuthSession } from "../../auth/auth-session";
import { fetchClearancePending, fetchMyClearancePermissions } from "../../services/clearance-admin-api";
import { fetchInquiryBadge } from "../../services/clearance-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { CLEARANCE_PERMISSIONS, isOneOf, type ClearancePermission } from "./rules";

const FALLBACK_MS = 60_000;
/** 页面里改了尾货数据（提交、审核、下架）时发这个，菜单马上重问一次 */
export const CLEARANCE_MENU_EVENT = "dh-clearance-menu-refresh";

export function notifyClearanceMenu(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CLEARANCE_MENU_EVENT));
}

export function useClearanceMenu(session: AuthSession | null, path: string): { perms: ReadonlySet<ClearancePermission> | null; pending: number; inquiries: number } {
  const role = session?.role;
  const enabled = role === "admin" || role === "staff";
  const [perms, setPerms] = useState<ReadonlySet<ClearancePermission> | null>(null);
  const [pending, setPending] = useState(0);
  const [inquiries, setInquiries] = useState(0);
  const gate = useRef(createRequestGate()).current;

  useEffect(() => {
    if (!enabled) { setPerms(null); setPending(0); setInquiries(0); return; }
    let stopped = false;
    let inFlight = false;
    let again = false;
    const load = async () => {
      if (inFlight) { again = true; return; }
      inFlight = true;
      const ticket = gate.begin();
      try {
        const [list, badge] = await Promise.all([
          fetchMyClearancePermissions(),
          // 询单数字问不到不连累权限和待审核（问不到就保持原样）
          fetchInquiryBadge().then((b) => Number(b.count) || 0, () => null),
        ]);
        const next = new Set(list.filter((p): p is ClearancePermission => isOneOf(CLEARANCE_PERMISSIONS, p)));
        let count = 0;
        if (next.has("clearance_review")) count = (await fetchClearancePending({ page: 1, pageSize: 1 })).total ?? 0;
        if (!stopped && gate.isCurrent(ticket)) {
          setPerms(next);
          setPending(Number(count) || 0);
          if (badge !== null) setInquiries(badge);
        }
      } catch {
        /* 问不到就保持原样 */
      } finally {
        inFlight = false;
        if (again && !stopped) { again = false; void load(); }
      }
    };
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, FALLBACK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    const onRefresh = () => { void load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(CLEARANCE_MENU_EVENT, onRefresh);
    const unsubscribe = subscribeRealtime(["clearance"], onRefresh);
    return () => {
      stopped = true;
      unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(CLEARANCE_MENU_EVENT, onRefresh);
    };
  }, [enabled, role, session?.userId, session?.companyId, path, gate]);

  return { perms: enabled ? perms : null, pending: enabled ? pending : 0, inquiries: enabled ? inquiries : 0 };
}
