"use client";

/**
 * 「我的尾货」上传 / 编辑页（第 101 轮）。写法照尾货后台的 ProductEditor（图片压缩、拖动排序、一次只做一件事），栏目换成卖家这一套。
 *
 * 栏目：照片（1–9 张，上传前压到长边 1600、每张 2MB 内）、品名（泰语）、分类、单位、起批量、库存、卖家价（泰铢）、规格说明（泰语，可空）、
 *   货在哪个府（77 个府，packages/shared-types/thai-provinces.ts）、取货地址、联系人、联系电话。
 * 按钮：
 *   · 草稿 / 被退回 / 已下架 / 已售完：「保存草稿」「提交审核」。提交前页面先把缺的项一次全列出来、逐格标红；后端的错也按当前语言显示。
 *   · 待审核：全部变灰，只能「下架」（撤回）后再改。
 *   · 已上架：顶部提示「修改后需要重新审核，审核期间买家看到的还是原来的内容」；按钮「提交修改审核」。
 *     有待审改动时表单显示的是改动后的内容（继续改会合并进同一条改动）；加图、删图、调顺序当场进改动。
 * 库存：新建时在表单里填；存过的用「改库存」小弹窗（马上生效、不用审核、不能低于冻结）。
 * 新建：图先在页面里压好排好，点保存 / 提交时先建草稿、再按顺序一张张传；哪张没传上就停，提示第几张、剩下的重新加。
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { THAI_PROVINCES } from "../../../../../packages/shared-types/thai-provinces";
import {
  createMyProduct, deleteMyProductImage, fetchMyProduct, fetchSellerCategories, offlineMyProduct, reorderMyProductImages, submitMyProduct,
  updateMyProduct, uploadMyProductImage, type SellerProductDetail,
} from "../../services/client-clearance-api";
import type { ClearanceMsgKey } from "../clearance-admin/i18n";
import { ClearanceImageError, precheckClearanceImage, prepareClearanceImage, type PreparedImage } from "../clearance-admin/image-prepare";
import { CLEARANCE_UNITS, IMAGE_ACCEPT, dragItem, imageSlots, moveItem, provinceLabel } from "../clearance-admin/rules";
import {
  ConfirmDialog, ErrorLine, ImageLightbox, ToastLine, btnGhost, btnPrimary, btnSmall, dim, inputStyle, labelStyle,
  note, noteErr, renderNote, type Note,
} from "../clearance-admin/ui";
import { OfflineButton, SellerStatusBadge, StockDialog, num, type MyCtx } from "./parts";
import {
  EMPTY_SELLER_FORM, IMAGES_MAX, MISSING_LABEL, MY_CLEARANCE_PATH, changedFields, checkSellerForm, missingForSubmit, revisionBadge, sameSellerForm,
  sellerToForm, type SellerField, type SellerForm,
} from "./rules";

type Staged = { key: string; img: PreparedImage };
type Tile = { key: string; url: string | null };
let stagedSeq = 0;

/** 表单该显示哪一份内容：上架中有待审改动的显示改动后的，别的显示商品现在的 */
function contentOf(d: SellerProductDetail) {
  return d.status === "listed" && d.revision?.status === "pending" ? d.revision.fields : d;
}

export function SellerEditor({ ctx, productId, onClose }: { ctx: MyCtx; productId: string | null; onClose: () => void }) {
  const { t, err, lang } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [detail, setDetail] = useState<SellerProductDetail | null>(null);
  const [loading, setLoading] = useState(productId !== null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [categories, setCategories] = useState<Array<{ id: string; name: string }>>([]);
  const [catError, setCatError] = useState<unknown>(null);
  const [form, setForm] = useState<SellerForm>(EMPTY_SELLER_FORM);
  const [base, setBase] = useState<SellerForm>(EMPTY_SELLER_FORM);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [bad, setBad] = useState<ReadonlySet<SellerField>>(new Set());
  const [toast, setToast] = useState<Note | null>(null);
  const [confirm, setConfirm] = useState<"offline" | "discard" | null>(null);
  const [stockOpen, setStockOpen] = useState(false);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stagedRef = useRef<Staged[]>([]);
  stagedRef.current = staged;

  useEffect(() => () => { for (const s of stagedRef.current) URL.revokeObjectURL(s.img.previewUrl); }, []);

  const applyDetail = useCallback((d: SellerProductDetail, resetForm: boolean) => {
    setDetail(d);
    if (resetForm) {
      const f = sellerToForm(contentOf(d), d.stock);
      setForm(f);
      setBase(f);
    } else {
      // 库存只走改库存：表单里那一格跟着后端
      setForm((f) => ({ ...f, stock: String(d.stock) }));
      setBase((f) => ({ ...f, stock: String(d.stock) }));
    }
  }, []);

  const load = useCallback(async () => {
    if (!productId) return;
    setLoading(true);
    setLoadError(null);
    try {
      applyDetail(await fetchMyProduct(productId), true);
    } catch (e) {
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  }, [productId, applyDetail]);
  useEffect(() => { void load(); }, [load]);

  const loadCategories = useCallback(async () => {
    try { setCategories(await fetchSellerCategories()); setCatError(null); } catch (e) { setCatError(e); }
  }, []);
  useEffect(() => { void loadCategories(); }, [loadCategories]);

  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try { await work(); } finally { busyRef.current = false; setBusy(""); }
  }, []);

  const status = detail?.status ?? "draft";
  const isNew = detail === null;
  const pendingLock = status === "pending";
  const listed = status === "listed";
  const revPending = listed && detail?.revision?.status === "pending";
  const revBadge = detail ? revisionBadge(detail) : null;
  const editable = !pendingLock;
  const tiles: Tile[] = isNew
    ? staged.map((s) => ({ key: s.key, url: s.img.previewUrl }))
    : revPending
      ? (detail.revision?.images ?? []).map((i) => ({ key: i.id, url: i.imageUrl }))
      : detail.images.map((i) => ({ key: i.id, url: i.imageUrl }));
  const imageCount = tiles.length;
  const isBusy = busy !== "";
  const dirty = !sameSellerForm(form, base) || staged.length > 0;
  const canSubmit = !listed && !pendingLock;

  const set = (k: keyof SellerForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    if (bad.has(k)) setBad((s) => { const n = new Set(s); n.delete(k); return n; });
  };

  /** 格式检查（存草稿也要过）；不对就提示并标红那一格 */
  const checkFormat = () => {
    const v = checkSellerForm(form);
    if (!v.ok) { setError(note(v.error)); setBad(new Set([v.field])); return null; }
    return v.payload;
  };

  /** 提交审核前：缺的项一次全列出来 */
  const checkMissing = (): boolean => {
    const miss = missingForSubmit(form, imageCount, isNew ? undefined : detail.stock);
    if (miss.length === 0) return true;
    setError([note("myMissingHead"), ...miss.map((f) => note("myMissingItem", { name: note(MISSING_LABEL[f]) }))]);
    setBad(new Set(miss));
    return false;
  };

  const createWithImages = async (payload: NonNullable<ReturnType<typeof checkFormat>>) => {
    let d = await createMyProduct(payload);
    try { window.history.replaceState(window.history.state, "", `${MY_CLEARANCE_PATH}?id=${encodeURIComponent(d.id)}`); } catch { /* 改不了网址不要紧 */ }
    for (const [i, s] of stagedRef.current.entries()) {
      try {
        d = await uploadMyProductImage(d.id, { mime: s.img.mime, base64: s.img.base64 });
      } catch (e) {
        return { detail: d, failedAt: i + 1, reason: e as unknown };
      }
    }
    return { detail: d };
  };

  const afterCreate = (r: { detail: SellerProductDetail; failedAt?: number; reason?: unknown }): boolean => {
    for (const s of stagedRef.current) URL.revokeObjectURL(s.img.previewUrl);
    stagedRef.current = [];
    setStaged([]);
    applyDetail(r.detail, true);
    if (r.failedAt) { setError(note("partialUpload", { n: r.failedAt, reason: noteErr(r.reason) })); return false; }
    return true;
  };

  /** 已存过的：只发变了的栏目；没变返回原样 */
  const saveExisting = async (d: SellerProductDetail, payload: NonNullable<ReturnType<typeof checkFormat>>): Promise<SellerProductDetail | null> => {
    const b = checkSellerForm(base);
    const patch = b.ok ? changedFields(b.payload, payload) : (({ stock: _s, ...rest }) => rest)(payload);
    if (Object.keys(patch).length === 0) return null;
    const next = await updateMyProduct(d.id, patch);
    applyDetail(next, true);
    return next;
  };

  function saveDraft() {
    if (busyRef.current || !canSubmit) return;
    setToast(null);
    const payload = checkFormat();
    if (!payload) return;
    setBad(new Set());
    void run("save", async () => {
      try {
        if (isNew) { if (afterCreate(await createWithImages(payload))) setToast(note("tCreated")); return; }
        await saveExisting(detail, payload);
        setToast(note("tSaved"));
      } catch (e) {
        setError(note("failed", { action: note("actSave"), reason: noteErr(e) }));
      }
    });
  }

  function submit() {
    if (busyRef.current || !canSubmit) return;
    setToast(null);
    if (!checkMissing()) return;
    const payload = checkFormat();
    if (!payload) return;
    setBad(new Set());
    void run("submit", async () => {
      try {
        let current = detail;
        if (isNew) {
          const r = await createWithImages(payload);
          if (!afterCreate(r)) return;
          current = r.detail;
        } else {
          current = (await saveExisting(detail, payload)) ?? detail;
        }
        if (!current) return;
        applyDetail(await submitMyProduct(current.id), true);
        setToast(note("tSubmitted"));
      } catch (e) {
        setError(note("failed", { action: note("actSubmit"), reason: noteErr(e) }));
      }
    });
  }

  /** 已上架：改动提交审核 */
  function submitChanges() {
    if (busyRef.current || !listed || !detail) return;
    setToast(null);
    if (!checkMissing()) return;
    const payload = checkFormat();
    if (!payload) return;
    setBad(new Set());
    void run("changes", async () => {
      try {
        const next = await saveExisting(detail, payload);
        setToast(next || revPending ? note("myTChangesSubmitted") : note("myNoChanges"));
      } catch (e) {
        setError(note("failed", { action: note("mySubmitChanges"), reason: noteErr(e) }));
      }
    });
  }

  function doOffline() {
    if (busyRef.current || !detail) return;
    void run("offline", async () => {
      try {
        applyDetail(await offlineMyProduct(detail.id), true);
        setToast(note("tOffline"));
      } catch (e) {
        setError(note("failed", { action: note("actOffline"), reason: noteErr(e) }));
      } finally {
        setConfirm(null);
      }
    });
  }

  /* ─────────── 图片 ─────────── */

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length === 0 || busyRef.current || !editable) return;
    setError(null);
    setToast(null);
    const problems: Note[] = [];
    const okFiles = files.filter((f) => {
      const b = precheckClearanceImage(f);
      if (b) problems.push(note(b.key, { name: f.name }));
      return !b;
    });
    const slots = imageSlots(imageCount, okFiles.length);
    if (slots.skipped > 0) problems.push(imageCount >= IMAGES_MAX ? note("imgFull") : note("imgSkipped", { n: slots.skipped }));
    const take = okFiles.slice(0, slots.take);
    if (take.length === 0) { setError(problems); return; }
    if (bad.has("images")) setBad((s) => { const n = new Set(s); n.delete("images"); return n; });
    void run("upload", async () => {
      for (const file of take) {
        let prepared: PreparedImage;
        try {
          prepared = await prepareClearanceImage(file);
        } catch (e2) {
          problems.push(e2 instanceof ClearanceImageError ? note(e2.key, { name: file.name }) : note("imgBroken", { name: file.name }));
          continue;
        }
        if (isNew) {
          stagedRef.current = [...stagedRef.current, { key: `s${++stagedSeq}`, img: prepared }];
          setStaged(stagedRef.current);
          continue;
        }
        try {
          URL.revokeObjectURL(prepared.previewUrl);
          applyDetail(await uploadMyProductImage(detail.id, { mime: prepared.mime, base64: prepared.base64 }), false);
        } catch (e3) {
          problems.push(note("failed", { action: note("actUpload"), reason: noteErr(e3) }));
          break;
        }
      }
      if (problems.length > 0) setError(problems);
      else if (!isNew) setToast(listed ? note("myTChangesSubmitted") : note("tImageAdded"));
    });
  }

  function removeImage(index: number) {
    if (busyRef.current || !editable) return;
    if (isNew) {
      const s = staged[index];
      if (!s) return;
      URL.revokeObjectURL(s.img.previewUrl);
      stagedRef.current = staged.filter((_, i) => i !== index);
      setStaged(stagedRef.current);
      return;
    }
    const tile = tiles[index];
    if (!tile) return;
    void run(`remove:${tile.key}`, async () => {
      try {
        applyDetail(await deleteMyProductImage(detail.id, tile.key), false);
        setToast(listed ? note("myTChangesSubmitted") : note("tImageRemoved"));
      } catch (e) {
        setError(note("failed", { action: note("actRemoveImage"), reason: noteErr(e) }));
      }
    });
  }

  function reorder(next: Tile[] | null) {
    if (!next || busyRef.current || !editable) return;
    if (isNew) {
      const byKey = new Map(staged.map((s) => [s.key, s]));
      stagedRef.current = next.map((tile) => byKey.get(tile.key)).filter((x): x is Staged => !!x);
      setStaged(stagedRef.current);
      return;
    }
    void run("reorder", async () => {
      try {
        applyDetail(await reorderMyProductImages(detail.id, next.map((x) => x.key)), false);
        setToast(listed ? note("myTChangesSubmitted") : note("tOrderSaved"));
      } catch (e) {
        setError(note("failed", { action: note("actReorder"), reason: noteErr(e) }));
      }
    });
  }

  const onDragStart = (i: number) => (e: DragEvent) => {
    if (!editable || isBusy) { e.preventDefault(); return; }
    setDragFrom(i);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(i));
  };
  const onDrop = (i: number) => (e: DragEvent) => {
    e.preventDefault();
    const from = dragFrom ?? Number(e.dataTransfer.getData("text/plain"));
    setDragFrom(null);
    if (Number.isInteger(from)) reorder(dragItem(tiles, from, i));
  };

  function requestClose() {
    if (busyRef.current) return;
    if (dirty && editable) { setConfirm("discard"); return; }
    onClose();
  }

  /* ─────────── 画 ─────────── */

  if (loading) return <p style={{ color: "var(--t-faint)", fontSize: 14 }}>{t("loading")}</p>;
  if (loadError) {
    return (
      <div data-load-error>
        <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
          <button type="button" onClick={onClose} style={btnGhost}>{t("backToList")}</button>
        </div>
      </div>
    );
  }

  const box = (k: SellerField, extra?: CSSProperties): CSSProperties => ({
    ...inputStyle,
    ...(pendingLock || (k === "stock" && !isNew) ? { background: "var(--s-sunken)", color: "var(--t-muted)", cursor: "not-allowed" } : {}),
    ...(bad.has(k) ? { border: "1px solid var(--c-red)", boxShadow: "0 0 0 2px var(--c-red-bg)" } : {}),
    ...extra,
  });
  const disabled = pendingLock || isBusy;
  const hint = (key: ClearanceMsgKey, tone: "amber" | "muted" = "muted", attr?: string): ReactNode => (
    <span data-hint={attr} style={{ display: "block", marginTop: 4, fontSize: 12, fontWeight: tone === "amber" ? 600 : 400, color: tone === "amber" ? "var(--c-amber-deep)" : "var(--t-muted)" }}>{t(key)}</span>
  );
  const categoryMissing = detail && form.categoryId && !categories.some((c) => c.id === form.categoryId);
  const title = isNew ? t("myNewTitle") : pendingLock ? t("myViewTitle") : t("myEditTitle");

  return (
    <div data-seller-editor={detail?.id ?? "new"}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button type="button" onClick={requestClose} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("backToList")}</button>
        <h3 style={{ margin: 0, fontSize: 17 }}>{title}</h3>
        {!isNew ? <SellerStatusBadge status={status} t={t} /> : null}
      </div>

      {detail?.status === "rejected" && detail.rejectComment ? (
        <div data-reject-comment style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 13, whiteSpace: "pre-wrap" }}>
          <strong>{t("myRejectReason")}{t("colon")}</strong>{detail.rejectComment}
        </div>
      ) : null}
      {pendingLock ? <Banner tone="amber" attr="pending-lock">{t("myPendingLock")}</Banner> : null}
      {listed ? <Banner tone="amber" attr="listed-notice">{t("myListedNotice")}</Banner> : null}
      {revPending ? <Banner tone="blue" attr="revision-pending">{t("myRevPending")} · {t("myRevPendingNotice")}</Banner> : null}
      {revBadge?.kind === "rejected" ? <Banner tone="red" attr="revision-rejected">{t("myRevRejectedNotice", { reason: revBadge.reason })}</Banner> : null}

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />
      {catError ? (
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
          <span style={{ fontSize: 13, color: "var(--c-red-deep)" }}>{t("myCategoryLoadFailed", { reason: err(catError) })}</span>
          <button type="button" onClick={() => void loadCategories()} style={btnSmall}>{t("retry")}</button>
        </div>
      ) : null}

      {/* 照片 */}
      <div style={{ marginBottom: 16 }}>
        <div style={{ ...labelStyle, display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <span>{t("fImages")}</span>
          <span data-image-count style={{ fontWeight: 400, fontSize: 12, color: "var(--t-muted)" }}>{t("imageCount", { n: imageCount })}</span>
        </div>
        <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 8 }}>{t("dragHint")} · {t("imageHint")}</div>
        <div data-images style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-start", padding: bad.has("images") ? 6 : 0, borderRadius: 8, border: bad.has("images") ? "1px solid var(--c-red)" : "none" }}>
          {tiles.map((tile, i) => (
            <div
              key={tile.key}
              data-image-tile={i}
              draggable={editable && !isBusy}
              onDragStart={onDragStart(i)}
              onDragOver={(e) => { if (dragFrom !== null) e.preventDefault(); }}
              onDrop={onDrop(i)}
              onDragEnd={() => setDragFrom(null)}
              style={{ width: 104, border: `1px solid ${dragFrom === i ? "var(--c-blue)" : "var(--l-soft)"}`, borderRadius: 8, padding: 5, background: "var(--white)", boxSizing: "border-box" }}
            >
              <div style={{ position: "relative", width: 92, height: 92, borderRadius: 6, overflow: "hidden", background: "var(--s-sunken)" }}>
                {tile.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={tile.url} alt={t("imageOf", { i: i + 1, n: tiles.length })} onClick={() => setZoom(i)} draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", cursor: "zoom-in" }} />
                ) : null}
                {i === 0 ? <span data-main-image style={{ position: "absolute", left: 4, top: 4, background: "var(--c-blue)", color: "#fff", fontSize: 11, padding: "1px 6px", borderRadius: 6 }}>{t("mainImage")}</span> : null}
              </div>
              {editable ? (
                <div style={{ display: "flex", gap: 3, marginTop: 5, flexWrap: "wrap" }}>
                  <button type="button" data-move-up={i} aria-label={t("moveUp")} title={t("moveUp")} onClick={() => reorder(moveItem(tiles, i, "up"))} disabled={isBusy || i === 0} style={dim({ ...btnSmall, padding: "2px 7px" }, isBusy || i === 0)}>‹</button>
                  <button type="button" data-move-down={i} aria-label={t("moveDown")} title={t("moveDown")} onClick={() => reorder(moveItem(tiles, i, "down"))} disabled={isBusy || i === tiles.length - 1} style={dim({ ...btnSmall, padding: "2px 7px" }, isBusy || i === tiles.length - 1)}>›</button>
                  <button type="button" data-remove-image={i} onClick={() => removeImage(i)} disabled={isBusy} style={dim({ ...btnSmall, padding: "2px 6px", border: "1px solid var(--c-red)", color: "var(--c-red)" }, isBusy)}>{t("removeImage")}</button>
                </div>
              ) : null}
            </div>
          ))}
          {editable ? (
            <button
              type="button"
              data-add-image
              onClick={() => { if (!busyRef.current && imageCount < IMAGES_MAX) fileRef.current?.click(); }}
              disabled={isBusy || imageCount >= IMAGES_MAX}
              style={dim({ width: 104, height: 126, border: "1px dashed var(--l-strong)", borderRadius: 8, background: "var(--s-alt)", color: "var(--t-strong)", cursor: "pointer", fontSize: 13 }, isBusy || imageCount >= IMAGES_MAX)}
            >
              {busy === "upload" ? (isNew ? t("imgPreparing") : t("imgUploading")) : imageCount >= IMAGES_MAX ? t("imgFull") : t("addImage")}
            </button>
          ) : null}
          <input ref={fileRef} data-image-input type="file" accept={IMAGE_ACCEPT} multiple onChange={onPick} style={{ display: "none" }} />
        </div>
      </div>

      {/* 栏目 */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))", gap: 14, marginBottom: 16 }}>
        <label style={{ gridColumn: "1 / -1" }}>
          <span style={labelStyle}>{t("myFName")}</span>
          <input data-field="name" lang="th" value={form.name} onChange={set("name")} disabled={disabled} style={box("name")} />
        </label>
        <label>
          <span style={labelStyle}>{t("fCategory")}</span>
          <select data-field="categoryId" value={form.categoryId} onChange={set("categoryId")} disabled={disabled} style={box("categoryId")}>
            <option value="">{t("chooseCategory")}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {categoryMissing && detail ? <option value={form.categoryId}>{detail.categoryId === form.categoryId ? detail.categoryName : form.categoryId}</option> : null}
          </select>
        </label>
        <label>
          <span style={labelStyle}>{t("fUnit")}</span>
          <select data-field="unit" value={form.unit} onChange={set("unit")} disabled={disabled} style={box("unit")}>
            {CLEARANCE_UNITS.map((u) => <option key={u} value={u}>{t(`unit_${u}` as ClearanceMsgKey)}</option>)}
          </select>
        </label>
        <label>
          <span style={labelStyle}>{t("fMinQty")}</span>
          <input data-field="minOrderQty" inputMode="numeric" value={form.minOrderQty} onChange={set("minOrderQty")} disabled={disabled} style={box("minOrderQty")} />
        </label>
        <div>
          <label>
            <span style={labelStyle}>
              {t("fStock")}
              {detail && detail.frozenQty > 0 ? <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 400, color: "var(--c-amber-deep)" }}>{t("frozenInfo", { n: num(detail.frozenQty) })}</span> : null}
            </span>
            <span style={{ display: "flex", gap: 6 }}>
              <input data-field="stock" inputMode="numeric" value={form.stock} onChange={set("stock")} disabled={disabled || !isNew} style={box("stock", { flex: "1 1 auto", minWidth: 0 })} />
              {!isNew ? <button type="button" data-action="stock" onClick={() => setStockOpen(true)} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("myActStock")}</button> : null}
            </span>
          </label>
          {!isNew ? hint("myStockEditHint") : null}
        </div>
        <div>
          <label>
            <span style={labelStyle}>{t("myFSellerPrice")}</span>
            <input data-field="sellerPrice" inputMode="decimal" value={form.sellerPrice} onChange={set("sellerPrice")} disabled={disabled} placeholder="0.00" style={box("sellerPrice")} />
          </label>
          {hint("mySellerPriceHint", "amber", "seller-price")}
        </div>
        <label style={{ gridColumn: "1 / -1" }}>
          <span style={labelStyle}>{t("myFSpec")}</span>
          <textarea data-field="specText" lang="th" value={form.specText} onChange={set("specText")} disabled={disabled} rows={3} style={box("specText", { resize: "vertical" })} />
        </label>
      </div>

      {/* 货在哪、找谁取货（只给员工看） */}
      <div data-pickup style={{ border: "1px solid var(--l-soft)", borderRadius: 10, padding: "12px 14px", marginBottom: 16, background: "#fffbeb" }}>
        <div data-pickup-hint style={{ fontSize: 13, fontWeight: 700, color: "var(--c-amber-deep)", marginBottom: 10 }}>{t("myPickupHint")}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 14 }}>
          <label>
            <span style={labelStyle}>{t("myFProvince")}</span>
            <select data-field="locationProvince" value={form.locationProvince} onChange={set("locationProvince")} disabled={disabled} style={box("locationProvince")}>
              <option value="">{t("myChooseProvince")}</option>
              {THAI_PROVINCES.map((p) => <option key={p.key} value={p.key}>{provinceLabel(lang, p.key)}</option>)}
            </select>
          </label>
          <label>
            <span style={labelStyle}>{t("myFContactName")}</span>
            <input data-field="pickupContactName" value={form.pickupContactName} onChange={set("pickupContactName")} disabled={disabled} style={box("pickupContactName")} />
          </label>
          <label>
            <span style={labelStyle}>{t("myFContactPhone")}</span>
            <input data-field="pickupContactPhone" type="tel" inputMode="tel" value={form.pickupContactPhone} onChange={set("pickupContactPhone")} disabled={disabled} style={box("pickupContactPhone")} />
          </label>
          <label style={{ gridColumn: "1 / -1" }}>
            <span style={labelStyle}>{t("myFPickupAddress")}</span>
            <textarea data-field="pickupAddress" value={form.pickupAddress} onChange={set("pickupAddress")} disabled={disabled} rows={2} style={box("pickupAddress", { resize: "vertical" })} />
          </label>
        </div>
      </div>

      {/* 底部按钮 */}
      <div data-forbidden-notice role="note" style={{ marginBottom: 8, padding: "8px 12px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 13, fontWeight: 600 }}>
        ⚠ {t("forbiddenNotice")}
      </div>
      {/* 按钮条贴在底部（手机上长表单不用翻回去找按钮） */}
      <div style={{ position: "sticky", bottom: 0, background: "var(--white)", borderTop: "1px solid var(--l-soft)", padding: "10px 0 6px", zIndex: 2 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end", alignItems: "flex-start" }}>
          {detail ? <OfflineButton ctx={ctx} p={detail} busy={isBusy} onClick={() => setConfirm("offline")} /> : null}
          {canSubmit ? (
            <>
              <button type="button" data-action="save" onClick={saveDraft} disabled={isBusy} style={dim(btnGhost, isBusy)}>{busy === "save" ? t("saving") : t("saveDraft")}</button>
              <button type="button" data-action="submit" onClick={submit} disabled={isBusy} style={dim(btnPrimary, isBusy)}>{busy === "submit" ? t("processing") : t("submitReview")}</button>
            </>
          ) : null}
          {listed ? (
            <button type="button" data-action="submit-changes" onClick={submitChanges} disabled={isBusy} style={dim(btnPrimary, isBusy)}>{busy === "changes" ? t("processing") : t("mySubmitChanges")}</button>
          ) : null}
        </div>
      </div>

      {confirm === "offline" && detail ? (
        <ConfirmDialog
          title={t("confirmOfflineTitle")} text={t("myOfflineText", { name: detail.name })}
          confirmLabel={busy === "offline" ? t("processing") : t("takeOffline")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={doOffline} onCancel={() => setConfirm(null)}
        />
      ) : null}
      {confirm === "discard" ? (
        <ConfirmDialog
          title={t("confirmDiscardTitle")} text={t("confirmDiscardText")} confirmLabel={t("discard")} cancelLabel={t("keepEditing")} busy={false} danger
          onConfirm={() => { setConfirm(null); onClose(); }} onCancel={() => setConfirm(null)}
        />
      ) : null}
      {stockOpen && detail ? (
        <StockDialog
          ctx={ctx} product={detail}
          onClose={() => setStockOpen(false)}
          onSaved={(n, d) => { setStockOpen(false); applyDetail(d, false); setToast(note("myStockSaved", { n })); }}
        />
      ) : null}
      {zoom !== null && tiles.length > 0 ? (
        <ImageLightbox urls={tiles.map((x) => x.url)} index={Math.min(zoom, tiles.length - 1)} onIndex={setZoom} onClose={() => setZoom(null)} t={t} />
      ) : null}
    </div>
  );
}

function Banner({ tone, attr, children }: { tone: "amber" | "blue" | "red"; attr: string; children: ReactNode }) {
  const c = tone === "amber" ? { bg: "var(--c-amber-bg)", fg: "var(--c-amber-deep)" } : tone === "red" ? { bg: "var(--c-red-bg)", fg: "var(--c-red-deep)" } : { bg: "var(--c-blue-bg, #e8f0fe)", fg: "var(--c-blue)" };
  return <div data-banner={attr} style={{ marginBottom: 10, padding: "10px 14px", borderRadius: 8, background: c.bg, color: c.fg, fontSize: 13, fontWeight: 600, whiteSpace: "pre-wrap" }}>{children}</div>;
}
