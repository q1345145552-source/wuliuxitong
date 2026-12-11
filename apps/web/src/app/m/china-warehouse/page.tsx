"use client";

import { useEffect, useRef, useState } from "react";
import { MOBILE_CUSTOMER_CHANGED, readCustomerSession } from "../customer-session";
import { useLanguage } from "../language-provider";
import { chinaWarehouses, warehouseAddress, type WarehouseTransport } from "../china-warehouses";
import { copyWarehouseText } from "../warehouse-clipboard";
import type { MessageKey } from "../i18n";
import s from "../subpages.module.css";
import styles from "./page.module.css";

type CopyKey = "recipient" | "phone" | "address" | "amap" | "all";

export default function Page() {
  const { t, language } = useLanguage();
  const [code, setCode] = useState("");
  const [warehouseId, setWarehouseId] = useState<string>(chinaWarehouses[0].id);
  const [transport, setTransport] = useState<WarehouseTransport | "">("");
  const [copied, setCopied] = useState<Partial<Record<CopyKey, boolean>>>({});
  const [failed, setFailed] = useState(false);
  const timers = useRef<Partial<Record<CopyKey, ReturnType<typeof setTimeout>>>>({});
  const attempts = useRef<Partial<Record<CopyKey, number>>>({});
  const generation = useRef(0);

  function resetFeedback() {
    generation.current++;
    Object.values(timers.current).forEach(clearTimeout);
    timers.current = {}; attempts.current = {};
    setCopied({}); setFailed(false);
  }

  useEffect(() => {
    const changed = () => {
      resetFeedback(); setCode(readCustomerSession()?.userId ?? "");
      setWarehouseId(chinaWarehouses[0].id); setTransport("");
    };
    changed();
    window.addEventListener(MOBILE_CUSTOMER_CHANGED, changed);
    return () => {
      window.removeEventListener(MOBILE_CUSTOMER_CHANGED, changed);
      generation.current++;
      Object.values(timers.current).forEach(clearTimeout);
    };
  }, []);

  const warehouse = chinaWarehouses.find(item => item.id === warehouseId) ?? chinaWarehouses[0];
  const data = code && transport ? warehouseAddress(warehouse, code, transport) : null;
  const rows: Array<{ key: Exclude<CopyKey, "all">; label: MessageKey; value: string }> = [
    { key: "recipient", label: "chinaRecipient", value: data?.recipient ?? t("chinaChooseTransport") },
    { key: "phone", label: "chinaPhone", value: warehouse.phone },
    { key: "address", label: "chinaAddress", value: data?.address ?? t("chinaChooseTransport") },
    ...(warehouse.amap ? [{ key: "amap" as const, label: "chinaAmap" as const, value: warehouse.amap }] : []),
  ];

  async function copy(key: CopyKey, value: string) {
    if (!data || readCustomerSession()?.userId !== code) return;
    const currentGeneration = generation.current;
    const attempt = (attempts.current[key] ?? 0) + 1;
    attempts.current[key] = attempt;
    clearTimeout(timers.current[key]);
    setCopied(previous => ({ ...previous, [key]: false })); setFailed(false);
    const success = await copyWarehouseText(value);
    if (currentGeneration !== generation.current || attempts.current[key] !== attempt) return;
    if (!success) { setFailed(true); return; }
    setCopied(previous => ({ ...previous, [key]: true }));
    timers.current[key] = setTimeout(() => {
      setCopied(previous => ({ ...previous, [key]: false }));
      delete timers.current[key];
    }, 2000);
  }

  return <main className={`${s.content} ${styles.content}`}>
    <p>{t("chinaIntro")}</p>
    <fieldset className={styles.choices}>
      <legend>{t("warehouse")}</legend>
      {chinaWarehouses.map(item => <label key={item.id}>
        <input type="radio" name="china-warehouse" checked={item.id === warehouseId} onChange={() => { resetFeedback(); setWarehouseId(item.id); }} />
        <span>{item.label[language]}</span>
      </label>)}
    </fieldset>
    <fieldset className={styles.choices}>
      <legend>{t("method")}</legend>
      {(["sea", "land"] as const).map(mode => <label key={mode}>
        <input type="radio" name="china-transport" checked={transport === mode} onChange={() => { resetFeedback(); setTransport(mode); }} />
        <span>{t(mode === "sea" ? "sea" : "road")}</span>
      </label>)}
    </fieldset>
    {!data && <p role="status">{t("chinaChooseTransport")}</p>}
    <dl className={styles.card}>
      {rows.map(row => <div className={styles.row} key={row.key}>
        <dt>{t(row.label)}</dt>
        <dd lang={data || row.key === "amap" ? "zh-CN" : undefined}>{row.value}</dd>
        <button type="button" disabled={!data} aria-label={`${t(row.label)}: ${t(copied[row.key] ? "chinaCopied" : "chinaCopy")}`} onClick={() => void copy(row.key, row.value)}>{t(copied[row.key] ? "chinaCopied" : "chinaCopy")}</button>
      </div>)}
    </dl>
    <button type="button" className={s.primary} disabled={!data} onClick={() => { if (data) void copy("all", data.all); }}>{t(copied.all ? "chinaCopied" : "chinaCopyAll")}</button>
    {failed && <p role="alert">{t("chinaCopyFailed")}</p>}
    <p className={styles.hours}>{t("chinaHours")}</p>
    <section className={styles.instructions}>
      <h3>{t("chinaHowTo")}</h3>
      <ol>{(["chinaUsePaste", "chinaUseKeep", "chinaUseBox"] as const).map(key => <li key={key}>{t(key)}</li>)}</ol>
    </section>
  </main>;
}
