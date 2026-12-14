"use client";

/**
 * 一张尾货采购账单的详情面板（尾货清仓第 74 轮）：账单页点开、询单工作台里点账单卡片都用这一个。
 * 明细（主图、品名、数量、单价、小计）、总价、「运费另算」、收款账户（出单时抄下来的那份）、确认截止时间、确认时间、作废原因。
 * 按钮：作废（必须写原因；已确认的先提示数量会退回库存、商品会重新上架；已记收款的灰掉并写明要先撤销）、记已收款、撤销已收款。
 * 一次只做一件事、连点只发一次；失败账单保持原样，按当前语言显示后台给的原因。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import {
  fetchStaffBill, markBillPaid, unmarkBillPaid, voidBill, type StaffBillDetail, type StaffBillSummary,
} from "../../services/clearance-workbench-api";
import type { ClearanceMsgKey } from "./i18n";
import { unitLabel } from "./ProductDetails";
import { formatSatang } from "./rules";
import { ErrorLine, ImageLightbox, Thumb, ToastLine, btnDanger, btnGhost, btnPrimary, dim, formatTime, inputStyle, labelStyle, note, noteErr, renderNote, tdStyle, thStyle, type ClearanceCtx, type Note } from "./ui";
import { VOID_REASON_MAX, billActions, billCreatorLabel, checkReason } from "./workbench-rules";

export function BillStatusBadge({ ctx, status }: { ctx: ClearanceCtx; status: string }) {
  const tone: Record<string, { bg: string; color: string }> = {
    pending: { bg: "var(--c-amber-bg)", color: "var(--c-amber-deep)" },
    confirmed: { bg: "var(--c-green-bg)", color: "var(--c-green-deep)" },
    voided: { bg: "var(--c-red-bg)", color: "var(--c-red-deep)" },
    expired: { bg: "var(--s-sunken)", color: "var(--t-muted)" },
  };
  const p = tone[status] ?? tone.expired;
  const known = status === "pending" || status === "confirmed" || status === "voided" || status === "expired";
  return <span data-bill-status={status} style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: p.bg, color: p.color, whiteSpace: "nowrap" }}>{known ? ctx.t(`bill_${status}` as ClearanceMsgKey) : status}</span>;
}

export function PaidBadge({ ctx, paid }: { ctx: ClearanceCtx; paid: boolean }) {
  return paid
    ? <span data-paid="1" style={{ display: "inline-block", padding: "2px 8px", borderRadius: 10, fontSize: 12, background: "var(--c-green-bg)", color: "var(--c-green-deep)", whiteSpace: "nowrap" }}>{ctx.t("paidYes")}</span>
    : <span data-paid="0" style={{ fontSize: 12, color: "var(--t-faint)", whiteSpace: "nowrap" }}>{ctx.t("paidNo")}</span>;
}

export function creatorText(ctx: ClearanceCtx, b: StaffBillSummary): string {
  const c = billCreatorLabel(b, ctx.role === "admin");
  return "name" in c ? c.name : ctx.t(c.key);
}

type Busy = "" | "void" | "paid" | "unpaid";

/** 弹出一张账单（按编号现取）。onChanged：作废 / 记收款 / 撤销以后告诉外面刷新列表 */
export function BillDetailModal({ ctx, billId, onClose, onChanged }: { ctx: ClearanceCtx; billId: string; onClose: () => void; onChanged?: (bill: StaffBillDetail) => void }) {
  const { t, err } = ctx;
  const show = (n: Note | null) => renderNote(n, t, err);
  const [bill, setBill] = useState<StaffBillDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busy, setBusy] = useState<Busy>("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [zoom, setZoom] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      setBill(await fetchStaffBill(billId));
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    }
  }, [billId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (tag: Exclude<Busy, "">, action: ClearanceMsgKey, work: () => Promise<StaffBillDetail>, done: ClearanceMsgKey) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try {
      const next = await work();
      setBill(next);
      setVoiding(false);
      setReason("");
      setToast(note(done));
      onChanged?.(next);
    } catch (e) {
      // 失败：账单保持原样，原因按当前语言显示
      setError(note("failed", { action: note(action), reason: noteErr(e) }));
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  };

  const reasonCheck = checkReason(reason, VOID_REASON_MAX, "vVoidReason", "vVoidReasonLong");
  const acts = bill ? billActions(bill) : null;
  const isBusy = busy !== "";

  return (
    <Modal wide onClose={() => { if (!busyRef.current) onClose(); }}>
      <div data-bill-detail={billId}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{t("billDetailTitle")}{bill ? <span style={{ marginLeft: 8, fontFamily: "var(--a3-mono, monospace)" }}>{bill.billNo}</span> : null}</h3>
          <button type="button" onClick={onClose} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("close")}</button>
        </div>
        <ErrorLine text={show(error)} />
        <ToastLine text={show(toast)} onClose={() => setToast(null)} />
        {loadError ? (
          <div>
            <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
            <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
          </div>
        ) : !bill ? (
          <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>
        ) : (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "6px 18px", fontSize: 13, marginBottom: 14 }}>
              <Field label={t("colBillNo")} value={<span style={{ fontFamily: "var(--a3-mono, monospace)" }}>{bill.billNo}</span>} />
              <Field label={t("colMark")} value={<span style={{ fontFamily: "var(--a3-mono, monospace)" }}>{bill.clientMark}</span>} />
              <Field label={t("colStatus")} value={<BillStatusBadge ctx={ctx} status={bill.status} />} />
              <Field label={t("colPaid")} value={<><PaidBadge ctx={ctx} paid={bill.paid} />{bill.paid && bill.paidAt ? <span style={{ marginLeft: 6, color: "var(--t-muted)" }}>{formatTime(bill.paidAt)}{bill.paidByName !== undefined ? ` · ${bill.paidByName ?? ""}` : bill.paidByMe ? ` · ${t("byMe")}` : ""}</span> : null}</>} />
              <Field label={t("colCreator")} value={creatorText(ctx, bill)} />
              <Field label={t("colCreatedAt")} value={formatTime(bill.createdAt)} />
              <Field label={t("confirmDeadline")} value={formatTime(bill.confirmDeadline)} />
              <Field label={t("confirmedAt")} value={formatTime(bill.confirmedAt)} />
              {bill.status === "voided" ? <Field label={t("voidedAt")} value={`${formatTime(bill.voidedAt)}${bill.voidedByName !== undefined ? ` · ${bill.voidedByName ?? ""}` : bill.voidedByMe ? ` · ${t("byMe")}` : ""}`} /> : null}
              {bill.status === "expired" ? <Field label={t("expiredAt")} value={formatTime(bill.expiredAt)} /> : null}
            </div>
            {bill.voidReason ? (
              <div data-void-reason style={{ marginBottom: 12, padding: "8px 12px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 13, whiteSpace: "pre-wrap" }}>
                {t("voidReason")}{t("colon")}{bill.voidReason}
              </div>
            ) : null}
            <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 10 }}>
              <thead>
                <tr>
                  <th style={thStyle}>{t("colImage")}</th>
                  <th style={thStyle}>{t("colName")}</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>{t("colQty")}</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>{t("colUnitPrice")}</th>
                  <th style={{ ...thStyle, textAlign: "right" }}>{t("colSubtotal")}</th>
                </tr>
              </thead>
              <tbody>
                {bill.items.map((l, i) => (
                  <tr key={l.inquiryId} data-bill-line={l.inquiryId}>
                    <td style={tdStyle}><Thumb url={l.mainImageUrl} size={44} alt={l.productName} onClick={l.mainImageUrl ? () => setZoom(i) : undefined} /></td>
                    <td style={tdStyle}>{l.productName}</td>
                    <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }}>{l.qty.toLocaleString("en-US")} {unitLabel(ctx, l.unit)}</td>
                    <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }}>฿{formatSatang(l.unitPriceSatang)}</td>
                    <td style={{ ...tdStyle, textAlign: "right", whiteSpace: "nowrap" }}>฿{formatSatang(l.subtotalSatang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ textAlign: "right", fontSize: 15, fontWeight: 700, marginBottom: 4 }} data-bill-total>
              {t("billTotal")}{t("colon")}฿{formatSatang(bill.totalSatang)}
            </div>
            <div style={{ textAlign: "right", fontSize: 12, color: "var(--t-muted)", marginBottom: 14 }}>{t("shippingExtra")}</div>
            <div data-bill-account style={{ padding: "10px 12px", border: "1px solid var(--l-soft)", borderRadius: 8, background: "var(--s-alt)", fontSize: 13, marginBottom: 14 }}>
              <div style={{ fontWeight: 600, marginBottom: 4 }}>{t("billAccount")}</div>
              <div>{t("fBankName")}{t("colon")}{bill.paymentAccount.bankName}</div>
              <div>{t("fAccountName")}{t("colon")}{bill.paymentAccount.accountName}</div>
              <div>{t("fAccountNo")}{t("colon")}<span style={{ fontFamily: "var(--a3-mono, monospace)" }}>{bill.paymentAccount.accountNo}</span></div>
            </div>

            {acts && (acts.void || acts.voidBlockedByPaid || acts.markPaid || acts.unmarkPaid) ? (
              <div style={{ borderTop: "1px solid var(--l-soft)", paddingTop: 12 }}>
                {voiding ? (
                  <div data-void-form>
                    {acts.voidWarnStock ? (
                      <div data-void-warn style={{ marginBottom: 8, padding: "8px 12px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 13 }}>{t("voidWarnConfirmed")}</div>
                    ) : null}
                    <label style={labelStyle} htmlFor="clr-void-reason">{t("voidReasonLabel")}</label>
                    <textarea id="clr-void-reason" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={VOID_REASON_MAX + 50} placeholder={t("voidReasonPlaceholder")} style={{ ...inputStyle, resize: "vertical" }} disabled={isBusy} />
                    {!reasonCheck.ok && reason.trim() ? <div style={{ color: "var(--c-red-deep)", fontSize: 12, marginTop: 4 }}>{t(reasonCheck.error)}</div> : null}
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 10 }}>
                      <button type="button" onClick={() => { setVoiding(false); setReason(""); }} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("cancel")}</button>
                      <button
                        type="button"
                        data-void-confirm
                        disabled={isBusy || !reasonCheck.ok}
                        onClick={() => { if (reasonCheck.ok) void run("void", "actVoid", () => voidBill(bill.id, reasonCheck.reason), "tVoided"); }}
                        style={dim({ ...btnPrimary, background: "var(--c-red)" }, isBusy || !reasonCheck.ok)}
                      >
                        {busy === "void" ? t("processing") : t("confirmVoid")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "flex-end" }}>
                    {acts.voidBlockedByPaid ? <span style={{ fontSize: 12, color: "var(--t-muted)" }}>{t("voidNeedUnpaid")}</span> : null}
                    {acts.void || acts.voidBlockedByPaid ? (
                      <button type="button" data-action="void" disabled={isBusy || !acts.void} onClick={() => { setVoiding(true); setError(null); }} style={dim(btnDanger, isBusy || !acts.void)}>{t("voidBill")}</button>
                    ) : null}
                    {acts.markPaid ? (
                      <button type="button" data-action="mark-paid" disabled={isBusy} onClick={() => void run("paid", "actMarkPaid", () => markBillPaid(bill.id), "tMarkedPaid")} style={dim(btnPrimary, isBusy)}>
                        {busy === "paid" ? t("processing") : t("markPaid")}
                      </button>
                    ) : null}
                    {acts.unmarkPaid ? (
                      <button type="button" data-action="unmark-paid" disabled={isBusy} onClick={() => void run("unpaid", "actUnmarkPaid", () => unmarkBillPaid(bill.id), "tUnmarkedPaid")} style={dim(btnGhost, isBusy)}>
                        {busy === "unpaid" ? t("processing") : t("unmarkPaid")}
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}
            {zoom !== null ? <ImageLightbox urls={bill.items.map((l) => l.mainImageUrl)} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} t={t} /> : null}
          </>
        )}
      </div>
    </Modal>
  );
}

function Field({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "baseline", minWidth: 0 }}>
      <span style={{ color: "var(--t-muted)", whiteSpace: "nowrap" }}>{label}</span>
      <span style={{ color: "var(--t-strong)", overflowWrap: "anywhere" }}>{value}</span>
    </div>
  );
}
