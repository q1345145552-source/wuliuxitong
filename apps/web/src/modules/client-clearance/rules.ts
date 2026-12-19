/**
 * 网站客户后台「我的尾货」的规则（2026-12-18，第 101 轮）。纯函数，不碰 React，scripts/test-client-clearance-pages.ts 直接引。
 *
 * 跟后端 apps/api/src/modules/clearance/seller.ts 一致：
 *   · 存草稿：品名、分类、单位、起批量、库存必填（后端新建就要这几项）；卖家价、府、取货地址、联系人、电话可以先空，填了就要格式对。
 *   · 提交审核：上面全部 + 至少 1 张图、库存大于 0、卖家价 / 府 / 取货地址 / 联系人 / 电话都要有 —— 缺哪几项一次全列出来（missingForSubmit）。
 *   · 改库存：0 或正整数，不能低于冻结数量（有客户正在询价）；马上生效、不用审核。
 *   · 下架：上架中、待审核的能下；有冻结时不能下（按钮灰掉、写明原因）。
 * 词条在 modules/clearance-admin/messages.ts（my 开头的那一组），跟尾货后台共用一份。
 */
import { isThaiProvinceKey } from "../../../../../packages/shared-types/thai-provinces";
import type { ClearanceMsgKey } from "../clearance-admin/messages";
import {
  CLEARANCE_UNITS, IMAGES_MAX, PRICE_MAX_SATANG, PRODUCT_NAME_MAX, PRODUCT_SPEC_MAX, QTY_MAX, isOneOf, parseBahtToSatang, satangToInput,
} from "../clearance-admin/rules";

export { IMAGES_MAX };

/** 卖家看到的状态（后端 seller.ts SELLER_STATUSES；被退回、已售完在库里都是 offline，后端按下架原因分开给） */
export const SELLER_STATUSES = ["draft", "pending", "listed", "rejected", "offline", "sold_out"] as const;
export type SellerStatusKey = (typeof SELLER_STATUSES)[number];
/** 列表分页签：全部 + 六种状态 */
export const SELLER_TABS = ["all", ...SELLER_STATUSES] as const;
export type SellerTab = (typeof SELLER_TABS)[number];
/** 结算分页签（后端 settlements.ts：all | pending | transferred | voided） */
export const SETTLEMENT_TABS = ["all", "pending", "transferred", "voided"] as const;
export type SettlementTab = (typeof SETTLEMENT_TABS)[number];

/** 跟后端 common.ts PICKUP_*_MAX 一致 */
export const PICKUP_ADDRESS_MAX = 300;
export const PICKUP_NAME_MAX = 60;
export const PICKUP_PHONE_MAX = 30;

/** 页面网址（不能跟 /client/clearance-* 接口重名） */
export const MY_CLEARANCE_PATH = "/client/my-clearance";
/** 语言记在浏览器本地；跟尾货后台（dh_clearance_admin_lang，默认泰语）分开记，这一页默认中文 */
export const MY_CLEARANCE_LANG_KEY = "dh_client_clearance_lang";
export const MY_CLEARANCE_DEFAULT_LANG = "zh" as const;

export interface SellerForm {
  name: string;
  categoryId: string;
  unit: string;
  minOrderQty: string;
  stock: string;
  sellerPrice: string;
  specText: string;
  locationProvince: string;
  pickupAddress: string;
  pickupContactName: string;
  pickupContactPhone: string;
}

export type SellerField = keyof SellerForm | "images";

export interface SellerPayload {
  name: string;
  categoryId: string;
  unit: string;
  minOrderQty: number;
  stock: number;
  specText: string | null;
  sellerPriceSatang: number | null;
  locationProvince: string | null;
  pickupAddress: string | null;
  pickupContactName: string | null;
  pickupContactPhone: string | null;
}

export const EMPTY_SELLER_FORM: SellerForm = {
  name: "", categoryId: "", unit: "piece", minOrderQty: "", stock: "", sellerPrice: "", specText: "",
  locationProvince: "", pickupAddress: "", pickupContactName: "", pickupContactPhone: "",
};

const charCount = (s: string) => [...s].length;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
/** 地址可以换行，别的控制字符不行（跟后端 ADDRESS_BAD_RE 一样） */
const ADDRESS_BAD_RE = /[\u0000-\u0009\u000b-\u001f\u007f]/;
const PHONE_RE = /^[0-9+\-() ]+$/;

function parseQty(raw: string, min: number): number | null | "big" {
  const s = raw.trim().replace(/,/g, "");
  if (!/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  if (n < min) return null;
  return n > QTY_MAX ? "big" : n;
}

type Check = { ok: true; payload: SellerPayload } | { ok: false; error: ClearanceMsgKey; field: SellerField };

/**
 * 表单 → 发给后端的栏目（存草稿用）：必填的五项要有、要对；可空的填了就要格式对。
 * 不对返回第一个错的词条键和栏目（页面标红那一格）。
 */
export function checkSellerForm(f: SellerForm): Check {
  const name = f.name.trim();
  if (!name) return { ok: false, error: "vName", field: "name" };
  if (charCount(name) > PRODUCT_NAME_MAX) return { ok: false, error: "vNameLong", field: "name" };
  if (CONTROL_RE.test(name)) return { ok: false, error: "vNameLine", field: "name" };
  if (!f.categoryId) return { ok: false, error: "vCategory", field: "categoryId" };
  if (!isOneOf(CLEARANCE_UNITS, f.unit)) return { ok: false, error: "vUnit", field: "unit" };
  const minQty = parseQty(f.minOrderQty, 1);
  if (minQty === null) return { ok: false, error: "vMinQty", field: "minOrderQty" };
  if (minQty === "big") return { ok: false, error: "vQtyMax", field: "minOrderQty" };
  const stock = parseQty(f.stock, 0);
  if (stock === null) return { ok: false, error: "vStock", field: "stock" };
  if (stock === "big") return { ok: false, error: "vQtyMax", field: "stock" };
  let sellerPriceSatang: number | null = null;
  if (f.sellerPrice.trim()) {
    const p = parseBahtToSatang(f.sellerPrice);
    if (p === null || p <= 0) return { ok: false, error: "mySellerPriceInvalid", field: "sellerPrice" };
    if (p > PRICE_MAX_SATANG) return { ok: false, error: "mySellerPriceMax", field: "sellerPrice" };
    sellerPriceSatang = p;
  }
  const spec = f.specText.replace(/\r\n/g, "\n").trim();
  if (charCount(spec) > PRODUCT_SPEC_MAX) return { ok: false, error: "vSpecLong", field: "specText" };
  const province = f.locationProvince.trim();
  if (province && !isThaiProvinceKey(province)) return { ok: false, error: "myProvinceInvalid", field: "locationProvince" };
  const address = f.pickupAddress.replace(/\r\n/g, "\n").trim();
  if (charCount(address) > PICKUP_ADDRESS_MAX) return { ok: false, error: "myAddressLong", field: "pickupAddress" };
  if (ADDRESS_BAD_RE.test(address)) return { ok: false, error: "myAddressChars", field: "pickupAddress" };
  const contact = f.pickupContactName.trim();
  if (charCount(contact) > PICKUP_NAME_MAX) return { ok: false, error: "myContactLong", field: "pickupContactName" };
  if (CONTROL_RE.test(contact)) return { ok: false, error: "myContactLine", field: "pickupContactName" };
  const phone = f.pickupContactPhone.trim();
  if (phone && (!PHONE_RE.test(phone) || !/[0-9]/.test(phone))) return { ok: false, error: "myPhoneInvalid", field: "pickupContactPhone" };
  if (phone.length > PICKUP_PHONE_MAX) return { ok: false, error: "myPhoneLong", field: "pickupContactPhone" };
  return {
    ok: true,
    payload: {
      name, categoryId: f.categoryId, unit: f.unit, minOrderQty: minQty, stock, specText: spec || null, sellerPriceSatang,
      locationProvince: province || null, pickupAddress: address || null, pickupContactName: contact || null, pickupContactPhone: phone || null,
    },
  };
}

/** 提交审核缺了哪几项（一次全列出来，页面逐项提示、逐格标红）。只看「有没有」，格式对不对交给 checkSellerForm */
export function missingForSubmit(f: SellerForm, imageCount: number, savedStock?: number): SellerField[] {
  const out: SellerField[] = [];
  if (imageCount < 1) out.push("images");
  if (!f.name.trim()) out.push("name");
  if (!f.categoryId) out.push("categoryId");
  if (!f.minOrderQty.trim()) out.push("minOrderQty");
  const stock = savedStock ?? (/^\d+$/.test(f.stock.trim()) ? Number(f.stock.trim()) : 0);
  if (!(stock > 0)) out.push("stock");
  if (!f.sellerPrice.trim()) out.push("sellerPrice");
  if (!f.locationProvince) out.push("locationProvince");
  if (!f.pickupAddress.trim()) out.push("pickupAddress");
  if (!f.pickupContactName.trim()) out.push("pickupContactName");
  if (!f.pickupContactPhone.trim()) out.push("pickupContactPhone");
  return out;
}

/** 缺项提示里每一项叫什么 */
export const MISSING_LABEL: Record<SellerField, ClearanceMsgKey> = {
  images: "myMiss_images",
  name: "myFName",
  categoryId: "fCategory",
  unit: "fUnit",
  minOrderQty: "fMinQty",
  stock: "myMiss_stock",
  sellerPrice: "myFSellerPrice",
  specText: "myFSpec",
  locationProvince: "myFProvince",
  pickupAddress: "myFPickupAddress",
  pickupContactName: "myFContactName",
  pickupContactPhone: "myFContactPhone",
};

type ContentLike = {
  name: string; categoryId: string; unit: string; minOrderQty: number; specText: string | null; sellerPriceSatang: number | null;
  locationProvince: string | null; pickupAddress: string | null; pickupContactName: string | null; pickupContactPhone: string | null;
};

/** 后端的商品（上架中有待审改动时传改动里的内容）→ 表单 */
export function sellerToForm(content: ContentLike, stock: number): SellerForm {
  return {
    name: content.name, categoryId: content.categoryId, unit: content.unit, minOrderQty: String(content.minOrderQty), stock: String(stock),
    sellerPrice: content.sellerPriceSatang === null ? "" : satangToInput(content.sellerPriceSatang), specText: content.specText ?? "",
    locationProvince: content.locationProvince ?? "", pickupAddress: content.pickupAddress ?? "",
    pickupContactName: content.pickupContactName ?? "", pickupContactPhone: content.pickupContactPhone ?? "",
  };
}

/** 修改时要发的栏目：只发变了的（库存不发，改库存走 set-stock）；没变返回空对象 */
export function changedFields(base: SellerPayload, next: SellerPayload): Partial<Omit<SellerPayload, "stock">> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(next) as Array<keyof SellerPayload>) {
    if (k === "stock") continue;
    if (next[k] !== base[k]) out[k] = next[k];
  }
  return out as Partial<Omit<SellerPayload, "stock">>;
}

/** 两张表单是不是一样（按要发给后端的值比；格式不对的按原文比） */
export function sameSellerForm(a: SellerForm, b: SellerForm): boolean {
  const norm = (f: SellerForm) => {
    const v = checkSellerForm(f);
    return v.ok ? JSON.stringify(v.payload) : JSON.stringify(f);
  };
  return norm(a) === norm(b);
}

/** 改库存：0 或正整数、不超上限、不能低于冻结 */
export function checkNewStock(raw: string, frozen: number):
  | { ok: true; stock: number }
  | { ok: false; error: ClearanceMsgKey; vars?: Record<string, number> } {
  const n = parseQty(raw, 0);
  if (n === null) return { ok: false, error: "vStock" };
  if (n === "big") return { ok: false, error: "vQtyMax" };
  if (n < frozen) return { ok: false, error: "myStockBelowFrozen", vars: { n: frozen } };
  return { ok: true, stock: n };
}

/** 下架按钮：哪些状态有；有冻结时灰掉并给原因 */
export function offlineState(p: { status: string; frozenQty: number }): { show: false } | { show: true; blocked: null | { key: ClearanceMsgKey; n: number } } {
  if (p.status !== "listed" && p.status !== "pending") return { show: false };
  return { show: true, blocked: p.frozenQty > 0 ? { key: "myOfflineFrozen", n: p.frozenQty } : null };
}

/** 能直接「重新提交审核」的：被退回、已下架、已售完（已售完的要先把库存改到大于 0） */
export function canResubmit(status: string): boolean {
  return status === "rejected" || status === "offline" || status === "sold_out";
}

/** 能打开编辑表单改内容的（待审核的只能看；后端也不让改） */
export function canEditContent(status: string): boolean {
  return status !== "pending";
}

/**
 * 列表 / 编辑页上「改动」那一行显示什么：只在上架中显示。
 *   · pending → 改动审核中；
 *   · rejected → 改动被退回：原因 —— 只算这次上架以后退回的（下架时自动作废的那条在重新上架后不再显示）。
 */
export function revisionBadge(p: { status: string; listedAt: string | null; revision: { status: string; rejectComment: string | null; reviewedAt: string | null } | null }):
  | null
  | { kind: "pending" }
  | { kind: "rejected"; reason: string } {
  const r = p.revision;
  if (p.status !== "listed" || !r) return null;
  if (r.status === "pending") return { kind: "pending" };
  if (r.status === "rejected") {
    if (p.listedAt && r.reviewedAt && Date.parse(r.reviewedAt) < Date.parse(p.listedAt)) return null;
    return { kind: "rejected", reason: r.rejectComment ?? "" };
  }
  return null;
}

export function isSellerTab(v: unknown): v is SellerTab {
  return typeof v === "string" && (SELLER_TABS as readonly string[]).includes(v);
}
