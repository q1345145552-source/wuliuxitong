"use client";

/**
 * 系统后台「尾货清仓 → 询单工作台」（/staff/clearance/inquiries，尾货清仓第 74 轮）。所有员工和管理员都能用（不要尾货权限，老板定的第 3 条）。
 * 布局照员工端「客户消息」：左边询单列表，右边这张询单的对话（InquiryThread.tsx）；网址带 ?id=询单编号 直接打开那一张。
 *
 * 左边按状态分五个标签：待接单、跟进中、待客户确认（这三个从「进行中」那一份里分，一次请求，数字也从这里数）、已成交、已取消或超时
 * （已取消、已超时两份合起来）。每张显示唛头、主图、品名、数量、冻结倒计时（剩不到 2 小时变红）、谁在跟进、未读数；
 * 冻结快到期还没出账单的排最前面（后端排好的）。能按唛头或品名搜（后端没有搜索参数：在拿到的这一份里筛，每个标签最多 100 张）。
 * 倒计时按服务器时间每 15 秒重算一次（显示到分钟）；有进行中的到期了马上重拉列表，它就移到「已取消或超时」。
 * 新数据实时出现（clearance 主题）；另外列表 20 秒兜底刷一次（页面在前台时）。
 */
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { fetchStaffInquiries, type StaffInquiryItem } from "../../services/clearance-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { InquiryCountdown } from "./Countdown";
import { InquiryThread } from "./InquiryThread";
import { unitLabel } from "./ProductDetails";
import { ClearanceFrame, ErrorLine, Thumb, btnGhost, inputStyle, type ClearanceCtx } from "./ui";
import { INQUIRY_TABS, inquiryTabOf, isActiveInquiry, matchesInquirySearch, mergeClosedInquiries, remainingMs, type InquiryTab } from "./workbench-rules";

export default function ClearanceInquiryWorkbenchView() {
  return (
    <ClearanceFrame need="any" title="inquiriesTitle">
      {(ctx) => (
        <Suspense fallback={<p style={{ color: "var(--t-faint)", fontSize: 14 }}>{ctx.t("loading")}</p>}>
          <WorkbenchBody ctx={ctx} />
        </Suspense>
      )}
    </ClearanceFrame>
  );
}

const PAGE_SIZE = 100;
const LIST_FALLBACK_MS = 20_000;
const TICK_MS = 15_000;

type Lists = { active: StaffInquiryItem[]; activeTotal: number; done: StaffInquiryItem[] | null; doneTotal: number; closed: StaffInquiryItem[] | null; closedTotal: number };

function WorkbenchBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const [tab, setTab] = useState<InquiryTab>("open");
  const [lists, setLists] = useState<Lists | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [search, setSearch] = useState("");
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const gate = useRef(createRequestGate()).current;
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const searchParams = useSearchParams();
  const urlId = searchParams.get("id")?.trim() ?? "";
  const [selected, setSelected] = useState(urlId);
  useEffect(() => { setSelected(urlId); }, [urlId]);
  const select = (id: string) => {
    setSelected(id);
    window.history.replaceState(null, "", id ? `/staff/clearance/inquiries?id=${encodeURIComponent(id)}` : "/staff/clearance/inquiries");
  };

  const loadLists = useCallback(async () => {
    const ticket = gate.begin();
    const want = tabRef.current;
    try {
      const sentAt = Date.now();
      const [active, done, cancelled, expired] = await Promise.all([
        fetchStaffInquiries("active", 1, PAGE_SIZE),
        want === "done" ? fetchStaffInquiries("done", 1, PAGE_SIZE) : Promise.resolve(null),
        want === "closed" ? fetchStaffInquiries("cancelled", 1, PAGE_SIZE) : Promise.resolve(null),
        want === "closed" ? fetchStaffInquiries("expired", 1, PAGE_SIZE) : Promise.resolve(null),
      ]);
      if (!gate.isCurrent(ticket)) return;
      const server = Date.parse(active.serverTime);
      if (Number.isFinite(server)) setSkew(server - Math.round((sentAt + Date.now()) / 2));
      setNow(Date.now());
      setLists((prev) => ({
        active: active.items,
        activeTotal: active.total,
        done: done ? done.items : prev?.done ?? null,
        doneTotal: done ? done.total : prev?.doneTotal ?? 0,
        closed: cancelled && expired ? mergeClosedInquiries(cancelled.items, expired.items) : prev?.closed ?? null,
        closedTotal: cancelled && expired ? cancelled.total + expired.total : prev?.closedTotal ?? 0,
      }));
      setLoadError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [gate]);

  useEffect(() => { void loadLists(); }, [loadLists, tab]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void loadLists(); }), [loadLists]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void loadLists(); }, LIST_FALLBACK_MS);
    return () => window.clearInterval(timer);
  }, [loadLists]);

  // 倒计时：每 15 秒按服务器时间重算；有进行中的到期了就重拉一次列表（它会移到「已取消或超时」）
  const expiredSeen = useRef(new Set<string>());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const due = (lists?.active ?? []).filter((x) => remainingMs(x.frozenUntil, now, skew) <= 0 && !expiredSeen.current.has(x.id));
    if (due.length === 0) return;
    for (const x of due) expiredSeen.current.add(x.id);
    void loadLists();
  }, [lists, now, skew, loadLists]);

  const counts = useMemo(() => {
    const c: Record<InquiryTab, number | null> = { open: 0, following: 0, billed: 0, done: lists?.done ? lists.doneTotal : null, closed: lists?.closed ? lists.closedTotal : null };
    for (const x of lists?.active ?? []) {
      if (remainingMs(x.frozenUntil, now, skew) <= 0) continue;
      const k = inquiryTabOf(x.status);
      c[k] = (c[k] ?? 0) + 1;
    }
    return c;
  }, [lists, now, skew]);

  const shown = useMemo(() => {
    if (!lists) return null;
    const base = tab === "done" ? lists.done : tab === "closed" ? lists.closed : lists.active.filter((x) => x.status === tab && remainingMs(x.frozenUntil, now, skew) > 0);
    return base ? base.filter((x) => matchesInquirySearch(x, search)) : null;
  }, [lists, tab, search, now, skew]);
  const truncated = !!lists && ((tab === "done" && lists.doneTotal > PAGE_SIZE) || (tab === "closed" && (lists.closed?.length ?? 0) < lists.closedTotal) || (["open", "following", "billed"].includes(tab) && lists.activeTotal > PAGE_SIZE));

  return (
    <div className={selected ? "cs-inbox cs-inbox--open" : "cs-inbox"} data-workbench style={{ height: "calc(100dvh - 150px)", minHeight: 520, display: "flex", gap: 12 }}>
      <aside className="cs-inbox-list" style={{ width: 330, flexShrink: 0, display: "flex", flexDirection: "column", border: "1px solid var(--l-soft)", borderRadius: 10, background: "var(--white)", overflow: "hidden" }}>
        <div style={{ padding: 10, borderBottom: "1px solid var(--l-soft)", display: "grid", gap: 8 }}>
          <div>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("inquirySearchPlaceholder")} aria-label={t("inquirySearchPlaceholder")} style={inputStyle} />
            <div data-search-scope style={{ fontSize: 11, color: "var(--t-faint)", marginTop: 2 }}>{t("searchScope")}</div>
          </div>
          <div role="tablist" aria-label={t("inquiriesTitle")} style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
            {INQUIRY_TABS.map((k) => {
              const n = counts[k];
              return (
                <button key={k} type="button" role="tab" data-tab={k} aria-selected={tab === k} onClick={() => setTab(k)}
                  style={{ flex: "1 1 auto", border: `1px solid ${tab === k ? "var(--c-blue)" : "var(--l-strong)"}`, background: tab === k ? "var(--c-blue)" : "var(--white)", color: tab === k ? "var(--white)" : "var(--t-strong)", borderRadius: 6, padding: "4px 6px", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" }}>
                  {t(`itab_${k}`)}{n !== null && n > 0 ? ` ${n}` : ""}
                </button>
              );
            })}
          </div>
        </div>
        <div style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
          {loadError ? (
            <div style={{ padding: 10 }}>
              <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
              <button type="button" onClick={() => void loadLists()} style={btnGhost}>{t("retry")}</button>
            </div>
          ) : null}
          {!shown && !loadError ? <div style={{ padding: 16, fontSize: 13, color: "var(--t-faint)" }}>{t("loading")}</div> : null}
          {truncated ? <div style={{ padding: "6px 12px", fontSize: 12, color: "var(--c-amber-deep)", background: "var(--c-amber-bg)" }}>{t("listTruncated", { n: PAGE_SIZE })}</div> : null}
          {shown && shown.length === 0 ? <div style={{ padding: 16, fontSize: 13, color: "var(--t-faint)" }}>{search.trim() ? t("inquiryEmptySearch") : t("inquiryEmpty")}</div> : null}
          {(shown ?? []).map((x) => {
            const active = x.id === selected;
            const ms = remainingMs(x.frozenUntil, now, skew);
            return (
              <button key={x.id} type="button" data-inquiry={x.id} onClick={() => select(x.id)} aria-current={active ? "true" : undefined}
                style={{ display: "flex", gap: 10, width: "100%", textAlign: "left", border: "none", borderBottom: "1px solid var(--s-cool-2)", background: active ? "var(--c-green-bg)" : "var(--white)", padding: "10px 12px", cursor: "pointer" }}>
                <Thumb url={x.mainImageUrl} size={44} alt={x.productName} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                    <span style={{ fontWeight: 600, fontFamily: "var(--a3-mono, monospace)", fontSize: 13, color: "var(--t-heading)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.clientMark}</span>
                    {x.unreadCount > 0 ? (
                      <span data-unread={x.unreadCount} aria-label={t("unreadN", { n: x.unreadCount })} style={{ minWidth: 18, height: 18, borderRadius: 9, background: "var(--c-red)", color: "var(--white)", fontSize: 11, lineHeight: "18px", textAlign: "center", padding: "0 5px", flexShrink: 0 }}>
                        {x.unreadCount > 99 ? "99+" : x.unreadCount}
                      </span>
                    ) : null}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--t-strong)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginTop: 2 }}>{x.productName}</div>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 6, fontSize: 12, color: "var(--t-muted)", marginTop: 2 }}>
                    <span style={{ whiteSpace: "nowrap" }}>{x.qty.toLocaleString("en-US")} {unitLabel(ctx, x.unit)}</span>
                    {isActiveInquiry(x.status) && ms > 0 ? <InquiryCountdown ctx={ctx} ms={ms} /> : <span style={{ whiteSpace: "nowrap" }}>{t(`istatus_${isActiveInquiry(x.status) ? "expired" : x.status}` as Parameters<typeof t>[0])}</span>}
                  </div>
                  <div style={{ fontSize: 11, color: x.handler ? "var(--t-muted)" : "var(--c-amber-deep)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {x.handler ? t("handlerIs", { name: x.handler.isMe ? t("me") : x.handler.name }) : t("noHandler")}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>
      <section className="cs-inbox-thread" style={{ flex: 1, minWidth: 0 }}>
        {selected ? (
          <InquiryThread
            key={selected}
            ctx={ctx}
            id={selected}
            now={now}
            skew={skew}
            activeList={lists?.active ?? []}
            onChanged={() => void loadLists()}
            onBack={() => select("")}
          />
        ) : (
          <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center", border: "1px dashed var(--l-strong)", borderRadius: 10, color: "var(--t-faint)", fontSize: 14 }}>
            {t("pickInquiry")}
          </div>
        )}
      </section>
    </div>
  );
}
