"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "../language-provider";
import type { MessageKey } from "../i18n";
import { navigateWithTransition } from "../mobile-shell";
import { safeMobileNext } from "../customer-session";
import { CLEARANCE_BILLS_PATH, CLEARANCE_INQUIRIES_PATH, CLEARANCE_PATH, fill } from "../clearance-data";
import { CLEARANCE_BADGES_CHANGED, fetchBillPage, fetchInquiryPage, inquiryUnreadTotal } from "../clearance-orders-data";
import { watchChatForeground } from "../chat";
import s from "./clearance.module.css";

const sections: ReadonlyArray<{ href: string; key: MessageKey }> = [
  { href: CLEARANCE_PATH, key: "clearanceTabProducts" },
  { href: CLEARANCE_INQUIRIES_PATH, key: "clearanceTabInquiries" },
  { href: CLEARANCE_BILLS_PATH, key: "clearanceTabBills" },
];

/** In-page modal: a real <dialog> (the App's back key closes it), never the browser's own alert / confirm. */
export function ClearanceDialog({ labelId, describedBy, close, children, className }: { labelId: string; describedBy?: string; close: () => void; children: ReactNode; className?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    if (node && !node.open) node.showModal();
  }, []);
  return <dialog ref={dialog} className={className ?? s.dialog} aria-labelledby={labelId} aria-describedby={describedBy} onClose={close}>{children}</dialog>;
}

/** "Sign in to view details and order" with a Sign-in button that comes back to `next` afterwards. */
export function LoginPrompt({ next, close }: { next: string; close: () => void }) {
  const { t } = useLanguage();
  const router = useRouter();
  return <ClearanceDialog labelId="clearance-login-title" close={close}>
    <h2 id="clearance-login-title">{t("clearanceLoginPrompt")}</h2>
    <div className={s.dialogActions}>
      <button type="button" className={s.secondaryButton} onClick={close}>{t("close")}</button>
      <button type="button" className={s.primaryButton} autoFocus onClick={() => navigateWithTransition("tab", () => router.push(`/m/login?${new URLSearchParams({ next: safeMobileNext(next) })}`))}>{t("clearanceGoLogin")}</button>
    </div>
  </ClearanceDialog>;
}

/** How often the tab badges recount while the section is on screen (and once more whenever the App comes back). */
export const CLEARANCE_BADGE_REFRESH_MS = 15_000;
export type ClearanceBadges = { unread: number; pending: number };

/**
 * Round 76: "My inquiries" shows the unread messages of the inquiries still in progress, "My bills" the bills waiting
 * for confirmation. Clearance only: these numbers never touch the Messages or Notifications badges.
 */
export function useClearanceBadges(enabled: boolean): ClearanceBadges {
  const [badges, setBadges] = useState<ClearanceBadges>({ unread: 0, pending: 0 });
  useEffect(() => {
    if (!enabled) return;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = false;
    const update = () => {
      controller?.abort(); clearTimeout(timer);
      if (!active) return;
      const current = controller = new AbortController();
      // Active inquiries come first, so the first 50 hold every one that can still have unread messages in practice.
      void Promise.all([fetchInquiryPage(1, current.signal, 50), fetchBillPage("pending", 1, current.signal, 1)])
        .then(([inquiries, bills]) => { if (!current.signal.aborted) setBadges({ unread: inquiryUnreadTotal(inquiries.items), pending: bills.counts.pending }); })
        .catch(() => undefined)
        .finally(() => { if (!current.signal.aborted && active) timer = setTimeout(update, CLEARANCE_BADGE_REFRESH_MS); });
    };
    const stop = watchChatForeground(foreground => { active = foreground; update(); });
    window.addEventListener(CLEARANCE_BADGES_CHANGED, update);
    return () => { active = false; controller?.abort(); clearTimeout(timer); stop(); window.removeEventListener(CLEARANCE_BADGES_CHANGED, update); };
  }, [enabled]);
  return badges;
}

/**
 * Products / My inquiries / My bills. Switching replaces the page (Back leaves the section, like the bottom tabs).
 * A signed-out visitor only has Products: the other two open the sign-in prompt instead.
 */
export function ClearanceTabs({ current, guest = false }: { current: string; guest?: boolean }) {
  const { t } = useLanguage();
  const router = useRouter();
  const [prompt, setPrompt] = useState<string | null>(null);
  const badges = useClearanceBadges(!guest);
  const badgeOf = (href: string) => href === CLEARANCE_INQUIRIES_PATH && badges.unread > 0 ? { n: badges.unread, label: "clearanceBadgeUnread" as const }
    : href === CLEARANCE_BILLS_PATH && badges.pending > 0 ? { n: badges.pending, label: "clearanceBadgePending" as const } : null;
  return <>
    <nav className={s.sections} aria-label={t("clearanceSections")}>
      {sections.map(({ href, key }) => {
        const badge = badgeOf(href);
        return <a key={href} href={href} aria-current={current === href ? "page" : undefined} onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (href === current) return;
          if (guest && href !== CLEARANCE_PATH) { setPrompt(href); return; }
          router.replace(href);
        }}><span>{t(key)}{badge && <><span className={s.tabBadge} aria-hidden="true">{badge.n > 99 ? "99+" : badge.n}</span><span className={s.visuallyHidden}>{`, ${fill(t(badge.label), { n: badge.n })}`}</span></>}</span></a>;
      })}
    </nav>
    {prompt && <LoginPrompt next={prompt} close={() => setPrompt(null)} />}
  </>;
}

/** Round 82: pictures stay transparent until loaded (data-loaded), so they fade in instead of painting line by line. */
export function showIfLoaded(image: HTMLImageElement | null) {
  if (image?.complete && image.naturalWidth > 0) image.dataset.loaded = "";
}
export function showLoaded(event: { currentTarget: HTMLImageElement }) {
  event.currentTarget.dataset.loaded = "";
}

/** Square product thumbnail for the inquiry and bill lists: the main picture, or "No product image". */
export function ClearanceThumb({ src, className }: { src: string | null; className?: string }) {
  const { t } = useLanguage();
  const [failed, setFailed] = useState<string | null>(null);
  return <span className={className ?? s.smallThumb}>{src && failed !== src ? <img src={src} alt="" loading="lazy" decoding="async" ref={showIfLoaded} onLoad={showLoaded} onError={() => setFailed(src)} /> : <span className={s.noImage}>{t("clearanceNoImage")}</span>}</span>;
}

/**
 * Round 82 follow-up: My inquiries / My bills while the first page loads: grey rows built from the real row's boxes
 * (68px picture, title, quantity or date line, status chip line, and the amount for bills). Screen readers still hear the loading text.
 */
export function ListSkeleton({ label, amount = false }: { label: string; amount?: boolean }) {
  return <>
    <p className={s.visuallyHidden} role="status" aria-busy="true">{label}</p>
    <div className={`${s.rows} ${s.skeleton}`} data-skeleton="" aria-hidden="true">
      {[0, 1, 2].map(n => <div key={n} className={s.row}>
        <span className={s.smallThumb} />
        <span className={s.rowText}>
          <strong className={s.rowTitle}><i className={s.bone} style={{ width: n === 1 ? "55%" : "75%" }} /></strong>
          <span className={s.rowMeta}><i className={s.bone} style={{ width: "8em" }} /></span>
          <span className={s.rowMeta}><i className={`${s.bone} ${s.chipBone}`} /></span>
        </span>
        {amount && <span className={s.rowSide}><i className={s.bone} style={{ width: "4.5em" }} /></span>}
      </div>)}
    </div>
  </>;
}
