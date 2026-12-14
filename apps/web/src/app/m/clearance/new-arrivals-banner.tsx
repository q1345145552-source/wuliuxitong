"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLanguage } from "../language-provider";
import { fetchPushPreferences, getPushSnapshot, getServerPushSnapshot, requestPushPermission, savePushPreference, subscribePush } from "../push";
import s from "./clearance.module.css";

/** Closing the banner is remembered on this phone only (not per account): it never comes back here. */
export const NEW_ARRIVALS_BANNER_KEY = "double-h.clearance-new-arrivals-banner";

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
  const { status } = useSyncExternalStore(subscribePush, getPushSnapshot, getServerPushSnapshot);
  const [closed, setClosed] = useState(true);
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  const working = useRef(false);

  useEffect(() => { setClosed(closedHere()); }, []);

  const eligible = signedIn && status !== "off" && !closed;
  useEffect(() => {
    if (!eligible || on !== null) return;
    const controller = new AbortController();
    fetchPushPreferences(controller.signal).then(value => { if (!controller.signal.aborted) setOn(value.newArrivals); })
      .catch(() => undefined); // Unknown: show nothing rather than ask someone who already turned it on.
    return () => controller.abort();
  }, [eligible, on]);

  if (!eligible || on !== false) return null;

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
        setOn((await savePushPreference("newArrivals", true)).newArrivals);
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
      <button type="button" disabled={busy} onClick={() => { void turnOn(); }}>{t("pushTurnOn")}</button>
      <button type="button" className={s.pushBannerClose} aria-label={t("close")} onClick={close}>×</button>
    </div>
  </section>;
}
