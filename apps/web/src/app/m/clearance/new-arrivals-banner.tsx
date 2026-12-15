"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLanguage } from "../language-provider";
import { fetchPushPreferences, getPushSnapshot, getServerPushSnapshot, requestPushPermission, savePushPreference, subscribePush } from "../push";
import s from "./clearance.module.css";

/** Closing the banner is remembered on this phone only (not per account): it never comes back here. */
export const NEW_ARRIVALS_BANNER_KEY = "double-h.clearance-new-arrivals-banner";

// A cached preference fixes the layout before the first paint.
const PUSH_STATUS_KEY = "double-h.clearance-push-status";
type BannerMemo = { on: boolean | null };
export const NEW_ARRIVALS_ON_KEY = "double-h.clearance-new-arrivals-on";
function memo(): BannerMemo {
  const host = window as unknown as { __dhNewArrivalsBanner?: BannerMemo };
  if (host.__dhNewArrivalsBanner?.on == null) {
    let kept: string | null = null;
    try { kept = window.localStorage.getItem(NEW_ARRIVALS_ON_KEY); } catch { /* Storage refused: as if never known. */ }
    host.__dhNewArrivalsBanner = { on: kept === "1" ? true : kept === "0" ? false : null };
  }
  return host.__dhNewArrivalsBanner;
}
function remember(on: boolean) {
  memo().on = on;
  try { window.localStorage.setItem(NEW_ARRIVALS_ON_KEY, on ? "1" : "0"); } catch { /* Kept for this App session only. */ }
}

function closedHere(): boolean {
  try { return window.localStorage.getItem(NEW_ARRIVALS_BANNER_KEY) === "closed"; } catch { return false; }
}

/**
 * Round 77: "Turn on new arrival alerts" at the top of the product list. Shown only to a signed-in customer in the
 * App 1.1+ on a phone that can receive pushes (a browser, the 1.0 shell and a phone without push support report "off"),
 * while the new arrivals switch is off and the banner was never closed on this phone.
 * "Turn on": if the system was never asked, ask first (the same request as everywhere else), then switch new arrivals on;
 * if the system already refused, explain how to allow notifications in the phone settings.
 */
export function NewArrivalsBanner({ signedIn }: { signedIn: boolean }) {
  const { t } = useLanguage();
  const { status, detecting } = useSyncExternalStore(subscribePush, getPushSnapshot, getServerPushSnapshot);
  const [closed, setClosed] = useState(() => typeof window === "undefined" || closedHere());
  // Only a first visit with no answer may wait. Older installations can have
  // a preference but no status key (the preference was fetched on a capable phone).
  const [visible, setVisible] = useState<boolean | null>(() => {
    if (!signedIn || closed) return false;
    const on = memo().on;
    if (!detecting) return status === "off" ? false : on === null ? null : !on;
    try {
      if (window.localStorage.getItem(PUSH_STATUS_KEY) === "off") return false;
    } catch { /* Use the in-memory preference. */ }
    return on === null ? null : !on;
  });
  const saved = useRef(false);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  const working = useRef(false);

  // One deadline across both bridge detection and the preferences request.
  useEffect(() => {
    if (visible !== null) return;
    const timer = setTimeout(() => setVisible(current => current ?? false), 800);
    return () => clearTimeout(timer);
  }, [visible]);

  const supported = !detecting && status !== "off";
  useEffect(() => {
    if (detecting || !signedIn || closed) return;
    try { window.localStorage.setItem(PUSH_STATUS_KEY, status); } catch { /* Storage refused. */ }
    if (status === "off") setVisible(current => current ?? false);
  }, [detecting, status, signedIn, closed]);

  useEffect(() => {
    if (!signedIn || closed || !supported) return;
    const controller = new AbortController();
    fetchPushPreferences(controller.signal).then(value => {
      if (controller.signal.aborted || saved.current) return;
      remember(value.newArrivals);
      // A late or changed answer is for the next visit only.
      setVisible(current => current ?? !value.newArrivals);
    }).catch(() => {
      if (!controller.signal.aborted) setVisible(current => current ?? false);
    });
    return () => controller.abort();
  }, [signedIn, closed, supported]);

  if (!signedIn || closed) return null;
  if (visible === null) return <span className={s.bannerPending} aria-busy="true" />;
  if (!visible) return null;

  async function turnOn() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setFailed(false);
    try {
      let current = getPushSnapshot().status;
      if (current === "prompt") current = await requestPushPermission();
      if (current === "granted") {
        setDenied(false);
        const value = await savePushPreference("newArrivals", true);
        saved.current = true;
        remember(value.newArrivals);
        setVisible(!value.newArrivals);
      } else if (current === "denied") setDenied(true);
    } catch {
      setFailed(true);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function close() {
    try { window.localStorage.setItem(NEW_ARRIVALS_BANNER_KEY, "closed"); } catch { /* Storage refused: hidden for this visit only. */ }
    setClosed(true);
  }

  return <section className={s.pushBanner} aria-labelledby="new-arrivals-banner">
    <p id="new-arrivals-banner">{t("clearancePushBanner")}</p>
    {denied && <p className={s.pushBannerNote} role="status">{t("clearancePushDenied")}</p>}
    {failed && <p className={s.pushBannerNote} role="alert">{t("pushSettingsSaveFailed")}</p>}
    <div>
      <button type="button" disabled={busy || !supported} onClick={() => { void turnOn(); }}>{t("pushTurnOn")}</button>
      <button type="button" className={s.pushBannerClose} aria-label={t("close")} onClick={close}>×</button>
    </div>
  </section>;
}
