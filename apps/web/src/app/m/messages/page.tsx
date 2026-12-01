"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { canRecall, chatError, CHAT_UNREAD_CHANGED, mergeChatMessages, watchChatForeground, type ChatBatch, type ChatMessage, type ChatRef } from "../chat";
import type { MessageKey } from "../i18n";
import { useLanguage } from "../language-provider";
import { MobileApiError, requestMobileApi } from "../mobile-api";
import { ChatImageError, prepareChatImage, type ChatImage } from "./chat-image";
import { ChatDialog, ShipmentCard, ShipmentPicker } from "./attachments";
import s from "./messages.module.css";

type Outbox = { id: string; content: string; image?: ChatImage; ref?: ChatRef; createdAt: string; status: "sending" | "failed"; error?: MessageKey };
export default function Page() {
  const { t, language } = useLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [outbox, setOutbox] = useState<Outbox[]>([]);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<ChatImage>();
  const [shipment, setShipment] = useState<ChatRef>();
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [fullImage, setFullImage] = useState<string | null>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [syncError, setSyncError] = useState<MessageKey | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const [recall, setRecall] = useState<ChatMessage | null>(null);
  const [recalling, setRecalling] = useState(false);
  const [now, setNow] = useState(Date.now());
  const list = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLElement>(null);
  const alive = useRef(true);
  const active = useRef(false);
  const cursor = useRef<string | null>(null);
  const serverOffset = useRef(0);
  const follow = useRef(true);
  const preserve = useRef<{ height: number; top: number } | null>(null);
  const olderBusy = useRef(false);
  const pending = useRef(new Set<string>());
  // Outbox IDs only live in this mounted page; HTTP Android WebViews lack randomUUID.
  const outboxSequence = useRef(0);
  const readAt = useRef("");
  const readBusy = useRef(false);
  const latest = useRef(messages);
  latest.current = messages;

  async function chooseImage(file: File | undefined, fromCamera: boolean) {
    if (!file) return; // Both picker cancellation paths are deliberately silent.
    setPreparing(true); setError(null);
    try {
      const prepared = await prepareChatImage(file, fromCamera);
      if (alive.current) setImage(prepared);
    } catch (cause) {
      if (alive.current) setError(cause instanceof ChatImageError ? cause.key : "chatImageInvalid");
    } finally { if (alive.current) setPreparing(false); }
  }
  function attachmentContent(content: string | null, url?: string | null, ref?: ChatRef | null) {
    return <>{url && <button type="button" className={s.thumbnail} aria-label={t("chatViewImage")} onClick={() => setFullImage(url)}><img src={url} alt={t("chatCargoPhoto")} /></button>}{ref?.type === "shipment" && <ShipmentCard shipment={ref} />}{content}</>;
  }

  const markRead = useCallback(async () => {
    const node = list.current;
    if (!active.current || !node || document.querySelector('[role="dialog"]') || node.scrollHeight - node.scrollTop - node.clientHeight > 30 || readBusy.current) return;
    const last = latest.current.at(-1)?.createdAt;
    if (!last || last <= readAt.current) return;
    readBusy.current = true;
    try {
      await requestMobileApi("/client/chat/read", { method: "POST", body: JSON.stringify({ upTo: last }) });
      if (!alive.current) return;
      readAt.current = last;
      window.dispatchEvent(new Event(CHAT_UNREAD_CHANGED));
    } catch (cause) { if (alive.current && active.current) setSyncError(chatError(cause)); }
    finally { readBusy.current = false; }
  }, []);

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (preserve.current) {
      node.scrollTop = preserve.current.top + node.scrollHeight - preserve.current.height;
      preserve.current = null;
    } else if (follow.current) node.scrollTop = node.scrollHeight;
    void markRead();
  }, [messages, outbox, loaded, recall, markRead]);

  useEffect(() => {
    alive.current = true;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    async function poll(current: number) {
      controller = new AbortController();
      try {
        // Match the backend's overlap approach; IDs replace existing messages, including recalls.
        const since = cursor.current ? new Date(Date.parse(cursor.current) - 5000).toISOString() : null;
        const data = await requestMobileApi<ChatBatch>(`/client/chat/messages${since ? `?since=${encodeURIComponent(since)}` : ""}`, { signal: controller.signal });
        if (!alive.current || current !== generation) return;
        serverOffset.current = Date.parse(data.serverTime) - Date.now();
        setNow(Date.now() + serverOffset.current);
        if (!cursor.current) { setHasMore(data.hasMore); follow.current = true; }
        // A full incremental batch may have more behind it. Do not jump over that backlog.
        cursor.current = data.messages.length >= 500 ? data.messages.at(-1)!.createdAt : data.serverTime;
        setMessages(value => mergeChatMessages(value, data.messages));
        setPeerReadAt(data.peerReadAt);
        setLoaded(true);
        setSyncError(null);
      } catch (cause) { if (alive.current && current === generation) { setLoaded(true); setSyncError(chatError(cause)); } }
      finally { if (alive.current && active.current && current === generation) timer = setTimeout(() => void poll(current), 3000); }
    }
    const stop = watchChatForeground(foreground => {
      if (active.current === foreground) return;
      active.current = foreground;
      ++generation;
      controller?.abort();
      clearTimeout(timer);
      if (foreground) { void markRead(); void poll(generation); }
    });
    return () => { alive.current = false; active.current = false; ++generation; controller?.abort(); clearTimeout(timer); stop(); };
  }, [markRead]);

  useEffect(() => {
    if (!recall) return;
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !recalling) setRecall(null); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [recall, recalling]);

  // A recalled message must also disappear from an already-open image viewer.
  useEffect(() => {
    if (fullImage && !messages.some(message => !message.recalled && message.imageUrl === fullImage)) setFullImage(null);
  }, [messages, fullImage]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + serverOffset.current), 1000);
    const viewport = window.visualViewport;
    const resize = () => {
      if (root.current) {
        const shell = root.current.parentElement?.parentElement;
        const header = shell?.querySelector("header")?.parentElement;
        const nav = shell?.querySelector("nav");
        if (header) root.current.style.setProperty("--chat-head", `${header.getBoundingClientRect().height}px`);
        if (nav) root.current.style.setProperty("--chat-nav", `${nav.getBoundingClientRect().height}px`);
      }
      if (root.current && viewport) {
        root.current.style.setProperty("--chat-height", `${viewport.height}px`);
        root.current.style.setProperty("--chat-top", `${viewport.offsetTop}px`);
      }
      if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
    };
    const observer = new ResizeObserver(resize);
    const shell = root.current?.parentElement?.parentElement;
    const header = shell?.querySelector("header")?.parentElement;
    const nav = shell?.querySelector("nav");
    if (header) observer.observe(header);
    if (nav) observer.observe(nav);
    resize(); viewport?.addEventListener("resize", resize); viewport?.addEventListener("scroll", resize);
    return () => { observer.disconnect(); clearInterval(timer); viewport?.removeEventListener("resize", resize); viewport?.removeEventListener("scroll", resize); };
  }, []);

  async function older() {
    const first = messages[0];
    if (!hasMore || !first || olderBusy.current || !active.current) return;
    olderBusy.current = true; setLoadingOlder(true);
    try {
      // The backend's history cursor is a timestamp, not an ID. Recover messages
      // sharing the boundary millisecond before moving strictly before it.
      const [data, boundary] = await Promise.all([
        requestMobileApi<ChatBatch>(`/client/chat/messages?before=${encodeURIComponent(first.createdAt)}`),
        requestMobileApi<ChatBatch>(`/client/chat/messages?since=${encodeURIComponent(first.createdAt)}`),
      ]);
      if (!alive.current) return;
      const node = list.current;
      if (node) preserve.current = { height: node.scrollHeight, top: node.scrollTop };
      follow.current = false;
      setMessages(value => mergeChatMessages(value, [...data.messages, ...boundary.messages.filter(message => message.createdAt === first.createdAt)])); setHasMore(data.hasMore);
    } catch (cause) { if (alive.current) setError(chatError(cause)); }
    finally { olderBusy.current = false; if (alive.current) setLoadingOlder(false); }
  }

  async function send(item: Outbox) {
    if (pending.current.has(item.id)) return;
    pending.current.add(item.id);
    setOutbox(value => value.map(row => row.id === item.id ? { ...row, status: "sending", error: undefined } : row));
    try {
      const data = await requestMobileApi<{ message: ChatMessage }>("/client/chat/send", { method: "POST", body: JSON.stringify({ content: item.content, image: item.image, ref: item.ref ? { type: "shipment", id: item.ref.id } : undefined }) });
      if (!alive.current) return;
      follow.current = true;
      setMessages(value => mergeChatMessages(value, [data.message]));
      setOutbox(value => value.filter(row => row.id !== item.id));
    } catch (cause) {
      const errorKey = item.image && cause instanceof MobileApiError && cause.status === 429 ? "chatImageRate" : item.image && cause instanceof MobileApiError && cause.status === 413 ? "chatImageLarge" : chatError(cause);
      if (alive.current) setOutbox(value => value.map(row => row.id === item.id ? { ...row, status: "failed", error: errorKey } : row));
    } finally { pending.current.delete(item.id); }
  }
  async function confirmRecall() {
    if (!recall || recalling) return;
    if (!canRecall(recall, Date.now() + serverOffset.current)) { setRecall(null); setError("chatInvalid"); return; }
    setRecalling(true);
    try {
      const data = await requestMobileApi<{ message: ChatMessage }>("/client/chat/recall", { method: "POST", body: JSON.stringify({ messageId: recall.id }) });
      if (alive.current) { setMessages(value => mergeChatMessages(value, [data.message])); setRecall(null); }
    } catch (cause) { if (alive.current) { setError(chatError(cause)); setRecall(null); } }
    finally { if (alive.current) setRecalling(false); }
  }
  const time = (at: string) => new Intl.DateTimeFormat(language === "th" ? "th-TH-u-ca-gregory" : "en-GB", { timeZone: "Asia/Bangkok", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(at));
  return <main ref={root} className={s.chat} aria-label={t("messages")}>
    <h2>{t("support")}</h2>
    {(error || syncError) && <p role="alert" className={s.error}>{t((error || syncError)!)}</p>}
    <div ref={list} className={s.log} role="log" aria-label={t("messages")} onScroll={() => {
      const node = list.current!;
      follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 30;
      if (node.scrollTop <= 8) void older();
      void markRead();
    }}>
      {hasMore && <button type="button" className={s.older} disabled={loadingOlder} onClick={() => void older()}>{t(loadingOlder ? "chatLoading" : "chatEarlier")}</button>}
      {!loaded && <p role="status">{t("chatLoading")}</p>}
      {loaded && !messages.length && !outbox.length && !error && !syncError && <p className={s.empty}>{t("chatEmpty")}</p>}
      {messages.map(message => <article key={message.id} data-message-id={message.id} className={`${s.row} ${message.mine ? s.mine : ""}`}>
        {!message.mine && <span className={s.sender}>{t("support")}</span>}
        <div className={s.bubble}>{message.recalled ? <em>{t("chatRecalled")}</em> : attachmentContent(message.content, message.imageUrl, message.ref)}</div>
        <div className={s.meta}><time dateTime={message.createdAt}>{time(message.createdAt)}</time>
          {message.mine && !message.recalled && peerReadAt && message.createdAt <= peerReadAt && <span>{t("chatRead")}</span>}
          {canRecall(message, now) && <button type="button" aria-label={t("chatMore")} onClick={() => setRecall(message)}>•••</button>}
        </div>
      </article>)}
      {outbox.map(item => <article key={item.id} className={`${s.row} ${s.mine}`} data-outbox={item.status}>
        <div className={s.bubble}>{item.image && <img className={s.preview} src={`data:${item.image.mime};base64,${item.image.base64}`} alt={t("chatCargoPhoto")} />}{item.ref && <ShipmentCard shipment={item.ref} link={false} />}{item.content}</div><div className={s.meta}><time dateTime={item.createdAt}>{time(item.createdAt)}</time><span>{t(item.status === "sending" ? "chatSending" : "chatUnsent")}</span>
        {item.status === "failed" && <button type="button" onClick={() => void send(item)}>{t("chatResend")}</button>}</div>
        {item.error && <p role="alert" className={s.error}>{t(item.error)}</p>}
      </article>)}
    </div>
    <form className={s.composer} onSubmit={event => {
      event.preventDefault();
      if (preparing) return;
      if (!input.trim() && !image && !shipment) { setError("chatBlank"); textarea.current?.focus(); return; }
      if (input.length > 2000) { setError("chatLong"); textarea.current?.focus(); return; }
      const item: Outbox = { id: `outbox-${++outboxSequence.current}`, content: input, image, ref: shipment, createdAt: new Date().toISOString(), status: "sending" };
      follow.current = true; setOutbox(value => [...value, item]); setInput(""); setImage(undefined); setShipment(undefined); setError(null); textarea.current?.focus(); void send(item);
    }}>
      {preparing && <p role="status">{t("chatPreparing")}</p>}
      {(image || shipment) && <section className={s.draft} aria-label={t("chatAttachments")}>
        {image && <div><img className={s.preview} src={`data:${image.mime};base64,${image.base64}`} alt={t("chatCargoPhoto")} /><button type="button" onClick={() => setImage(undefined)}>{t("chatRemoveImage")}</button></div>}
        {shipment && <div><ShipmentCard shipment={shipment} link={false} /><button type="button" onClick={() => setShipment(undefined)}>{t("chatRemoveRef")}</button></div>}
      </section>}
      <label htmlFor="chat-input">{t("chatPlaceholder")}</label>
      <div><button type="button" disabled={preparing} aria-label={t("chatAdd")} onClick={() => setAdding(true)}>＋</button><textarea id="chat-input" ref={textarea} rows={2} value={input} onChange={event => setInput(event.target.value)} onFocus={() => { follow.current = true; if (list.current) list.current.scrollTop = list.current.scrollHeight; }} />
        <button type="submit" disabled={preparing} onMouseDown={event => event.preventDefault()}>{t("chatSend")}</button></div>
    </form>
    <input hidden ref={gallery} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, false); }} />
    <input hidden ref={camera} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, true); }} />
    {adding && <ChatDialog title={t("chatAdd")} close={() => setAdding(false)}>
      <h3>{t("chatAdd")}</h3>
      <button type="button" onClick={() => { setAdding(false); gallery.current?.click(); }}>{t("chatGallery")}</button>
      <button type="button" onClick={() => { setAdding(false); camera.current?.click(); }}>{t("chatCamera")}</button>
      <button type="button" onClick={() => { setAdding(false); setPicking(true); }}>{t("linkShipment")}</button>
      <p>{t("chatPermission")}</p><p>{t("chatGifStill")}</p>
    </ChatDialog>}
    {picking && <ShipmentPicker close={() => setPicking(false)} select={value => { setShipment(value); setPicking(false); }} />}
    {fullImage && <ChatDialog title={t("chatViewImage")} full close={() => setFullImage(null)}><img src={fullImage} alt={t("chatCargoPhoto")} /></ChatDialog>}
    {recall && <div className={s.overlay}><section role="dialog" aria-modal="true" aria-labelledby="recall-title" className={s.dialog} onKeyDown={event => { if (event.key === "Escape" && !recalling) setRecall(null); }}>
      <h3 id="recall-title">{t("chatConfirmRecall")}</h3><p>{t("chatRecallHint")}</p>
      <button type="button" autoFocus disabled={recalling} onClick={() => setRecall(null)}>{t("cancel")}</button>
      <button type="button" disabled={recalling || !canRecall(recall, now)} onClick={() => void confirmRecall()}>{t("chatRecall")}</button>
    </section></div>}
  </main>;
}
