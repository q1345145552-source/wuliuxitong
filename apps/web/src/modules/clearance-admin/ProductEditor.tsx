"use client";

/**
 * 尾货商品的新建 / 编辑表单（尾货清仓第 71 轮）。只给自己发的商品（别人的走 ProductDetails 只读）。
 *
 * 图片：
 *   · 新建（还没存过）：选的图先在页面里压好、排在页面里（能拖、能上移下移、能删），点「保存草稿」/「提交审核」时
 *     先建商品，再按顺序一张张传；中途哪张没传上就停，商品已经是草稿，提示第几张没传上、剩下的重新加。
 *   · 已存过的：加图、删图、调顺序当场发给后端；调顺序先在页面上换好，失败放回原来的顺序。
 * 状态：
 *   · 待审核：全部变灰（后端也不让改），只能「下架」撤回来再改；
 *   · 上架中：品名、分类、单位、起批量、仓库变灰并写明「先下架才能改」；单价、库存、规格、内部备注、图片能改。
 * 一次只做一件事（busyRef 当场挡连点，busy 让按钮变灰），连点只发一次请求。
 * 失败：商品在后端没变，页面上的商品状态、图片回到原来的样子，表单里自己打的字留着；提示后端给的原因（按当前语言）。
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type CSSProperties, type DragEvent } from "react";
import {
  createClearanceProduct, deleteClearanceImage, fetchClearanceProduct, offlineClearanceProduct, reorderClearanceImages,
  submitClearanceProduct, updateClearanceProduct, uploadClearanceImage,
  type ClearanceProductImage, type ClearanceStaffCategory, type ClearanceStaffProductDetail,
} from "../../services/clearance-admin-api";
import type { ClearanceMsgKey } from "./i18n";
import { ClearanceImageError, precheckClearanceImage, prepareClearanceImage, type PreparedImage } from "./image-prepare";
import { notifyClearanceMenu } from "./useClearanceMenu";
import { offlineReasonLabel } from "./ProductDetails";
import {
  CLEARANCE_UNITS, CLEARANCE_WAREHOUSES, EMPTY_FORM, IMAGES_MAX, IMAGE_ACCEPT, dragItem, imageSlots, moveItem, payloadForStatus,
  productToForm, sameForm, submitBlocker, validateProductForm, type ProductForm,
} from "./rules";
import {
  ConfirmDialog, ErrorLine, ImageLightbox, StatusBadge, ToastLine, btnDanger, btnGhost, btnPrimary, btnSmall, dim, inputStyle, labelStyle,
  type ClearanceCtx,
  note, noteErr, renderNote, type Note,
} from "./ui";

type Staged = { key: string; img: PreparedImage };
/** 页面上排着的一张图：已经在后端的（server）或者还没传的（staged） */
type Tile = { key: string; url: string | null };

let stagedSeq = 0;

export function ProductEditor({ ctx, productId, categories, onClose, onChanged }: {
  ctx: ClearanceCtx;
  /** null = 新建 */
  productId: string | null;
  categories: ClearanceStaffCategory[];
  onClose: () => void;
  /** 后端的商品变了（列表要重拉） */
  onChanged: () => void;
}) {
  const { t, err } = ctx;
  const show = (n: Note | null): string => renderNote(n, t, err);
  const [detail, setDetail] = useState<ClearanceStaffProductDetail | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(productId !== null);
  const [form, setForm] = useState<ProductForm>(EMPTY_FORM);
  const [base, setBase] = useState<ProductForm>(EMPTY_FORM);
  const [staged, setStaged] = useState<Staged[]>([]);
  const [busy, setBusy] = useState("");
  const busyRef = useRef(false);
  const [error, setError] = useState<Note | null>(null);
  const [fieldError, setFieldError] = useState<keyof ProductForm | null>(null);
  const [toast, setToast] = useState<Note | null>(null);
  const [confirm, setConfirm] = useState<"offline" | "discard" | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stagedRef = useRef<Staged[]>([]);
  stagedRef.current = staged;

  // 关掉表单时把页面里压好的预览图放掉
  useEffect(() => () => { for (const s of stagedRef.current) URL.revokeObjectURL(s.img.previewUrl); }, []);

  const applyDetail = useCallback((d: ClearanceStaffProductDetail, resetForm: boolean) => {
    setDetail(d);
    if (resetForm) {
      const f = productToForm(d);
      setForm(f);
      setBase(f);
    }
  }, []);

  const load = useCallback(async () => {
    if (!productId) return;
    setLoading(true);
    setLoadError(null);
    try {
      applyDetail(await fetchClearanceProduct(productId), true);
    } catch (e) {
      setLoadError(e);
    } finally {
      setLoading(false);
    }
  }, [productId, applyDetail]);
  useEffect(() => { void load(); }, [load]);

  /** 拿到锁才做，做完放锁；拿不到（正在做别的）直接不做 */
  const run = useCallback(async (tag: string, work: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(tag);
    setError(null);
    setToast(null);
    try {
      await work();
    } finally {
      busyRef.current = false;
      setBusy("");
    }
  }, []);

  const status = detail?.status ?? "draft";
  const isNew = detail === null;
  const pendingLock = status === "pending";
  const listedLock = status === "listed";
  const editable = !pendingLock;
  const lockedField = (k: keyof ProductForm) => pendingLock || (listedLock && (k === "name" || k === "categoryId" || k === "unit" || k === "minOrderQty" || k === "warehouse"));
  const tiles: Tile[] = isNew
    ? staged.map((s) => ({ key: s.key, url: s.img.previewUrl }))
    : (detail?.images ?? []).map((i) => ({ key: i.id, url: i.imageUrl }));
  const imageCount = tiles.length;
  const isBusy = busy !== "";
  const dirty = !sameForm(form, base) || staged.length > 0;
  const canSubmit = isNew || status === "draft" || status === "offline";
  const canOffline = !isNew && (status === "listed" || status === "pending");

  const set = (k: keyof ProductForm) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    if (fieldError === k) setFieldError(null);
  };

  /** 新建：建商品，再按顺序传暂存的图。返回最新的商品；中途哪张传不上，返回 { failedAt } */
  const createWithImages = async (payload: Parameters<typeof createClearanceProduct>[0]): Promise<{ detail: ClearanceStaffProductDetail; failedAt?: number; reason?: unknown }> => {
    let d = await createClearanceProduct(payload);
    const list = stagedRef.current;
    for (const [i, s] of list.entries()) {
      try {
        d = await uploadClearanceImage(d.id, { mime: s.img.mime, base64: s.img.base64 });
      } catch (e) {
        return { detail: d, failedAt: i + 1, reason: e };
      }
    }
    return { detail: d };
  };

  const afterCreate = (r: { detail: ClearanceStaffProductDetail; failedAt?: number; reason?: unknown }): boolean => {
    for (const s of stagedRef.current) URL.revokeObjectURL(s.img.previewUrl);
    setStaged([]);
    applyDetail(r.detail, true);
    onChanged();
    if (r.failedAt) {
      setError(note("partialUpload", { n: r.failedAt, reason: noteErr(r.reason) }));
      return false;
    }
    return true;
  };

  const validate = () => {
    const v = validateProductForm(form);
    if (!v.ok) {
      setError(note(v.error));
      setFieldError(v.field);
      return null;
    }
    setFieldError(null);
    return v.payload;
  };

  function save() {
    if (busyRef.current || !editable) return;
    setToast(null);
    const payload = validate();
    if (!payload) return;
    void run("save", async () => {
      try {
        if (isNew) {
          if (afterCreate(await createWithImages(payload))) setToast(note("tCreated"));
          return;
        }
        if (sameForm(form, base)) { setToast(note("tSaved")); return; }
        applyDetail(await updateClearanceProduct(detail.id, payloadForStatus(status, payload)), true);
        onChanged();
        setToast(note("tSaved"));
      } catch (e) {
        setError(note("failed", { action: note("actSave"), reason: noteErr(e) }));
      }
    });
  }

  function submit() {
    if (busyRef.current || !canSubmit) return;
    setToast(null);
    const payload = validate();
    if (!payload) return;
    const blocker = submitBlocker(imageCount, payload.stock);
    if (blocker) { setError(note(blocker)); setFieldError(blocker === "vNeedStock" ? "stock" : null); return; }
    void run("submit", async () => {
      let current = detail;
      try {
        if (isNew) {
          const r = await createWithImages(payload);
          if (!afterCreate(r)) return;
          current = r.detail;
        } else if (!sameForm(form, base)) {
          current = await updateClearanceProduct(detail.id, payloadForStatus(status, payload));
          applyDetail(current, true);
          onChanged();
        }
        if (!current) return;
        applyDetail(await submitClearanceProduct(current.id), true);
        onChanged();
        notifyClearanceMenu();
        setToast(note("tSubmitted"));
      } catch (e) {
        setError(note("failed", { action: note("actSubmit"), reason: noteErr(e) }));
      }
    });
  }

  function confirmOffline() {
    if (busyRef.current || !detail) return;
    void run("offline", async () => {
      try {
        // 下架只改状态：表单里还没存的字留着（不重置表单）
        applyDetail(await offlineClearanceProduct(detail.id), false);
        onChanged();
        notifyClearanceMenu();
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
    input.value = ""; // 同一张再选一次也要触发
    if (files.length === 0 || busyRef.current || !editable) return;
    setError(null);
    setToast(null);
    // 第一道：类型不对的（GIF、PDF…）当场拦下，不读、不发
    const problems: Note[] = [];
    const okFiles = files.filter((f) => {
      const bad = precheckClearanceImage(f);
      if (bad) problems.push(note(bad.key, { name: f.name }));
      return !bad;
    });
    const slots = imageSlots(imageCount, okFiles.length);
    if (slots.skipped > 0) problems.push(imageCount >= IMAGES_MAX ? note("imgFull") : note("imgSkipped", { n: slots.skipped }));
    const take = okFiles.slice(0, slots.take);
    if (take.length === 0) { setError(problems); return; }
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
          const item = { key: `s${++stagedSeq}`, img: prepared };
          stagedRef.current = [...stagedRef.current, item];
          setStaged(stagedRef.current);
          continue;
        }
        try {
          URL.revokeObjectURL(prepared.previewUrl);
          applyDetail(await uploadClearanceImage(detail.id, { mime: prepared.mime, base64: prepared.base64 }), false);
          onChanged();
        } catch (e3) {
          problems.push(note("failed", { action: note("actUpload"), reason: noteErr(e3) }));
          break; // 后端不收（满了、状态变了…），后面的也别再试
        }
      }
      if (problems.length > 0) setError(problems);
      else if (!isNew) setToast(note("tImageAdded"));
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
    const img = detail.images[index];
    if (!img) return;
    void run(`remove:${img.id}`, async () => {
      try {
        applyDetail(await deleteClearanceImage(detail.id, img.id), false);
        onChanged();
        setToast(note("tImageRemoved"));
      } catch (e) {
        setError(note("failed", { action: note("actRemoveImage"), reason: noteErr(e) }));
      }
    });
  }

  function reorder(next: Tile[] | null) {
    if (!next || busyRef.current || !editable) return;
    if (isNew) {
      const byKey = new Map(staged.map((s) => [s.key, s]));
      stagedRef.current = next.map((tile) => byKey.get(tile.key)!).filter(Boolean);
      setStaged(stagedRef.current);
      return;
    }
    const before = detail;
    const byId = new Map(before.images.map((i) => [i.id, i]));
    const images: ClearanceProductImage[] = next.map((tile) => byId.get(tile.key)!).filter(Boolean);
    void run("reorder", async () => {
      setDetail({ ...before, images, mainImageUrl: images[0]?.imageUrl ?? null });
      try {
        applyDetail(await reorderClearanceImages(before.id, images.map((i) => i.id)), false);
        onChanged();
        setToast(note("tOrderSaved"));
      } catch (e) {
        setDetail(before);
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
      <div>
        <ErrorLine text={t("loadFailed", { reason: err(loadError) })} />
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" onClick={() => void load()} style={btnGhost}>{t("retry")}</button>
          <button type="button" onClick={onClose} style={btnGhost}>{t("backToList")}</button>
        </div>
      </div>
    );
  }

  const fieldBox = (k: keyof ProductForm): CSSProperties => ({
    ...inputStyle,
    ...(lockedField(k) ? { background: "var(--s-sunken)", color: "var(--t-muted)", cursor: "not-allowed" } : {}),
    ...(fieldError === k ? { borderColor: "var(--c-red)", boxShadow: "0 0 0 2px var(--c-red-bg)" } : {}),
  });
  const lockNote = (k: keyof ProductForm) => (listedLock && lockedField(k)
    ? <span data-lock-note style={{ marginLeft: 6, fontSize: 11, fontWeight: 400, color: "var(--c-amber-deep)" }}>{t("lockedListed")}</span>
    : null);
  const categoryMissing = detail && !categories.some((c) => c.id === detail.categoryId);

  return (
    <div data-product-editor={detail?.id ?? "new"}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <button type="button" onClick={requestClose} disabled={isBusy} style={dim(btnGhost, isBusy)}>{t("backToList")}</button>
        <h3 style={{ margin: 0, fontSize: 17 }}>{isNew ? t("newTitle") : t("editTitle")}</h3>
        {!isNew ? <StatusBadge status={status} t={t} /> : null}
        {detail?.status === "offline" && detail.offlineReason ? <span style={{ fontSize: 12, color: "var(--t-muted)" }}>{offlineReasonLabel(ctx, detail.offlineReason)}</span> : null}
      </div>

      {detail?.rejectComment ? (
        <div data-reject-comment style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 13, whiteSpace: "pre-wrap" }}>
          <strong>{t("rejectComment")}{t("colon")}</strong>{detail.rejectComment}
        </div>
      ) : null}
      {pendingLock ? (
        <div data-pending-lock style={{ marginBottom: 12, padding: "10px 14px", borderRadius: 8, background: "var(--c-amber-bg)", color: "var(--c-amber-deep)", fontSize: 13 }}>{t("lockedPending")}</div>
      ) : null}

      <ToastLine text={show(toast)} onClose={() => setToast(null)} />
      <ErrorLine text={show(error)} />

      {/* 图片 */}
      <section style={{ marginBottom: 16 }}>
        <div style={{ ...labelStyle, display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
          <span>{t("fImages")}</span>
          <span data-image-count style={{ fontWeight: 400, fontSize: 12, color: "var(--t-muted)" }}>{t("imageCount", { n: imageCount })}</span>
        </div>
        <div style={{ fontSize: 12, color: "var(--t-muted)", marginBottom: 8 }}>{t("dragHint")} · {t("imageHint")}</div>
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-start" }}>
          {tiles.map((tile, i) => (
            <div
              key={tile.key}
              data-image-tile={i}
              draggable={editable && !isBusy}
              onDragStart={onDragStart(i)}
              onDragOver={(e) => { if (dragFrom !== null) e.preventDefault(); }}
              onDrop={onDrop(i)}
              onDragEnd={() => setDragFrom(null)}
              style={{ width: 116, border: `1px solid ${dragFrom === i ? "var(--c-blue)" : "var(--l-soft)"}`, borderRadius: 8, padding: 6, background: "var(--white)", cursor: editable ? "grab" : "default" }}
            >
              <div style={{ position: "relative", width: 102, height: 102, borderRadius: 6, overflow: "hidden", background: "var(--s-sunken)" }}>
                {tile.url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={tile.url} alt={t("imageOf", { i: i + 1, n: tiles.length })} onClick={() => setZoom(i)} draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", cursor: "zoom-in" }} />
                ) : null}
                {i === 0 ? <span data-main-image style={{ position: "absolute", left: 4, top: 4, background: "var(--c-blue)", color: "#fff", fontSize: 11, padding: "1px 6px", borderRadius: 6 }}>{t("mainImage")}</span> : null}
              </div>
              <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
                <button type="button" data-move-up={i} onClick={() => reorder(moveItem(tiles, i, "up"))} disabled={!editable || isBusy || i === 0} style={dim({ ...btnSmall, padding: "2px 6px" }, !editable || isBusy || i === 0)}>{t("moveUp")}</button>
                <button type="button" data-move-down={i} onClick={() => reorder(moveItem(tiles, i, "down"))} disabled={!editable || isBusy || i === tiles.length - 1} style={dim({ ...btnSmall, padding: "2px 6px" }, !editable || isBusy || i === tiles.length - 1)}>{t("moveDown")}</button>
                <button type="button" data-remove-image={i} onClick={() => removeImage(i)} disabled={!editable || isBusy} style={dim({ ...btnSmall, padding: "2px 6px", borderColor: "var(--c-red)", color: "var(--c-red)" }, !editable || isBusy)}>{t("removeImage")}</button>
              </div>
            </div>
          ))}
          {editable ? (
            <button
              type="button"
              data-add-image
              onClick={() => { if (!busyRef.current && imageCount < IMAGES_MAX) fileRef.current?.click(); }}
              disabled={isBusy || imageCount >= IMAGES_MAX}
              style={dim({ width: 116, height: 140, border: "1px dashed var(--l-strong)", borderRadius: 8, background: "var(--s-alt)", color: "var(--t-strong)", cursor: "pointer", fontSize: 13 }, isBusy || imageCount >= IMAGES_MAX)}
            >
              {busy === "upload" ? (isNew ? t("imgPreparing") : t("imgUploading")) : imageCount >= IMAGES_MAX ? t("imgFull") : t("addImage")}
            </button>
          ) : null}
          <input ref={fileRef} data-image-input type="file" accept={IMAGE_ACCEPT} multiple onChange={onPick} style={{ display: "none" }} />
        </div>
      </section>

      {/* 栏目 */}
      <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14, marginBottom: 16 }}>
        <label style={{ gridColumn: "1 / -1" }}>
          <span style={labelStyle}>{t("fName")}{lockNote("name")}</span>
          <input data-field="name" value={form.name} onChange={set("name")} disabled={lockedField("name") || isBusy} style={fieldBox("name")} />
        </label>
        <label>
          <span style={labelStyle}>{t("fCategory")}{lockNote("categoryId")}</span>
          <select data-field="categoryId" value={form.categoryId} onChange={set("categoryId")} disabled={lockedField("categoryId") || isBusy} style={fieldBox("categoryId")}>
            <option value="">{t("chooseCategory")}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            {categoryMissing ? <option value={detail.categoryId}>{detail.categoryName}</option> : null}
          </select>
        </label>
        <label>
          <span style={labelStyle}>{t("fPrice")}</span>
          <input data-field="price" inputMode="decimal" value={form.price} onChange={set("price")} disabled={lockedField("price") || isBusy} placeholder="0.00" style={fieldBox("price")} />
        </label>
        <label>
          <span style={labelStyle}>{t("fUnit")}{lockNote("unit")}</span>
          <select data-field="unit" value={form.unit} onChange={set("unit")} disabled={lockedField("unit") || isBusy} style={fieldBox("unit")}>
            {CLEARANCE_UNITS.map((u) => <option key={u} value={u}>{t(`unit_${u}` as ClearanceMsgKey)}</option>)}
          </select>
        </label>
        <label>
          <span style={labelStyle}>{t("fMinQty")}{lockNote("minOrderQty")}</span>
          <input data-field="minOrderQty" inputMode="numeric" value={form.minOrderQty} onChange={set("minOrderQty")} disabled={lockedField("minOrderQty") || isBusy} style={fieldBox("minOrderQty")} />
        </label>
        <label>
          <span style={labelStyle}>
            {t("fStock")}
            {detail && detail.frozenQty > 0 ? <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 400, color: "var(--c-amber-deep)" }}>{t("frozenInfo", { n: detail.frozenQty })}</span> : null}
          </span>
          <input data-field="stock" inputMode="numeric" value={form.stock} onChange={set("stock")} disabled={lockedField("stock") || isBusy} style={fieldBox("stock")} />
        </label>
        <label>
          <span style={labelStyle}>{t("fWarehouse")}{lockNote("warehouse")}</span>
          <select data-field="warehouse" value={form.warehouse} onChange={set("warehouse")} disabled={lockedField("warehouse") || isBusy} style={fieldBox("warehouse")}>
            {CLEARANCE_WAREHOUSES.map((w) => <option key={w} value={w}>{t(`wh_${w}` as ClearanceMsgKey)}</option>)}
          </select>
        </label>
        <label style={{ gridColumn: "1 / -1" }}>
          <span style={labelStyle}>{t("fSpec")}</span>
          <textarea data-field="specText" value={form.specText} onChange={set("specText")} disabled={lockedField("specText") || isBusy} rows={3} style={{ ...fieldBox("specText"), resize: "vertical" }} />
        </label>
        <label style={{ gridColumn: "1 / -1" }}>
          <span style={labelStyle}>
            {t("fNote")}
            <span data-note-hint style={{ marginLeft: 8, fontSize: 12, fontWeight: 600, color: "var(--c-amber-deep)" }}>{t("noteHint")}</span>
          </span>
          <textarea data-field="internalNote" value={form.internalNote} onChange={set("internalNote")} disabled={lockedField("internalNote") || isBusy} rows={2} style={{ ...fieldBox("internalNote"), resize: "vertical", background: lockedField("internalNote") ? "var(--s-sunken)" : "#fffbeb" }} />
        </label>
      </section>

      {/* 底部：醒目提示常驻 + 按钮 */}
      <div style={{ position: "sticky", bottom: 0, background: "var(--white)", borderTop: "1px solid var(--l-soft)", padding: "12px 0 6px", zIndex: 2 }}>
        <div data-forbidden-notice role="note" style={{ marginBottom: 10, padding: "10px 14px", borderRadius: 8, background: "var(--c-red-bg)", color: "var(--c-red-deep)", fontSize: 14, fontWeight: 700, border: "1px solid var(--c-red)" }}>
          ⚠ {t("forbiddenNotice")}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" }}>
          {editable ? (
            <button type="button" data-action="save" onClick={save} disabled={isBusy} style={dim(btnGhost, isBusy)}>
              {busy === "save" ? t("saving") : listedLock ? t("saveChanges") : t("saveDraft")}
            </button>
          ) : null}
          {canSubmit ? (
            <button type="button" data-action="submit" onClick={submit} disabled={isBusy} style={dim(btnPrimary, isBusy)}>
              {busy === "submit" ? t("processing") : t("submitReview")}
            </button>
          ) : null}
          {canOffline ? (
            <button type="button" data-action="offline" onClick={() => { if (!busyRef.current) setConfirm("offline"); }} disabled={isBusy} style={dim(btnDanger, isBusy)}>
              {busy === "offline" ? t("processing") : t("takeOffline")}
            </button>
          ) : null}
        </div>
      </div>

      {confirm === "offline" && detail ? (
        <ConfirmDialog
          title={t("confirmOfflineTitle")} text={t("confirmOfflineText", { name: detail.name })}
          confirmLabel={busy === "offline" ? t("processing") : t("takeOffline")} cancelLabel={t("cancel")} busy={isBusy} danger
          onConfirm={confirmOffline} onCancel={() => setConfirm(null)}
        />
      ) : null}
      {confirm === "discard" ? (
        <ConfirmDialog
          title={t("confirmDiscardTitle")} text={t("confirmDiscardText")} confirmLabel={t("discard")} cancelLabel={t("keepEditing")} busy={false} danger
          onConfirm={() => { setConfirm(null); onClose(); }} onCancel={() => setConfirm(null)}
        />
      ) : null}
      {zoom !== null && tiles.length > 0 ? (
        <ImageLightbox urls={tiles.map((x) => x.url)} index={Math.min(zoom, tiles.length - 1)} onIndex={setZoom} onClose={() => setZoom(null)} t={t} />
      ) : null}
    </div>
  );
}
