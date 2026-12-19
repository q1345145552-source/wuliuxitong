/**
 * 尾货清仓后台页面的规则（尾货清仓第 71 轮）：菜单谁看得到、单价换算、表单检查、图片类型检查、排顺序。
 * 不碰 React、不碰浏览器，scripts/test-clearance-admin-pages.ts 直接测。
 * 上限和键跟后端 apps/api/src/modules/clearance/common.ts 一致（测试里逐个对）。
 */
import type { ClearanceMsgKey } from "./messages";
import { thaiProvinceOf } from "../../../../../packages/shared-types/thai-provinces";

/* ────────────────────────── 跟后端一致的键和上限 ────────────────────────── */

export const CLEARANCE_PERMISSIONS = ["clearance_publish", "clearance_review"] as const;
export type ClearancePermission = (typeof CLEARANCE_PERMISSIONS)[number];
export const CLEARANCE_STATUSES = ["draft", "pending", "listed", "offline"] as const;
export type ClearanceStatus = (typeof CLEARANCE_STATUSES)[number];
export const CLEARANCE_UNITS = ["piece", "box", "kg"] as const;
export type ClearanceUnit = (typeof CLEARANCE_UNITS)[number];
export const CLEARANCE_WAREHOUSES = ["yiwu", "guangzhou"] as const;
export type ClearanceWarehouse = (typeof CLEARANCE_WAREHOUSES)[number];

export const PRODUCT_NAME_MAX = 120;
export const PRODUCT_SPEC_MAX = 1000;
export const PRODUCT_NOTE_MAX = 1000;
export const PRICE_MAX_SATANG = 1_000_000_000;
export const QTY_MAX = 100_000_000;
export const IMAGES_MAX = 9;
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_MAX_EDGE = 1600;
export const CATEGORY_NAME_MAX = 60;
export const REJECT_COMMENT_MAX = 500;
/** 上架中还能改的栏目（另外图片也能改）；别的栏目上架中变灰 */
export const LISTED_EDITABLE_FIELDS = ["unitPriceSatang", "stock", "specText", "internalNote"] as const;

export function isOneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

/* ────────────────────────── 菜单 ────────────────────────── */

/**
 * 「尾货清仓」这一组每一项要什么（menu-config.ts 里的 id）：
 *   商品 = 发布权限；审核 = 审核权限；分类、收款账户 = 只有 admin（员工菜单里本来就没有这两项）；
 *   询单工作台、账单 = 所有员工和管理员（any，第 74 轮）—— 所以这一组从第 74 轮起对所有员工都显示。
 *   卖家结算、举报 = 所有员工和管理员（第 100 轮；「已转卖家 / 撤销」按钮只给 admin，页面里判）。
 * 第 100 轮（照工厂货源第 93 轮）：发布、审核权限所有员工都有，不再看勾选 —— canUseClearancePage 里 publish / review 按角色判，
 * 菜单不用等权限接口回来就直接给（admin、staff 都一样）。
 */
export type ClearancePageNeed = "publish" | "review" | "admin" | "any";
export const CLEARANCE_MENU_NEEDS: Readonly<Record<string, ClearancePageNeed>> = {
  "admin-func-clearance-products": "publish",
  "admin-func-clearance-review": "review",
  "admin-func-clearance-categories": "admin",
  "admin-func-clearance-inquiries": "any",
  "admin-func-clearance-bills": "any",
  "admin-func-clearance-payment-account": "admin",
  "admin-func-clearance-settlements": "any",
  "admin-func-clearance-reports": "any",
  "staff-func-clearance-products": "publish",
  "staff-func-clearance-review": "review",
  "staff-func-clearance-inquiries": "any",
  "staff-func-clearance-bills": "any",
  "staff-func-clearance-settlements": "any",
  "staff-func-clearance-reports": "any",
};
/** 挂待审核数量小数字的那两项 */
export const CLEARANCE_REVIEW_MENU_IDS: readonly string[] = ["admin-func-clearance-review", "staff-func-clearance-review"];
/** 挂「待接单 + 有未读」数量的那两项（第 74 轮） */
export const CLEARANCE_INQUIRY_MENU_IDS: readonly string[] = ["admin-func-clearance-inquiries", "staff-func-clearance-inquiries"];
/** 挂「未处理举报」数量的那两项（第 100 轮） */
export const CLEARANCE_REPORT_MENU_IDS: readonly string[] = ["admin-func-clearance-reports", "staff-func-clearance-reports"];

export type ClearanceAccess = { role: string; perms: ReadonlySet<ClearancePermission> };

/** 第 100 轮：publish / review 跟 any 一样按角色判（所有员工都有），perms 留着不读 —— 后端每个接口照样再核一次 */
export function canUseClearancePage(need: ClearancePageNeed, access: Pick<ClearanceAccess, "role"> & Partial<ClearanceAccess>): boolean {
  if (need === "admin") return access.role === "admin";
  return access.role === "admin" || access.role === "staff";
}

/** 菜单里要藏掉的尾货项：只按角色（第 100 轮起不用等权限接口）；员工藏分类、收款账户，别的角色全藏 */
export function clearanceHiddenMenuIds(role: string | undefined): string[] {
  return Object.entries(CLEARANCE_MENU_NEEDS)
    .filter(([, need]) => !canUseClearancePage(need, { role: role ?? "" }))
    .map(([id]) => id);
}

/* ────────────────────────── 单价（泰铢 ↔ 萨当） ────────────────────────── */

/** 输入框里的泰铢（最多两位小数）→ 萨当整数；格式不对返回 null。不经过浮点乘法，免得 0.29 × 100 变成 28.999… */
export function parseBahtToSatang(input: string): number | null {
  const s = input.trim().replace(/,/g, "");
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const frac = (m[2] ?? "").padEnd(2, "0");
  return Number(m[1]) * 100 + Number(frac);
}

/** 萨当 → 「1,234.50」 */
export function formatSatang(satang: number): string {
  const neg = satang < 0;
  const abs = Math.abs(Math.trunc(satang));
  const baht = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${baht}.${frac}`;
}

/** 萨当 → 输入框里的写法「1234.5」→「1234.50」（不带千分位，方便改） */
export function satangToInput(satang: number): string {
  return `${Math.floor(satang / 100)}.${String(satang % 100).padStart(2, "0")}`;
}

/* ────────────────────────── 表单检查 ────────────────────────── */

export interface ProductForm {
  name: string;
  categoryId: string;
  price: string;
  unit: string;
  minOrderQty: string;
  stock: string;
  specText: string;
  warehouse: string;
  internalNote: string;
}

export interface ProductPayload {
  name: string;
  categoryId: string;
  unitPriceSatang: number;
  unit: ClearanceUnit;
  minOrderQty: number;
  stock: number;
  specText: string | null;
  warehouse: ClearanceWarehouse;
  internalNote: string | null;
}

export const EMPTY_FORM: ProductForm = {
  name: "", categoryId: "", price: "", unit: "piece", minOrderQty: "", stock: "", specText: "", warehouse: "yiwu", internalNote: "",
};

const charCount = (s: string) => [...s].length;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function parseQty(raw: string, min: number): number | null | "big" {
  const s = raw.trim().replace(/,/g, "");
  if (!/^\d{1,12}$/.test(s)) return null;
  const n = Number(s);
  if (n < min) return null;
  return n > QTY_MAX ? "big" : n;
}

/** 表单 → 发给后端的栏目；不对返回第一个错的词条键（页面按当前语言显示） */
export function validateProductForm(f: ProductForm): { ok: true; payload: ProductPayload } | { ok: false; error: ClearanceMsgKey; field: keyof ProductForm } {
  const name = f.name.trim();
  if (!name) return { ok: false, error: "vName", field: "name" };
  if (charCount(name) > PRODUCT_NAME_MAX) return { ok: false, error: "vNameLong", field: "name" };
  if (CONTROL_RE.test(name)) return { ok: false, error: "vNameLine", field: "name" };
  if (!f.categoryId) return { ok: false, error: "vCategory", field: "categoryId" };
  const price = parseBahtToSatang(f.price);
  if (price === null || price <= 0) return { ok: false, error: "vPrice", field: "price" };
  if (price > PRICE_MAX_SATANG) return { ok: false, error: "vPriceMax", field: "price" };
  if (!isOneOf(CLEARANCE_UNITS, f.unit)) return { ok: false, error: "vUnit", field: "unit" };
  const minQty = parseQty(f.minOrderQty, 1);
  if (minQty === null) return { ok: false, error: "vMinQty", field: "minOrderQty" };
  if (minQty === "big") return { ok: false, error: "vQtyMax", field: "minOrderQty" };
  const stock = parseQty(f.stock, 0);
  if (stock === null) return { ok: false, error: "vStock", field: "stock" };
  if (stock === "big") return { ok: false, error: "vQtyMax", field: "stock" };
  const spec = f.specText.trim();
  if (charCount(spec) > PRODUCT_SPEC_MAX) return { ok: false, error: "vSpecLong", field: "specText" };
  if (!isOneOf(CLEARANCE_WAREHOUSES, f.warehouse)) return { ok: false, error: "vWarehouse", field: "warehouse" };
  const note = f.internalNote.trim();
  if (charCount(note) > PRODUCT_NOTE_MAX) return { ok: false, error: "vNoteLong", field: "internalNote" };
  return {
    ok: true,
    payload: {
      name, categoryId: f.categoryId, unitPriceSatang: price, unit: f.unit, minOrderQty: minQty, stock,
      specText: spec || null, warehouse: f.warehouse, internalNote: note || null,
    },
  };
}

/** 提交审核前页面里先核：至少 1 张图、库存大于 0 */
export function submitBlocker(imageCount: number, stock: number): ClearanceMsgKey | null {
  if (imageCount < 1) return "vNeedImage";
  if (!(stock > 0)) return "vNeedStock";
  return null;
}

/** 后端的商品 → 表单 */
export function productToForm(p: {
  name: string; categoryId: string; unitPriceSatang: number; unit: string; minOrderQty: number; stock: number;
  specText: string | null; warehouse: string; internalNote: string | null;
}): ProductForm {
  return {
    name: p.name, categoryId: p.categoryId, price: satangToInput(p.unitPriceSatang), unit: p.unit,
    minOrderQty: String(p.minOrderQty), stock: String(p.stock), specText: p.specText ?? "", warehouse: p.warehouse,
    internalNote: p.internalNote ?? "",
  };
}

/** 两张表单是不是一样（按要发给后端的值比；格式不对的按原文比） */
export function sameForm(a: ProductForm, b: ProductForm): boolean {
  const norm = (f: ProductForm) => {
    const v = validateProductForm(f);
    return v.ok ? JSON.stringify(v.payload) : JSON.stringify(f);
  };
  return norm(a) === norm(b);
}

/** 上架中只发能改的那几项（别的本来就是灰的，带上去后端也会当成「没改」，但少带更稳） */
export function payloadForStatus(status: string, p: ProductPayload): Partial<ProductPayload> {
  if (status !== "listed") return p;
  return { unitPriceSatang: p.unitPriceSatang, stock: p.stock, specText: p.specText, internalNote: p.internalNote };
}

/* ────────────────────────── 分类名、退回意见 ────────────────────────── */

export function checkCategoryName(raw: string): { ok: true; name: string } | { ok: false; error: ClearanceMsgKey } {
  const name = raw.trim();
  if (!name) return { ok: false, error: "vCategoryName" };
  if (charCount(name) > CATEGORY_NAME_MAX) return { ok: false, error: "vCategoryLong" };
  if (CONTROL_RE.test(name)) return { ok: false, error: "vCategoryLine" };
  return { ok: true, name };
}

export function checkRejectComment(raw: string): { ok: true; comment: string } | { ok: false; error: ClearanceMsgKey } {
  const comment = raw.trim();
  if (!comment) return { ok: false, error: "vRejectEmpty" };
  if (charCount(comment) > REJECT_COMMENT_MAX) return { ok: false, error: "vRejectLong" };
  return { ok: true, comment };
}

/* ────────────────────────── 图片 ────────────────────────── */

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;

/** 按文件开头认类型（不信扩展名和选择框报的类型） */
export function sniffImageMime(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | "other" {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => bytes[i] === v)) return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return "other";
}

/** 选择框报的类型先挡一道（GIF、PDF 这些连读都不读） */
export function isAcceptedImageType(mime: string): boolean {
  return (IMAGE_MIMES as readonly string[]).includes(mime);
}

/** 缩放后的宽高：长边超过 1600 就等比缩到 1600，不放大 */
export function scaledSize(width: number, height: number, maxEdge = IMAGE_MAX_EDGE): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 还能加几张（已经有的 + 这次选的，超过 9 张的部分不要） */
export function imageSlots(existing: number, picked: number): { take: number; skipped: number } {
  const room = Math.max(0, IMAGES_MAX - existing);
  const take = Math.min(room, picked);
  return { take, skipped: picked - take };
}

/* ────────────────────────── 排顺序 ────────────────────────── */

/** 上移 / 下移一格；到头了返回 null */
export function moveItem<T>(list: readonly T[], index: number, direction: "up" | "down"): T[] | null {
  const to = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= list.length || to < 0 || to >= list.length) return null;
  const next = [...list];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

/** 拖动：把 from 那一个放到 to 的位置；没动返回 null */
export function dragItem<T>(list: readonly T[], from: number, to: number): T[] | null {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return null;
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it);
  return next;
}

/* ────────────────────────── 第 100 轮：对外价、改动对照、结算、举报 ────────────────────────── */

/**
 * 审核客户上传的商品 / 改动时填的对外价：格式对、大于 0、不超过上限、不低于卖家价（后端也挡）。
 * 错了返回词条键和占位值；对了返回萨当整数。
 */
export function checkListPrice(input: string, sellerPriceSatang: number | null):
  { ok: true; satang: number } | { ok: false; error: ClearanceMsgKey; vars?: Record<string, string> } {
  const satang = parseBahtToSatang(input);
  if (satang === null || satang <= 0) return { ok: false, error: "vListPrice" };
  if (satang > PRICE_MAX_SATANG) return { ok: false, error: "vListPriceMax" };
  if (sellerPriceSatang !== null && satang < sellerPriceSatang) return { ok: false, error: "vListPriceBelow", vars: { price: formatSatang(sellerPriceSatang) } };
  return { ok: true, satang };
}

/** 差价：对外价 − 卖家价（萨当）和加价百分比（保留一位小数；卖家价没有或 ≤ 0 时百分比是 null）。输入不对返回 null */
export function priceMarkup(listSatang: number | null, sellerSatang: number | null): { diffSatang: number; pct: string | null } | null {
  if (listSatang === null || sellerSatang === null) return null;
  const diff = listSatang - sellerSatang;
  if (sellerSatang <= 0) return { diffSatang: diff, pct: null };
  // 整数运算再四舍五入到一位小数，免得 0.1 + 0.2 那种尾巴
  const tenths = Math.round((diff * 1000) / sellerSatang);
  const sign = tenths < 0 ? "-" : "";
  const abs = Math.abs(tenths);
  return { diffSatang: diff, pct: `${sign}${Math.floor(abs / 10)}.${abs % 10}` };
}

/** 改动对照里逐栏比的那几项（跟后端 revision-view.ts REVISION_CONTENT_KEYS 一致；测试里对） */
export const REVISION_FIELD_KEYS = [
  "name", "specText", "categoryId", "unit", "minOrderQty",
  "sellerPriceSatang", "locationProvince", "pickupAddress", "pickupContactName", "pickupContactPhone",
] as const;
export type RevisionFieldKey = (typeof REVISION_FIELD_KEYS)[number];

/** 两份内容逐栏比：哪几栏不一样（页面高亮用；图片另比） */
export function revisionDiffKeys(oldF: Partial<Record<RevisionFieldKey, unknown>>, newF: Partial<Record<RevisionFieldKey, unknown>>): RevisionFieldKey[] {
  const norm = (v: unknown) => (v === undefined || v === "" ? null : v);
  return REVISION_FIELD_KEYS.filter((k) => norm(oldF[k]) !== norm(newF[k]));
}

/** 两组图片是不是一样（按地址和顺序） */
export function sameImageList(a: ReadonlyArray<string | null>, b: ReadonlyArray<string | null>): boolean {
  return a.length === b.length && a.every((u, i) => u === b[i]);
}

/**
 * 改动审核时对外价输入框的默认值和是否必填：
 *   卖家价变了 → 必须重新填，默认空；没变 → 默认填现在的对外价，可改可不改（不改就不带给后端，沿用原价）。
 */
export function revisionListPriceInit(currentListSatang: number, oldSellerSatang: number | null, newSellerSatang: number | null): { required: boolean; initial: string } {
  const changed = oldSellerSatang !== newSellerSatang;
  return changed ? { required: true, initial: "" } : { required: false, initial: satangToInput(currentListSatang) };
}

export const SETTLEMENT_STATUSES = ["pending", "transferred", "voided"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUSES)[number];
export const SETTLEMENT_MARK_MAX = 100;

/** 勾了哪几条（只算待结算的）、合计多少萨当 —— 确认框里列合计金额 */
export function settlementSelection(items: ReadonlyArray<{ id: string; status: string; amountSatang: number }>, picked: ReadonlySet<string>): { ids: string[]; totalSatang: number } {
  const rows = items.filter((r) => picked.has(r.id) && r.status === "pending");
  return { ids: rows.map((r) => r.id), totalSatang: rows.reduce((sum, r) => sum + r.amountSatang, 0) };
}

export const REPORT_STATUSES = ["open", "dismissed", "actioned"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];
export const REPORT_REASONS = ["prohibited", "counterfeit", "misleading", "offensive", "other"] as const;
export const REPORT_HANDLE_NOTE_MAX = 500;

/** 处理举报的备注：必填、最多 500 字（后端也挡） */
export function checkHandleNote(raw: string): { ok: true; note: string } | { ok: false; error: ClearanceMsgKey } {
  const note = raw.replace(/\r\n/g, "\n").trim();
  if (!note) return { ok: false, error: "vHandleNote" };
  if (charCount(note) > REPORT_HANDLE_NOTE_MAX) return { ok: false, error: "vHandleNoteLong" };
  return { ok: true, note };
}

/**
 * 货在泰国哪个府（packages/shared-types/thai-provinces.ts）：泰语界面显示泰文府名；中文界面显示「泰文府名（英文名）」——
 * 那份清单只有泰文、英文名，没有中文名，不自己编中文译名免得写错。认不出的键原样显示。
 */
export function provinceLabel(lang: "th" | "zh", key: string | null | undefined): string {
  if (!key) return "";
  const p = thaiProvinceOf(key);
  if (!p) return key;
  return lang === "th" ? p.th : `${p.th}（${p.en}）`;
}
