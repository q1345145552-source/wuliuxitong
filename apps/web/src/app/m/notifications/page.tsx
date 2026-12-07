"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { Bell } from "lucide-react";
import { useLanguage } from "../language-provider";
import { useNotifications } from "../notification-provider";
import { notificationTrackingPath } from "../notifications-data";
import { trackingStatus, trackingTime } from "../tracking-data";
import s from "../subpages.module.css";
import styles from "./page.module.css";

export default function Page() {
  const { t } = useLanguage();
  const { items, failed, seenAt, markSeen, retry } = useNotifications();
  // Freeze the visit's cutoff before acknowledging it. Polling must not erase these dots.
  const cutoff = useRef<number | null>(null);
  if (items !== null && cutoff.current === null) cutoff.current = seenAt;
  useEffect(() => { if (items !== null) markSeen(items); }, [items, markSeen]);

  return <main className={s.content}>
    <h2>{t("notifications")}</h2>
    {items === null && !failed ? <p role="status" aria-busy="true">{t("notificationsLoading")}</p>
      : items === null ? <div className={s.empty} role="alert"><p>{t("notificationsFailed")}</p><button type="button" onClick={() => retry()}>{t("sessionRetry")}</button></div>
      : !items.length ? <div className={s.empty}><Bell aria-hidden="true" size={36} /><p>{t("notificationsEmpty")}</p><p className={s.hint}>{t("notificationsEmptyHint")}</p></div>
      : <ul className={styles.list}>{items.map(row => <li key={row.id}>
        <Link href={notificationTrackingPath(row)} className={styles.notification}>
          <strong>{cutoff.current !== null && Date.parse(row.changedAt) > cutoff.current && <i className={styles.unreadDot} aria-label={t("notificationsUnread")} />}{row.trackingNo}</strong>
          <span>{t(trackingStatus(row.status))}</span>
          <time dateTime={row.changedAt}>{trackingTime(row.changedAt)}</time>
        </Link>
      </li>)}</ul>}
  </main>;
}
