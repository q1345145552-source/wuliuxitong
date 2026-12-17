import { History } from "./History";
import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "../../services/sourcing-admin-api";
import { ClearanceImageError, prepareClearanceImage, type PreparedImage } from "../clearance-admin/image-prepare";
import { IMAGE_ACCEPT, IMAGES_MAX, dragItem, moveItem, type ClearanceStatus } from "../clearance-admin/rules";
import { btnDanger, btnGhost, btnPrimary, btnSmall, ConfirmDialog, ErrorLine, inputStyle, StatusBadge, Thumb } from "../clearance-admin/ui";
import type { ClearanceMsgKey } from "../clearance-admin/messages";
import { FactoryForm } from "./Factories";
import { cartonCbm, missingCarton, parseCartonCm, parseUnitsPerCarton, priceFen, units } from "./rules";
import { CARGO_TYPES, CARTON_SPEC_KEYS, SOURCING_WAREHOUSES, type CartonSpecKey } from "../../../../../packages/shared-types/sourcing-freight";
import { Loading, Pager, useAction, useQuery, type Ctx } from "./shared";

function FactoryPicker({ ctx, choice, choose, add, locked, busy }: {
  ctx: Ctx; choice?: Pick<api.Factory, "id" | "factoryName">;
  choose: (item: api.Factory) => void; add: () => void; locked: boolean; busy: boolean;
}) {
  const { t } = ctx;
  const [q, search] = useState("");
  const [page, go] = useState(1);
  const query = useQuery(useCallback(() => api.factories(q, page), [q, page]));
  const list = query.data;
  return <section>
    <strong>{t("src_factories")} *</strong>
    {!locked && <div className="src-row">
      <input placeholder={t("factorySearch")} style={{ ...inputStyle, maxWidth: 320 }} value={q} disabled={busy}
        onChange={e => { search(e.target.value); go(1); }} />
      <button style={btnGhost} disabled={busy} onClick={add}>+ {t("factoryNew")}</button>
    </div>}
    <select name="factoryId" aria-label={t("src_factories")} style={inputStyle} disabled={locked || busy} value={choice?.id ?? ""}
      onChange={e => {
        const row = list?.items.find(i => i.id === e.target.value);
        if (row) choose(row);
      }}>
      <option value="" disabled>{t("factorySelect")}</option>
      {choice && !list?.items.some(row => row.id === choice.id) && <option value={choice.id}>{choice.factoryName}</option>}
      {list?.items.map(row => <option key={row.id} value={row.id}>{row.factoryName} · {row.city}</option>)}
    </select>
    {!locked && <><Loading ctx={ctx} query={query} />
      {list && !list.total && <small>{t("factoryEmpty")}</small>}
      {list && list.total > list.pageSize && <Pager ctx={ctx} list={list} go={go} />}</>}
  </section>;
}

export function Editor({ ctx, initial, close, done }: {
  ctx: Ctx; initial?: api.Detail; close: () => void;
  done: (status: ClearanceStatus, message: ClearanceMsgKey) => void;
}) {
  const { t } = ctx;
  const categories = useQuery(api.categories);
  const [item, setItem] = useState(initial);
  const [choice, choose] = useState(initial ? { id: initial.factoryId, factoryName: initial.factoryName } : undefined);
  const [adding, add] = useState(false);
  const [form, setForm] = useState({
    nameTh: initial?.nameTh ?? "", nameZh: initial?.nameZh ?? "", categoryId: initial?.categoryId ?? "",
    price: initial ? (initial.unitPriceFen / 100).toFixed(2) : "", unit: initial?.unit ?? "piece",
    minOrderQty: initial ? String(initial.minOrderQty) : "", specText: initial?.specText ?? "", internalNote: initial?.internalNote ?? "",
    // 装箱规格（第 96 轮）：输入框里是文字，保存时转成数；空 = 没填
    ...Object.fromEntries(CARTON_SPEC_KEYS.map(k => [k, initial?.[k] == null ? "" : String(initial[k])])) as Record<CartonSpecKey, string>,
  });
  const [reason, setReason] = useState("");
  const [confirm, ask] = useState<"offline" | "discard">();
  const [dirty, change] = useState(false);
  const [partial, setPartial] = useState(false);
  const [staged, stage] = useState<PreparedImage[]>([]);
  const [imageError, setImageError] = useState<{ key: ClearanceImageError["key"]; file: string }>();
  const urls = useRef(new Set<string>());
  const dragged = useRef<number | null>(null);
  useEffect(() => {
    const previews = urls.current;
    return () => previews.forEach(url => URL.revokeObjectURL(url));
  }, []);
  const action = useAction(ctx);
  const { busy, run, invalid } = action;
  const status = item?.status ?? "draft";
  const pending = status === "pending";
  const listed = status === "listed";
  const locked = listed || pending;
  const images = item?.images ?? [];
  const count = images.length + staged.length;
  const ready = !busy && !pending;

  function start(work: () => Promise<void>) {
    run(async () => {
      setPartial(false);
      setImageError(undefined);
      await work();
    });
  }

  function release(image: PreparedImage) {
    URL.revokeObjectURL(image.previewUrl);
    urls.current.delete(image.previewUrl);
  }

  // 新品先在浏览器排图；草稿建立后每成功一张就从待传队列移走，重试只传剩余的。
  async function upload(detail: api.Detail, queue: PreparedImage[]) {
    let current = detail;
    for (const image of queue) {
      current = await api.changeProduct("images/upload", { productId: current.id, image: { mime: image.mime, base64: image.base64 } });
      setItem(current);
      stage(prev => prev.filter(i => i !== image));
      release(image);
    }
    return current;
  }

  function pick(files: File[]) {
    start(async () => {
      if (files.length + count > IMAGES_MAX) return invalid("imgFull");
      const queue: PreparedImage[] = [];
      for (const file of files) {
        try {
          const image = await prepareClearanceImage(file);
          urls.current.add(image.previewUrl);
          queue.push(image);
        } catch (e) {
          queue.forEach(release);
          setImageError({ key: e instanceof ClearanceImageError ? e.key : "imgBroken", file: file.name });
          return;
        }
      }
      stage([...staged, ...queue]);
      if (item) await upload(item, [...staged, ...queue]);
    });
  }

  function reorder(indices: number[] | null) {
    if (!indices || !ready) return;
    if (!item) { stage(indices.map(i => staged[i])); return; }
    start(async () => {
      const detail = await upload(item, staged);
      setItem(await api.changeProduct("images/reorder", { productId: item.id, ids: indices.map(i => detail.images[i].id) }));
    });
  }

  function remove(index: number) {
    if (!item || index >= images.length) {
      release(staged[index - images.length]);
      stage(staged.filter((_, i) => i !== index - images.length));
    } else start(async () => {
      setItem(await api.changeProduct("images/delete", { productId: item.id, imageId: images[index].id }));
    });
  }

  function save(submit: boolean) {
    start(async () => {
      if (!choice) return invalid("factorySelect");
      if (!form.nameTh.trim()) return invalid("vName");
      if (!form.categoryId) return invalid("vCategory");
      const unitPriceFen = priceFen(form.price);
      if (!unitPriceFen) return invalid("srcPriceInvalid");
      const minOrderQty = Number(form.minOrderQty);
      if (!/^\d+$/.test(form.minOrderQty) || minOrderQty < 1 || minOrderQty > 2147483647) return invalid("srcQtyInvalid");
      const spec = {
        cartonLengthCm: parseCartonCm(form.cartonLengthCm), cartonWidthCm: parseCartonCm(form.cartonWidthCm),
        cartonHeightCm: parseCartonCm(form.cartonHeightCm), unitsPerCarton: parseUnitsPerCarton(form.unitsPerCarton),
        cargoType: form.cargoType || null, shipWarehouseId: form.shipWarehouseId || null,
      };
      for (const k of ["cartonLengthCm", "cartonWidthCm", "cartonHeightCm"] as const) {
        if (spec[k] === undefined) return invalid("srcCartonCmInvalid", t(`carton_${k}`));
      }
      if (spec.unitsPerCarton === undefined) return invalid("srcCartonUnitsInvalid");
      // 同后台：上架中的产品规格能改、不能清空
      if (CARTON_SPEC_KEYS.some(keepFilled)) return invalid("srcCartonNoClear");
      if (submit && count === 0) return invalid("vNeedImage");
      // 同后台「装箱规格没填齐：缺 …」，提交前就在页面上说清缺哪几项
      const missing = missingCarton(spec);
      if (submit && missing.length) return invalid("srcCartonMissing", missing.map(k => t(`carton_${k}`)).join(ctx.lang === "zh" ? "、" : ", "));
      const fields = {
        unitPriceFen, nameZh: form.nameZh, specText: form.specText, internalNote: form.internalNote, ...spec,
        ...(!listed && { factoryId: choice.id, categoryId: form.categoryId, nameTh: form.nameTh, unit: form.unit, minOrderQty }),
      };
      const saved = item ? await api.changeProduct("update", { id: item.id, ...fields }) : await api.changeProduct("create", fields);
      setItem(saved);
      change(false);
      setPartial(true);
      const result = await upload(saved, staged);
      if (submit) await api.changeProduct("submit", { id: result.id });
      done(submit ? "pending" : result.status, submit ? "tSubmitted" : "tSaved");
    });
  }

  /** 上架中、已经填过的规格项被清空了（页面直接挡，同后台规则） */
  function keepFilled(k: CartonSpecKey) {
    return listed && item?.[k] != null && !form[k].trim();
  }

  function props(k: keyof typeof form, lock = false) {
    return {
      name: k, value: form[k], style: inputStyle, disabled: !ready || lock,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
        setForm({ ...form, [k]: e.target.value });
        change(true);
      },
    };
  }
  if (adding) return <FactoryForm ctx={ctx} cancel={() => add(false)} saved={f => { choose(f); change(true); add(false); }} />;
  const indices = Array.from({ length: count }, (_, i) => i);
  const cbm = cartonCbm(form.cartonLengthCm, form.cartonWidthCm, form.cartonHeightCm);
  return <div className="src-fields">
    <div className="src-row">
      <button style={btnGhost} disabled={busy} onClick={() => dirty || staged.length ? ask("discard") : close()}>{t("backToList")}</button>
      <strong>{t(pending ? "viewTitle" : item ? "editTitle" : "newTitle")}</strong>
      <StatusBadge t={t} status={status} />
    </div>
    {item?.rejectComment && <p className="src-warning">{t("rejectComment")}{t("colon")}{item.rejectComment}</p>}
    {locked && <p className="src-panel src-private">{t(pending ? "lockedPending" : "lockedListed")}</p>}
    <section className="src-panel">
      <strong>{t("fImages")} · {t("imageCount", { n: count })}</strong>
      <div className="src-row">
        {indices.map(i => <div key={images[i]?.id ?? staged[i - images.length].previewUrl} draggable={ready}
          onDragStart={e => { dragged.current = i; e.dataTransfer.setData("text/plain", String(i)); }}
          onDragEnd={() => { dragged.current = null; }} onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); if (dragged.current !== null) reorder(dragItem(indices, dragged.current, i)); dragged.current = null; }}>
          <Thumb size={96} url={i < images.length ? images[i].imageUrl : staged[i - images.length].previewUrl} alt={t("imageOf", { i: i + 1, n: count })} />
          <small>{i === 0 ? t("mainImage") : i + 1}</small>
          {!pending && <div className="src-row">
            <button style={btnSmall} disabled={busy || i === 0} onClick={() => reorder(moveItem(indices, i, "up"))}>{t("moveUp")}</button>
            <button style={btnSmall} disabled={busy || i === count - 1} onClick={() => reorder(moveItem(indices, i, "down"))}>{t("moveDown")}</button>
            <button style={btnSmall} disabled={busy || (listed && i === 0 && images.length === 1)} onClick={() => remove(i)}>{t("removeImage")}</button>
          </div>}
        </div>)}
        {!pending && count < IMAGES_MAX && <label style={btnGhost}>{t("addImage")}
          <input hidden type="file" accept={IMAGE_ACCEPT} multiple disabled={busy} onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) pick(files);
          }} />
        </label>}
      </div>
      {!pending && <small>{t("dragHint")} · {t("imageHint")}</small>}
      {imageError && <ErrorLine text={t(imageError.key, { name: imageError.file })} />}
    </section>
    <section className="src-panel">
      <FactoryPicker ctx={ctx} choice={choice} choose={f => { choose(f); change(true); }} add={() => add(true)} locked={locked} busy={busy} />
      <div className="src-grid">
        <label>{t("nameTh")} *<input {...props("nameTh", locked)} /></label>
        <label>{t("nameZh")}<input {...props("nameZh")} /></label>
        <label>{t("fCategory")} *<select {...props("categoryId", locked)}>
          <option value="">{t("chooseCategory")}</option>
          {categories.data?.map(c => <option key={c.id} value={c.id}>{c.categoryName}</option>)}
        </select></label>
      </div>
      <Loading ctx={ctx} query={categories} />
      <div className="src-grid">
        <label>{t("srcPrice")} *<input inputMode="decimal" placeholder="0.00" {...props("price")} /></label>
        <label>{t("fUnit")} *<select {...props("unit", locked)}>{units.map(u => <option key={u} value={u}>{t(`unit_${u}`)}</option>)}</select></label>
        <label>{t("srcQty")} *<input inputMode="numeric" {...props("minOrderQty", locked)} /></label>
      </div>
      <label>{t("fSpec")}<textarea rows={3} {...props("specText")} /></label>
      <label>{t("fNote")} · {t("noteHint")}<textarea rows={3} {...props("internalNote")} /></label>
    </section>
    <section className="src-panel" data-carton-spec>
      <strong>{t("fCarton")} *</strong>
      <div><small>{t("cartonHint")}</small></div>
      <div className="src-grid">
        {(["cartonLengthCm", "cartonWidthCm", "cartonHeightCm"] as const).map(k => <label key={k}>{t("cartonCmLabel", { name: t(`carton_${k}`) })} *
          <input inputMode="decimal" placeholder="0.0" maxLength={6} {...props(k)} />
          {form[k].trim() && parseCartonCm(form[k]) === undefined && <span className="src-warning">{t("srcCartonCmInvalid", { name: t(`carton_${k}`) })}</span>}
          {keepFilled(k) && <span className="src-warning">{t("srcCartonNoClear")}</span>}
        </label>)}
      </div>
      {cbm !== null && <p data-carton-cbm style={{ margin: "0 0 6px", color: "var(--t-muted)" }}>{t("cartonCbm", { cbm: cbm.toFixed(3) })}</p>}
      <div className="src-grid">
        <label>{t("carton_unitsPerCarton")} *<input inputMode="numeric" maxLength={7} {...props("unitsPerCarton")} />
          {form.unitsPerCarton.trim() && parseUnitsPerCarton(form.unitsPerCarton) === undefined && <span className="src-warning">{t("srcCartonUnitsInvalid")}</span>}
          {keepFilled("unitsPerCarton") && <span className="src-warning">{t("srcCartonNoClear")}</span>}
        </label>
        <label>{t("carton_cargoType")} *<select {...props("cargoType")}>
          <option value="" disabled={listed && item?.cargoType != null}>{t("cartonChoose")}</option>
          {CARGO_TYPES.map(c => <option key={c} value={c}>{t(`cargo_${c}`)}</option>)}
        </select></label>
        <label>{t("carton_shipWarehouseId")} *<select {...props("shipWarehouseId")}>
          <option value="" disabled={listed && item?.shipWarehouseId != null}>{t("cartonChoose")}</option>
          {SOURCING_WAREHOUSES.map(w => <option key={w} value={w}>{t(w === "wh_yiwu_01" ? "wh_yiwu" : "wh_guangzhou")}</option>)}
        </select></label>
      </div>
    </section>
    <p className="src-panel src-private">{t("srcNotice")}</p>
    {locked && <label>{t("srcOfflineReason")}
      <textarea style={inputStyle} maxLength={500} rows={2} disabled={busy} value={reason} onChange={e => setReason(e.target.value)} />
    </label>}
    <ErrorLine text={partial && action.message ? t("srcPartial", { reason: action.message }) : action.message} />
    <div className="src-row">
      {!pending && <button style={btnGhost} disabled={busy} onClick={() => save(false)}>{t(status === "draft" ? "saveDraft" : "saveChanges")}</button>}
      {!locked && <button style={btnPrimary} disabled={busy} onClick={() => save(true)}>{t("submitReview")}</button>}
      {locked && <button style={btnDanger} disabled={busy} onClick={() => ask("offline")}>{t("takeOffline")}</button>}
      {busy && t("processing")}
    </div>
    {item && <History ctx={ctx} kind="products" id={item.id} />}
    {confirm && <ConfirmDialog title={t(confirm === "offline" ? "confirmOfflineTitle" : "confirmDiscardTitle")}
      text={confirm === "offline" ? t("confirmOfflineText", { name: form.nameTh }) : t("confirmDiscardText")}
      confirmLabel={t(confirm === "offline" ? "takeOffline" : "discard")} cancelLabel={t("cancel")} busy={busy} danger
      onCancel={() => ask(undefined)} onConfirm={() => {
        if (confirm === "discard") return close();
        start(async () => {
          ask(undefined);
          await api.changeProduct("offline", { id: item?.id, reason: reason.trim() });
          done("offline", "tOffline");
        });
      }} />}
  </div>;
}
