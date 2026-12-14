"use client";

import Link from "next/link";
import { useLanguage } from "./language-provider";
import { useDemoState } from "./demo-state";
import { useRecentOrders } from "./recent-orders-state";
import { mobileStatusKey } from "./orders-data";
import { trackingTime } from "./tracking-data";
import styles from "./page.module.css";

export function RecentOrders() {
  const { t } = useLanguage();
  const { items, error, retry } = useRecentOrders();
  const { setList } = useDemoState();
  return <section className={styles.recentPanel} aria-labelledby="recent-orders-title">
    <div className={styles.sectionTitle}><h2 id="recent-orders-title">{t("recentOrders")}</h2><Link href="/m/orders" onClick={() => setList({ query: "", source: "", filter: "all", warehouse: "", scroll: 0 })}>{t("viewAllOrders")}</Link></div>
    {items?.map(order => <Link className={styles.recentOrder} key={order.trackingNo} href={`/m/orders/${encodeURIComponent(order.trackingNo)}`}>
      <strong>{order.trackingNo}</strong>
      <span>{order.itemName}</span>
      <span>{t(mobileStatusKey(order.currentStatus, order.statusGroup))}</span>
      <small>{t("orderUpdated")} <time dateTime={order.updatedAt || undefined}>{trackingTime(order.updatedAt)}</time></small>
    </Link>)}
    {error ? <div className={styles.recentStatus} role="alert"><p>{t("ordersFailed")}</p><button type="button" onClick={retry}>{t("sessionRetry")}</button></div>
      : items === null ? <><p className={styles.srOnly} role="status" aria-busy="true">{t("ordersLoading")}</p>
        {/* Round 82: rows the size of real ones until the list arrives. */}
        {[0, 1].map(n => <div key={n} className={`${styles.recentOrder} ${styles.recentSkeleton}`} data-skeleton="" aria-hidden="true">
          <strong><i className={styles.bone} style={{ width: "8.5em" }} /></strong><span><i className={styles.bone} style={{ width: "55%" }} /></span>
          <span><i className={styles.bone} style={{ width: "5em" }} /></span><small><i className={styles.bone} style={{ width: "10em" }} /></small>
        </div>)}</>
      : items.length === 0 ? <div className={styles.recentStatus}><p>{t("ordersEmpty")}</p><Link href="/m/prealert">{t("newPrealert")}</Link></div> : null}
  </section>;
}
