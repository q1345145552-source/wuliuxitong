"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLanguage } from "./language-provider";
import { dismissPushCard, enablePush, fetchPushPreferences, getPushSnapshot, getServerPushSnapshot, savePushPreference, subscribePush, type PushPreferences } from "./push";
import home from "./page.module.css";
import s from "./subpages.module.css";

function usePush() {
  return useSyncExternalStore(subscribePush, getPushSnapshot, getServerPushSnapshot);
}

/** Home card. Rendered only in the new App, when the system has never asked and "Not now" is not in effect. */
export function PushPromptCard() {
  const { t } = useLanguage();
  const { card, asking } = usePush();
  if (!card) return null;
  return <section className={home.pushCard} aria-labelledby="push-card-title">
    <h2 id="push-card-title">{t("pushPromptTitle")}</h2>
    <p>{t("pushPromptBody")}</p>
    <div>
      <button type="button" disabled={asking} onClick={enablePush}>{t("pushTurnOn")}</button>
      <button type="button" onClick={dismissPushCard}>{t("pushNotNow")}</button>
    </div>
  </section>;
}

const switches = [["shipmentStatus", "pushShipmentStatus", null], ["chatReply", "pushChatReply", null], ["newArrivals", "pushNewArrivals", "pushNewArrivalsHint"]] as const;

function PushSwitches() {
  const { t } = useLanguage();
  const [values, setValues] = useState<PushPreferences | null>(null);
  const [failed, setFailed] = useState<"load" | "save" | null>(null);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchPushPreferences(controller.signal).then(next => { setValues(next); setFailed(null); })
      .catch(() => { if (!controller.signal.aborted) setFailed("load"); });
    return () => controller.abort();
  }, [attempt]);

  async function change(key: keyof PushPreferences, value: boolean) {
    if (busy.current || !values) return;
    busy.current = true;
    const before = values;
    setSaving(true);
    setFailed(null);
    setValues({ ...values, [key]: value });
    try {
      setValues(await savePushPreference(key, value));
    } catch {
      // Show what the server still has, and say so.
      setValues(before);
      setFailed("save");
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  if (!values) return failed ? <><p className={s.error} role="alert">{t("pushSettingsLoadFailed")}</p><button type="button" className={s.secondary} onClick={() => { setFailed(null); setAttempt(value => value + 1); }}>{t("retry")}</button></>
    // Round 82: the three rows are there at once (grey switches) so the page below does not move when they load.
    : <><p className={s.srOnly} role="status">{t("pushSettingsLoading")}</p>
      {switches.map(([key, label, hint]) => <div key={key} className={s.switchRow} aria-hidden="true">
        <span>{t(label)}{hint && <small className={s.switchHint}>{t(hint)}{t("pushSourcingHint")}</small>}</span><span className={s.switchSkeleton} data-skeleton="" />
      </div>)}</>;
  return <>
    {switches.map(([key, label, hint]) => <label key={key} className={s.switchRow}>
      <span>{t(label)}{hint && <small className={s.switchHint}>{t(hint)}{t("pushSourcingHint")}</small>}</span>
      <input type="checkbox" role="switch" checked={values[key]} disabled={saving} onChange={event => { void change(key, event.target.checked); }} />
    </label>)}
    {failed === "save" && <p className={s.error} role="alert">{t("pushSettingsSaveFailed")}</p>}
  </>;
}

/** Account block. Not rendered in a browser, in the 1.0 App, or on a phone where push cannot work. */
export function PushSettings() {
  const { t } = useLanguage();
  const { status, asking } = usePush();
  if (status === "off") return null;
  return <div className={s.card}>
    <h3>{t("pushSettingsTitle")}</h3>
    {status === "granted" ? <PushSwitches />
      : status === "denied" ? <p>{t("pushDeniedHint")}</p>
        : <><p>{t("pushPromptBody")}</p><button type="button" className={s.secondary} disabled={asking} onClick={enablePush}>{t("pushTurnOn")}</button></>}
  </div>;
}
