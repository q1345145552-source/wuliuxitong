"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatRef } from "../chat";
import { useLanguage } from "../language-provider";
import { requestMobileApi } from "../mobile-api";
import { mobileStatusKey } from "../orders-data";
import s from "./messages.module.css";

export function ChatDialog({ title, close, children, full = false }: { title: string; close: () => void; children: ReactNode; full?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { t } = useLanguage();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} role="dialog" aria-modal="true" aria-label={title} className={`${s.attachmentDialog} ${full ? s.fullImage : ""}`} onClose={close} onCancel={close}>
    <button type="button" autoFocus onClick={close}>{t("close")}</button>
    {children}
  </dialog>;
}

export function ShipmentCard({ shipment, link = true }: { shipment: ChatRef; link?: boolean }) {
  const { t } = useLanguage();
  const body = <><strong>{shipment.no}</strong>{shipment.gone ? <span>{t("chatRefGone")}</span> : <><span>{shipment.title}</span><span>{t(mobileStatusKey(shipment.status, "pending"))}</span></>}</>;
  return link && !shipment.gone ? <Link className={s.shipment} href={`/m/orders/${encodeURIComponent(shipment.no)}`} prefetch={false}>{body}</Link> : <div className={s.shipment}>{body}</div>;
}

export function ShipmentPicker({ close, select }: { close: () => void; select: (shipment: ChatRef) => void }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  // shipmentMatchesTruncated (2026-12-26): too many shipment numbers matched a short search; older backends omit it
  const [result, setResult] = useState<{ shipments: ChatRef[]; shipmentsTruncated: boolean; shipmentMatchesTruncated?: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void requestMobileApi<{ shipments: Omit<ChatRef, "type">[]; shipmentsTruncated: boolean; shipmentMatchesTruncated?: boolean }>(`/client/chat/refs?q=${encodeURIComponent(query.trim())}`, { signal: controller.signal })
        .then(data => { if (!controller.signal.aborted) setResult({ ...data, shipments: data.shipments.map(item => ({ ...item, type: "shipment" })) }); })
        .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, attempt]);
  return <ChatDialog title={t("linkShipment")} close={close}>
    <h3>{t("linkShipment")}</h3>
    <label htmlFor="chat-shipment-search">{t("chatRefSearch")}</label>
    <input id="chat-shipment-search" type="search" maxLength={50} value={query} onChange={event => { setQuery(event.target.value); setResult(null); setFailed(false); }} />
    {failed ? <p role="alert">{t("chatConnection")} <button type="button" onClick={() => { setFailed(false); setResult(null); setAttempt(value => value + 1); }}>{t("retry")}</button></p> : !result ? <p role="status">{t("chatLoading")}</p> : <>
      {!result.shipments.length && <p>{t("chatRefEmpty")}</p>}
      {result.shipmentMatchesTruncated === true ? <p>{t("chatRefTooMany")}</p> : result.shipmentsTruncated && <p>{t("chatRefTruncated")}</p>}
      {result.shipments.map(item => <button className={s.pickShipment} key={item.id} type="button" onClick={() => select(item)}><ShipmentCard shipment={item} link={false} /></button>)}
    </>}
  </ChatDialog>;
}
