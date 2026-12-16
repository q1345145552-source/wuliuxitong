"use client";

/**
 * 一件尾货商品的只读详情（尾货清仓第 71 轮）：审核页点开看、商品页看别人发的。
 * 全部图片（点了放大）、全部栏目、内部备注；admin 还看得到是谁发的、谁审的（员工拿到的数据里本来就没有这几项）。
 */
import { useState, type ReactNode } from "react";
import type { ClearanceStaffProductDetail } from "../../services/clearance-admin-api";
import type { ClearanceMsgKey } from "./i18n";
import { productName } from "./workbench-rules";
import { formatSatang } from "./rules";
import { ImageLightbox, MineTag, StatusBadge, Thumb, formatTime, type ClearanceCtx } from "./ui";

export function unitLabel(ctx: ClearanceCtx, unit: string): string {
  return unit === "piece" || unit === "box" || unit === "kg" ? ctx.t(`unit_${unit}` as ClearanceMsgKey) : unit;
}
export function warehouseLabel(ctx: ClearanceCtx, wh: string): string {
  return wh === "yiwu" || wh === "guangzhou" ? ctx.t(`wh_${wh}` as ClearanceMsgKey) : wh;
}
export function offlineReasonLabel(ctx: ClearanceCtx, reason: string | null): string {
  return reason === "manual" || reason === "sold_out" || reason === "review_rejected" ? ctx.t(`reason_${reason}` as ClearanceMsgKey) : "";
}

export function ProductDetails({ ctx, item }: { ctx: ClearanceCtx; item: ClearanceStaffProductDetail }) {
  const { t } = ctx;
  const [zoom, setZoom] = useState<number | null>(null);
  const urls = item.images.map((i) => i.imageUrl);
  const row = (label: ReactNode, value: ReactNode, key: string) => (
    <div key={key} data-field={key} style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: 10, padding: "7px 0", borderBottom: "1px solid var(--s-sunken)", fontSize: 13 }}>
      <div style={{ color: "var(--t-muted)" }}>{label}</div>
      <div style={{ color: "var(--t-strong)", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{value}</div>
    </div>
  );
  return (
    <div data-product-details={item.id}>
      <div style={{ fontSize: 13, color: "var(--t-body)", fontWeight: 600, marginBottom: 6 }}>{t("allImages")}</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
        {item.images.length === 0 ? <span style={{ fontSize: 13, color: "var(--t-faint)" }}>{t("noImage")}</span> : null}
        {item.images.map((img, i) => (
          <div key={img.id} style={{ position: "relative" }}>
            <Thumb url={img.imageUrl} size={96} alt={t("imageOf", { i: i + 1, n: item.images.length })} onClick={() => setZoom(i)} />
            {i === 0 ? <span style={{ position: "absolute", left: 4, top: 4, background: "var(--c-blue)", color: "#fff", fontSize: 11, padding: "1px 6px", borderRadius: 6 }}>{t("mainImage")}</span> : null}
          </div>
        ))}
      </div>
      {row(t("fName"), <>{productName(item)}{!item.createdByName && item.isMine && ctx.role !== "admin" ? <MineTag t={t} /> : null}</>, "name")}
      {row(t("colStatus"), <><StatusBadge status={item.status} t={t} />{item.status === "offline" && item.offlineReason ? <span style={{ marginLeft: 6, fontSize: 12, color: "var(--t-muted)" }}>{offlineReasonLabel(ctx, item.offlineReason)}</span> : null}</>, "status")}
      {item.rejectComment ? row(t("rejectComment"), <span style={{ color: "var(--c-red-deep)" }}>{item.rejectComment}</span>, "rejectComment") : null}
      {row(t("fCategory"), item.categoryName, "category")}
      {row(t("fPrice"), t("pricePerUnit", { price: formatSatang(item.unitPriceSatang), unit: unitLabel(ctx, item.unit) }), "price")}
      {row(t("fMinQty"), `${item.minOrderQty.toLocaleString("en-US")} ${unitLabel(ctx, item.unit)}`, "minOrderQty")}
      {row(t("fStock"), <>{item.stock.toLocaleString("en-US")} {unitLabel(ctx, item.unit)}{item.frozenQty > 0 ? <span style={{ marginLeft: 8, color: "var(--c-amber-deep)" }}>{t("frozenInfo", { n: item.frozenQty })}</span> : null}</>, "stock")}
      {row(t("fWarehouse"), warehouseLabel(ctx, item.warehouse), "warehouse")}
      {row(t("fSpec"), item.specText || t("emptyValue"), "spec")}
      {row(<>{t("fNote")}<div style={{ fontSize: 11, color: "var(--c-amber-deep)" }}>{t("noteHint")}</div></>, item.internalNote || t("emptyValue"), "internalNote")}
      {item.createdByName !== undefined ? row(t("colPublisher"), `${item.createdByName ?? ""} (${item.createdBy ?? ""})`, "publisher") : null}
      {row(t("colViews"), String(item.viewCount), "views")}
      {row(t("createdAtLabel"), formatTime(item.createdAt), "createdAt")}
      {row(t("updatedAtLabel"), formatTime(item.updatedAt), "updatedAt")}
      {zoom !== null ? <ImageLightbox urls={urls} index={zoom} onIndex={setZoom} onClose={() => setZoom(null)} t={t} /> : null}
    </div>
  );
}
