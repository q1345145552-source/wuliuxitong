"use client";

/**
 * 询单工作台右边：一张询单的对话（尾货清仓第 74 轮）。
 *
 * 上方固定一条：商品主图、品名（点开看商品后台详情，含内部备注）、标价和单位、询单数量、可选数量、冻结倒计时、谁在跟进。
 *   标价、起批量、可选数量、商品状态就在询单数据里（所有客服都有）；商品后台详情走 /staff/clearance-inquiries/product（凭询单编号只读，
 *   不需要尾货权限，点品名时才去取）。这两样是第 74 轮总控批准补的接口。
 * 按钮：接单（别人已接时是「接手」，点前出页面里的确认框）、延长 24 小时（延长过的灰掉并写明）、取消询单（必须写原因）、出账单（BillComposer.tsx）。
 * 对话：客户和客服的消息、图片（点了放大）、系统提示、账单卡片（点开看账单详情）；底部发文字和图片。已成交、已取消、已超时的只能看。
 * 新消息实时出现（clearance 主题，另外 5 秒兜底问一次）；打开就标记已读，开着的时候来了客户的新消息也马上标已读。
 * 所有操作连点只发一次；失败页面保持原样，按当前语言显示后台给的原因。
 */
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import type { ClearanceStaffProductDetail } from "../../services/clearance-admin-api";
import {
  cancelInquiry, claimInquiry, extendInquiry, fetchInquiryMessages, fetchInquiryProduct, markInquiryRead, sendInquiryMessage,
  type StaffInquiryItem, type StaffInquiryMessage,
} from "../../services/clearance-workbench-api";
import { subscribeRealtime } from "../../services/realtime";
import { createRequestGate } from "../shared/request-gate";
import { BillComposer } from "./BillComposer";
import { InquiryCountdown } from "./Countdown";
import { BillDetailModal } from "./BillDetails";
import type { ClearanceMsgKey } from "./i18n";
import { ClearanceImageError, prepareClearanceImage } from "./image-prepare";
import { ProductDetails, unitLabel } from "./ProductDetails";
import { IMAGE_ACCEPT, formatSatang } from "./rules";
import { notifyClearanceMenu } from "./useClearanceMenu";
import {
  ConfirmDialog, ErrorLine, ImageLightbox, Thumb, ToastLine, btnDanger, btnGhost, btnPrimary, dim, formatTime, inputStyle, labelStyle,
  note, noteErr, renderNote, type ClearanceCtx, type Note,
} from "./ui";
import {
  CANCEL_REASON_MAX, CHAT_TEXT_MAX, checkReason, inquiryActions, isInquiryEvent, mergeMessages, remainingMs,
} from "./workbench-rules";

const POLL_MS = 5000;

type ProductState = { state: "loading" } | { state: "ok"; item: ClearanceStaffProductDetail } | { state: "error"; error: unknown };
type Busy = "" | "claim" | "extend" | "cancel" | "send" | "image" | "older";

export function InquiryThread({ ctx, id, now, skew, activeList, onChanged, onBack }: {
  ctx: ClearanceCtx;
  id: string;
  now: number;
  skew: number;
  activeList: StaffInquiryItem[];
  onChanged: () => void;
  onBack: () => void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null) => renderNote(n, t, err);
  const [inquiry, setInquiry] = useState<StaffInquiryItem | null>(null);
  const [messages, setMessages] = useState<StaffInquiryMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [product, setProduct] = useState<ProductState>({ state: "loading" });
  const [busy, setBusy] = useState<Busy>("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [text, setText] = useState("");
  const [confirmTakeover, setConfirmTakeover] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [billOpen, setBillOpen] = useState(false);
  const [billView, setBillView] = useState<string | null>(null);
  const [productOpen, setProductOpen] = useState(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stickBottom = useRef(true);
  const lastAt = useRef<string | null>(null);
  const gate = useRef(createRequestGate()).current;
  /** 消息的最新一份（轮询、实时、自己发的三处都往里并，判断「有没有客户的新消息」要看它，不看 React 还没算的那份） */
  const msgsRef = useRef<StaffInquiryMessage[]>([]);
  const applyMessages = useCallback((fn: (have: StaffInquiryMessage[]) => StaffInquiryMessage[]) => {
    const next = fn(msgsRef.current);
    msgsRef.current = next;
    if (next.length) lastAt.current = next[next.length - 1].createdAt;
    setMessages(next);
  }, []);

  // 外面每次重画都给一个新的 onChanged：放进 ref，免得读消息的函数跟着变、一直重新拉
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const markRead = useCallback(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      await markInquiryRead(id);
      notifyClearanceMenu();
      onChangedRef.current();
    } catch { /* 标不上下次再标 */ }
  }, [id]);

  /** 首次：最新 50 条；之后：比最后一条新的（后端往前多给 5 秒，按编号去重） */
  const refresh = useCallback(async (first: boolean) => {
    const ticket = gate.begin();
    try {
      const full = first || !lastAt.current;
      const r = await fetchInquiryMessages(id, full ? {} : { since: lastAt.current! });
      if (!gate.isCurrent(ticket)) return;
      if (r.inquiry) setInquiry(r.inquiry);
      const known = new Set(msgsRef.current.map((m) => m.id));
      const gotClient = r.messages.some((m) => !known.has(m.id) && m.side === "client");
      applyMessages((have) => (full ? mergeMessages(r.messages, first ? [] : have) : mergeMessages(have, r.messages)));
      if (full) setHasMore(r.hasMore);
      setLoadError(null);
      if (first || gotClient || (r.inquiry && r.inquiry.unreadCount > 0)) void markRead();
    } catch (e) {
      if (gate.isCurrent(ticket) && first) setLoadError(e);
    }
  }, [gate, id, markRead, applyMessages]);

  useEffect(() => { void refresh(true); }, [refresh]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void refresh(false); }), [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(false); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(false); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisible); };
  }, [refresh]);

  // 点品名打开商品后台详情时才去取（每次打开都取最新的；关掉后回来的旧结果不要）
  const productId = inquiry?.productId ?? "";
  useEffect(() => {
    if (!productOpen || !productId) return;
    let alive = true;
    setProduct({ state: "loading" });
    fetchInquiryProduct(id, productId).then(
      (item) => { if (alive) setProduct({ state: "ok", item }); },
      (e: unknown) => { if (alive) setProduct({ state: "error", error: e }); },
    );
    return () => { alive = false; };
  }, [productOpen, id, productId]);

  // 新消息来了贴着底部的就滚到底
  useEffect(() => {
    const el = listRef.current;
    if (el && stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const run = async (tag: Exclude<Busy, "">, action: ClearanceMsgKey, work: () => Promise<void>) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try {
      await work();
      return true;
    } catch (e) {
      setError(note("failed", { action: note(action), reason: noteErr(e) }));
      return false;
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  };

  const afterChange = (item: StaffInquiryItem, done: ClearanceMsgKey) => {
    setInquiry(item);
    setToast(note(done));
    notifyClearanceMenu();
    onChanged();
    void refresh(false);
  };

  function claim() {
    void run("claim", "actClaim", async () => {
      afterChange(await claimInquiry(id), "tClaimed");
      setConfirmTakeover(false);
    });
  }
  function extend() {
    void run("extend", "actExtend", async () => afterChange(await extendInquiry(id), "tExtended"));
  }
  const reasonCheck = checkReason(cancelReason, CANCEL_REASON_MAX, "vCancelReason", "vCancelReasonLong");
  function cancel() {
    if (!reasonCheck.ok) return;
    const reason = reasonCheck.reason;
    void run("cancel", "actCancelInquiry", async () => {
      afterChange(await cancelInquiry(id, reason), "tInquiryCancelled");
      setCancelOpen(false);
      setCancelReason("");
    });
  }

  function sendText() {
    const content = text.replace(/\r\n/g, "\n").trim();
    if (!content) return;
    if ([...content].length > CHAT_TEXT_MAX) { setError(note("vTextLong", { n: CHAT_TEXT_MAX })); return; }
    void run("send", "actSend", async () => {
      const m = await sendInquiryMessage(id, { content });
      stickBottom.current = true;
      applyMessages((have) => mergeMessages(have, [m]));
      setText(""); // 发成功才清；失败时字还在框里
      onChanged();
    });
  }

  async function sendImage(file: File) {
    if (busyRef.current) return;
    let prepared: Awaited<ReturnType<typeof prepareClearanceImage>>;
    try {
      prepared = await prepareClearanceImage(file);
    } catch (e) {
      setError(e instanceof ClearanceImageError ? note(e.key, { name: file.name }) : note("failed", { action: note("actSendImage"), reason: noteErr(e) }));
      return;
    }
    URL.revokeObjectURL(prepared.previewUrl);
    void run("image", "actSendImage", async () => {
      const m = await sendInquiryMessage(id, { image: { mime: prepared.mime, base64: prepared.base64 } });
      stickBottom.current = true;
      applyMessages((have) => mergeMessages(have, [m]));
      onChanged();
    });
  }

  function loadOlder() {
    const first = messages[0];
    if (!first) return;
    void run("older", "actLoadOlder", async () => {
      const el = listRef.current;
      const before = el ? el.scrollHeight - el.scrollTop : 0;
      const r = await fetchInquiryMessages(id, { before: first.createdAt });
      stickBottom.current = false;
      applyMessages((have) => mergeMessages(r.messages, have));
      setHasMore(r.hasMore);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    });
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendText();
    }
  };

  if (loadError && !inquiry) {
    return (
      <div style={{ padding: 16, border: "1px solid var(--l-soft)", borderRadius: 10, background: "var(--white)" }}>
        <button type="button" className="cs-inbox-back" onClick={onBack} style={{ ...btnGhost, marginBottom: 10 }}>{t("back")}</button>
        <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
        <button type="button" onClick={() => void refresh(true)} style={btnGhost}>{t("retry")}</button>
      </div>
    );
  }
  if (!inquiry) return <div style={{ padding: 16, color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</div>;

  const ms = remainingMs(inquiry.frozenUntil, now, skew);
  const acts = inquiryActions(inquiry, ms);
  const isBusy = busy !== "";
  const unit = unitLabel(ctx, inquiry.unit);
  const prod = product.state === "ok" ? product.item : null;
  const productNote = product.state === "error" ? t("productNotVisible", { reason: err(product.error) }) : "";
  const productStatusText = inquiry.productStatus === "listed" ? "" : inquiry.productStatus === "deleted" ? t("productDeleted")
    : ["draft", "pending", "offline"].includes(inquiry.productStatus) ? t(`status_${inquiry.productStatus}` as ClearanceMsgKey) : inquiry.productStatus;
  const statusLabel = t(`istatus_${acts.readOnly && (inquiry.status === "open" || inquiry.status === "following" || inquiry.status === "billed") ? "expired" : inquiry.status}` as ClearanceMsgKey);

  return (
    <div data-thread={id} style={{ height: "100%", display: "flex", flexDirection: "column", border: "1px solid var(--l-soft)", borderRadius: 10, background: "var(--white)", overflow: "hidden" }}>
      {/* 上方固定一条 */}
      <div data-thread-head style={{ padding: "10px 12px", borderBottom: "1px solid var(--l-soft)", background: "var(--s-alt)" }}>
        <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
          <button type="button" className="cs-inbox-back" onClick={onBack} style={{ ...btnGhost, padding: "4px 8px" }}>{t("back")}</button>
          <Thumb url={inquiry.mainImageUrl} size={56} alt={inquiry.productName} onClick={inquiry.mainImageUrl ? () => setZoom(inquiry.mainImageUrl) : undefined} />
          <div style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <button type="button" data-open-product onClick={() => setProductOpen(true)} style={{ border: "none", background: "none", padding: 0, fontSize: 15, fontWeight: 700, color: "var(--c-blue)", cursor: "pointer", textAlign: "left", textDecoration: "underline" }}>{inquiry.productName}</button>
              <span data-istatus={inquiry.status} style={{ fontSize: 12, padding: "1px 8px", borderRadius: 10, background: "var(--s-sunken)", color: "var(--t-strong)" }}>{statusLabel}</span>
            </div>
            <div style={{ display: "flex", gap: "4px 16px", flexWrap: "wrap", marginTop: 4, color: "var(--t-body)" }}>
              <span>{t("colMark")}{t("colon")}<b style={{ fontFamily: "var(--a3-mono, monospace)" }}>{inquiry.clientMark}</b></span>
              <span data-head-price>{t("listPrice")}{t("colon")}{t("pricePerUnit", { price: formatSatang(inquiry.unitPriceSatang), unit })}</span>
              <span data-head-qty>{t("inquiryQty")}{t("colon")}<b>{inquiry.qty.toLocaleString("en-US")}</b> {unit}</span>
              <span data-head-available>{t("availableQty")}{t("colon")}{inquiry.availableQty.toLocaleString("en-US")} {unit}</span>
              <span data-head-min>{t("fMinQty")}{t("colon")}{inquiry.minOrderQty.toLocaleString("en-US")} {unit}</span>
              <span data-head-countdown>{t("frozenLeft")}{t("colon")}{acts.readOnly ? t("emptyValue") : <InquiryCountdown ctx={ctx} ms={ms} />}</span>
              <span data-head-handler>{inquiry.handler ? t("handlerIs", { name: inquiry.handler.isMe ? t("me") : inquiry.handler.name }) : t("noHandler")}</span>
            </div>
            {productStatusText ? <div data-head-pstatus style={{ fontSize: 12, color: "var(--c-amber-deep)", marginTop: 4 }}>{t("productStatusIs", { status: productStatusText })}</div> : null}
            {inquiry.closeReason && inquiry.status === "cancelled" ? (
              <div data-close-reason style={{ fontSize: 12, color: "var(--c-red-deep)", marginTop: 4, whiteSpace: "pre-wrap" }}>
                {t("cancelReasonIs", { reason: inquiry.closeReason.startsWith("账单作废：") ? t("closedByVoid", { reason: inquiry.closeReason.slice("账单作废：".length) }) : inquiry.closeReason })}
              </div>
            ) : null}
          </div>
        </div>
        {!acts.readOnly ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
            {acts.claim === "mine" ? (
              <button type="button" data-action="claim" disabled style={dim(btnGhost, true)}>{t("claimedByMe")}</button>
            ) : (
              <button type="button" data-action="claim" disabled={isBusy}
                onClick={() => { if (acts.claim === "takeover") setConfirmTakeover(true); else claim(); }}
                style={dim(btnPrimary, isBusy)}>
                {busy === "claim" ? t("processing") : acts.claim === "takeover" ? t("takeover") : t("claim")}
              </button>
            )}
            <button type="button" data-action="extend" disabled={isBusy || !acts.extend} onClick={extend} title={acts.extendedAlready ? t("extendedAlready") : undefined} style={dim(btnGhost, isBusy || !acts.extend)}>
              {busy === "extend" ? t("processing") : t("extend24h")}
            </button>
            {acts.extendedAlready ? <span data-extended-note style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("extendedAlready")}</span> : null}
            <button type="button" data-action="cancel" disabled={isBusy || !acts.cancel} onClick={() => { setCancelOpen(true); setCancelReason(""); setError(null); }} style={dim(btnDanger, isBusy || !acts.cancel)}>{t("cancelInquiry")}</button>
            <button type="button" data-action="bill" disabled={isBusy || !acts.bill} onClick={() => { setBillOpen(true); setError(null); setToast(null); }} style={dim({ ...btnPrimary, background: "var(--c-green, #1f9d55)" }, isBusy || !acts.bill)}>{t("createBill")}</button>
            {acts.billedLock ? <span data-billed-note style={{ fontSize: 12, color: "var(--c-amber-deep)" }}>{t("billedLock")}</span> : null}
          </div>
        ) : null}
        <div style={{ marginTop: 6 }}>
          {/* 取消询单的框开着时，报错只在框里显示一次 */}
          {!cancelOpen ? <ErrorLine text={show(error)} /> : null}
          <ToastLine text={show(toast)} onClose={() => setToast(null)} />
        </div>
      </div>

      {/* 对话 */}
      <div ref={listRef} data-messages onScroll={(e) => { const el = e.currentTarget; stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}
        style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 14px", background: "var(--s-cool-1, #f6f7f9)" }}>
        {hasMore ? (
          <div style={{ textAlign: "center", marginBottom: 10 }}>
            <button type="button" onClick={loadOlder} disabled={isBusy} style={dim(btnGhost, isBusy)}>{busy === "older" ? t("loading") : t("loadOlder")}</button>
          </div>
        ) : null}
        {messages.map((m) => <MessageRow key={m.id} ctx={ctx} m={m} onImage={setZoom} onBill={setBillView} />)}
      </div>

      {/* 底部输入 */}
      {acts.readOnly ? (
        <div data-readonly style={{ padding: "10px 14px", borderTop: "1px solid var(--l-soft)", fontSize: 13, color: "var(--t-muted)", textAlign: "center" }}>{t("readOnlyThread")}</div>
      ) : (
        <div style={{ padding: 10, borderTop: "1px solid var(--l-soft)", display: "flex", gap: 8, alignItems: "flex-end" }}>
          <input ref={fileRef} type="file" accept={IMAGE_ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void sendImage(f); }} />
          <button type="button" data-send-image disabled={isBusy} onClick={() => fileRef.current?.click()} style={dim(btnGhost, isBusy)}>{busy === "image" ? t("sending") : t("sendImage")}</button>
          <textarea data-composer value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} rows={2} placeholder={t("composerPlaceholder")} aria-label={t("composerPlaceholder")} style={{ ...inputStyle, flex: 1, resize: "none" }} />
          <button type="button" data-send disabled={isBusy || !text.trim()} onClick={sendText} style={dim(btnPrimary, isBusy || !text.trim())}>{busy === "send" ? t("sending") : t("send")}</button>
        </div>
      )}

      {confirmTakeover ? (
        <ConfirmDialog
          title={t("takeoverTitle")}
          text={t("takeoverText", { name: inquiry.handler?.name ?? "" })}
          confirmLabel={busy === "claim" ? t("processing") : t("takeover")}
          cancelLabel={t("cancel")}
          busy={isBusy}
          onConfirm={claim}
          onCancel={() => setConfirmTakeover(false)}
        />
      ) : null}
      {cancelOpen ? (
        <Modal onClose={() => { if (!busyRef.current) setCancelOpen(false); }}>
          <h3 style={{ marginTop: 0 }}>{t("cancelInquiryTitle")}</h3>
          <p style={{ fontSize: 13, color: "var(--t-body)", margin: "0 0 10px" }}>{t("cancelInquiryText")}</p>
          <label style={labelStyle} htmlFor="clr-cancel-reason">{t("cancelReasonLabel")}</label>
          <textarea id="clr-cancel-reason" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} rows={3} placeholder={t("cancelReasonPlaceholder")} style={{ ...inputStyle, resize: "vertical" }} disabled={isBusy} />
          {!reasonCheck.ok && cancelReason.trim() ? <div style={{ color: "var(--c-red-deep)", fontSize: 12, marginTop: 4 }}>{t(reasonCheck.error)}</div> : null}
          <ErrorLine text={show(error)} />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
            <button type="button" onClick={() => { setCancelOpen(false); setError(null); }} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("cancel")}</button>
            <button type="button" data-cancel-confirm onClick={cancel} disabled={isBusy || !reasonCheck.ok} style={dim({ ...btnPrimary, background: "var(--c-red)" }, isBusy || !reasonCheck.ok)}>{busy === "cancel" ? t("processing") : t("confirmCancelInquiry")}</button>
          </div>
        </Modal>
      ) : null}
      {productOpen ? (
        <Modal wide onClose={() => setProductOpen(false)}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <h3 style={{ margin: 0 }}>{t("viewTitle")}</h3>
            <button type="button" onClick={() => setProductOpen(false)} style={btnGhost}>{t("close")}</button>
          </div>
          {prod ? <ProductDetails ctx={ctx} item={prod} /> : product.state === "error" ? <ErrorLine text={productNote} /> : <p style={{ color: "var(--t-faint)" }}>{t("loading")}</p>}
        </Modal>
      ) : null}
      {billOpen ? (
        <BillComposer
          ctx={ctx}
          current={inquiry}
          activeList={activeList}
          skew={skew}
          onClose={() => setBillOpen(false)}
          onCreated={() => {
            setBillOpen(false);
            setToast(note("tBillCreated"));
            notifyClearanceMenu();
            onChanged();
            void refresh(false);
          }}
        />
      ) : null}
      {billView ? <BillDetailModal ctx={ctx} billId={billView} onClose={() => setBillView(null)} onChanged={() => { onChanged(); void refresh(false); }} /> : null}
      {zoom ? <ImageLightbox urls={[zoom]} index={0} onIndex={() => undefined} onClose={() => setZoom(null)} t={t} /> : null}
    </div>
  );
}

function MessageRow({ ctx, m, onImage, onBill }: { ctx: ClearanceCtx; m: StaffInquiryMessage; onImage: (url: string) => void; onBill: (id: string) => void }) {
  const { t } = ctx;
  const time = formatTime(m.createdAt);
  if (m.kind === "system") {
    const who = m.senderLabel || t("someone");
    const text = isInquiryEvent(m.event) ? t(`ev_${m.event}` as ClearanceMsgKey, { who }) : t("ev_unknown");
    return (
      <div data-msg-system={m.event ?? ""} style={{ textAlign: "center", margin: "8px 0" }}>
        <span style={{ display: "inline-block", fontSize: 12, color: "var(--t-muted)", background: "var(--s-sunken)", borderRadius: 10, padding: "3px 10px" }}>{text} · {time}</span>
      </div>
    );
  }
  const fromClient = m.side === "client";
  const label = fromClient ? (m.senderLabel ?? "") : m.mine ? t("me") : (m.senderLabel || t("csLabel"));
  return (
    <div data-msg={m.side} style={{ display: "flex", flexDirection: "column", alignItems: fromClient ? "flex-start" : "flex-end", margin: "6px 0" }}>
      <div style={{ fontSize: 11, color: "var(--t-faint)", marginBottom: 2 }}>{label} · {time}</div>
      {m.kind === "bill" ? (
        <button type="button" data-bill-card={m.content ?? ""} onClick={() => { if (m.billId) onBill(m.billId); }}
          style={{ textAlign: "left", border: "1px solid var(--c-blue)", background: "var(--white)", borderRadius: 10, padding: "10px 14px", cursor: "pointer", maxWidth: 320 }}>
          <div style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("billCard")}</div>
          <div style={{ fontWeight: 700, fontFamily: "var(--a3-mono, monospace)", margin: "2px 0" }}>{m.content}</div>
          <div style={{ fontSize: 12, color: "var(--c-blue)" }}>{t("billCardOpen")}</div>
        </button>
      ) : (
        <div style={{ maxWidth: "72%", background: fromClient ? "var(--white)" : "var(--c-blue-bg, #e8f0fe)", border: "1px solid var(--l-soft)", borderRadius: 10, padding: m.imageUrl && !m.content ? 4 : "8px 12px", fontSize: 14, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {m.imageUrl ? (
            <button type="button" data-msg-image onClick={() => onImage(m.imageUrl!)} style={{ border: "none", padding: 0, background: "none", cursor: "zoom-in", display: "block" }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={m.imageUrl} alt={t("chatImage")} style={{ maxWidth: 220, maxHeight: 220, borderRadius: 6, display: "block" }} />
            </button>
          ) : null}
          {m.content ? <div style={m.imageUrl ? { marginTop: 6 } : undefined}>{m.content}</div> : null}
        </div>
      )}
    </div>
  );
}
