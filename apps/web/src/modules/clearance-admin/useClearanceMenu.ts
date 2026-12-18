"use client";

/**
 * 左边菜单「尾货清仓」这一组（尾货清仓第 71 轮）：「审核」旁边的待审核数量、询单工作台的数字、「举报」旁边的未处理数（第 100 轮）。
 *
 * - 第 100 轮起（照工厂货源第 93 轮）所有员工都有尾货发布、审核权限：菜单谁看得到哪几项只按角色判（rules.ts clearanceHiddenMenuIds），
 *   不再等 /staff/clearance-permissions/mine。
 * - 待审核数量 = 待审核的商品 + 待审核的商品改动（卖家改了已上架商品的内容）；举报数字 = 未处理的举报。
 *   进来、换页、切回这个标签页、收到「clearance 变了」的实时推送时问，另外 60 秒兜底一次。
 * - 询单工作台的数字（第 74 轮）：/staff/clearance-inquiries/badge 的 count = 待接单 + 有未读的询单，同一张两样都占只算一次；
 *   工作台里标了已读、接了单会发 CLEARANCE_MENU_EVENT，菜单马上重问。
 * - 只给 admin / staff；客户、代理不问（接口会 403）。
 * - 晚回来的旧结果不盖新的（request-gate）。哪个数字问不到就保持那个数字原样，不连累别的。
 */
import { useEffect, useRef, useState } from "react";
import type { AuthSession } from "../../auth/auth-session";
import { fetchClearancePending, fetchClearanceReports, fetchClearanceRevisions } from "../../services/clearance-admin-api";
import { fetchInquiryBadge } from "../../services/clearance-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";

const FALLBACK_MS = 60_000;
/** 页面里改了尾货数据（提交、审核、下架、处理举报）时发这个，菜单马上重问一次 */
export const CLEARANCE_MENU_EVENT = "dh-clearance-menu-refresh";

export function notifyClearanceMenu(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(CLEARANCE_MENU_EVENT));
}

export function useClearanceMenu(session: AuthSession | null, path: string): { pending: number; inquiries: number; reports: number } {
  const role = session?.role;
  const enabled = role === "admin" || role === "staff";
  const [pending, setPending] = useState(0);
  const [inquiries, setInquiries] = useState(0);
  const [reports, setReports] = useState(0);
  const gate = useRef(createRequestGate()).current;

  useEffect(() => {
    if (!enabled) { setPending(0); setInquiries(0); setReports(0); return; }
    let stopped = false;
    let inFlight = false;
    let again = false;
    const load = async () => {
      if (inFlight) { again = true; return; }
      inFlight = true;
      const ticket = gate.begin();
      try {
        // 几个数字各问各的：问不到的那个是 null，保持原样
        const [products, revisions, badge, open] = await Promise.all([
          fetchClearancePending({ page: 1, pageSize: 1 }).then((r) => Number(r.total) || 0, () => null),
          fetchClearanceRevisions({ page: 1, pageSize: 1 }).then((r) => Number(r.total) || 0, () => null),
          fetchInquiryBadge().then((b) => Number(b.count) || 0, () => null),
          fetchClearanceReports({ status: "open", page: 1, pageSize: 1 }).then((r) => Number(r.counts?.open ?? r.total) || 0, () => null),
        ]);
        if (!stopped && gate.isCurrent(ticket)) {
          if (products !== null && revisions !== null) setPending(products + revisions);
          if (badge !== null) setInquiries(badge);
          if (open !== null) setReports(open);
        }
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

  return { pending: enabled ? pending : 0, inquiries: enabled ? inquiries : 0, reports: enabled ? reports : 0 };
}
