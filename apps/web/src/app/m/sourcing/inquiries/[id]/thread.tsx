"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { watchChatForeground } from "../../../chat";
import type { MessageKey } from "../../../i18n";
import { useLanguage } from "../../../language-provider";
import { MobileApiError } from "../../../mobile-api";
import { bangkokDayKey, notificationClock } from "../../../notifications-data";
import { copyWarehouseText } from "../../../warehouse-clipboard";
import { fill, formatQty } from "../../../clearance-data";
import { inquiryTimeline, mergeInquiryMessages } from "../../../clearance-orders-data";
import { productPath, unitKey, yuan } from "../../../sourcing-data";
import {
  quotePath, fetchQuote, fetchInquiryMessages, inquiryEventKey, quoteStatus, statusLabel,
  isInquiryActive, markInquiryRead, sendInquiryMessage, type QuoteDetail, type Inquiry, type InquiryMessage,
} from "../../../sourcing-orders-data";
import { ChatImageError, prepareChatImage, type ChatImage } from "../../../messages/chat-image";
import { ChatDialog } from "../../../messages/attachments";
import { ChatComposer } from "../../../messages/composer";
import { ChatSkeleton } from "../../../messages/chat-skeleton";
import { followAfterScroll, refocusChatInput, watchChatViewport } from "../../../messages/chat-viewport";
import { chatDayLabel, chatMenuActions } from "../../../messages/chat-list";
import { createLongPress, swallowNextClick } from "../../../messages/long-press";
import { MessageMenu, type MenuAnchor } from "../../../messages/message-menu";
import { InquiryChip } from "../../section";
import s from "../../../messages/messages.module.css";
import c from "../../../clearance/clearance-chat.module.css";

type Outbox = { id: string; content: string; image?: ChatImage; createdAt: string; status: "sending" | "failed"; error?: MessageKey };
type Entry = { key: string; createdAt: string; mine: boolean; system: boolean; message?: InquiryMessage; outbox?: Outbox };
type Menu = { id: string; anchor: MenuAnchor };
type QuoteCard = QuoteDetail | "failed";

const POLL_MS = 3000;

function sendError(cause: unknown, image: boolean): MessageKey {
  if (cause instanceof MobileApiError) {
    if (cause.kind === "connection") return "chatConnection";
    if (cause.status === 429) return image ? "chatImageRate" : "chatRate";
    if (cause.status === 413 && image) return "chatImageLarge";
    if (cause.status === 400 || cause.status === 403 || cause.status === 404) return "chatInvalid";
  }
  return "chatServer";
}

export default function SourcingInquiryChatPage() {
  const { id } = useParams<{ id: string }>();
  return <Thread key={id} id={id} />;
}

function Thread({ id }: { id: string }) {
  const { t, language } = useLanguage();
  const [inquiry, setInquiry] = useState<Inquiry | null>(null);
  const [missing, setMissing] = useState(false);
  const [messages, setMessages] = useState<InquiryMessage[]>([]);
  const [outbox, setOutbox] = useState<Outbox[]>([]);
  const [quotes, setQuotes] = useState<Record<string, QuoteCard>>({});
  const [quotesVersion, setQuotesVersion] = useState(0);
  const [input, setInput] = useState("");
  const [image, setImage] = useState<ChatImage>();
  const [gif, setGif] = useState(false);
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
  const outboxSequence = useRef(0);
  const readAt = useRef("");
  const readBusy = useRef(false);
  const pollNow = useRef<() => void>(() => undefined);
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

  const markRead = useCallback(async () => {
    const node = list.current;
    if (!active.current || !node || document.querySelector('[role="dialog"]') || node.scrollHeight - node.scrollTop - node.clientHeight > 30 || readBusy.current) return;
    const last = latest.current.at(-1)?.createdAt;
    if (!last || last <= readAt.current) return;
    readBusy.current = true;
    try {
      await markInquiryRead(id, last);
      if (!alive.current) return;
      readAt.current = last;
    } catch { /* The next poll tries again. */ }
    finally { readBusy.current = false; }
  }, [id]);

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (preserve.current) {
      node.scrollTop = preserve.current.top + node.scrollHeight - preserve.current.height;
      preserve.current = null;
    } else if (follow.current) node.scrollTop = node.scrollHeight;
    void markRead();
  }, [messages, outbox, loaded, quotes, markRead]);

  useEffect(() => {
    alive.current = true;
    cursor.current = null; readAt.current = "";
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    async function poll(current: number) {
      controller = new AbortController();
      try {
        // The API timestamps each message strictly after its predecessor. Drain all
        // incremental pages before advancing the read marker after a long absence.
        const signal = controller.signal;
        const since = cursor.current ?? undefined;
        let data = await fetchInquiryMessages(id, { since }, signal);
        const incoming = [...data.messages];
        while (since && data.hasMore && data.messages.length) {
          data = await fetchInquiryMessages(id, { since: data.messages.at(-1)!.createdAt }, signal);
          incoming.push(...data.messages);
        }
        if (!alive.current || current !== generation) return;
        serverOffset.current = Date.parse(data.serverTime) - Date.now();
        setNow(Date.now() + serverOffset.current);
        const known = new Set(latest.current.map(message => message.id));
        if (since && !follow.current && incoming.some(message => !message.mine && !known.has(message.id))) setNewBelow(true);
        if (!since) { setHasMore(data.hasMore); follow.current = true; }
        cursor.current = incoming.at(-1)?.createdAt ?? since ?? null;
        if (incoming.length) {
          if (since && incoming.some(message => message.side === "system")) setQuotesVersion(v => v + 1);
          setMessages(value => mergeInquiryMessages(value, incoming));
        } else void markRead();
        setInquiry(data.inquiry);
        setPeerReadAt(data.peerReadAt);
        setLoaded(true); setMissing(false);
        setSyncError(null);
      } catch (cause) {
        if (!alive.current || current !== generation) return;
        setLoaded(true);
        if (cause instanceof MobileApiError && cause.status === 404) setMissing(true);
        else setSyncError(sendError(cause, false));
      } finally { if (alive.current && active.current && current === generation) { clearTimeout(timer); timer = setTimeout(() => void poll(current), POLL_MS); } }
    }
    pollNow.current = () => { if (!active.current) return; ++generation; controller?.abort(); clearTimeout(timer); void poll(generation); };
    // Opening the chat and coming back to the App both fetch at once (and mark read once at the bottom).
    const stop = watchChatForeground(foreground => {
      if (active.current === foreground) return;
      active.current = foreground;
      ++generation;
      controller?.abort();
      clearTimeout(timer);
      if (foreground) { if (cursor.current) setQuotesVersion(v => v + 1); void poll(generation); }
    });
    return () => { alive.current = false; active.current = false; ++generation; controller?.abort(); clearTimeout(timer); stop(); pollNow.current = () => undefined; };
  }, [id, markRead]);

  // Re-read the cards after a status event or a return from the background.
  const quoteKey = [...new Set(messages.filter(message => message.kind === "quote" && message.quoteId).map(message => message.quoteId!))].join(",");
  useEffect(() => {
    if (!quoteKey) return;
    const controller = new AbortController();
    for (const quoteId of quoteKey.split(",")) {
      fetchQuote(quoteId, controller.signal)
        .then(quote => { if (!controller.signal.aborted) setQuotes(value => ({ ...value, [quoteId]: quote })); })
        .catch(() => { if (!controller.signal.aborted) setQuotes(value => ({ ...value, [quoteId]: "failed" })); });
    }
    return () => controller.abort();
  }, [quoteKey, quotesVersion]);

  // An already-open photo goes away if its message does.
  useEffect(() => {
    if (fullImage && !messages.some(message => message.imageUrl === fullImage)) setFullImage(null);
  }, [messages, fullImage]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() + serverOffset.current), 1000);
    return () => { clearInterval(timer); clearTimeout(toastTimer.current); press.cancel(); };
  }, [press]);

  // Same keyboard handling as the Messages page; there are no bottom tabs here, only the phone's home bar to leave room for.
  useEffect(() => {
    const box = root.current;
    const log = list.current;
    if (!box || !log) return;
    const stick = () => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; };
    const observer = new ResizeObserver(stick);
    observer.observe(log);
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
      const data = await fetchInquiryMessages(id, { before: first.createdAt });
      if (!alive.current) return;
      const node = list.current;
      if (node) preserve.current = { height: node.scrollHeight, top: node.scrollTop };
      follow.current = false;
      setMessages(value => mergeInquiryMessages(value, data.messages)); setHasMore(data.hasMore);
    } catch (cause) { if (alive.current) setError(sendError(cause, false)); }
    finally { olderBusy.current = false; if (alive.current) setLoadingOlder(false); }
  }

  async function send(item: Outbox) {
    if (!inquiry || !isInquiryActive(inquiry.status) || pending.current.has(item.id)) return;
    pending.current.add(item.id);
    setOutbox(value => value.map(row => row.id === item.id ? { ...row, status: "sending", error: undefined } : row));
    try {
      const message = await sendInquiryMessage(id, item.content, item.image);
      if (!alive.current) return;
      follow.current = true;
      setMessages(value => mergeInquiryMessages(value, [message]));
      setOutbox(value => value.filter(row => row.id !== item.id));
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 400) pollNow.current();
      if (alive.current) setOutbox(value => value.map(row => row.id === item.id ? { ...row, status: "failed", error: sendError(cause, Boolean(item.image)) } : row));
    } finally { pending.current.delete(item.id); }
  }
  function openMenu(message: InquiryMessage, bubble: Element | null) {
    if (!bubble || !chatMenuActions({ content: message.content, recalled: false }, false).copy) return false;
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
  /** The App's back key and this arrow do the same thing (the shell decides where "back" goes). */
  function goBack() {
    window.dispatchEvent(new Event("double-h:back", { cancelable: true }));
  }

  const clock = (at: string) => <time dateTime={at}>{notificationClock(at)}</time>;
  const today = bangkokDayKey(now);
  const entries: Entry[] = [
    ...messages.map(message => ({ key: message.id, createdAt: message.createdAt, mine: message.mine, system: message.side === "system", message })),
    ...outbox.map(item => ({ key: item.id, createdAt: item.createdAt, mine: true, system: false, outbox: item })),
  ];
  const menuMessage = menu ? messages.find(message => message.id === menu.id) : undefined;
  const open = inquiry ? isInquiryActive(inquiry.status) : false;
  const closedNote = inquiry?.status === "done" ? "sourceClosed" : "sourceCancelled";

  function quoteCard(quoteId: string | null, quoteNo: string | null) {
    const quote = quoteId ? quotes[quoteId] : undefined;
    return <div className={c.bill}>
      <strong>{t("sourceQuote")}</strong>
      <span className={c.billNo}>{quoteNo}</span>
      {quote === "failed" ? <span>{t("sourceLoadFailed")}</span> : !quote ?
        <span role="status">{t("sourceLoading")}</span> : <>
          <span className={c.billFacts}>{t("clearanceBillTotal")} <span className={c.billTotal}>{yuan(quote.totalFen)}</span></span>
          <span>{t(statusLabel(quoteStatus(quote, now)))}</span>
        </>}
      {quoteId && <Link href={quotePath(quoteId)} prefetch={false} className={c.billLink}>{t("sourceViewQuote")}</Link>}
    </div>;
  }

  function renderMessage(message: InquiryMessage, first: boolean, tight: boolean) {
    if (message.side === "system") {
      return <div key={message.id} className={c.system} data-message-id={message.id}><p>{t(inquiryEventKey(message.event))}{clock(message.createdAt)}</p></div>;
    }
    const hasMenu = message.kind === "text" && chatMenuActions({ content: message.content, recalled: false }, false).copy;
    return <article key={message.id} data-message-id={message.id} className={`${s.row} ${message.mine ? s.mine : ""} ${tight ? s.tight : ""}`}
      tabIndex={hasMenu ? 0 : undefined} onKeyDown={event => {
        if (event.target !== event.currentTarget || !(event.key === "Enter" || event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey))) return;
        event.preventDefault();
        openMenu(message, event.currentTarget.querySelector("[data-bubble]"));
      }}>
      {!message.mine && (first ? <span className={`${s.logo} ${s.avatar}`} aria-hidden="true">H</span> : <span className={s.avatarSpace} aria-hidden="true" />)}
      <div className={s.body}>
        {!message.mine && first && <span className={s.sender}>{t("clearanceSupportName")}</span>}
        <div className={s.line}>
          <div data-bubble className={s.bubble}
            onPointerDown={event => { const bubble = event.currentTarget; if (hasMenu) press.start(event, () => { if (openMenu(message, bubble)) swallowNextClick(window); }); }}
            onPointerMove={event => press.move(event)} onPointerUp={() => press.cancel()} onPointerCancel={() => press.cancel()}
            onContextMenu={event => {
              if (!hasMenu) return;
              event.preventDefault();
              const touching = press.cancel();
              if (openMenu(message, event.currentTarget) && touching) swallowNextClick(window);
            }}>{message.kind === "quote" ? quoteCard(message.quoteId, message.content) : <>
              {message.imageUrl && <button type="button" className={s.thumbnail} aria-label={t("chatViewImage")} onClick={() => setFullImage(message.imageUrl)}><img src={message.imageUrl} alt={t("chatCargoPhoto")} /></button>}
              {message.content}
            </>}</div>
          <div className={s.meta}>
            {message.mine && peerReadAt && message.createdAt <= peerReadAt && <span>{t("chatRead")}</span>}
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
          <div className={s.bubble}>{item.image && <img className={s.preview} src={`data:${item.image.mime};base64,${item.image.base64}`} alt={t("chatCargoPhoto")} />}{item.content}</div>
          <div className={s.meta}>{item.status === "sending"
            ? <span className={s.spinner} role="img" aria-label={t("chatSending")} />
            : open && <button type="button" className={s.retry} aria-label={t("chatFailedResend")} onClick={() => void send(item)}><FailedIcon /></button>}</div>
        </div>
        {item.error && <p role="alert" className={s.error}>{t(item.error)}</p>}
      </div>
    </article>;
  }

  const strip = inquiry && <>
    <span className={c.stripThumb}>{inquiry.mainImageUrl && <img src={inquiry.mainImageUrl} alt="" />}</span>
    <span className={c.stripText}>
      <strong>{inquiry.type === "find" ? inquiry.description : inquiry.productName}</strong>
      <span className={c.stripMeta}>
        {inquiry.type === "find" && <span>{t("sourceFind")}</span>}
        {inquiry.qty != null && <span>{fill(t("clearanceQtyLine"), { qty: formatQty(inquiry.qty),
          unit: inquiry.unit ? t(unitKey(inquiry.unit, inquiry.qty)) : "" })}</span>}
        <InquiryChip status={inquiry.status} />
      </span>
    </span>
  </>;
  return <main ref={root} className={`${s.chat} ${c.root}`} aria-label={t("sourceChat")}>
    <header className={s.top}>
      <button type="button" className={c.back} aria-label={t("back")} onClick={goBack}><BackIcon /></button>
      <span className={s.logo} aria-hidden="true">H</span><h1>{t("sourceChat")}</h1>
    </header>
    {inquiry && (inquiry.productId ? <Link className={c.strip} href={productPath(inquiry.productId)} prefetch={false}>
      {strip}<span className={c.chevron} aria-hidden="true"><ChevronIcon /></span>
    </Link> : <div className={c.strip}>{strip}</div>)}
    {/* Round 82 follow-up: the product strip's room is kept while the inquiry loads, so the conversation does not drop 65px. */}
    {!inquiry && !loaded && <div className={`${c.strip} ${c.stripSkeleton}`} data-skeleton="" aria-hidden="true">
      <span className={c.stripThumb} />
      <span className={c.stripText}><i className={c.bone} style={{ width: "70%" }} /><i className={c.bone} style={{ width: "45%" }} /></span>
    </div>}
    {(error || syncError) && <p role="alert" className={s.error}>{t((error || syncError)!)}</p>}
    <div className={s.logWrap}>
    <div ref={list} className={s.log} role="log" aria-label={t("sourceChat")} onScroll={() => {
      const node = list.current!;
      // Only a scroll up stops following the newest message (the page may shrink frame by frame, see chat-viewport.ts).
      const next = followAfterScroll({ follow: follow.current, top: node.scrollTop, anchor: followAnchor.current, distance: node.scrollHeight - node.scrollTop - node.clientHeight });
      follow.current = next.follow; followAnchor.current = next.anchor;
      if (follow.current) setNewBelow(false);
      press.cancel();
      if (node.scrollTop <= 8) void older();
      void markRead();
    }}>
      {missing ? <div className={c.missing} role="alert"><p>{t("sourceMissing")}</p></div> : <>
        {hasMore && <button type="button" className={s.older} disabled={loadingOlder} onClick={() => void older()}>{t(loadingOlder ? "chatLoading" : "chatEarlier")}</button>}
        {!loaded && <ChatSkeleton />}
        {inquiryTimeline(entries, today).map(row => row.type === "day"
          ? <div key={`day-${row.key}`} className={s.day}><span>{row.kind === "today" ? t("notificationsToday") : row.kind === "yesterday" ? t("notificationsYesterday") : chatDayLabel(row.key, today, language)}</span></div>
          : row.item.message ? renderMessage(row.item.message, row.first, row.tight) : renderOutbox(row.item.outbox!, row.tight))}
      </>}
    </div>
    {newBelow && <button type="button" className={s.newBelow} onClick={toBottom}>{t("chatNewMessages")} <span aria-hidden="true">↓</span></button>}
    <p role="status" className={s.toast}>{toast ? t(toast) : ""}</p>
    </div>
    {inquiry && !open ? <p className={c.closed} role="note">{t(closedNote)}</p>
      : inquiry && !missing && <ChatComposer textarea={textarea} input={input} setInput={setInput} image={image} gif={gif} preparing={preparing}
        openCamera={() => camera.current?.click()} openGallery={() => gallery.current?.click()}
        removeImage={() => setImage(undefined)} removeShipment={() => undefined}
        focused={() => { if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight; }}
        submit={event => {
          event.preventDefault();
          if (preparing || !inquiry) return;
          if (!input.trim() && !image) { setError("chatBlank"); refocusChatInput(textarea.current); return; }
          if (input.length > 2000) { setError("chatLong"); refocusChatInput(textarea.current); return; }
          const item: Outbox = { id: `outbox-${++outboxSequence.current}`, content: input, image, createdAt: new Date(Date.now() + serverOffset.current).toISOString(), status: "sending" };
          follow.current = true; setOutbox(value => [...value, item]); setInput(""); setImage(undefined); setError(null); refocusChatInput(textarea.current); void send(item);
        }} />}
    <input hidden ref={gallery} type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, false); }} />
    <input hidden ref={camera} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void chooseImage(file, true); }} />
    {fullImage && <ChatDialog title={t("chatViewImage")} full close={() => setFullImage(null)}><img src={fullImage} alt={t("chatCargoPhoto")} /></ChatDialog>}
    {menu && menuMessage && <MessageMenu anchor={menu.anchor} mine={menuMessage.mine} copy recall={false} close={closeMenu}
      onCopy={() => { const copied = copyWarehouseText(menuMessage.content ?? ""); closeMenu(); void copied.then(ok => { if (alive.current) showToast(ok ? "chatCopied" : "chatCopyFailed"); }); }}
      onRecall={() => undefined} />}
  </main>;
}

// Drawn here (same shapes as the shell's back arrow) rather than adding an icon import to these pages.
function BackIcon() {
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m12 19-7-7 7-7" /><path d="M19 12H5" /></svg>;
}
function ChevronIcon() {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d="m9 18 6-6-6-6" /></svg>;
}
function FailedIcon() {
  return <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" focusable="false"><circle cx="11" cy="11" r="10" fill="currentColor" /><path d="M11 5.5v7" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" /><circle cx="11" cy="16" r="1.4" fill="#fff" /></svg>;
}
