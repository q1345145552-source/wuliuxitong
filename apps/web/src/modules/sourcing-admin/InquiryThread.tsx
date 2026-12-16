import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import * as api from "../../services/sourcing-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { btnDanger, btnGhost, btnPrimary, ErrorLine, formatTime, ImageLightbox, inputStyle, Thumb } from "../clearance-admin/ui";
import { ClearanceImageError, prepareClearanceImage } from "../clearance-admin/image-prepare";
import { IMAGE_ACCEPT } from "../clearance-admin/rules";
import { handlerText, mergeMessages } from "../clearance-admin/workbench-rules";
import { Loading, useAction, useQuery, type Ctx } from "./shared";
import { refreshMenu } from "./useSourcingMenu";
import { events, money, requestPhotos, statuses, steps } from "./workbench-rules";
import { Details } from "./Products";
import { QuoteComposer } from "./QuoteComposer";
import { QuotePanel } from "./Quotes";

function systemText(msg: api.Message, t: Ctx["t"]) {
  const key = msg.event ?? "";
  if (key.startsWith("rollback_")) {
    const step = steps[key.slice(9) as api.Progress];
    if (step) return t("sqReverted", { step: t(step) });
  }
  return t(events[key as keyof typeof events] ?? "sqChanged", { who: msg.senderLabel || t("csLabel") });
}

function useConversation(id: string, changed: () => void) {
  const [data, show] = useState<{ inquiry: api.Inquiry; messages: api.Message[]; more: boolean }>();
  const [error, fail] = useState<unknown>();
  const reload = useRef(() => {});
  const latest = useRef(changed);
  latest.current = changed;
  useEffect(() => {
    let active = true, loading = false, queued = false;
    let cursor: string | undefined;
    let readThrough = "";
    async function refresh() {
      if (loading) { queued = true; return; }
      loading = true;
      try {
        do {
          queued = false;
          const first = !cursor;
          const { inquiry, messages, hasMore } = await api.messages(id, cursor ? { since: cursor } : {});
          if (!active) return;
          cursor = messages.at(-1)?.createdAt ?? cursor;
          show(prev => ({ inquiry, messages: mergeMessages(prev?.messages ?? [], messages), more: first ? hasMore : !!prev?.more }));
          fail(undefined);
          if (!first && hasMore && messages.length) queued = true;
          if (cursor && cursor !== readThrough && !document.hidden && (first || inquiry.unreadCount)) {
            await api.read(id, cursor);
            readThrough = cursor;
            refreshMenu();
            if (active) latest.current();
          }
        } while (queued && active);
      } catch (e) {
        if (active) fail(e);
      } finally { loading = false; }
    }
    reload.current = () => { if (active) void refresh(); };
    void refresh();
    const stop = subscribeRealtime(["sourcing"], refresh);
    const visible = () => { if (!document.hidden) void refresh(); };
    const timer = window.setInterval(visible, 10000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      stop();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [id]);
  async function older() {
    if (!data?.more) return;
    const result = await api.messages(id, { before: data.messages[0].createdAt });
    show(prev => prev && ({ ...prev, messages: mergeMessages(prev.messages, result.messages), more: result.hasMore }));
  }
  return { data, error, older, reload: () => reload.current() };
}

export function InquiryThread({ ctx, initial, back, changed }: {
  ctx: Ctx; initial: api.Inquiry; back: () => void; changed: () => void;
}) {
  const { t } = ctx;
  const { id, type, createdAt } = initial;
  const thread = useConversation(id, changed);
  const x = thread.data?.inquiry ?? initial;
  const messages = thread.data?.messages ?? [];
  const product = useQuery(useCallback(async () => type === "product" ? api.productDetail(id) : null, [id, type]));
  // 用 since 直接读最早一页，即使对话很长也不需要遍历全部历史。
  const photos = useQuery(useCallback(async () => type === "find"
    ? requestPhotos((await api.messages(id, { since: new Date(Date.parse(createdAt) - 1).toISOString() })).messages, createdAt)
    : [], [id, type, createdAt]));
  const [zoom, setZoom] = useState<{ urls: string[]; index: number }>();
  const [panel, open] = useState<"details" | "claim" | "cancel" | "create">();
  const [quote, view] = useState("");
  const [reason, explain] = useState("");
  const [text, write] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { busy, run, message, invalid, clear } = useAction(ctx);
  const closed = x.status === "done" || x.status === "cancelled";
  const locked = x.status === "quoted";
  const lastId = messages.at(-1)?.id;
  useLayoutEffect(() => {
    if (stick.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lastId, product.data, photos.data]);
  function updated() { thread.reload(); changed(); refreshMenu(); }
  function act(action: "claim" | "cancel") {
    run(async () => {
      await api.change(id, action, action === "cancel" ? reason.trim() : undefined);
      open(undefined);
      updated();
    });
  }
  function send(file?: File) {
    if (closed || (!file && !text.trim())) return;
    run(async () => {
      if (file) {
        try {
          const { mime, base64, previewUrl } = await prepareClearanceImage(file);
          URL.revokeObjectURL(previewUrl);
          await api.send(id, "", { mime, base64 });
        } catch (e) {
          if (e instanceof ClearanceImageError) { invalid(e.key, file.name); return; }
          throw e;
        }
      } else {
        await api.send(id, text.trim());
        write("");
      }
      stick.current = true;
      updated();
    });
  }
  const p = product.data;
  return <>
    <header className="sq-head">
      <div className="src-row"><button style={btnGhost} onClick={back} disabled={busy}>{t("back")}</button>
        <strong>{x.clientMark}</strong><b className="sq-tag">{t(statuses[x.status])}</b>{handlerText(x.handler, t)}</div>
      {type === "product" ? <>
        <Loading ctx={ctx} query={product} />
        <button className="sq-card" disabled={!p} onClick={() => open("details")} data-product-detail>
          <Thumb url={p?.mainImageUrl ?? x.mainImageUrl} alt={x.productName ?? ""} />
          <span><strong>{x.productName} ›</strong> {p?.nameZh}<br />
            {p && <>{t("srcPrice")} {money(p.unitPriceFen)} / {t(`unit_${p.unit}`)} · {t("srcQty")} {p.minOrderQty} · </>}
            {t("colQty")} {x.qty}</span>
        </button>
        {x.description && <div className="sq-description">{x.description}</div>}
      </> : <>
        <div className="sq-description"><b className="sq-tag">{t("sqFind")}</b> {x.description} · {t("colQty")} {x.qty ?? "—"}</div>
        <Loading ctx={ctx} query={photos} />
        <div className="src-row" data-find-images>{photos.data?.map((url, index, urls) =>
          <Thumb key={index} url={url} alt={t("chatImage")} onClick={() => setZoom({ urls, index })} />)}</div>
      </>}
      {closed ? <p>{t("sqClosed")} {x.cancelReason && t("cancelReasonIs", { reason: x.cancelReason })}</p> :
        <div className="src-row">
          {!x.handler?.isMe && <button style={btnPrimary} data-claim disabled={busy} onClick={() => { clear(); if (x.handler) open("claim"); else act("claim"); }}>
            {t(x.handler ? "takeover" : "claim")}</button>}
          <button style={btnDanger} disabled={busy || locked} onClick={() => { clear(); explain(""); open("cancel"); }}>{t("sqCancel")}</button>
          <button style={btnPrimary} data-create disabled={busy || locked || (type === "product" && !p)} onClick={() => open("create")}>{t("sqCreate")}</button>
          {locked && <small>{t("sqLocked")}</small>}
        </div>}
      <Loading ctx={ctx} query={thread} />
      {!panel && <ErrorLine text={message} />}
    </header>
    <div ref={list} className="sq-scroll sq-chat" onScroll={e => {
      const el = e.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    }}>
      {thread.data?.more && <button disabled={busy} style={btnGhost} onClick={() => run(thread.older)}>{t("loadOlder")}</button>}
      {messages.map(m => m.side === "system" ? <p className="sq-center" key={m.id}>{systemText(m, t)} · {formatTime(m.createdAt)}</p>
        : <div key={m.id} className="sq-message" data-side={m.side}>
          <small>{m.side === "client" ? x.clientMark : m.senderLabel || t("csLabel")} · {formatTime(m.createdAt)}</small>
          {m.kind === "quote" && m.quoteId ? <button style={btnPrimary} data-card={m.quoteId} onClick={() => view(m.quoteId!)}>
            {t("src_quotes")} · {m.content} ›</button> : <div className="sq-bubble">{m.content}
            {m.imageUrl && <Thumb size={128} url={m.imageUrl} alt={t("chatImage")} onClick={() => setZoom({ urls: [m.imageUrl!], index: 0 })} />}</div>}
        </div>)}
    </div>
    {!closed && <div className="sq-send">
      <input type="file" hidden accept={IMAGE_ACCEPT} ref={fileInput} onChange={e => {
        const file = e.target.files?.[0]; e.target.value = ""; if (file) send(file);
      }} />
      <button style={btnGhost} disabled={busy} onClick={() => fileInput.current?.click()}>{t("sendImage")}</button>
      <textarea style={inputStyle} value={text} maxLength={2000} disabled={busy} placeholder={t("composerPlaceholder")}
        onChange={e => write(e.target.value)} onKeyDown={e => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
        }} />
      <button style={btnPrimary} data-send disabled={busy || !text.trim()} onClick={() => send()}>{t("send")}</button>
    </div>}
    {panel === "details" && p && <Details ctx={ctx} item={p} suppliedFactory={p.factory} review={false} close={() => open(undefined)} />}
    {panel === "create" && <QuoteComposer ctx={ctx} inquiry={x} product={p ?? undefined} close={() => open(undefined)}
      created={() => { open(undefined); stick.current = true; updated(); }} />}
    {quote && <QuotePanel ctx={ctx} id={quote} close={() => view("")} changed={updated} />}
    {(panel === "claim" || panel === "cancel") && <Modal onClose={() => { if (!busy) open(undefined); }}>
      <h3>{t(panel === "claim" ? "takeover" : "sqCancel")} · {x.clientMark}</h3>
      {panel === "cancel" ? <label>{t("cancelReasonLabel")}
        <textarea style={inputStyle} disabled={busy} value={reason} maxLength={500} onChange={e => explain(e.target.value)} /></label> : handlerText(x.handler, t)}
      <ErrorLine text={message} />
      <div className="src-row">
        <button style={btnGhost} disabled={busy} onClick={() => open(undefined)}>{t("cancel")}</button>
        <button style={btnPrimary} disabled={busy || (panel === "cancel" && !reason.trim())} onClick={() => act(panel)}>{t("confirm")}</button>
      </div>
    </Modal>}
    {zoom && <div role="dialog" aria-modal="true" aria-label={t("chatImage")}><ImageLightbox urls={zoom.urls} index={zoom.index} onIndex={index => setZoom({ ...zoom, index })} onClose={() => setZoom(undefined)} t={t} /></div>}
  </>;
}
