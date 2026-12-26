"use client";
import Link from "next/link";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { Bell } from "lucide-react";
import { useLanguage } from "../language-provider";
import { useNotifications } from "../notification-provider";
import { groupNotificationsByDay, bangkokDayKey, notificationClock, notificationDayLabel, notificationTrackingPath, watchBangkokDay } from "../notifications-data";
import { trackingStatus } from "../tracking-data";
import s from "../subpages.module.css";
import styles from "./page.module.css";

const currentDay = () => bangkokDayKey(Date.now());
const serverDay = () => "";

export default function Page() {
  const { t, language } = useLanguage();
  const { items, failed, seenAt, markSeen, retry } = useNotifications();
  // Today in Bangkok (same clock as the tracking page); re-read at Bangkok midnight and on return to the foreground.
  const today = useSyncExternalStore(watchBangkokDay, currentDay, serverDay);
  // Freeze the visit's cutoff before acknowledging it. Polling must not erase these dots.
  const cutoff = useRef<number | null>(null);
  if (items !== null && cutoff.current === null) cutoff.current = seenAt;
  useEffect(() => { if (items !== null) markSeen(items); }, [items, markSeen]);

  return <main className={s.content}>
    <h2 className={s.srOnly}>{t("notifications")}</h2>
    {/* Round 82: the first load shows grey rows the size of real ones; they are replaced in place. */}
    {items === null && !failed ? <><p className={s.srOnly} role="status" aria-busy="true">{t("notificationsLoading")}</p>
      <div className={`${styles.group} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
        <h3 className={styles.groupTitle}><i className={s.bone} style={{ width: "5em" }} /></h3>
        <ul className={styles.list}>{[0, 1, 2, 3, 4, 5].map(n => <li key={n}><span className={styles.notification}>
          <strong><i className={s.bone} style={{ width: "7.5em" }} /></strong>
          <span className={styles.meta}><span className={styles.status}><i className={s.bone} style={{ width: "5em" }} /></span><time><i className={s.bone} style={{ width: "2.6em" }} /></time></span>
          <span className={styles.itemName}><i className={s.bone} style={{ width: n % 2 ? "35%" : "55%" }} /></span>
        </span></li>)}</ul>
      </div></>
      : items === null ? <div className={s.empty} role="alert"><p>{t("notificationsFailed")}</p><button type="button" onClick={() => retry()}>{t("sessionRetry")}</button></div>
      : !items.length ? <div className={s.empty}><Bell aria-hidden="true" size={36} /><p>{t("notificationsEmpty")}</p><p className={s.hint}>{t("notificationsEmptyHint")}</p></div>
      : today ? groupNotificationsByDay(items, today).map(group => <div key={group.key} className={styles.group}>
        <h3 className={styles.groupTitle}>{group.kind === "today" ? t("notificationsToday") : group.kind === "yesterday" ? t("notificationsYesterday") : notificationDayLabel(group.key, language)}</h3>
        <ul className={styles.list}>{group.items.map(row => <li key={row.id}>
          <Link href={notificationTrackingPath(row)} className={styles.notification}>
            <strong>{cutoff.current !== null && Date.parse(row.changedAt) > cutoff.current && <i className={styles.unreadDot} aria-label={t("notificationsUnread")} />}{row.displayTrackingNo || row.trackingNo}</strong>
            <span className={styles.meta}><span className={styles.status}>{t(trackingStatus(row.status))}</span><time dateTime={row.changedAt}>{notificationClock(row.changedAt)}</time></span>
            {row.itemName && <span className={styles.itemName}>{row.itemName}</span>}
          </Link>
        </li>)}</ul>
      </div>) : null}
  </main>;
}
