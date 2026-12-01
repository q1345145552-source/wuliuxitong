"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useDemoState } from "../../demo-state";
import { useLanguage } from "../../language-provider";
import { MobileApiError } from "../../mobile-api";
import { mobileUnitKey } from "../../orders-data";
import { warehouseKeys } from "../../prealert-data";
import { fetchMobileTracking, trackingStatus, trackingTime, type MobileTracking } from "../../tracking-data";
import s from "../../subpages.module.css";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { t } = useLanguage();
  const router = useRouter();
  const { parentEntry, setParentEntry } = useDemoState();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ id: string; data?: MobileTracking; error?: "missing" | "failed" } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    void fetchMobileTracking(id, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ id, data });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setResult({ id, error: error instanceof MobileApiError && (error.status === 403 || error.status === 404) ? "missing" : "failed" });
    });
    return () => controller.abort();
  }, [id, attempt]);
  const current = result?.id === id ? result : null;
  const order = current?.data;
  if (!current) return <main className={s.content} role="status" aria-busy="true">{t("trackingLoading")}</main>;
  if (!order) return <main className={s.content}><div className={s.empty} role="alert"><p>{t(current.error === "missing" ? "trackingMissing" : "trackingFailed")}</p>{current.error === "failed" && <button onClick={() => setAttempt(value => value + 1)}>{t("sessionRetry")}</button>}</div></main>;
  return <main className={s.content}>
    <div className={s.hero}><small>{order.trackingNo}</small><h2>{t(trackingStatus(order.currentStatus))}</h2><p>{t("method")}: {order.transportMode ? t(order.transportMode === "land" ? "road" : "sea") : "—"}</p>{order.partialAhead && <p>{t("trackingPartial")}</p>}</div>
    {order.parentTrackingNo && <button className={s.secondary} onClick={() => {
      // Parent links push a real route: keep the parent/list history and scroll restoration.
      if (parentEntry === order.parentTrackingNo) router.back();
      else router.replace(`/m/orders/${encodeURIComponent(order.parentTrackingNo!)}`);
    }}>{t("parentShipment")} · {order.parentTrackingNo}</button>}
    <section className={s.card}><h3>{t("shipmentInfo")}</h3><dl>
      <dt>{t("itemName")}</dt><dd>{order.itemName || "—"}</dd>
      <dt>{t("products")}</dt><dd>{order.products?.length ? order.products.map((product, i) => <p key={i}>{product.itemName} · {product.packageCount ?? "—"} {t(mobileUnitKey(order.packageUnit, product.packageCount))}</p>) : "—"}</dd>
      <dt>{t("trackingQuantity")}</dt><dd>{order.packageCount ?? "—"} {t(mobileUnitKey(order.packageUnit, order.packageCount))}</dd>
      <dt>{t("warehouse")}</dt><dd>{order.warehouseId && warehouseKeys[order.warehouseId] ? t(warehouseKeys[order.warehouseId]) : "—"}</dd>
      <dt>{t("trackingRecipient")}</dt><dd>{order.receiverNameTh || "—"}</dd>
      <dt>{t("receiver")}</dt><dd>{order.receiverAddressTh || "—"}</dd>
    </dl></section>
    {!!order.children?.length && <section className={s.card}><h3>{t("childShipments")}</h3>{order.children.map(child => <Link className={s.menu} key={child.trackingNo} href={`/m/orders/${encodeURIComponent(child.trackingNo)}`} onClick={() => {
      setParentEntry(order.trackingNo);
    }}>{child.trackingNo}<span>{t(trackingStatus(child.currentStatus))} ›</span></Link>)}</section>}
    <h3>{t("timeline")}</h3>{order.timeline.length ? <ol className={s.timeline}>{order.timeline.map((event, i) => <li key={i}><strong>{t(trackingStatus(event.toStatus))}</strong><time dateTime={event.changedAt}>{trackingTime(event.changedAt)}</time></li>)}</ol> : <p className={s.hint}>{t("trackingEmpty")}</p>}
    {order.lastmile && <section className={s.card}><h3>{t("trackingDelivery")}</h3><p>{t(order.lastmile.status)}</p><time dateTime={order.lastmile.changedAt ?? undefined}>{order.lastmile.changedAt ? trackingTime(order.lastmile.changedAt) : "—"}</time></section>}
  </main>;
}
