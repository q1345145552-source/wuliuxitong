"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useParams, usePathname, useRouter } from "next/navigation";
import { Home, MessageCircle, Bell, UserRound, ArrowLeft } from "lucide-react";
import { useLanguage } from "./language-provider";
import { mobileServices } from "./services";
import { useCustomerAccess } from "./use-customer-access";
import styles from "./page.module.css";
import { readCustomerSession } from "./customer-session";
import { NotificationProvider, useNotifications } from "./notification-provider";
import { notificationBadge } from "./notification-store";
import { useChatUnread } from "./use-chat-unread";
import { PUSH_OPENED, setPushContext, startPush, takePushOpened } from "./push";

const tabs = [
  { href: "/m", key: "home", Icon: Home },
  { href: "/m/messages", key: "messages", Icon: MessageCircle },
  { href: "/m/notifications", key: "notifications", Icon: Bell },
  { href: "/m/account", key: "account", Icon: UserRound },
] as const;

export function LanguageSwitch() {
  const { language, changeLanguage, t } = useLanguage();
  return <div className={styles.languages} role="group" aria-label={t("language")}>
    <button type="button" lang="th" aria-pressed={language === "th"} onClick={() => changeLanguage("th")}>ไทย</button>
    <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => changeLanguage("en")}>English</button>
  </div>;
}

/**
 * Round 82: page transitions. A tap on a link into a deeper page slides it in from the right; Back slides the page out to the
 * right; the bottom tabs only cross-fade briefly. Uses the browser's own View Transitions (document.startViewTransition): the
 * old screen is captured first, then the route changes inside the transition, so the new page is never shown half-built.
 * Browsers without it, "reduce motion", and navigation this shell did not start (the iPhone edge swipe, which already animates
 * natively) switch directly. The slim bar stays put (data-dh-bar, named dh-top in transitions.css); the bottom tabs move with
 * their page. The animation itself is in transitions.css (only active while html[data-dh-nav] is set).
 */
type NavKind = "forward" | "back" | "tab";
type ViewTransitionLike = { finished: Promise<void>; skipTransition?: () => void };
type TransitionDocument = Document & { startViewTransition?: (update: () => Promise<void>) => ViewTransitionLike };
/** Longest wait for the next route before the transition is dropped (the route still changes, just without animation). */
export const PAGE_TRANSITION_WAIT_MS = 700;
let routeSettled: (() => void) | null = null;
/** "pop": the history moved without this shell asking (the iPhone edge swipe, a browser's own Back). */
let pendingKind: NavKind | "pop" | null = null;
let transitionToken = 0;
const scrollMemory = new Map<string, number>();

function motionAllowed() {
  return typeof window.matchMedia !== "function" || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Round 82 follow-up: the document is never scrolled while a transition runs. WebKit (iPhone) keeps the transition's pictures
 * where the page was, so a scroll during the transition showed white where the old page had been (about 0.15s; a full white
 * screen from far down a list). Instead the scroll position is shown by moving the page body (the shell's content box) up by
 * that much while the document itself stays at the top; the real scroll is set back in the same frame the offset is removed.
 */
let heldScroll: number | null = null;
let transitionRunning = false;
function contentBox() {
  return document.querySelector<HTMLElement>("[data-dh-content]");
}
function holdScroll(y: number) {
  const box = contentBox();
  if (!box) return false;
  // Never further than the page reaches (a list still filling in): an offset past its end would show white.
  // When the slide ends the real scroll takes exactly the shown place, so nothing moves then.
  const shown = Math.min(y, Math.max(0, document.documentElement.scrollHeight - window.innerHeight));
  box.style.position = "relative";
  box.style.top = `${-shown}px`;
  heldScroll = shown;
  return true;
}
function releaseScroll() {
  const box = contentBox();
  if (box) { box.style.position = ""; box.style.top = ""; }
  const y = heldScroll;
  heldScroll = null;
  return y;
}

/**
 * For a page putting its own list back where it was (orders, clearance): during a slide the place is shown by the same
 * offset and the real scroll follows when the slide ends; otherwise it simply scrolls.
 */
export function restorePageScroll(y: number) {
  if (transitionRunning && y !== 0 && holdScroll(y)) return;
  window.scrollTo(0, y);
}

export function navigateWithTransition(kind: NavKind, navigate: () => void) {
  const shownY = window.scrollY + (heldScroll ?? 0);
  scrollMemory.set(window.location.pathname + window.location.search, shownY);
  routeSettled?.();
  pendingKind = kind;
  const doc = document as TransitionDocument;
  if (typeof doc.startViewTransition !== "function" || !motionAllowed() || document.visibilityState !== "visible") {
    if (releaseScroll() !== null) window.scrollTo(0, shownY);
    navigate();
    return;
  }
  const root = document.documentElement;
  const token = ++transitionToken;
  root.dataset.dhNav = kind;
  // Same picture, document at the top: the page body is moved up instead (both before the next frame is drawn).
  releaseScroll();
  if (shownY !== 0 && holdScroll(shownY)) window.scrollTo(0, 0);
  transitionRunning = true;
  let transition: ViewTransitionLike | undefined;
  try {
    transition = doc.startViewTransition(() => new Promise<void>(resolve => {
      const done = () => { if (routeSettled === done) routeSettled = null; resolve(); };
      routeSettled = done;
      // No new route in time (nothing to go back to, a slow network): drop the animation rather than slide the same page.
      window.setTimeout(() => { if (routeSettled === done) { transition?.skipTransition?.(); done(); } }, PAGE_TRANSITION_WAIT_MS);
      // The old screen is captured: the new page starts at the top (Back moves the list into place below, the same way).
      releaseScroll();
      navigate();
    }));
  } catch {
    transitionRunning = false;
    delete root.dataset.dhNav;
    if (releaseScroll() !== null) window.scrollTo(0, shownY);
    navigate();
    return;
  }
  void transition.finished.catch(() => undefined).then(() => {
    if (token !== transitionToken) return;
    transitionRunning = false;
    delete root.dataset.dhNav;
    const y = releaseScroll();
    if (y !== null) window.scrollTo(0, y);
  });
}

function NotificationBadge() {
  const { count } = useNotifications();
  return count > 0 ? <span className={styles.unread}>{notificationBadge(count)}</span> : null;
}

export function MobileShell({ children }: { children: ReactNode }) {
  const { t, language } = useLanguage();
  const pathname = usePathname();
  const router = useRouter();
  const access = useCustomerAccess(pathname);
  // Only the /m/[...path] catch-all has a path array. For a direct entry
  // animate the second leg, after Next has put home underneath it.
  const missing = Array.isArray(useParams().path);
  const enteringMissing = useRef(false);
  const initialized = useRef(false);
  const pendingEntry = useRef<string | null>(null);
  const unwinding = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pushOpened, setPushOpened] = useState(0);
  const [ready, setReady] = useState(false);
  const isPrivacy = pathname === "/m/privacy";
  const lastPath = useRef(pathname);
  const privacyFrom = useRef<string | null>(null);
  // Round 75: a signed-out visitor browsing a public product list.
  const guest = access.guest;
  const guestFrom = useRef<string | null>(null);
  const unread = useChatUnread(pathname, access.state === "allowed" && !isPrivacy && !guest);
  const isTab = tabs.some((tab) => tab.href === pathname);
  const isLogin = pathname === "/m/login";

  // A direct entry gets a real /m route underneath it. Let Next create both
  // history entries so its route tree stays consistent on Back and Forward.
  useEffect(() => {
    if (pathname !== lastPath.current) {
      if (pathname === "/m/privacy") privacyFrom.current = lastPath.current;
      if (pathname === "/m/clearance" || pathname === "/m/sourcing") guestFrom.current = lastPath.current;
      lastPath.current = pathname;
    }
    if (pathname === "/m/privacy") { setReady(true); return; }
    if (pathname === "/m/login") {
      initialized.current = false;
      pendingEntry.current = null;
      setReady(true);
      return;
    }
    if (access.state !== "allowed") { setReady(false); return; }
    // A guest on a public product list: no home page underneath (home needs sign-in); signing in starts over like the login page.
    if (guest) {
      initialized.current = false;
      pendingEntry.current = null;
      setReady(true);
      return;
    }
    if (!initialized.current) {
      initialized.current = true;
      if (pathname !== "/m") {
        enteringMissing.current = missing;
        pendingEntry.current = pathname + window.location.search + window.location.hash;
        router.replace("/m");
        return;
      }
    }
    if (pendingEntry.current) {
      if (pathname === "/m") {
        const target = pendingEntry.current;
        pendingEntry.current = null;
        clearTimeout(unwinding.current);
        unwinding.current = undefined;
        if (enteringMissing.current) {
          enteringMissing.current = false;
          setReady(true);
          navigateWithTransition("forward", () => router.push(target));
          return;
        }
        if (target !== "/m") { router.push(target); return; }
      } else {
        // An opened push is stepping back to home from a deeper page.
        if (unwinding.current) router.back();
        return;
      }
    }
    setReady(true);
  }, [pathname, router, access.state, guest, missing]);

  // Push: the listeners attach once for the life of the layout, as early as it mounts.
  useEffect(() => {
    const opened = () => setPushOpened(value => value + 1);
    window.addEventListener(PUSH_OPENED, opened);
    startPush();
    return () => window.removeEventListener(PUSH_OPENED, opened);
  }, []);
  useEffect(() => {
    setPushContext(access.state === "allowed" && !isPrivacy && !isLogin && !guest, language);
  }, [access.state, isPrivacy, isLogin, guest, language]);
  // An opened push goes to its page with home directly underneath, so Back returns to home.
  // Before sign-in the page waits in memory and is opened here once the customer is admitted.
  useEffect(() => {
    if (access.state !== "allowed" || !ready || isPrivacy || isLogin || guest || pendingEntry.current) return;
    const target = takePushOpened();
    if (!target || target === pathname + window.location.search) return;
    if (pathname === "/m") router.push(target);
    else if (isTab) { if (target === "/m") router.back(); else router.replace(target); }
    else {
      pendingEntry.current = target;
      setReady(false);
      // History without home underneath cannot be unwound: open the page in place instead.
      unwinding.current = setTimeout(() => {
        unwinding.current = undefined;
        if (!pendingEntry.current) return;
        pendingEntry.current = null;
        setReady(true);
        router.replace(target);
      }, 2000);
      router.back();
    }
  }, [pushOpened, access.state, ready, isPrivacy, isLogin, guest, isTab, pathname, router]);

  const goBack = useCallback(() => {
    if (isPrivacy && !privacyFrom.current) router.replace(readCustomerSession() ? "/m" : "/m/login");
    else if (guest && !guestFrom.current) router.replace("/m/login");
    // The phone's back key on a bottom tab goes home: same as tapping the Home tab (no slide).
    else navigateWithTransition(isTab ? "tab" : "back", () => router.back());
  }, [isPrivacy, guest, isTab, router]);

  useEffect(() => {
    const back = (event: Event) => {
      event.preventDefault();
      if (ready) goBack();
    };
    window.addEventListener("double-h:back", back);
    return () => window.removeEventListener("double-h:back", back);
  }, [ready, goBack]);

  function selectTab(href: string) {
    if (!ready || href === pathname) return;
    if (href === "/m") navigateWithTransition("tab", () => router.back());
    else if (pathname === "/m") navigateWithTransition("tab", () => router.push(href));
    else navigateWithTransition("tab", () => router.replace(href));
  }

  // Round 82: a link to another /m page (cards, home grid, menu rows) opens inside a transition. The page's own click
  // handlers still run first (they remember scroll positions); one that cancels the link (a carousel swipe) still cancels it.
  const shown = access.state === "allowed" && ready;
  const canAnimate = useRef(false);
  canAnimate.current = shown;
  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (!canAnimate.current || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download") || link.closest(`.${styles.bottomNav}`)) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || (url.pathname !== "/m" && !url.pathname.startsWith("/m/"))) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      let cancelled = false;
      const prevent = event.preventDefault.bind(event);
      event.preventDefault = () => { cancelled = true; prevent(); };
      prevent(); // Next's Link skips its own navigation; it happens inside the transition below.
      window.setTimeout(() => { if (!cancelled) navigateWithTransition("forward", () => router.push(url.pathname + url.search + url.hash)); }, 0);
    };
    document.addEventListener("click", click, true);
    return () => document.removeEventListener("click", click, true);
  }, [router]);

  // The browser's own scroll restoration put pages a few pixels off after Back (Android) or restored too late (iPhone):
  // this shell restores the position itself, below.
  useEffect(() => {
    const before = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    const popped = () => { pendingKind ??= "pop"; };
    window.addEventListener("popstate", popped);
    return () => { window.removeEventListener("popstate", popped); window.history.scrollRestoration = before; };
  }, []);

  // The new route is on screen: a new page starts at the top, Back returns to where the list was; then the transition may run.
  useLayoutEffect(() => {
    // Login and logout can commit the URL before the customer boundary is ready.
    if (pendingKind === "tab" && !shown) return;
    const kind = pendingKind;
    pendingKind = null;
    if (kind === "back" || kind === "pop") {
      const y = scrollMemory.get(pathname + window.location.search);
      // During a slide the list is shown at its place by offset; the real scroll follows when the slide ends.
      if (y !== undefined && !(transitionRunning && y !== 0 && holdScroll(y)) && y !== window.scrollY) window.scrollTo(0, y);
    } else if (kind && window.scrollY !== 0) window.scrollTo(0, 0);
    routeSettled?.();
  }, [pathname, shown]);

  // The "checking sign-in" text is for opening the App only, and only when the check is slow. Once a page has been shown,
  // a later wait (an opened notification stepping back to home) keeps the screen plain instead of flashing the text.
  const [admitted, setAdmitted] = useState(false);
  const [slowCheck, setSlowCheck] = useState(false);
  useEffect(() => { if (shown) setAdmitted(true); }, [shown]);
  useEffect(() => {
    if (shown) return;
    const timer = window.setTimeout(() => setSlowCheck(true), 350);
    return () => { window.clearTimeout(timer); setSlowCheck(false); };
  }, [shown]);

  return <NotificationProvider allowed={access.state === "allowed" && !isPrivacy && !isLogin && !guest}><div className={`${styles.page} ${pathname === "/m" ? "" : styles.light}`}>
    <div className={styles.top} data-dh-bar="">
      {!isPrivacy && pathname !== "/m/login" && pathname !== "/m/notifications" && pathname !== "/m" && pathname !== "/m/orders" && pathname !== "/m/messages" && pathname !== "/m/addresses" && pathname !== "/m/bills" && pathname !== "/m/china-warehouse" && !pathname.startsWith("/m/account") && !pathname.startsWith("/m/prealert") && !pathname.startsWith("/m/orders/") && !pathname.startsWith("/m/sourcing") && !pathname.startsWith("/m/clearance") && <div className={styles.demo}>{t("demo")}</div>}
      {/* Round 79: one slim bar (same as the chat page's, messages/page.tsx). Home: H mark + brand; other tabs: title only;
          deeper pages: back + title (the inquiry chat covers it with its own, as before). The chat page draws its own; the login page has none
          and carries its own language switch. */}
      {pathname === "/m" ? <header className={styles.bar}><span className={styles.logo} aria-hidden="true">H</span><h1>Double H Cargo</h1></header>
        : isTab ? pathname !== "/m/messages" ? <header className={styles.bar}><h1>{t(tabs.find((tab) => tab.href === pathname)!.key)}</h1></header>
          // Round 82 follow-up: under the chat (which covers the whole screen) the bar's room stays, invisible, so the page
          // body behind it does not jump up 84px when the Messages tab opens (Android counted that as a layout shift, 0.06–0.6).
          : <div className={styles.bar} aria-hidden="true" style={{ visibility: "hidden" }} />
        : !isLogin && <header className={styles.bar}>
        <button type="button" disabled={!ready} aria-label={t("back")} onClick={goBack}><ArrowLeft aria-hidden="true" /></button>
        <h1>{t(pathname.startsWith("/m/sourcing/inquiries/") ? "sourceChat" : pathname.startsWith("/m/sourcing/quotes/") ? "sourceQuote" : pathname === "/m/sourcing/find" ? "sourceFind" : pathname.startsWith("/m/sourcing/") ? "sourcing" : pathname === "/m/china-warehouse" ? "chinaWarehouseTitle" : pathname === "/m/ledger" ? "ledger" : pathname.startsWith("/m/clearance/bills/") ? "clearanceBillTitle" : pathname.startsWith("/m/clearance/inquiries/") ? "clearanceChatTitle" : pathname.startsWith("/m/clearance/products/") ? "clearanceProductTitle" : pathname.startsWith("/m/clearance") ? "clearance" : mobileServices.find((service) => pathname === `/m/${service.path}`)?.key ?? (pathname === "/m/account/password" ? "security" : pathname.startsWith("/m/orders/") ? "timeline" : pathname === "/m/prealert/review" ? "reviewTitle" : isPrivacy ? "privacyTitle" : "notFound"))}</h1>
      </header>}
    </div>
    {access.state === "error" ? <main className={styles.sessionStatus}>
      <p role="alert">{t("sessionConnection")}</p>
      <button type="button" onClick={access.retry}>{t("sessionRetry")}</button>
    </main> : !shown ? admitted || !slowCheck ? <main className={styles.sessionPending} aria-busy="true" />
      : <main className={styles.sessionStatus} role="status" aria-busy="true">{t("sessionChecking")}</main>
      : <div className={isTab ? styles.tabContent : styles.subContent} data-dh-content="">{children}</div>}
    {isTab && shown && <nav className={styles.bottomNav} aria-label={t("navigation")}>
      {tabs.map(({ href, key, Icon }) => <a key={href} href={href} aria-current={pathname === href ? "page" : undefined} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); selectTab(href);
      }}><span className={styles.tabIcon}><Icon aria-hidden="true" />{key === "messages" && unread > 0 && <span className={styles.unread}>{unread}</span>}{key === "notifications" && <NotificationBadge />}</span><span>{t(key)}</span></a>)}
    </nav>}
  </div></NotificationProvider>;
}
