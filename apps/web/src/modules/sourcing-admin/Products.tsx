import { History } from "./History";
import { useCallback, useEffect, useState } from "react";
import { Modal } from "../../components/admin/agents/agent-ui";
import * as api from "../../services/sourcing-admin-api";
import { CLEARANCE_STATUSES, checkRejectComment, type ClearanceStatus } from "../clearance-admin/rules";
import { btnDanger, btnGhost, btnPrimary, btnSmall, ConfirmDialog, dim, ErrorLine, ImageLightbox, inputStyle,
  StatusBadge, tdStyle, thStyle, Thumb, ToastLine } from "../clearance-admin/ui";
import type { ClearanceMsgKey } from "../clearance-admin/messages";
import { FactoryInfo } from "./Factories";
import { Editor } from "./Editor";
import { Loading, Pager, Search, useAction, useQuery, type Ctx } from "./shared";
import { refreshMenu } from "./useSourcingMenu";
import { cartonCbm, missingCarton } from "./rules";

/** 装箱规格（第 96 轮）：详情里 6 项给审核员核对；缺了标出来 */
function CartonInfo({ ctx: { t }, item }: { ctx: Ctx; item: api.Detail }) {
  const size = [item.cartonLengthCm, item.cartonWidthCm, item.cartonHeightCm];
  const cbm = cartonCbm(...size.map(n => n === null ? "" : String(n)) as [string, string, string]);
  return <>
    <dt>{t("cartonSize")}</dt>
    <dd data-carton-size>{size.map(n => n ?? "—").join(" × ")} {t("cartonCmUnit")}{cbm !== null && <small> · {t("cartonCbm", { cbm: cbm.toFixed(3) })}</small>}</dd>
    <dt>{t("carton_unitsPerCarton")}</dt><dd>{item.unitsPerCarton ?? "—"}</dd>
    <dt>{t("carton_cargoType")}</dt><dd>{item.cargoType ? t(`cargo_${item.cargoType}`) : "—"}</dd>
    <dt>{t("carton_shipWarehouseId")}</dt>
    <dd>{item.shipWarehouseId ? t(item.shipWarehouseId === "wh_yiwu_01" ? "wh_yiwu" : "wh_guangzhou") : "—"}</dd>
    {missingCarton(item).length > 0 && <dd data-carton-incomplete className="src-warning" style={{ gridColumn: "1 / -1" }}>{t("srcCartonIncomplete")}</dd>}
  </>;
}

function Price({ ctx, item }: { ctx: Ctx; item: api.Product }) {
  return <><span style={{ whiteSpace: "nowrap" }}>¥{(item.unitPriceFen / 100).toFixed(2)} / {ctx.t(`unit_${item.unit}`)}</span>
    {item.priceStale && <div className="src-warning">{ctx.t("srcStale")}</div>}</>;
}

type Done = (status: ClearanceStatus, message: ClearanceMsgKey) => void;

export function Details({ ctx, item, review, close, done, suppliedFactory }: {
  ctx: Ctx; item: api.Detail; review: boolean; close: () => void; done?: Done; suppliedFactory?: api.Factory;
}) {
  const { t } = ctx;
  const factory = useQuery(useCallback(() => suppliedFactory ? Promise.resolve(suppliedFactory) : api.factory(item.factoryId), [item.factoryId, suppliedFactory]));
  const [zoom, setZoom] = useState<number>();
  const [comment, setComment] = useState("");
  const [confirm, setConfirm] = useState(false);
  const action = useAction(ctx);
  const selfReview = ctx.role === "staff" && item.isMine;
  const blocked = action.busy || selfReview || !factory.data;
  const reason = checkRejectComment(comment);
  function decide(approve: boolean) {
    if (blocked || (!approve && !reason.ok)) return;
    action.run(async () => {
      setConfirm(false);
      await api.review(item.id, approve ? undefined : comment.trim());
      done?.(approve ? "listed" : "offline", approve ? "tApproved" : "tRejected");
    });
  }
  return <Modal wide onClose={() => { if (!action.busy && !confirm && zoom === undefined) close(); }}>
    <div className="src-row" style={{ justifyContent: "space-between" }}>
      <strong>{item.nameTh}</strong><StatusBadge t={t} status={item.status} />
      <button style={btnGhost} disabled={action.busy} onClick={close}>{t("close")}</button>
    </div>
    <div className="src-row">{item.images.map((image, i) => <Thumb key={image.id} size={84} url={image.imageUrl}
      alt={t("imageOf", { i: i + 1, n: item.images.length })} onClick={() => setZoom(i)} />)}</div>
    <div className="src-grid">
      <dl className="src-info">
        <dt>{t("nameZh")}</dt><dd>{item.nameZh || "—"}</dd>
        <dt>{t("fCategory")}</dt><dd>{item.categoryName}</dd>
        <dt>{t("srcPrice")}</dt><dd><Price ctx={ctx} item={item} /></dd>
        <dt>{t("srcQty")}</dt><dd>{item.minOrderQty}</dd>
        <dt>{t("fSpec")}</dt><dd>{item.specText || "—"}</dd>
        <CartonInfo ctx={ctx} item={item} />
        <dt>{t("fNote")}</dt><dd>{item.internalNote || "—"}</dd>
        {ctx.role === "admin" && <><dt>{t("colPublisher")}</dt><dd>{item.createdBy}</dd></>}
        {item.rejectComment && <><dt>{t("rejectComment")}</dt><dd>{item.rejectComment}</dd></>}
      </dl>
      <Loading ctx={ctx} query={factory} />
      {factory.data && <FactoryInfo ctx={ctx} item={factory.data} />}
    </div>
    {review && item.status === "pending" && <>
      <ErrorLine text={action.message} />
      {selfReview ? <p className="src-warning">{t("selfReview")}</p> :
        <label>{t("rejectLabel")}<textarea style={inputStyle} value={comment} disabled={blocked}
          placeholder={t("rejectPlaceholder")} onChange={e => setComment(e.target.value)} /></label>}
      {!reason.ok && comment.trim() && <ErrorLine text={t(reason.error)} />}
      <div className="src-row">
        <button disabled={blocked} style={dim(btnPrimary, blocked)} onClick={() => setConfirm(true)}>{t("approve")}</button>
        <button disabled={blocked || !reason.ok} style={dim(btnDanger, blocked || !reason.ok)} onClick={() => decide(false)}>{t("reject")}</button>
      </div>
    </>}
    {!suppliedFactory && <History ctx={ctx} kind="products" id={item.id} />}
    {confirm && <ConfirmDialog title={t("approve")} text={t("srcApprove", { product: item.nameTh })} busy={action.busy}
      confirmLabel={t("approve")} cancelLabel={t("cancel")} onCancel={() => setConfirm(false)} onConfirm={() => decide(true)} />}
    {zoom !== undefined && <ImageLightbox urls={item.images.map(i => i.imageUrl)} index={zoom} onIndex={setZoom} onClose={() => setZoom(undefined)} t={t} />}
  </Modal>;
}

export function Products({ ctx, review }: { ctx: Ctx; review: boolean }) {
  const { t } = ctx;
  const admin = ctx.role === "admin";
  const [status, select] = useState<ClearanceStatus>(review ? "pending" : "draft");
  const [page, go] = useState(1);
  const [q, search] = useState("");
  const [current, open] = useState<api.Detail | "new">();
  const [toast, notify] = useState<ClearanceMsgKey>();
  const action = useAction(ctx);
  const query = useQuery(useCallback(async () => {
    if (review && status === "pending") return { ...await api.pending(page), counts: undefined };
    return api.products(status, q, page);
  }, [review, status, q, page]), true);
  const list = query.data;
  useEffect(() => { if (page > 1 && list?.items.length === 0) go(page - 1); }, [page, list]);
  const done: Done = (next, message) => {
    open(undefined);
    notify(message);
    if (!review) { select(next); search(""); go(1); }
    if (review || (next === status && !q && page === 1)) query.reload();
    refreshMenu();
  };
  if (current && !review && (current === "new" || admin || current.isMine)) {
    return <Editor ctx={ctx} initial={current === "new" ? undefined : current} close={() => { open(undefined); query.reload(); }} done={done} />;
  }
  const tabs = review ? (["pending", "listed"] as const) : CLEARANCE_STATUSES;
  return <>
    <div className="src-row">
      {tabs.map(s => <button key={s} aria-pressed={status === s} style={s === status ? btnPrimary : btnGhost}
        onClick={() => { select(s); go(1); }}>{t(`status_${s}`)} {list?.counts ? `(${list.counts[s]})` : list && s === status ? `(${list.total})` : ""}</button>)}
      {review ? <button style={btnGhost} onClick={query.reload}>{t("refresh")}</button>
        : <button style={{ ...btnPrimary, marginLeft: "auto" }} disabled={action.busy} onClick={() => { notify(undefined); open("new"); }}>{t("newProduct")}</button>}
    </div>
    {!review && <Search ctx={ctx} value={q} search={v => { search(v); go(1); }} refresh={query.reload} />}
    <ToastLine text={toast ? t(toast) : ""} onClose={() => notify(undefined)} />
    <ErrorLine text={action.message} />
    <Loading ctx={ctx} query={query} />
    {list && (list.items.length === 0 ? <p>{t(q ? "emptySearch" : "emptyList")}</p> : <>
      <div className="src-table"><table className="a3-table">
        <thead><tr>
          {(["colImage", "colName", "srcPrice", "srcQty", "factoryName", "colViews", "colStatus"] as const).map(k => <th key={k} style={thStyle}>{t(k)}</th>)}
          {admin && <th style={thStyle}>{t("colPublisher")}</th>}<th style={thStyle}>{t("colActions")}</th>
        </tr></thead>
        <tbody>{list.items.map(p => <tr key={p.id}>
          <td style={tdStyle}><Thumb url={p.mainImageUrl} alt={p.nameTh} /></td>
          <td style={{ ...tdStyle, minWidth: 160 }}><strong>{p.nameTh}</strong><div>{p.nameZh}</div><small>{p.categoryName}</small>
            {p.status === "listed" && missingCarton(p).length > 0 && <div><span data-carton-missing className="src-tag">{t("srcCartonTag")}</span></div>}
            {p.rejectComment && <div className="src-warning">{t("rejectComment")}{t("colon")}{p.rejectComment}</div>}</td>
          <td style={tdStyle}><Price ctx={ctx} item={p} /></td><td style={tdStyle}>{p.minOrderQty}</td>
          <td style={tdStyle}>{p.factoryName}</td><td style={tdStyle}>{p.viewCount}</td>
          <td style={tdStyle}><StatusBadge status={p.status} t={t} /></td>
          {admin && <td style={{ ...tdStyle, minWidth: 100, whiteSpace: "nowrap" }}>{p.createdBy}</td>}
          <td style={tdStyle}><button style={btnSmall} disabled={action.busy} onClick={() => action.run(async () => {
            notify(undefined);
            open(await api.product(p.id));
          })}>{t(!review && (admin || p.isMine) && p.status !== "pending" ? "edit" : "viewDetail")}</button></td>
        </tr>)}</tbody>
      </table></div>
      <Pager ctx={ctx} list={list} go={go} />
    </>)}
    {current && current !== "new" && <Details ctx={ctx} item={current} review={review} close={() => open(undefined)} done={done} />}
  </>;
}
