"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLanguage } from "../language-provider";
import { fetchPushPreferences, getPushSnapshot, getServerPushSnapshot, requestPushPermission, savePushPreference, subscribePush } from "../push";
import s from "./clearance.module.css";

/** Closing the banner is remembered on this phone only (not per account): it never comes back here. */
export const NEW_ARRIVALS_BANNER_KEY = "double-h.clearance-new-arrivals-banner";

/**
 * Round 82: what the banner decided last time in this App session (kept on window, like the rest of the page memory, for
 * as long as the App stays open). Coming back to the list then shows it, or not, at once instead of pushing the products
 * down a moment later. It is still checked again with the server each time.
 */
type BannerMemo = { on: boolean | null };
/**
 * Round 82 follow-up: the last answer ("1" new arrivals on, "0" off) is also kept on this phone, so the first visit after
 * opening the App again already knows: no hidden room that then folds away for someone who turned it on. Only the very
 * first visit on a phone (nothing kept yet) still keeps the room until the answer comes. The server is asked every time,
 * and its answer replaces what was kept.
 */
export const NEW_ARRIVALS_ON_KEY = "double-h.clearance-new-arrivals-on";
function memo(): BannerMemo {
  const host = window as unknown as { __dhNewArrivalsBanner?: BannerMemo };
  if (!host.__dhNewArrivalsBanner) {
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
  const { status } = useSyncExternalStore(subscribePush, getPushSnapshot, getServerPushSnapshot);
  const [closed, setClosed] = useState(() => typeof window === "undefined" || closedHere());
  const [on, setOn] = useState<boolean | null>(() => typeof window === "undefined" ? null : memo().on);
  const fresh = useRef(false);
  const [unknown, setUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  const working = useRef(false);

  useEffect(() => { setClosed(closedHere()); }, []);

  const eligible = signedIn && status !== "off" && !closed;
  useEffect(() => { if (on !== null) remember(on); }, [on]);
  useEffect(() => {
    if (!eligible || fresh.current) return;
    const controller = new AbortController();
    fetchPushPreferences(controller.signal).then(value => { if (!controller.signal.aborted) { fresh.current = true; setOn(value.newArrivals); } })
      .catch(() => { if (!controller.signal.aborted) setUnknown(true); }); // Unknown: show nothing rather than ask someone who already turned it on.
    return () => controller.abort();
  }, [eligible]);

  // Round 82: the first time in a session the answer is still on its way: keep the banner's room (it shows by default,
  // new arrivals start switched off), so the products underneath do not jump down when it appears.
  if (eligible && on === null && !unknown) return <section className={s.pushBanner} style={{ visibility: "hidden" }} aria-hidden="true" data-skeleton="">
    <p>{t("clearancePushBanner")}</p><div><button type="button" tabIndex={-1} disabled>{t("pushTurnOn")}</button><button type="button" className={s.pushBannerClose} tabIndex={-1} disabled>×</button></div>
  </section>;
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
