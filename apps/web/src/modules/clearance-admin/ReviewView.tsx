"use client";

/**
 * 系统后台「尾货清仓 → 审核」（/staff/clearance/review，尾货清仓第 71 轮）。要「尾货审核」权限（admin 两项都有）。
 *
 * 两个分页（第 100 轮）：「商品审核」和「商品改动」（卖家改了已上架商品的内容，RevisionsPanel.tsx）。
 * 商品审核 —— 上面：待审核的商品（先提交的在前），点开看全部图片（能放大）、全部栏目、内部备注；admin 还看得到是谁发的。
 *   · 通过；退回（必须写意见，页面里先核，空的点不了）。
 *   · 员工自己发的：两个按钮变灰并写明「不能审核自己发布的商品」（后端也会拒）；admin 可以审自己发的（第 100 轮）。
 *   · 客户上传的（第 100 轮）：列表标「客户上传」；通过前必须填对外价（ListPriceBox：默认空、显示卖家价、实时差价、不能低于卖家价）。
 * 下面：上架中的商品，所有员工都可以下架任何一件（先出页面里的确认框）。
 * 一次只做一件事，连点只发一次；失败页面回原样并提示后端给的原因（按当前语言）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  approveClearanceProduct, fetchClearancePending, fetchClearanceProduct, fetchClearanceProducts, fetchClearanceRevisions, offlineClearanceProduct,
  rejectClearanceProduct, type ClearanceRevisionItem, type ClearanceStaffProduct, type ClearanceStaffProductDetail,
} from "../../services/clearance-admin-api";
import { subscribeRealtime } from "../../services/realtime";
import { Modal } from "../../components/admin/agents/agent-ui";
import { createRequestGate } from "../shared/request-gate";
import { checkListPrice, checkRejectComment, formatSatang } from "./rules";
import { ListPriceBox } from "./ListPriceBox";
import { PriceCell, ProductDetails, unitLabel } from "./ProductDetails";
import { RevisionsPanel } from "./RevisionsPanel";
import { notifyClearanceMenu } from "./useClearanceMenu";
import {
  ClearanceFrame, ConfirmDialog, ErrorLine, MineTag, SourceTag, StatusBadge, Thumb, ToastLine, btnDanger, btnGhost, btnPrimary, btnSmall, dim, formatTime,
  inputStyle, tdStyle, thStyle, type ClearanceCtx,
  note, noteErr, renderNote, type Note,
} from "./ui";

export default function ClearanceReviewView() {
  return (
    <ClearanceFrame need="review" title="reviewTitle">
      {(ctx) => <ReviewBody ctx={ctx} />}
    </ClearanceFrame>
  );
}

const LISTED_PAGE_SIZE = 50;

function ReviewBody({ ctx }: { ctx: ClearanceCtx }) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const isAdmin = ctx.role === "admin";
  const [pending, setPending] = useState<ClearanceStaffProduct[] | null>(null);
  const [pendingTotal, setPendingTotal] = useState(0);
  const [listed, setListed] = useState<ClearanceStaffProduct[] | null>(null);
  const [listedTotal, setListedTotal] = useState(0);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [detail, setDetail] = useState<ClearanceStaffProductDetail | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState<Note | null>(null);
  const [offlineTarget, setOfflineTarget] = useState<ClearanceStaffProduct | null>(null);
  const [tab, setTab] = useState<"products" | "revisions">("products");
  const [revisions, setRevisions] = useState<ClearanceRevisionItem[] | null>(null);
  const [revisionTotal, setRevisionTotal] = useState(0);
  const [listPrice, setListPrice] = useState("");
  const [listPriceShown, setListPriceShown] = useState(false);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const gate = useRef(createRequestGate()).current;

  const load = useCallback(async () => {
    const ticket = gate.begin();
    try {
      const [p, l, r] = await Promise.all([
        fetchClearancePending({ page: 1, pageSize: 100 }),
        fetchClearanceProducts({ status: "listed", page: 1, pageSize: LISTED_PAGE_SIZE }),
        fetchClearanceRevisions({ page: 1, pageSize: 100 }),
      ]);
      if (!gate.isCurrent(ticket)) return;
      setPending(p.items);
      setPendingTotal(p.total);
      setListed(l.items);
      setListedTotal(l.total);
      setRevisions(r.items);
      setRevisionTotal(r.total);
      setLoadError(null);
    } catch (e) {
      if (gate.isCurrent(ticket)) setLoadError(e);
    }
  }, [gate]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => subscribeRealtime(["clearance"], () => { void load(); }), [load]);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  function openDetail(id: string) {
    if (busyRef.current) return;
    void run(`open:${id}`, async () => {
      try {
        setDetail(await fetchClearanceProduct(id));
        setRejecting(false);
        setComment("");
        setCommentError(null);
        // 对外价默认空（卖家价只作参考），每次打开都重填
        setListPrice("");
        setListPriceShown(false);
      } catch (e) {
        setError(note("failed", { action: note("actOpen"), reason: noteErr(e) }));
      }
    });
  }

  function approve() {
    const item = detail;
    if (!item || selfBlocked || busyRef.current) return;
    // 客户上传的：先核对外价（不填、格式不对、低于卖家价都不发请求）
    let price: number | undefined;
    if (item.source === "seller") {
      const c = checkListPrice(listPrice, item.sellerPriceSatang);
      if (!c.ok) { setListPriceShown(true); return; }
      price = c.satang;
    }
    void run("approve", async () => {
      try {
        await approveClearanceProduct(item.id, price);
        setDetail(null);
        notifyClearanceMenu();
        setToast(note("tApproved"));
        void load();
      } catch (e) {
        setError(note("failed", { action: note("actApprove"), reason: noteErr(e) }));
      }
    });
  }

  function reject() {
    const item = detail;
    if (!item || selfBlocked || busyRef.current) return;
    const c = checkRejectComment(comment);
    if (!c.ok) { setCommentError(note(c.error)); return; }
    setCommentError(null);
    void run("reject", async () => {
      try {
        await rejectClearanceProduct(item.id, c.comment);
        setDetail(null);
        setRejecting(false);
        setComment("");
        notifyClearanceMenu();
        setToast(note("tRejected"));
        void load();
      } catch (e) {
        setError(note("failed", { action: note("actReject"), reason: noteErr(e) }));
      }
    });
  }

  function confirmOffline() {
    const item = offlineTarget;
    if (!item || busyRef.current) return;
    void run(`offline:${item.id}`, async () => {
      try {
        await offlineClearanceProduct(item.id);
        setToast(note("tOffline"));
        notifyClearanceMenu();
        void load();
      } catch (e) {
        setError(note("failed", { action: note("actOffline"), reason: noteErr(e) }));
      } finally {
        setOfflineTarget(null);
      }
    });
  }

  const isBusy = busy !== "";
  // 第 100 轮：只挡员工自审；admin 可以审自己发的（后端同样判）
  const selfBlocked = !!detail?.isMine && !isAdmin;
  const commentOk = checkRejectComment(comment).ok;
  const sellerDetail = detail?.source === "seller";

  const table = (rows: ClearanceStaffProduct[], kind: "pending" | "listed") => (
    <div style={{ overflowX: "auto" }}>
      <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead>
          <tr style={{ background: "var(--s-alt)" }}>
            <th style={thStyle}>{t("colImage")}</th>
            <th style={thStyle}>{t("colName")}</th>
            <th style={thStyle}>{t("colPrice")}</th>
            <th style={{ ...thStyle, textAlign: "right" }}>{t("colStock")}</th>
            {kind === "listed" ? <th style={{ ...thStyle, textAlign: "right" }}>{t("colViews")}</th> : <th style={thStyle}>{t("submittedAt")}</th>}
            {isAdmin ? <th style={thStyle}>{t("colPublisher")}</th> : null}
            <th style={thStyle}>{t("colActions")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} data-review-row={p.id} data-kind={kind}>
              <td style={tdStyle}><Thumb url={p.mainImageUrl} alt={p.name} /></td>
              <td style={{ ...tdStyle, minWidth: 180, overflowWrap: "anywhere" }}>
                <div style={{ fontWeight: 600 }}>{p.name}{!isAdmin && p.isMine ? <MineTag t={t} /> : null}</div>
                <div style={{ fontSize: 12, color: "var(--t-muted)", display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>{p.categoryName}<SourceTag source={p.source} t={t} /></div>
              </td>
              <td style={{ ...tdStyle, whiteSpace: "nowrap" }}><PriceCell ctx={ctx} p={p} /></td>
              <td style={{ ...tdStyle, textAlign: "right" }}>{p.stock.toLocaleString("en-US")}</td>
              {kind === "listed"
                ? <td style={{ ...tdStyle, textAlign: "right" }}>{p.viewCount.toLocaleString("en-US")}</td>
                : <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(p.updatedAt)}</td>}
              {isAdmin ? <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{p.createdByName ?? ""}<div style={{ fontSize: 11, color: "var(--t-muted)" }}>{p.createdBy}</div></td> : null}
              <td style={tdStyle}>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <button type="button" data-open={p.id} onClick={() => openDetail(p.id)} disabled={isBusy} style={dim(btnSmall, isBusy)}>
                    {busy === `open:${p.id}` ? t("loading") : t("viewDetail")}
                  </button>
                  {kind === "listed" ? (
                    <button type="button" data-offline={p.id} onClick={() => { if (!busyRef.current) setOfflineTarget(p); }} disabled={isBusy} style={dim({ ...btnSmall, borderColor: "var(--c-red)", color: "var(--c-red)" }, isBusy)}>
                      {busy === `offline:${p.id}` ? t("processing") : t("takeOffline")}
                    </button>
                  ) : null}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const tabBtn = (key: "products" | "revisions", label: string, n: number) => (
    <button
      key={key}
      type="button"
      role="tab"
      data-review-tab={key}
      aria-selected={tab === key}
      onClick={() => setTab(key)}
      style={{
        padding: "8px 14px", border: "none", borderBottom: tab === key ? "2px solid var(--c-blue)" : "2px solid transparent",
        background: "transparent", cursor: "pointer", fontSize: 14, fontWeight: tab === key ? 700 : 400, color: tab === key ? "var(--c-blue)" : "var(--t-body)",
      }}
    >
      {label} <span style={{ fontSize: 12, color: n > 0 ? "var(--c-red)" : "var(--t-muted)" }}>({n})</span>
    </button>
  );

  return (
    <div data-review-view>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 8, flexWrap: "wrap", borderBottom: "1px solid var(--l-soft)", marginBottom: 12 }}>
        <div role="tablist" style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
          {tabBtn("products", t("tabProducts"), pendingTotal)}
          {tabBtn("revisions", t("tabRevisions"), revisionTotal)}
        </div>
        <button type="button" onClick={() => void load()} style={{ ...btnGhost, marginBottom: 6 }}>{t("refresh")}</button>
      </div>
      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      {!detail ? <ErrorLine text={show(error)} /> : null}
      {loadError ? (
        <div>
          <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
        </div>
      ) : null}

      {tab === "revisions" ? (
        <RevisionsPanel ctx={ctx} items={revisions} total={revisionTotal} loadError={loadError} reload={load} />
      ) : (<>
      <h3 style={{ fontSize: 16, margin: "8px 0" }}>{t("pendingSection")} <span style={{ fontSize: 13, color: "var(--t-muted)" }}>({pendingTotal})</span></h3>
      {pending === null ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : pending.length === 0 ? <p data-review-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("reviewEmpty")}</p>
          : table(pending, "pending")}
      {pending && pendingTotal > pending.length ? <div data-shown-first style={{ fontSize: 12, color: "var(--t-muted)", marginTop: 6 }}>{t("shownFirst", { n: pending.length, total: pendingTotal })}</div> : null}

      <h3 style={{ fontSize: 16, margin: "22px 0 4px" }}>{t("listedSection")} <span style={{ fontSize: 13, color: "var(--t-muted)" }}>({listedTotal})</span></h3>
      <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 8 }}>{t("listedHint")}</div>
      {listed === null ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : listed.length === 0 ? <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("listedEmpty")}</p>
          : table(listed, "listed")}
      {listed && listedTotal > listed.length ? <div data-shown-first style={{ fontSize: 12, color: "var(--t-muted)", marginTop: 6 }}>{t("shownFirst", { n: listed.length, total: listedTotal })}</div> : null}
      </>)}

      {detail ? (
        <Modal wide onClose={() => { if (!busyRef.current) setDetail(null); }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0, display: "flex", gap: 8, alignItems: "center" }}>{t("viewTitle")} <StatusBadge status={detail.status} t={t} /></h3>
            <button type="button" onClick={() => setDetail(null)} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("close")}</button>
          </div>
          <ErrorLine text={show(error)} />
          <ProductDetails ctx={ctx} item={detail} />
          {detail.status === "pending" ? (
            <div data-review-actions style={{ position: "sticky", bottom: -24, background: "var(--white)", borderTop: "1px solid var(--l-soft)", marginTop: 14, padding: "12px 0" }}>
              {selfBlocked ? (
                <div data-self-review style={{ marginBottom: 10, padding: "8px 12px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 13 }}>{t("selfReview")}</div>
              ) : null}
              {sellerDetail && !selfBlocked && !rejecting ? (
                <ListPriceBox
                  ctx={ctx} idSuffix={detail.id} sellerPriceSatang={detail.sellerPriceSatang} unit={unitLabel(ctx, detail.unit)}
                  value={listPrice} onChange={(v) => { setListPrice(v); }} disabled={isBusy} showError={listPriceShown}
                />
              ) : null}
              {rejecting && !selfBlocked ? (
                <div style={{ marginBottom: 10 }}>
                  <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }} htmlFor="clearance-reject-comment">{t("rejectLabel")}</label>
                  <textarea
                    id="clearance-reject-comment"
                    data-reject-input
                    value={comment}
                    onChange={(e) => { setComment(e.target.value); setCommentError(null); }}
                    rows={3}
                    disabled={isBusy}
                    placeholder={t("rejectPlaceholder")}
                    style={{ ...inputStyle, resize: "vertical", ...(commentError ? { borderColor: "var(--c-red)" } : {}) }}
                  />
                  {commentError ? <div role="alert" style={{ fontSize: 12, color: "var(--c-red-deep)", marginTop: 4 }}>{show(commentError)}</div> : null}
                </div>
              ) : null}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                {rejecting && !selfBlocked ? (
                  <>
                    <button type="button" onClick={() => { setRejecting(false); setComment(""); setCommentError(null); }} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("cancel")}</button>
                    <button type="button" data-action="reject-confirm" onClick={reject} disabled={isBusy || !commentOk} style={dim(btnDanger, isBusy || !commentOk)}>
                      {busy === "reject" ? t("processing") : t("reject")}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" data-action="reject" onClick={() => { if (!busyRef.current && !selfBlocked) setRejecting(true); }} disabled={isBusy || selfBlocked} style={dim(btnDanger, isBusy || selfBlocked)}>{t("reject")}</button>
                    <button type="button" data-action="approve" onClick={approve} disabled={isBusy || selfBlocked} style={dim(btnPrimary, isBusy || selfBlocked)}>
                      {busy === "approve" ? t("processing") : t("approve")}
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </Modal>
      ) : null}

      {offlineTarget ? (
        <ConfirmDialog
          title={t("confirmOfflineTitle")} text={t("confirmOfflineText", { name: offlineTarget.name })}
          confirmLabel={busy.startsWith("offline:") ? t("processing") : t("takeOffline")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={confirmOffline} onCancel={() => setOfflineTarget(null)}
        />
      ) : null}
    </div>
  );
}

