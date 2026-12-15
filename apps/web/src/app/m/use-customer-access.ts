"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MOBILE_CUSTOMER_CHANGED, isCustomerSessionExpired, isGuestBrowsePath, mobileLoginPath, readCustomerSession } from "./customer-session";
import { MOBILE_SESSION_INVALID, MobileApiError, requestMobileApi } from "./mobile-api";

type AccessState = "checking" | "allowed" | "error" | "guest";

export function useCustomerAccess(pathname: string) {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<AccessState>("checking");
  const admittedToken = useRef<string | null>(null);
  const previousPath = useRef(pathname);
  const previousToken = useRef<string | null>(null);

  // Layouts persist across /m navigation. Only inspect local identity here;
  // changing tabs must never start a server check or unmount page content.
  useEffect(() => {
    const fromPrivacy = previousPath.current === "/m/privacy";
    const fromLogin = previousPath.current === "/m/login";
    previousPath.current = pathname;
    // Public documents neither validate nor change the local identity.
    if (pathname === "/m/privacy") return;
    // A direct public entry defers the first check until a protected route is opened.
    if (fromPrivacy && !admittedToken.current) setAttempt(value => value + 1);
    const session = readCustomerSession();
    const tokenChanged = previousToken.current !== session?.token;
    previousToken.current = session?.token ?? null;
    if (!session) {
      admittedToken.current = null;
      setState("guest");
      // The clearance list stays open to signed-out visitors (they browse it as a guest).
      if (pathname !== "/m/login" && !isGuestBrowsePath(pathname)) router.replace(mobileLoginPath());
    } else if (isCustomerSessionExpired(session)) {
      // The shared entry rejects expired tokens before sending any request.
      void requestMobileApi("/client/brand").catch(error => {
        if (error instanceof MobileApiError && error.kind === "invalid") {
          admittedToken.current = null;
          setState("guest");
          router.replace(mobileLoginPath(true));
        }
      });
    } else if (fromLogin && pathname !== "/m/login" && tokenChanged) {
      // The login response has just authenticated this identity on the server.
      admittedToken.current = session.token;
      setState("allowed");
    } else if (pathname === "/m/login" && admittedToken.current === session.token) {
      router.replace("/m");
    }
  }, [pathname, router]);

  useEffect(() => {
    let controller: AbortController | undefined;
    let generation = 0;
    let pendingToken: string | null = null;
    let suspended = document.visibilityState === "hidden";
    function redirect(expired: boolean) {
      admittedToken.current = null;
      setState("guest");
      if (window.location.pathname !== "/m/privacy" && !isGuestBrowsePath(window.location.pathname)) router.replace(mobileLoginPath(expired));
    }
    async function check() {
      if (window.location.pathname === "/m/privacy") return;
      const session = readCustomerSession();
      if (session && pendingToken === session.token) return;
      const current = ++generation;
      controller?.abort();
      controller = new AbortController();
      pendingToken = session?.token ?? null;
      if (!session) {
        admittedToken.current = null;
        setState("guest");
        if (window.location.pathname !== "/m/login") redirect(false);
        return;
      }
      // Once admitted, keep children mounted throughout a resume check,
      // including connection failures. Only an invalid identity removes them.
      const background = admittedToken.current === session.token;
      if (!background) setState("checking");
      try {
        const data = await requestMobileApi<{ brand: unknown }>("/client/brand", { signal: controller.signal });
        if (current !== generation || readCustomerSession()?.token !== session.token) return;
        if (!data || !("brand" in data)) throw new MobileApiError("response");
        admittedToken.current = session.token;
        setState("allowed");
        if (window.location.pathname === "/m/login") router.replace("/m");
      } catch (error) {
        if (current !== generation) return;
        if (error instanceof MobileApiError && error.kind === "invalid") redirect(true);
        else if (error instanceof MobileApiError && (error.kind === "guest" || error.kind === "changed")) {
          pendingToken = null;
          void check();
        } else if (!background) setState("error");
      } finally {
        if (current === generation) pendingToken = null;
      }
    }
    const invalid = () => { ++generation; controller?.abort(); pendingToken = null; redirect(true); };
    // Native and browser lifecycle events can both report the same transition.
    // Consume a background -> foreground transition once, even after the request finishes.
    const active = (isActive: boolean) => {
      if (!isActive) suspended = true;
      else if (suspended) { suspended = false; void check(); }
    };
    const visible = () => active(document.visibilityState === "visible");
    const storage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== "auth_session_v1" && event.key !== "mock_session_v1") return;
      if (readCustomerSession()?.token === admittedToken.current) return;
      ++generation;
      controller?.abort();
      pendingToken = null;
      // Cross-tab identity changes are handled locally without logging out the website.
      redirect(false);
    };
    const changed = (event?: Event) => {
      ++generation;
      controller?.abort();
      pendingToken = null;
      admittedToken.current = null;
      if (!readCustomerSession()) {
        previousToken.current = null;
        setState("guest");
        if ((event as CustomEvent | undefined)?.detail === "logout") router.replace("/m/login");
        else if (window.location.pathname !== "/m/login") redirect(false);
      } else if (window.location.pathname !== "/m/login") {
        void check();
      }
    };
    const restored = (event: PageTransitionEvent) => {
      // A browser document restored from bfcache may predate a sign-out.
      if (event.persisted) changed();
    };
    void check();
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, changed);
    window.addEventListener("pageshow", restored);
    window.addEventListener(MOBILE_SESSION_INVALID, invalid);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("storage", storage);
    const cap = (window as unknown as { Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: { App?: { addListener: (event: string, callback: (state: { isActive: boolean }) => void) => Promise<{ remove: () => Promise<void> }> } };
    } }).Capacitor;
    let disposed = false;
    let nativeListener: { remove: () => Promise<void> } | undefined;
    if (cap?.isNativePlatform?.() && cap.Plugins?.App) {
      void Promise.resolve(cap.Plugins.App.addListener("appStateChange", ({ isActive }) => active(isActive)))
        .then(listener => { if (disposed) void listener.remove(); else nativeListener = listener; }).catch(() => undefined);
    }
    return () => {
      disposed = true;
      void nativeListener?.remove();
      ++generation;
      controller?.abort();
      window.removeEventListener(MOBILE_CUSTOMER_CHANGED, changed);
      window.removeEventListener("pageshow", restored);
      window.removeEventListener(MOBILE_SESSION_INVALID, invalid);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("storage", storage);
    };
  }, [attempt, router]);

  // Never paint a restored protected route while waiting for navigation effects.
  const localGuest = typeof window !== "undefined" && !readCustomerSession();
  const guestBrowse = isGuestBrowsePath(pathname);
  const signedOut = localGuest || state === "guest";
  // guest: a signed-out visitor is browsing the clearance list (the page shows the public version).
  return { state: pathname === "/m/privacy" ? "allowed" : signedOut ? pathname === "/m/login" || guestBrowse ? "allowed" : "checking" : state,
    guest: guestBrowse && signedOut, retry: () => setAttempt(value => value + 1) };
}
