"use client";

import { useEffect, useState, useCallback } from "react";
import { usePathname, useRouter } from "next/navigation";
import { readCustomerSession, safeMobileNext } from "../customer-session";
import { watchChatForeground } from "../chat";
import { fetchInquiries, fetchQuotes, inquiryLabels, type Inquiry } from "../sourcing-orders-data";
import { useLanguage } from "../language-provider";
import { navigateWithTransition } from "../mobile-shell";
import { ClearanceDialog } from "../clearance/clearance-ui";
import s from "../clearance/clearance.module.css";

const tabs = [
  ["/m/sourcing", "clearanceTabProducts"],
  ["/m/sourcing/inquiries", "sourceInquiries"],
  ["/m/sourcing/quotes", "sourceQuotes"],
] as const;

// One request at a time. Hidden screens cancel outstanding reads and refresh when visible.
export function useLive<T>(load: (signal: AbortSignal) => Promise<T>, enabled = true, interval = 10000) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [version, refresh] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function tick() {
      const current = controller = new AbortController();
      try {
        const result = await load(current.signal);
        if (!current.signal.aborted) { setData(() => result); setFailed(false); }
      } catch {
        if (!current.signal.aborted) setFailed(true);
      } finally {
        if (!current.signal.aborted) timer = setTimeout(tick, interval);
      }
    }
    const cancel = () => { clearTimeout(timer); controller?.abort(); };
    const stop = watchChatForeground(active => { cancel(); if (active) void tick(); });
    return () => { stop(); cancel(); };
  }, [enabled, interval, load, version]);
  return { data, setData, failed, retry: () => refresh(v => v + 1) };
}

export function InquiryChip({ status }: { status: Inquiry["status"] }) {
  const { t } = useLanguage();
  const tone = { open: "gold", quoted: "gold", done: "green", following: "blue", cancelled: "grey" };
  return <span className={s.chip} data-tone={tone[status]}>{t(inquiryLabels[status])}</span>;
}

export function Retry({ retry }: { retry: () => void }) {
  const { t } = useLanguage();
  return <div className={s.empty} role="alert"><p>{t("sourceLoadFailed")}</p>
    <button className={s.secondaryButton} onClick={retry}>{t("sessionRetry")}</button></div>;
}

export function Tabs({ ask, inquiries, pending }: {
  ask?: (path: string) => void; inquiries?: Inquiry[]; pending?: number;
}) {
  const own = useLive(fetchInquiries, !ask && inquiries === undefined);
  const pendingCount = useCallback(async (signal: AbortSignal) => (await fetchQuotes("pending", 1, signal, 1)).total, []);
  const quotes = useLive(pendingCount, !ask && pending === undefined);
  const unread = (inquiries ?? own.data ?? []).reduce((n, item) => n + item.unreadCount, 0);
  const counts = [0, unread, pending ?? quotes.data ?? 0];
  const { t } = useLanguage();
  const current = usePathname();
  const router = useRouter();
  return <nav className={s.sections} aria-label={t("sourcing")}>
    {tabs.map(([href, key], index) => <a key={href} href={href} aria-current={current === href ? "page" : undefined}
      aria-haspopup={ask && current !== href ? "dialog" : undefined} onClick={event => {
        event.preventDefault();
        if (current === href) return;
        if (ask) ask(href);
        else navigateWithTransition("tab", () => router.replace(href));
      }}><span>{t(key)}{counts[index] > 0 && <span className={s.tabBadge}>{counts[index]}</span>}</span></a>)}
  </nav>;
}

export function useBrowse() {
  const { t } = useLanguage();
  const router = useRouter();
  const [signedIn] = useState(() => !!readCustomerSession());
  const [next, ask] = useState("");
  const close = () => ask("");
  const dialog = next && <ClearanceDialog labelId="source-login" close={close}>
    <h2 id="source-login">{t("sourceLogin")}</h2>
    <div className={s.dialogActions}>
      <button className={s.secondaryButton} onClick={close}>{t("close")}</button>
      <button className={s.primaryButton} autoFocus onClick={() => {
        navigateWithTransition("tab", () => router.push(`/m/login?${new URLSearchParams({ next: safeMobileNext(next) })}`));
      }}>{t("clearanceGoLogin")}</button>
    </div>
  </ClearanceDialog>;
  return { signedIn, ask, dialog };
}
