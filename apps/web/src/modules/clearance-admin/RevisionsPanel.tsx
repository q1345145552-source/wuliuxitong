"use client";

/**
 * 「尾货审核 → 商品改动」分页（尾货客户上传第 100 轮）：已上架的客户商品，卖家改了内容，等员工审核（审核期间旧版本照常卖）。
 *
 * 列表：品名、卖家（唛头 + 名字）、提交时间、改了哪些。
 * 打开：现在的内容和改后的内容左右对照，改了的栏目高亮；图片新旧两组对照（点了放大）。
 *   · 通过：卖家价变了必须重新填对外价（输入框默认空）；没变时默认填现在的对外价，可改可不改（不改就不带给后端 = 沿用）。
 *     对外价不能低于新的卖家价，实时显示差价（ListPriceBox）。
 *   · 退回：必须写意见（卖家看得到），商品保持旧版继续卖。
 * 数据由 ReviewView 一起拉（fetchClearanceRevisions），这里只管显示和操作；做完让 ReviewView 重拉、菜单数字重问。
 */
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  approveClearanceRevision, fetchClearanceProduct, rejectClearanceRevision,
  type ClearanceRevisionItem, type ClearanceStaffProductDetail,
} from "../../services/clearance-admin-api";
import { Modal } from "../../components/admin/agents/agent-ui";
import type { ClearanceMsgKey } from "./i18n";
import { ListPriceBox } from "./ListPriceBox";
import { sellerLine, unitLabel } from "./ProductDetails";
import {
  REVISION_FIELD_KEYS, checkListPrice, checkRejectComment, formatSatang, provinceLabel, revisionDiffKeys, revisionListPriceInit, sameImageList,
  type RevisionFieldKey,
} from "./rules";
import { notifyClearanceMenu } from "./useClearanceMenu";
import {
  ErrorLine, ImageLightbox, Thumb, ToastLine, btnDanger, btnGhost, btnPrimary, btnSmall, dim, formatTime, inputStyle, tdStyle, thStyle,
  note, noteErr, renderNote, type ClearanceCtx, type Note,
} from "./ui";

const FIELD_LABEL: Record<RevisionFieldKey, ClearanceMsgKey> = {
  name: "fName",
  specText: "fSpec",
  categoryId: "fCategory",
  unit: "fUnit",
  minOrderQty: "fMinQty",
  sellerPriceSatang: "fSellerPrice",
  locationProvince: "fProvince",
  pickupAddress: "fPickupAddress",
  pickupContactName: "fPickupName",
  pickupContactPhone: "fPickupPhone",
};

type Fields = Record<RevisionFieldKey, string | number | null> & { categoryName?: string | null };

export function RevisionsPanel({ ctx, items, total, loadError, reload }: {
  ctx: ClearanceCtx;
  items: ClearanceRevisionItem[] | null;
  total: number;
  loadError: unknown;
  reload: () => Promise<void> | void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [open, setOpen] = useState<{ rev: ClearanceRevisionItem; product: ClearanceStaffProductDetail } | null>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [toast, setToast] = useState<Note | null>(null);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  function openRevision(rev: ClearanceRevisionItem) {
    void run(`open:${rev.id}`, async () => {
      try {
        setOpen({ rev, product: await fetchClearanceProduct(rev.productId) });
      } catch (e) {
        setError(note("failed", { action: note("actOpenRevision"), reason: noteErr(e) }));
      }
    });
  }

  const changedLabels = (rev: ClearanceRevisionItem) =>
    rev.changedKeys.map((k) => (k === "images" ? t("fImagesShort") : (REVISION_FIELD_KEYS as readonly string[]).includes(k) ? t(FIELD_LABEL[k as RevisionFieldKey]) : k)).join("、");

  return (
    <div data-revisions-panel>
      <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 8 }}>{t("revHint")}</div>
      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      {!open ? <ErrorLine text={show(error)} /> : null}
      {items === null ? (loadError ? null : <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>)
        : items.length === 0 ? <p data-revisions-empty style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("revEmpty")}</p>
          : (
            <div style={{ overflowX: "auto" }}>
              <table className="a3-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ background: "var(--s-alt)" }}>
                    <th style={thStyle}>{t("colName")}</th>
                    <th style={thStyle}>{t("colSeller")}</th>
                    <th style={thStyle}>{t("submittedAt")}</th>
                    <th style={thStyle}>{t("colChanged")}</th>
                    <th style={thStyle}>{t("colActions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((rev) => (
                    <tr key={rev.id} data-revision-row={rev.id}>
                      <td style={{ ...tdStyle, minWidth: 160, overflowWrap: "anywhere", fontWeight: 600 }}>
                        {rev.product.name}
                        {rev.fields.name !== rev.product.name ? <div style={{ fontSize: 12, fontWeight: 400, color: "var(--c-amber-deep)" }}>→ {rev.fields.name}</div> : null}
                      </td>
                      <td style={{ ...tdStyle, overflowWrap: "anywhere" }}>{rev.seller ? sellerLine(rev.seller, false) : "—"}</td>
                      <td style={{ ...tdStyle, whiteSpace: "nowrap" }}>{formatTime(rev.updatedAt)}</td>
                      <td style={{ ...tdStyle, overflowWrap: "anywhere" }}>{changedLabels(rev) || "—"}</td>
                      <td style={tdStyle}>
                        <button type="button" data-open-revision={rev.id} onClick={() => openRevision(rev)} disabled={busy !== ""} style={dim(btnSmall, busy !== "")}>
                          {busy === `open:${rev.id}` ? t("loading") : t("viewDetail")}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      {items && total > items.length ? <div style={{ fontSize: 12, color: "var(--t-muted)", marginTop: 6 }}>{t("shownFirst", { n: items.length, total })}</div> : null}

      {open ? (
        <RevisionModal
          key={open.rev.id}
          ctx={ctx}
          rev={open.rev}
          product={open.product}
          onClose={() => { if (!busyRef.current) setOpen(null); }}
          onDone={(n) => { setOpen(null); setToast(n); notifyClearanceMenu(); void reload(); }}
        />
      ) : null}
    </div>
  );
}

function RevisionModal({ ctx, rev, product, onClose, onDone }: {
  ctx: ClearanceCtx;
  rev: ClearanceRevisionItem;
  product: ClearanceStaffProductDetail;
  onClose: () => void;
  onDone: (toast: Note) => void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const init = revisionListPriceInit(rev.product.listPriceSatang, rev.product.sellerPriceSatang, rev.fields.sellerPriceSatang);
  const [listPrice, setListPrice] = useState(init.initial);
  const [priceShown, setPriceShown] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
  const [commentError, setCommentError] = useState<Note | null>(null);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [zoom, setZoom] = useState<{ urls: (string | null)[]; i: number } | null>(null);

  const oldFields: Fields = {
    name: rev.product.name, specText: rev.product.specText, categoryId: rev.product.categoryId, unit: rev.product.unit,
    minOrderQty: rev.product.minOrderQty, sellerPriceSatang: rev.product.sellerPriceSatang, locationProvince: rev.product.locationProvince,
    pickupAddress: rev.product.pickupAddress, pickupContactName: rev.product.pickupContactName, pickupContactPhone: rev.product.pickupContactPhone,
    categoryName: product.categoryName,
  };
  const newFields: Fields = { ...rev.fields };
  const changed = new Set(revisionDiffKeys(oldFields, newFields));
  const oldUrls = product.images.map((i) => i.imageUrl);
  const newUrls = rev.images.map((i) => i.imageUrl);
  const imagesChanged = !sameImageList(oldUrls, newUrls);
  const unit = unitLabel(ctx, rev.fields.unit);

  const display = (k: RevisionFieldKey, f: Fields): ReactNode => {
    const v = f[k];
    if (v === null || v === undefined || v === "") return <span style={{ color: "var(--t-faint)" }}>{t("emptyValue")}</span>;
    switch (k) {
      case "categoryId": return f.categoryName ?? String(v);
      case "unit": return unitLabel(ctx, String(v));
      case "minOrderQty": return Number(v).toLocaleString("en-US");
      case "sellerPriceSatang": return t("pricePerUnit", { price: formatSatang(Number(v)), unit: unitLabel(ctx, String(f.unit ?? "")) });
      case "locationProvince": return provinceLabel(ctx.lang, String(v));
      default: return String(v);
    }
  };

  async function guarded(tag: string, work: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }

  function approve() {
    let price: number | undefined;
    // 卖家价变了：必须填；没变：没动默认值就不带（沿用现在的对外价），改了就按新填的
    if (init.required || listPrice.trim() !== init.initial) {
      const c = checkListPrice(listPrice, rev.fields.sellerPriceSatang);
      if (!c.ok) { setPriceShown(true); return; }
      price = c.satang;
    }
    void guarded("approve", async () => {
      try {
        await approveClearanceRevision(rev.id, price);
        onDone(note("tRevApproved"));
      } catch (e) {
        setError(note("failed", { action: note("actApprove"), reason: noteErr(e) }));
      }
    });
  }

  function reject() {
    const c = checkRejectComment(comment);
    if (!c.ok) { setCommentError(note(c.error)); return; }
    void guarded("reject", async () => {
      try {
        await rejectClearanceRevision(rev.id, c.comment);
        onDone(note("tRevRejected"));
      } catch (e) {
        setError(note("failed", { action: note("actReject"), reason: noteErr(e) }));
      }
    });
  }

  const isBusy = busy !== "";
  const commentOk = checkRejectComment(comment).ok;
  const changedBg = "var(--c-amber-bg)";
  const cell = { padding: "7px 10px", borderBottom: "1px solid var(--s-sunken)", fontSize: 13, verticalAlign: "top", whiteSpace: "pre-wrap", overflowWrap: "anywhere" } as const;

  const imageRow = (label: ClearanceMsgKey, urls: (string | null)[], kind: "old" | "new") => (
    <div data-revision-images={kind} style={{ flex: "1 1 260px", minWidth: 0, padding: 8, borderRadius: 8, background: imagesChanged ? changedBg : "transparent", border: "1px solid var(--l-soft)" }}>
      <div style={{ fontSize: 12, fontWeight: 600, color: "var(--t-body)", marginBottom: 6 }}>{t(label)} <span style={{ fontWeight: 400, color: "var(--t-muted)" }}>({urls.length})</span></div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {urls.length === 0 ? <span style={{ fontSize: 12, color: "var(--t-faint)" }}>{t("noImage")}</span> : null}
        {urls.map((u, i) => <Thumb key={`${kind}-${i}`} url={u} size={72} alt={t("imageOf", { i: i + 1, n: urls.length })} onClick={() => setZoom({ urls, i })} />)}
      </div>
    </div>
  );

  return (
    <Modal wide onClose={onClose}>
      <div data-revision-modal={rev.id}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>{t("revTitle")}</h3>
          <button type="button" onClick={onClose} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("close")}</button>
        </div>
        <div style={{ fontSize: 13, color: "var(--t-muted)", marginBottom: 10, overflowWrap: "anywhere" }}>
          {t("colSeller")}{t("colon")}{sellerLine(rev.seller)} · {t("submittedAt")}{t("colon")}{formatTime(rev.updatedAt)} · {t("listPriceNow")}{t("colon")}{t("pricePerUnit", { price: formatSatang(rev.product.listPriceSatang), unit: unitLabel(ctx, rev.product.unit) })}
        </div>
        <ErrorLine text={show(error)} />
        <div style={{ overflowX: "auto" }}>
          <table data-revision-compare style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", minWidth: 480 }}>
            <colgroup><col style={{ width: "22%" }} /><col style={{ width: "39%" }} /><col style={{ width: "39%" }} /></colgroup>
            <thead>
              <tr style={{ background: "var(--s-alt)" }}>
                <th style={thStyle}>{t("revField")}</th>
                <th style={thStyle}>{t("revOld")}</th>
                <th style={thStyle}>{t("revNew")}</th>
              </tr>
            </thead>
            <tbody>
              {REVISION_FIELD_KEYS.map((k) => {
                const hit = changed.has(k);
                return (
                  <tr key={k} data-revision-field={k} data-changed={hit ? "1" : "0"} style={hit ? { background: changedBg } : undefined}>
                    <td style={{ ...cell, color: "var(--t-muted)" }}>
                      {t(FIELD_LABEL[k])}
                      {hit ? <span style={{ marginLeft: 6, padding: "0 6px", borderRadius: 8, fontSize: 11, background: "var(--c-amber-deep)", color: "var(--white)", whiteSpace: "nowrap" }}>{t("revChangedTag")}</span> : null}
                    </td>
                    <td style={{ ...cell, color: hit ? "var(--t-muted)" : "var(--t-strong)", textDecoration: hit ? "line-through" : undefined }}>{display(k, oldFields)}</td>
                    <td style={{ ...cell, color: "var(--t-strong)", fontWeight: hit ? 600 : 400 }}>{display(k, newFields)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
          {imageRow("revImagesOld", oldUrls, "old")}
          {imageRow("revImagesNew", newUrls, "new")}
        </div>

        <div data-revision-actions style={{ position: "sticky", bottom: -24, background: "var(--white)", borderTop: "1px solid var(--l-soft)", marginTop: 14, padding: "12px 0" }}>
          {!rejecting ? (
            <ListPriceBox
              ctx={ctx} idSuffix={rev.id} sellerPriceSatang={rev.fields.sellerPriceSatang} unit={unit}
              value={listPrice} onChange={setListPrice} disabled={isBusy} showError={priceShown}
              hint={init.required ? "listPriceMustHint" : "listPriceKeepHint"}
            />
          ) : (
            <div style={{ marginBottom: 10 }}>
              <label style={{ display: "block", fontSize: 13, fontWeight: 600, marginBottom: 4 }} htmlFor={`clearance-rev-reject-${rev.id}`}>{t("rejectLabel")}</label>
              <textarea
                id={`clearance-rev-reject-${rev.id}`}
                data-revision-reject-input
                value={comment}
                onChange={(e) => { setComment(e.target.value); setCommentError(null); }}
                rows={3}
                disabled={isBusy}
                placeholder={t("revRejectPlaceholder")}
                style={{ ...inputStyle, resize: "vertical", ...(commentError ? { border: "1px solid var(--c-red)" } : {}) }}
              />
              {commentError ? <div role="alert" style={{ fontSize: 12, color: "var(--c-red-deep)", marginTop: 4 }}>{show(commentError)}</div> : null}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
            {rejecting ? (
              <>
                <button type="button" onClick={() => { setRejecting(false); setComment(""); setCommentError(null); }} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("cancel")}</button>
                <button type="button" data-action="revision-reject-confirm" onClick={reject} disabled={isBusy || !commentOk} style={dim(btnDanger, isBusy || !commentOk)}>
                  {busy === "reject" ? t("processing") : t("reject")}
                </button>
              </>
            ) : (
              <>
                <button type="button" data-action="revision-reject" onClick={() => { if (!busyRef.current) setRejecting(true); }} disabled={isBusy} style={dim(btnDanger, isBusy)}>{t("reject")}</button>
                <button type="button" data-action="revision-approve" onClick={approve} disabled={isBusy} style={dim(btnPrimary, isBusy)}>
                  {busy === "approve" ? t("processing") : t("approve")}
                </button>
              </>
            )}
          </div>
        </div>
        {zoom ? <ImageLightbox urls={zoom.urls} index={zoom.i} onIndex={(i) => setZoom({ urls: zoom.urls, i })} onClose={() => setZoom(null)} t={t} /> : null}
      </div>
    </Modal>
  );
}
