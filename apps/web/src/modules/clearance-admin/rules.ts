/**
 * 尾货清仓后台页面的规则（尾货清仓第 71 轮）：菜单谁看得到、单价换算、表单检查、图片类型检查、排顺序。
 * 不碰 React、不碰浏览器，scripts/test-clearance-admin-pages.ts 直接测。
 * 上限和键跟后端 apps/api/src/modules/clearance/common.ts 一致（测试里逐个对）。
 */
import type { ClearanceMsgKey } from "./messages";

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
 */
export type ClearancePageNeed = "publish" | "review" | "admin" | "any";
export const CLEARANCE_MENU_NEEDS: Readonly<Record<string, ClearancePageNeed>> = {
  "admin-func-clearance-products": "publish",
  "admin-func-clearance-review": "review",
  "admin-func-clearance-categories": "admin",
  "admin-func-clearance-inquiries": "any",
  "admin-func-clearance-bills": "any",
  "admin-func-clearance-payment-account": "admin",
  "staff-func-clearance-products": "publish",
  "staff-func-clearance-review": "review",
  "staff-func-clearance-inquiries": "any",
  "staff-func-clearance-bills": "any",
};
/** 挂待审核数量小数字的那两项 */
export const CLEARANCE_REVIEW_MENU_IDS: readonly string[] = ["admin-func-clearance-review", "staff-func-clearance-review"];
/** 挂「待接单 + 有未读」数量的那两项（第 74 轮） */
export const CLEARANCE_INQUIRY_MENU_IDS: readonly string[] = ["admin-func-clearance-inquiries", "staff-func-clearance-inquiries"];

export type ClearanceAccess = { role: string; perms: ReadonlySet<ClearancePermission> };

export function canUseClearancePage(need: ClearancePageNeed, access: ClearanceAccess): boolean {
  if (need === "admin") return access.role === "admin";
  if (need === "any") return access.role === "admin" || access.role === "staff";
  return access.perms.has(need === "publish" ? "clearance_publish" : "clearance_review");
}

/**
 * 菜单里要藏掉的尾货项。perms 还没取到（null）：员工先藏掉要权限的几项（询单工作台、账单不用等，直接给）；
 * admin 两项权限本来就全有，不等接口直接全给。
 */
export function clearanceHiddenMenuIds(role: string | undefined, perms: ReadonlySet<ClearancePermission> | null): string[] {
  if (role === "admin") return [];
  return Object.entries(CLEARANCE_MENU_NEEDS)
    .filter(([, need]) => need !== "any" ? !perms || !canUseClearancePage(need, { role: role ?? "", perms }) : !canUseClearancePage(need, { role: role ?? "", perms: perms ?? new Set() }))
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
