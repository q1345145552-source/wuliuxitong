"use client";

/**
 * 一件尾货商品的只读详情（尾货清仓第 71 轮）：审核页点开看、商品页看别人发的。
 * 全部图片（点了放大）、全部栏目、内部备注；admin 还看得到是谁发的、谁审的（员工拿到的数据里本来就没有这几项）。
 * 第 100 轮：客户上传的商品多显示来源、卖家（唛头 + 名字 + 电话）、卖家价、对外价（没上过架的写「待审核时填」）、
 * 货在泰国哪个府、取货地址和联系人（只给员工看）；有待审改动的提示去「审核 → 商品改动」。仓库一栏不显示（客户上传的都在泰国）。
 */
import { useState, type ReactNode } from "react";
import type { ClearanceStaffProduct, ClearanceStaffProductDetail } from "../../services/clearance-admin-api";
import type { ClearanceMsgKey } from "./i18n";
import { productName } from "./workbench-rules";
import { formatSatang, provinceLabel } from "./rules";
import { ImageLightbox, MineTag, SourceTag, StatusBadge, Thumb, formatTime, type ClearanceCtx } from "./ui";

export function unitLabel(ctx: ClearanceCtx, unit: string): string {
  return unit === "piece" || unit === "box" || unit === "kg" ? ctx.t(`unit_${unit}` as ClearanceMsgKey) : unit;
}
export function warehouseLabel(ctx: ClearanceCtx, wh: string): string {
  return wh === "yiwu" || wh === "guangzhou" ? ctx.t(`wh_${wh}` as ClearanceMsgKey) : wh;
}
export function offlineReasonLabel(ctx: ClearanceCtx, reason: string | null): string {
  return reason === "manual" || reason === "sold_out" || reason === "review_rejected" ? ctx.t(`reason_${reason}` as ClearanceMsgKey) : "";
}

type SellerRef = { id: string; name: string | null; phone: string | null };

/**
 * 卖家名字（第 100 轮任务书：员工端尾货页面要显示「唛头 + 名字 + 电话」，好联系卖家取货、转账；接口只在员工端给，第 99 轮）。
 * 后台尾货页面一律从这里读，别处不直接读（scripts/test-mark-display.ts 只放行这一行）。
 */
export function sellerName(s: SellerRef | null): string {
  return s?.name ?? "";
}

/** 卖家：唛头 · 名字 · 电话（没有的那项不写）；withPhone = false 时不带电话 */
export function sellerLine(s: SellerRef | null, withPhone = true): string {
  if (!s) return "";
  return [s.id, sellerName(s), withPhone ? s.phone : null].filter((x) => x && String(x).trim()).join(" · ");
}

export function ProductDetails({ ctx, item }: { ctx: ClearanceCtx; item: ClearanceStaffProductDetail }) {
  const { t } = ctx;
  const seller = item.source === "seller";
  const unit = unitLabel(ctx, item.unit);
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
      {row(t("colSource"), <SourceTag source={item.source} t={t} />, "source")}
      {seller && item.pendingRevision ? row(t("tabRevisions"), <span data-has-revision style={{ color: "var(--c-amber-deep)" }}>{t("hasPendingRevision")}</span>, "pendingRevision") : null}
      {seller ? row(t("fSeller"), sellerLine(item.seller), "seller") : null}
      {row(t("fCategory"), item.categoryName, "category")}
      {seller ? (
        <>
          {row(t("fSellerPrice"), item.sellerPriceSatang === null ? t("emptyValue") : t("pricePerUnit", { price: formatSatang(item.sellerPriceSatang), unit }), "sellerPrice")}
          {row(t("fListPrice"), item.listPriceSatang === null ? <span data-list-price-pending style={{ color: "var(--c-amber-deep)" }}>{t("listPriceAtReview")}</span> : t("pricePerUnit", { price: formatSatang(item.listPriceSatang), unit }), "listPrice")}
        </>
      ) : row(t("fPrice"), t("pricePerUnit", { price: formatSatang(item.unitPriceSatang), unit }), "price")}
      {row(t("fMinQty"), `${item.minOrderQty.toLocaleString("en-US")} ${unitLabel(ctx, item.unit)}`, "minOrderQty")}
      {row(t("fStock"), <>{item.stock.toLocaleString("en-US")} {unitLabel(ctx, item.unit)}{item.frozenQty > 0 ? <span style={{ marginLeft: 8, color: "var(--c-amber-deep)" }}>{t("frozenInfo", { n: item.frozenQty })}</span> : null}</>, "stock")}
      {seller ? (
        <>
          {row(t("fProvince"), provinceLabel(ctx.lang, item.locationProvince) || t("emptyValue"), "province")}
          {row(<>{t("fPickupAddress")}<div style={{ fontSize: 11, color: "var(--c-amber-deep)" }}>{t("pickupHint")}</div></>, item.pickupAddress || t("emptyValue"), "pickupAddress")}
          {row(t("fPickupContact"), [item.pickupContactName, item.pickupContactPhone].filter(Boolean).join(" · ") || t("emptyValue"), "pickupContact")}
        </>
      ) : row(t("fWarehouse"), warehouseLabel(ctx, item.warehouse), "warehouse")}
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

/** 单价一栏：员工发的照旧；客户上传的显示对外价（没上过架的写「待审核时填」），下面小字是卖家价 */
export function PriceCell({ ctx, p }: { ctx: ClearanceCtx; p: ClearanceStaffProduct }) {
  const { t } = ctx;
  const unit = unitLabel(ctx, p.unit);
  if (p.source !== "seller") return <>{t("pricePerUnit", { price: formatSatang(p.unitPriceSatang), unit })}</>;
  return (
    <>
      <div>{p.listPriceSatang === null ? <span style={{ color: "var(--c-amber-deep)" }}>{t("listPriceAtReview")}</span> : t("pricePerUnit", { price: formatSatang(p.listPriceSatang), unit })}</div>
      {p.sellerPriceSatang !== null ? <div style={{ fontSize: 11, color: "var(--t-muted)" }}>{t("fSellerPrice")} {t("pricePerUnit", { price: formatSatang(p.sellerPriceSatang), unit })}</div> : null}
    </>
  );
}
