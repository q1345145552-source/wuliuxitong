"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useDemoState } from "../../demo-state";
import { useLanguage } from "../../language-provider";
import { navigateWithTransition } from "../../mobile-shell";
import { watchTracking } from "../../../../modules/shipment/watch-tracking";
import { watchChatForeground } from "../../chat";
import { MobileApiError } from "../../mobile-api";
import { mobileUnitKey } from "../../orders-data";
import { useOrdersState, emptyOrdersCache } from "../../orders-state";
import { classifyStatusGroup } from "../../../../../../../packages/shared-types/shipment-status";
import { warehouseKeys } from "../../prealert-data";
import { backToParent, fetchMobileTracking, opensElsewhere, trackingStatus, trackingTime, wholeChildRedirect, type MobileTracking } from "../../tracking-data";
import s from "../../subpages.module.css";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLanguage();
  const router = useRouter();
  const { parentEntry, setParentEntry, list } = useDemoState();
  const { setCache } = useOrdersState();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; data?: MobileTracking; error?: "missing" | "failed" } | null>(null);
  // 这一页是从哪张原单的「子运单」点进来的（2026-12-26 Codex 审查第 2 轮）：进页时读一次、马上清掉全局那份，之后只认这一页自己记的。
  // 全局那份不清会一直留着，下次从老链接、直接输网址进来也被当成「从原单点进来」，一退就退到不相干的页面
  const cameFromParentRef = useRef<string | null>(null);
  useEffect(() => {
    cameFromParentRef.current = parentEntry;
    if (parentEntry !== null) setParentEntry(null);
    // 只在换了一张单时读一次：刚清掉变成的 null 不能把记下的来源冲掉
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // 换到原单页用（2026-12-26）：放进 ref 再用，不进下面那个 effect 的依赖 —— 那个 effect 一重跑就把整页数据重拉一遍
  const routerRef = useRef(router);
  useEffect(() => { routerRef.current = router; }, [router]);
  useEffect(() => {
    setResult(null);
    // 移动端沿用移动 API 和原生前后台事件，不依赖网页同源的 /auth/events。
    return watchTracking(async (signal, silent) => {
      try {
        const data = await fetchMobileTracking(id, signal);
        if (signal.aborted) return;
        // 没分柜的子单（2026-12-26）：对外就是原单，换到原单页看合在一起的那份（老链接、直接输网址，或者看着看着别的柜卸掉了）。
        // 这一页是从原单「子运单」点进来的就退回去，别的换成原单页（跟下面「父运单」按钮同一条，见 tracking-data.ts）
        const redirect = wholeChildRedirect(data, cameFromParentRef.current);
        if (redirect) {
          if (redirect.back) navigateWithTransition("back", () => routerRef.current.back());
          else navigateWithTransition("forward", () => routerRef.current.replace(`/m/orders/${encodeURIComponent(redirect.to)}`));
          return;
        }
        setResult({ id, data });
        // 返回运单列表时复用的是内存里的卡片，不能把更新前的状态再显示出来。
        setCache(previous => {
          const index = previous.items.findIndex(row => row.trackingNo === data.trackingNo);
          const old = previous.items[index];
          if (!old || old.currentStatus === data.currentStatus) return previous;
          const statusGroup = classifyStatusGroup(data.currentStatus);
          // 已离开当前分组：回列表时重查，不在旧分页里硬删一行导致漏票。
          if (list.filter !== "all" && list.filter !== statusGroup) return emptyOrdersCache("");
          const items = previous.items.slice();
          items[index] = { ...old, currentStatus: data.currentStatus, statusGroup };
          return { ...previous, items };
        });
      } catch (error: unknown) {
        if (signal.aborted) return;
        const missing = error instanceof MobileApiError && (error.status === 403 || error.status === 404);
        if (silent && error instanceof MobileApiError && (error.kind === "connection" || (error.status ?? 0) >= 500)) return;
        setResult({ id, error: missing ? "missing" : "failed" });
      }
    }, { live: true, watchForeground: watchChatForeground });
  }, [id, attempt, setCache, list.filter]);
  const current = result?.id === id ? result : null;
  const order = current?.data;
  // Round 82: while loading, the page's own blocks in grey (same sizes), so the details appear in place.
  if (!current) return <main className={s.content}>
    <p className={s.srOnly} role="status" aria-busy="true">{t("trackingLoading")}</p>
    <div className={`${s.skeleton}`} data-skeleton="" aria-hidden="true">
      <div className={s.hero}><small><i className={s.bone} style={{ width: "8em" }} /></small><h2><i className={s.bone} style={{ width: "9em" }} /></h2><p><i className={s.bone} style={{ width: "10em" }} /></p></div>
      <section className={s.card}><h3><i className={s.bone} style={{ width: "7em" }} /></h3><dl>
        {[0, 1, 2, 3, 4, 5].map(n => <div key={n}><dt><i className={s.bone} style={{ width: "5em" }} /></dt><dd><i className={s.bone} style={{ width: n % 2 ? "40%" : "65%" }} /></dd></div>)}
      </dl></section>
    </div>
  </main>;
  if (!order) return <main className={s.content}><div className={s.empty} role="alert"><p>{t(current.error === "missing" ? "trackingMissing" : "trackingFailed")}</p>{current.error === "failed" && <button onClick={() => setAttempt(value => value + 1)}>{t("sessionRetry")}</button>}</div></main>;
  return <main className={s.content}>
    <div className={s.hero}><small>{order.trackingNo}</small><h2>{t(trackingStatus(order.currentStatus))}</h2><p>{t("method")}: {order.transportMode ? t(order.transportMode === "land" ? "road" : "sea") : "—"}</p>{order.partialAhead && <p>{t("trackingPartial")}</p>}</div>
    {order.parentTrackingNo && <button className={s.secondary} onClick={() => {
      // Parent links push a real route: keep the parent/list history and scroll restoration.
      // 只认这一页进来时记下的来源（全局那份进页就清了，不会残留）
      if (backToParent(order.parentTrackingNo!, cameFromParentRef.current)) navigateWithTransition("back", () => router.back());
      else navigateWithTransition("forward", () => router.replace(`/m/orders/${encodeURIComponent(order.parentTrackingNo!)}`));
    }}>{t("parentShipment")} · {order.parentTrackingNo}</button>}
    <section className={s.card}><h3>{t("shipmentInfo")}</h3><dl>
      <dt>{t("itemName")}</dt><dd>{order.itemName || "—"}</dd>
      <dt>{t("products")}</dt><dd>{order.products?.length ? order.products.map((product, i) => <p key={i}>{product.itemName} · {product.packageCount ?? "—"} {t(mobileUnitKey(order.packageUnit, product.packageCount))}</p>) : "—"}</dd>
      <dt>{t("trackingQuantity")}</dt><dd>{order.packageCount ?? "—"} {t(mobileUnitKey(order.packageUnit, order.packageCount))}</dd>
      <dt>{t("warehouse")}</dt><dd>{order.warehouseId && warehouseKeys[order.warehouseId] ? t(warehouseKeys[order.warehouseId]) : "—"}</dd>
      <dt>{t("trackingRecipient")}</dt><dd>{order.receiverNameTh || "—"}</dd>
      <dt>{t("receiver")}</dt><dd>{order.receiverAddressTh || "—"}</dd>
    </dl></section>
    {!!order.children?.length && <section className={s.card}><h3>{t("childShipments")}</h3>{order.children.map(child => <Link className={s.menu} key={child.trackingNo} href={`/m/orders/${encodeURIComponent(child.trackingNo)}`} onClick={event => {
      // 只在当前这一页真要跳过去时记来源（2026-12-26 审查第 3、4 轮）：按住改键 / 中键 / 新窗口是在别处打开、当前页不走，
      // 记了会留下来，以后从老链接进子单又被当成「从原单点进来」，一退就退错页。
      // 不能放 onNavigate：手机外壳（mobile-shell.tsx）在捕获阶段先拦下普通点击、自己跳，Next 的 Link 看到拦过就不往下走，onNavigate 根本不调
      if (opensElsewhere(event)) return;
      setParentEntry(order.trackingNo);
    }}>{child.trackingNo}<span>{t(trackingStatus(child.currentStatus))} ›</span></Link>)}</section>}
    <h3>{t("timeline")}</h3>{order.timeline.length ? <ol className={s.timeline}>{order.timeline.map((event, i) => <li key={i}><strong>{t(trackingStatus(event.toStatus))}</strong><time dateTime={event.changedAt}>{trackingTime(event.changedAt)}</time></li>)}</ol> : <p className={s.hint}>{t("trackingEmpty")}</p>}
    {order.lastmile && <section className={s.card}><h3>{t("trackingDelivery")}</h3><p>{t(order.lastmile.status)}</p><time dateTime={order.lastmile.changedAt ?? undefined}>{order.lastmile.changedAt ? trackingTime(order.lastmile.changedAt) : "—"}</time></section>}
  </main>;
}
