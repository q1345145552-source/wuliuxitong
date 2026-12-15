"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { canRecall, chatError, CHAT_UNREAD_CHANGED, mergeChatMessages, watchChatForeground, type ChatBatch, type ChatMessage, type ChatRef } from "../chat";
import type { MessageKey } from "../i18n";
import { useLanguage } from "../language-provider";
import { MobileApiError, requestMobileApi } from "../mobile-api";
import { ChatImageError, prepareChatImage, type ChatImage } from "./chat-image";
import { ChatDialog, ShipmentCard, ShipmentPicker } from "./attachments";
import { ChatComposer } from "./composer";
import { ChatSkeleton } from "./chat-skeleton";
import { followAfterScroll, watchChatViewport } from "./chat-viewport";
import { chatDayLabel, chatMenuActions, chatTimeline } from "./chat-list";
import { createLongPress, swallowNextClick } from "./long-press";
import { MessageMenu, type MenuAnchor } from "./message-menu";
import { bangkokDayKey, notificationClock } from "../notifications-data";
import { copyWarehouseText } from "../warehouse-clipboard";
import s from "./messages.module.css";

type Outbox = { id: string; content: string; image?: ChatImage; ref?: ChatRef; createdAt: string; status: "sending" | "failed"; error?: MessageKey };
type Entry = { key: string; createdAt: string; mine: boolean; message?: ChatMessage; outbox?: Outbox };
type Menu = { id: string; anchor: MenuAnchor };
export default function Page() {
  const { t, language } = useLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [outbox, setOutbox] = useState<Outbox[]>([]);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<ChatImage>();
  const [shipment, setShipment] = useState<ChatRef>();
  const [gif, setGif] = useState(false);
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
  const [menu, setMenu] = useState<Menu | null>(null);
  const [toast, setToast] = useState<MessageKey | null>(null);
  const [newBelow, setNewBelow] = useState(false);
  const [press] = useState(createLongPress);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const root = useRef<HTMLElement>(null);
  const alive = useRef(true);
  const active = useRef(false);
  const cursor = useRef<string | null>(null);
  const serverOffset = useRef(0);
  const follow = useRef(true);
  const followAnchor = useRef(0);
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
      if (alive.current) { setImage(prepared); setGif(file.type === "image/gif" || /\.gif$/i.test(file.name)); }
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
        const known = new Set(latest.current.map(message => message.id));
        // Support wrote while the customer reads older messages: offer a way down instead of jumping.
        if (cursor.current && !follow.current && data.messages.some(message => !message.mine && !message.recalled && !known.has(message.id))) setNewBelow(true);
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
    return () => { clearInterval(timer); clearTimeout(toastTimer.current); press.cancel(); };
  }, [press]);

  // Layout follows the keyboard by itself (see chat-viewport.ts); this only keeps the newest message in view
  // and measures the bottom tabs the chat box must leave room for.
  useEffect(() => {
    const box = root.current;
    const log = list.current;
    if (!box || !log) return;
    const stick = () => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; };
    const nav = box.parentElement?.parentElement?.querySelector("nav");
    const measure = () => { if (nav && nav.getBoundingClientRect().height > 0) box.style.setProperty("--chat-nav", `${nav.getBoundingClientRect().height}px`); };
    // Resize observers run after layout and before paint: the list is back at the bottom in the same frame.
    const observer = new ResizeObserver(() => { measure(); stick(); });
    observer.observe(log);
    if (nav) observer.observe(nav);
    measure();
    // A photo finishing (or failing) to load changes the list's content height, not its box: re-stick then too.
    log.addEventListener("load", stick, true);
    log.addEventListener("error", stick, true);
    const stop = watchChatViewport(box, () => document.activeElement === textarea.current, stick);
    return () => { observer.disconnect(); log.removeEventListener("load", stick, true); log.removeEventListener("error", stick, true); stop(); };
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
  function openMenu(message: ChatMessage, bubble: Element | null) {
    const actions = chatMenuActions(message, canRecall(message, Date.now() + serverOffset.current));
    if (!bubble || (!actions.copy && !actions.recall)) return false;
    const { top, bottom, left, right } = bubble.getBoundingClientRect();
    setMenu({ id: message.id, anchor: { top, bottom, left, right } });
    return true;
  }
  function closeMenu() {
    if (!menu) return;
    setMenu(null);
    list.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(menu.id)}"]`)?.focus({ preventScroll: true });
  }
  function showToast(key: MessageKey) {
    clearTimeout(toastTimer.current);
    setToast(key);
    toastTimer.current = setTimeout(() => setToast(null), 1800);
  }
  function toBottom() {
    const node = list.current;
    follow.current = true; setNewBelow(false);
    if (node) node.scrollTop = node.scrollHeight;
    void markRead();
  }
  const clock = (at: string) => <time dateTime={at}>{notificationClock(at)}</time>;
  const today = bangkokDayKey(now);
  const entries: Entry[] = [
    ...messages.map(message => ({ key: message.id, createdAt: message.createdAt, mine: message.mine, message })),
    ...outbox.map(item => ({ key: item.id, createdAt: item.createdAt, mine: true, outbox: item })),
  ];
  const menuMessage = menu ? messages.find(message => message.id === menu.id) : undefined;
  const menuActions = menuMessage ? chatMenuActions(menuMessage, canRecall(menuMessage, now)) : null;
  // The menu goes away once it has nothing left to offer (recalled by support's poll, recall window over on an image).
  const menuEmpty = Boolean(menu) && !(menuActions && (menuActions.copy || menuActions.recall));
  useEffect(() => { if (menuEmpty) setMenu(null); }, [menuEmpty]);
  function renderMessage(message: ChatMessage, first: boolean, tight: boolean) {
    const actions = chatMenuActions(message, canRecall(message, now));
    const hasMenu = actions.copy || actions.recall;
    return <article key={message.id} data-message-id={message.id} className={`${s.row} ${message.mine ? s.mine : ""} ${tight ? s.tight : ""}`}
      tabIndex={hasMenu ? 0 : undefined} onKeyDown={event => {
        if (event.target !== event.currentTarget || !(event.key === "Enter" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) return;
        event.preventDefault();
        openMenu(message, event.currentTarget.querySelector("[data-bubble]"));
      }}>
      {!message.mine && (first ? <span className={`${s.logo} ${s.avatar}`} aria-hidden="true">H</span> : <span className={s.avatarSpace} aria-hidden="true" />)}
      <div className={s.body}>
        {!message.mine && first && <span className={s.sender}>{t("support")}</span>}
        <div className={s.line}>
          <div data-bubble className={s.bubble}
            onPointerDown={event => { const bubble = event.currentTarget; if (hasMenu) press.start(event, () => { if (openMenu(message, bubble)) swallowNextClick(window); }); }}
            onPointerMove={event => press.move(event)} onPointerUp={() => press.cancel()} onPointerCancel={() => press.cancel()}
            onContextMenu={event => {
              if (!hasMenu) return;
              event.preventDefault();
              const touching = press.cancel();
              if (openMenu(message, event.currentTarget) && touching) swallowNextClick(window);
            }}>{message.recalled ? <em>{t("chatRecalled")}</em> : attachmentContent(message.content, message.imageUrl, message.ref)}</div>
          <div className={s.meta}>
            {message.mine && !message.recalled && peerReadAt && message.createdAt <= peerReadAt && <span>{t("chatRead")}</span>}
            {clock(message.createdAt)}
          </div>
        </div>
      </div>
      {hasMenu && <button type="button" tabIndex={-1} className={s.visuallyHidden} onClick={event => openMenu(message, event.currentTarget.parentElement?.querySelector("[data-bubble]") ?? null)}>{t("chatMore")}</button>}
    </article>;
  }
  function renderOutbox(item: Outbox, tight: boolean) {
    return <article key={item.id} className={`${s.row} ${s.mine} ${tight ? s.tight : ""}`} data-outbox={item.status}>
      <div className={s.body}>
        <div className={s.line}>
          <div className={s.bubble}>{item.image && <img className={s.preview} src={`data:${item.image.mime};base64,${item.image.base64}`} alt={t("chatCargoPhoto")} />}{item.ref && <ShipmentCard shipment={item.ref} link={false} />}{item.content}</div>
          <div className={s.meta}>{item.status === "sending"
            ? <span className={s.spinner} role="img" aria-label={t("chatSending")} />
            : <button type="button" className={s.retry} aria-label={t("chatFailedResend")} onClick={() => void send(item)}><FailedIcon /></button>}</div>
        </div>
        {item.error && <p role="alert" className={s.error}>{t(item.error)}</p>}
      </div>
    </article>;
  }
  return <main ref={root} className={s.chat} aria-label={t("messages")}>
    <header className={s.top}><span className={s.logo} aria-hidden="true">H</span><h1>{t("chatTitle")}</h1></header>
    {(error || syncError) && <p role="alert" className={s.error}>{t((error || syncError)!)}</p>}
    <div className={s.logWrap}>
    <div ref={list} className={s.log} role="log" aria-label={t("messages")} onScroll={() => {
      const node = list.current!;
      // Only a scroll up stops following the newest message (the page may shrink frame by frame, see chat-viewport.ts).
      const next = followAfterScroll({ follow: follow.current, top: node.scrollTop, anchor: followAnchor.current, distance: node.scrollHeight - node.scrollTop - node.clientHeight });
      follow.current = next.follow; followAnchor.current = next.anchor;
      if (follow.current) setNewBelow(false);
      press.cancel();
      if (node.scrollTop <= 8) void older();
      void markRead();
    }}>
      {hasMore && <button type="button" className={s.older} disabled={loadingOlder} onClick={() => void older()}>{t(loadingOlder ? "chatLoading" : "chatEarlier")}</button>}
      {!loaded && <ChatSkeleton />}
      {loaded && !messages.length && !outbox.length && !error && !syncError && <div className={s.empty}><p>{t("chatEmpty")}</p><p className={s.note}>{t("chatPermission")}</p></div>}
      {chatTimeline(entries, today).map(row => row.type === "day"
        ? <div key={`day-${row.key}`} className={s.day}><span>{row.kind === "today" ? t("notificationsToday") : row.kind === "yesterday" ? t("notificationsYesterday") : chatDayLabel(row.key, today, language)}</span></div>
        : row.item.message ? renderMessage(row.item.message, row.first, row.tight) : renderOutbox(row.item.outbox!, row.tight))}
    </div>
    {newBelow && <button type="button" className={s.newBelow} onClick={toBottom}>{t("chatNewMessages")} <span aria-hidden="true">↓</span></button>}
    <p role="status" className={s.toast}>{toast ? t(toast) : ""}</p>
    </div>
    <ChatComposer textarea={textarea} input={input} setInput={setInput} image={image} gif={gif} shipment={shipment} preparing={preparing}
      linkShipment={() => setPicking(true)} openCamera={() => camera.current?.click()} openGallery={() => gallery.current?.click()}
      removeImage={() => setImage(undefined)} removeShipment={() => setShipment(undefined)}
      focused={() => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; }}
      submit={event => {
        event.preventDefault();
        if (preparing) return;
        if (!input.trim() && !image && !shipment) { setError("chatBlank"); textarea.current?.focus({ preventScroll: true }); return; }
        if (input.length > 2000) { setError("chatLong"); textarea.current?.focus({ preventScroll: true }); return; }
        const item: Outbox = { id: `outbox-${++outboxSequence.current}`, content: input, image, ref: shipment, createdAt: new Date(Date.now() + serverOffset.current).toISOString(), status: "sending" };
        follow.current = true; setOutbox(value => [...value, item]); setInput(""); setImage(undefined); setShipment(undefined); setError(null); textarea.current?.focus({ preventScroll: true }); void send(item);
      }} />
    <input hidden ref={gallery} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, false); }} />
    <input hidden ref={camera} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, true); }} />
    {picking && <ShipmentPicker close={() => setPicking(false)} select={value => { setShipment(value); setPicking(false); }} />}
    {fullImage && <ChatDialog title={t("chatViewImage")} full close={() => setFullImage(null)}><img src={fullImage} alt={t("chatCargoPhoto")} /></ChatDialog>}
    {menu && menuMessage && menuActions && (menuActions.copy || menuActions.recall) && <MessageMenu anchor={menu.anchor} mine={menuMessage.mine} copy={menuActions.copy} recall={menuActions.recall} close={closeMenu}
      onCopy={() => { const copied = copyWarehouseText(menuMessage.content ?? ""); closeMenu(); void copied.then(ok => { if (alive.current) showToast(ok ? "chatCopied" : "chatCopyFailed"); }); }}
      onRecall={() => { closeMenu(); setRecall(menuMessage); }} />}
    {recall && <div className={s.overlay}><section role="dialog" aria-modal="true" aria-labelledby="recall-title" className={s.dialog} onKeyDown={event => { if (event.key === "Escape" && !recalling) setRecall(null); }}>
      <h3 id="recall-title">{t("chatConfirmRecall")}</h3><p>{t("chatRecallHint")}</p>
      <button type="button" autoFocus disabled={recalling} onClick={() => setRecall(null)}>{t("cancel")}</button>
      <button type="button" disabled={recalling || !canRecall(recall, now)} onClick={() => void confirmRecall()}>{t("chatRecall")}</button>
    </section></div>}
  </main>;
}

function FailedIcon() {
  return <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="10" fill="currentColor" /><path d="M11 5.5v7" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /><circle cx="11" cy="16" r="1.4" fill="#fff" /></svg>;
}
