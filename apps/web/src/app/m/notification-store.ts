import { watchChatForeground } from "./chat";
import { MOBILE_CUSTOMER_CHANGED, readCustomerSession } from "./customer-session";
import { fetchMobileNotifications, type MobileNotification } from "./notifications-data";
import { readNotificationSeen, writeNotificationSeen } from "./notification-read";

export const NOTIFICATION_POLL_MS = 25000;
export type NotificationSnapshot = {
  items: MobileNotification[] | null;
  failed: boolean;
  seenAt: number | null;
  count: number;
};
const empty = (): NotificationSnapshot => ({ items: null, failed: false, seenAt: null, count: 0 });
export function notificationBadge(count: number): string { return count > 99 ? "99+" : String(count); }

/** One owner in the persistent mobile layout; route changes never start another poller. */
export function createNotificationStore() {
  let snapshot = empty();
  const listeners = new Set<() => void>();
  let refresh = () => {};
  const publish = (next: NotificationSnapshot) => { snapshot = next; listeners.forEach(listener => listener()); };
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    retry: () => refresh(),
    markSeen(items: MobileNotification[]) {
      const session = readCustomerSession();
      // Only acknowledge the exact successful list that React has displayed.
      if (!session || snapshot.items !== items) return;
      const latest = Math.max(snapshot.seenAt ?? 0, ...items.map(row => Date.parse(row.changedAt)));
      writeNotificationSeen(session, latest);
      if (snapshot.count || snapshot.seenAt !== latest) publish({ ...snapshot, seenAt: latest, count: 0 });
    },
    start() {
      let disposed = false;
      let foreground = false;
      let generation = 0;
      let controller: AbortController | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      const cancel = () => { ++generation; controller?.abort(); controller = undefined; };
      const update = () => {
        const session = readCustomerSession();
        if (disposed || !foreground || controller || !session) return;
        const current = ++generation;
        const request = new AbortController();
        controller = request;
        void fetchMobileNotifications(request.signal).then(items => {
          if (disposed || current !== generation || readCustomerSession()?.token !== session.token) return;
          let seenAt = readNotificationSeen(session);
          if (seenAt === null) {
            seenAt = Math.max(0, ...items.map(row => Date.parse(row.changedAt)));
            writeNotificationSeen(session, seenAt);
          }
          publish({ items, failed: false, seenAt, count: items.filter(row => Date.parse(row.changedAt) > seenAt).length });
        }).catch(() => {
          // A temporary outage retains both the list and badge; the next tick retries.
          if (!disposed && current === generation && snapshot.items === null) publish({ ...snapshot, failed: true });
        }).finally(() => { if (current === generation) controller = undefined; });
      };
      const changed = () => { cancel(); publish(empty()); update(); };
      const storage = (event: StorageEvent) => {
        if (event.key === null || ["auth_session_v1", "mock_session_v1"].includes(event.key)) changed();
      };
      refresh = update;
      window.addEventListener(MOBILE_CUSTOMER_CHANGED, changed);
      window.addEventListener("storage", storage);
      const stop = watchChatForeground(active => {
        if (active === foreground) return;
        foreground = active;
        clearInterval(timer);
        timer = undefined;
        if (!active) { cancel(); return; }
        update();
        timer = setInterval(update, NOTIFICATION_POLL_MS);
      });
      return () => {
        disposed = true; cancel(); clearInterval(timer); stop(); refresh = () => {};
        window.removeEventListener(MOBILE_CUSTOMER_CHANGED, changed);
        window.removeEventListener("storage", storage);
        publish(empty());
      };
    },
  };
}
