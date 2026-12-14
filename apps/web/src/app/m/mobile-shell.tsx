"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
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

function NotificationBadge() {
  const { count } = useNotifications();
  return count > 0 ? <span className={styles.unread}>{notificationBadge(count)}</span> : null;
}

export function MobileShell({ children }: { children: ReactNode }) {
  const { t, language } = useLanguage();
  const pathname = usePathname();
  const router = useRouter();
  const access = useCustomerAccess(pathname);
  const initialized = useRef(false);
  const pendingEntry = useRef<string | null>(null);
  const unwinding = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [pushOpened, setPushOpened] = useState(0);
  const [ready, setReady] = useState(false);
  const isPrivacy = pathname === "/m/privacy";
  const lastPath = useRef(pathname);
  const privacyFrom = useRef<string | null>(null);
  // Round 75: a signed-out visitor browsing the clearance list (the only public page besides privacy).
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
      if (pathname === "/m/clearance") guestFrom.current = lastPath.current;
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
    // A guest on the clearance list: no home page underneath (home needs sign-in); signing in starts over like the login page.
    if (guest) {
      initialized.current = false;
      pendingEntry.current = null;
      setReady(true);
      return;
    }
    if (!initialized.current) {
      initialized.current = true;
      if (pathname !== "/m") {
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
        if (target !== "/m") { router.push(target); return; }
      } else {
        // An opened push is stepping back to home from a deeper page.
        if (unwinding.current) router.back();
        return;
      }
    }
    setReady(true);
  }, [pathname, router, access.state, guest]);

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
    else router.back();
  }, [isPrivacy, guest, router]);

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
    if (href === "/m") router.back();
    else if (pathname === "/m") router.push(href);
    else router.replace(href);
  }

  return <NotificationProvider allowed={access.state === "allowed" && !isPrivacy && !isLogin && !guest}><div className={`${styles.page} ${pathname === "/m" ? "" : styles.light}`}>
    <div className={styles.top}>
      {!isPrivacy && pathname !== "/m/login" && pathname !== "/m/notifications" && pathname !== "/m" && pathname !== "/m/orders" && pathname !== "/m/messages" && pathname !== "/m/addresses" && pathname !== "/m/china-warehouse" && !pathname.startsWith("/m/account") && !pathname.startsWith("/m/prealert") && !pathname.startsWith("/m/orders/") && !pathname.startsWith("/m/clearance") && <div className={styles.demo}>{t("demo")}</div>}
      {/* Round 79: one slim bar (same as the chat page's, messages/page.tsx). Home: H mark + brand; other tabs: title only;
          deeper pages: back + title (the inquiry chat covers it with its own, as before). The chat page draws its own; the login page has none
          and carries its own language switch. */}
      {pathname === "/m" ? <header className={styles.bar}><span className={styles.logo} aria-hidden="true">H</span><h1>Double H Cargo</h1></header>
        : isTab ? pathname !== "/m/messages" && <header className={styles.bar}><h1>{t(tabs.find((tab) => tab.href === pathname)!.key)}</h1></header>
        : !isLogin && <header className={styles.bar}>
        <button type="button" disabled={!ready} aria-label={t("back")} onClick={goBack}><ArrowLeft aria-hidden="true" /></button>
        <h1>{t(pathname === "/m/china-warehouse" ? "chinaWarehouseTitle" : pathname === "/m/ledger" ? "ledger" : pathname.startsWith("/m/clearance/bills/") ? "clearanceBillTitle" : pathname.startsWith("/m/clearance/inquiries/") ? "clearanceChatTitle" : pathname.startsWith("/m/clearance/products/") ? "clearanceProductTitle" : pathname.startsWith("/m/clearance") ? "clearance" : mobileServices.find((service) => pathname === `/m/${service.path}`)?.key ?? (pathname === "/m/account/password" ? "security" : pathname.startsWith("/m/orders/") ? "timeline" : pathname === "/m/prealert/review" ? "reviewTitle" : isPrivacy ? "privacyTitle" : "notFound"))}</h1>
      </header>}
    </div>
    {access.state === "error" ? <main className={styles.sessionStatus}>
      <p role="alert">{t("sessionConnection")}</p>
      <button type="button" onClick={access.retry}>{t("sessionRetry")}</button>
    </main> : access.state !== "allowed" || !ready ? <main className={styles.sessionStatus} role="status" aria-busy="true">{t("sessionChecking")}</main>
      : <div className={isTab ? styles.tabContent : styles.subContent}>{children}</div>}
    {isTab && access.state === "allowed" && ready && <nav className={styles.bottomNav} aria-label={t("navigation")}>
      {tabs.map(({ href, key, Icon }) => <a key={href} href={href} aria-current={pathname === href ? "page" : undefined} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault(); selectTab(href);
      }}><span className={styles.tabIcon}><Icon aria-hidden="true" />{key === "messages" && unread > 0 && <span className={styles.unread}>{unread}</span>}{key === "notifications" && <NotificationBadge />}</span><span>{t(key)}</span></a>)}
    </nav>}
  </div></NotificationProvider>;
}
