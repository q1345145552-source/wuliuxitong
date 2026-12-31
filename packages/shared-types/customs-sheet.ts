/** 物流快照由服务器生成。表单只承载申报字段；数字以文本编辑，空值不是 0。 */
export type CustomsProduct = {
  id: string; name: string; boxes: number; pcs: number | null; kg: number | null;
  length: number | null; width: number | null; height: number | null;
};
export type CustomsBill = {
  id: string; mark: string; trackingNo: string; shipmentNo: string; loaded: number;
  kg: number | null; volume: number; products: CustomsProduct[]; photos: string[];
};
export type CustomsSource = { containerNo: string; date: string; bills: CustomsBill[] };
export const labels = {
  name: "名称", boxes: "件数", pcs: "单箱数量", kg: "单件重量", length: "长", width: "宽",
  height: "高", material: "材质", value: "货值", photo: "图片",
};
export type Field = keyof typeof labels;
export const fields = Object.keys(labels) as Field[];
export type CustomsLine = { id: string } & Record<Field, string>;
export type BillForm = { id: string; reference: string; lines: CustomsLine[] };
export type CustomsForm = { date: string; bills: BillForm[] };
/**
 * omitted：确认装柜时从预装清单带过来、只存了一部分票的那一版（2026-12-20），记下柜里哪几票没带过来（物流子单号）。
 * 这一版只覆盖柜里的一部分货：查看时要提示、不许导出（dsh 第 2 轮：导出的 Excel 会悄悄少几票）。员工核对后存的新版本没有这个字段。
 */
export type Snapshot = { source: CustomsSource; form: CustomsForm; omitted?: string[] };
/** 一版的抬头。authorName（谁存的）只有超级管理员拿得到（老板 2026-09-15：操作人只给超管看），员工那边接口里就没有这个字段 */
export type Revision = { version: number; authorName?: string; createdAt: string; note: string };
/**
 * 这份报关资料挂在哪（2026-12-20）：柜子，或预装柜清单。只给页面显示用（标题、文件名、能不能改），不进来源摘要。
 * 预装清单确认装柜 / 取消以后只读；确认装柜的带上建出来的柜子，页面好指过去。
 */
export type SheetMeta = {
  kind: "container" | "preload"; no: string; editable: boolean;
  status?: string; containerId?: string; containerNo?: string;
};
export type SheetView = Snapshot & {
  version: number; latest: number; history: Revision[]; sourceHash: string;
  stale: boolean; resetBills: string[]; changes: string[]; sheet: SheetMeta;
  /**
   * 物流子单号 → 对外显示的号，只列不一样的（2026-12-30 没分柜不显示 -1 第二批）：没分柜的子单写原单号，跟装柜管理页面上一样。
   * 只换「这一版里那条装柜记录现在还在这个柜里、还是同一张单」的票（子单号卸掉后会被重用，Codex 第 1 轮）；
   * 老版本的缺票名单（omitted）只存了号，一律照写真号（第 2 轮）。
   * ⚠️ 不放进 source：source 要算 sourceHash、存进每一版快照，放进去老版本全会变成「货物已变化」，而且显示号会跟着卸柜 / 再装变。
   * 老后端不下发就照旧写真号。
   */
  shownNos?: Record<string, string>;
  /** 本身就是原单的那几票（6 月以前原单直接进柜的老样子，同上第二批）：标题写「物流单号」不写「物流子单」。老版本里已经卸出柜的按号查现在那张单（第 2 轮）。老后端不下发 */
  parentNos?: string[];
};
export type SaveSheet = {
  form: CustomsForm; baseVersion: number; sourceHash: string; note: string; reviewed: boolean;
};

const measures = ["kg", "length", "width", "height"] as const;
function natural(v: number | null) {
  return v != null && v > 0 && Number.isFinite(v) ? String(v) : "";
}

export function initialBill(b: CustomsBill): BillForm {
  const single = b.products.length === 1;
  const partial = b.products.reduce((n, p) => n + p.boxes, 0) !== b.loaded;
  return {
    id: b.id, reference: b.trackingNo,
    lines: b.products.map(p => ({
      id: p.id, name: p.name, boxes: String(single ? b.loaded : partial ? 0 : p.boxes),
      pcs: natural(p.pcs), kg: natural(p.kg), length: natural(p.length), width: natural(p.width),
      height: natural(p.height), material: "", value: "",
      photo: single && b.photos.length === 1 ? b.photos[0] : "",
    })),
  };
}

export function initialForm(source: CustomsSource): CustomsForm {
  return { date: source.date, bills: source.bills.map(initialBill) };
}

export function needsAllocation(b: CustomsBill): boolean {
  return b.products.length > 1 && b.products.reduce((n, p) => n + p.boxes, 0) !== b.loaded;
}

export function lineTotals(line: CustomsLine) {
  const count = Number(line.boxes);
  return {
    count,
    units: line.pcs ? count * Number(line.pcs) : null,
    weight: line.kg ? count * Number(line.kg) : null,
    volume: line.length && line.width && line.height
      ? count * Number(line.length) * Number(line.width) * Number(line.height) / 1_000_000 : null,
  };
}

export function missingFields(line: CustomsLine) {
  if (!Number(line.boxes)) return [];
  return (["pcs", ...measures, "material", "photo"] as Field[]).filter(k => !line[k].trim());
}

export function summary(form: CustomsForm) {
  const lines = form.bills.flatMap(b => b.lines).filter(row => Number(row.boxes) > 0);
  const totals = lines.map(lineTotals);
  const sum = (key: "weight" | "volume" | "units") => totals.some(t => t[key] == null)
    ? null : totals.reduce((n, t) => n + (t[key] ?? 0), 0);
  const missing = lines.filter(l => missingFields(l).length).length;
  return {
    count: totals.reduce((n, t) => n + t.count, 0), rows: lines.length, missing,
    draft: missing > 0 || !form.date, weight: sum("weight"), volume: sum("volume"), units: sum("units"),
  };
}

export function differs(line: CustomsLine, p: CustomsProduct): boolean {
  return Number(line.boxes) > 0 && (line.name.trim() !== p.name.trim()
    || (p.pcs != null && Number(line.pcs) !== p.pcs)
    || measures.some(k => p[k] != null && Number(line[k]) !== p[k]));
}

export function billDiffers(b: CustomsBill, edit: BillForm) {
  if (b.trackingNo !== edit.reference || edit.lines.some((l, j) => differs(l, b.products[j]))) return true;
  // 老票可能只有整票总量，或分柜票按实装另计。即使没有单箱原值，也要核对整票差额。
  const { count, weight, volume } = summary({ date: "", bills: [edit] });
  if (count !== b.loaded) return false; // 尚未分完时不做差额判断，保存时另有件数硬校验。
  return (b.kg != null && weight != null && Math.abs(b.kg - weight) > 0.005)
    || (b.volume > 0 && volume != null && Math.abs(b.volume - volume) > 0.0005 + 1e-9);
}

export function needsEvidence(source: CustomsSource, form: CustomsForm, changed = source.bills.some((b, i) => billDiffers(b, form.bills[i]))) {
  return (!!source.date && form.date !== source.date) || changed;
}

const integer = /^[1-9]\d{0,7}$/;
const size = /^\d{1,6}(?:\.\d{1,6})?$/;
function plain(v: unknown, length: number): v is string {
  return typeof v === "string" && v.length <= length && !/[\x00-\x1f\x7f]/.test(v);
}
export function validDay(day: string) {
  if (!/^(19|20)\d\d-\d\d-\d\d$/.test(day)) return false;
  const d = new Date(day + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/**
 * 严格按柜内关联及产品 ID 逐项核对。忽略调用者提交的原值、合计、图片路径等。
 * `tagOf`：报错开头写哪个号（2026-12-30 没分柜不显示 -1 第二批，页面传显示号，跟每票标题一样）；不传照旧写物流子单号。只换话里的号，核对本身不变。
 */
export function parseForm(source: CustomsSource, raw: unknown, tagOf?: (bill: CustomsBill) => string): CustomsForm {
  const data = raw as CustomsForm | null;
  if (!data || !Array.isArray(data.bills) || data.bills.length !== source.bills.length || !source.bills.length) {
    throw Error("柜内明细不完整或为空，请刷新后重试");
  }
  if (data.date !== "" && (typeof data.date !== "string" || !validDay(data.date))) throw Error("请填写有效的装柜日期");
  const bills = source.bills.map((b, i) => {
    const entry = data.bills[i];
    const tag = tagOf ? tagOf(b) : b.shipmentNo;
    if (entry?.id !== b.id || !Array.isArray(entry.lines) || entry.lines.length !== b.products.length) {
      throw Error(tag + "：货物已变化，请刷新后核对");
    }
    if (!plain(entry.reference, 100) || !entry.reference.trim()) throw Error(tag + "：请填写运单号");
    const initial = initialBill(b);
    const split = needsAllocation(b);
    const lines = b.products.map((p, j) => {
      const row = entry.lines[j];
      const prefix = tag + " 第" + (j + 1) + "行：";
      if (row?.id !== p.id) throw Error(prefix + "产品行与装柜记录不一致");
      const out = { id: p.id } as CustomsLine;
      for (const k of fields) {
        const v = row[k];
        if (!plain(v, k === "name" ? 300 : 160)) throw Error(prefix + labels[k] + "无效或过长");
        out[k] = v.trim();
      }
      if (!out.name) throw Error(prefix + "请填写名称");
      if (!integer.test(out.boxes) && !(split && out.boxes === "0")) throw Error(prefix + "件数须为整数");
      if (split ? Number(out.boxes) > p.boxes : out.boxes !== initial.lines[j].boxes) {
        throw Error(prefix + "件数与本柜分配不符");
      }
      if (out.pcs && (!integer.test(out.pcs) || !Number.isSafeInteger(Number(out.pcs) * Number(out.boxes)))) {
        throw Error(prefix + "单箱数量须为正整数且总数量不能超限");
      }
      for (const k of measures) {
        if (out[k] && (!size.test(out[k]) || !(Number(out[k]) > 0))) {
          throw Error(prefix + labels[k] + "须为正数，整数和小数各最多 6 位");
        }
      }
      if (out.photo && !b.photos.includes(out.photo)) throw Error(prefix + "只能选本票的产品图");
      if (!Number(out.boxes)) out.photo = "";
      return out;
    });
    if (lines.reduce((n, l) => n + Number(l.boxes), 0) !== b.loaded) {
      throw Error(tag + "：请按产品分配本柜实际装入的 " + b.loaded + " 件");
    }
    return { id: b.id, reference: entry.reference.trim(), lines };
  });
  return { date: data.date, bills };
}

export function parseNote(raw: unknown, required: boolean): string {
  if (!plain(raw, 300)) throw Error("说明请限 300 字以内");
  const note = raw.trim();
  if (required && !note.replace(/[\s\p{Cf}]/gu, "")) throw Error("请填写差异说明及申报依据");
  return note;
}

/** 前后两个版本按真实的柜内关联与产品 ID 比较，不按行号猜测。 */
export function describeChanges(prev: Snapshot | null, next: Snapshot): string[] {
  if (!prev) return ["首次建档"];
  const changes: string[] = [];
  const old = new Map(prev.form.bills.map(b => [b.id, b]));
  function diff(tag: string, a: string, b: string) {
    if (a !== b) changes.push(`${tag}：${a || "空"} → ${b || "空"}`);
  }
  diff("装柜日期", prev.form.date, next.form.date);
  for (const b of next.form.bills) {
    const before = old.get(b.id);
    if (!before) { changes.push("新增 " + b.reference); continue; }
    old.delete(b.id);
    diff("运单号", before.reference, b.reference);
    const rows = new Map(before.lines.map(l => [l.id, l]));
    for (const [i, l] of b.lines.entries()) {
      const prior = rows.get(l.id);
      const tag = `${b.reference} · 第${i + 1}行`;
      if (!prior) changes.push(tag + " 新增 " + l.name);
      else for (const field of fields) {
        if (field === "photo") {
          if (prior.photo !== l.photo) changes.push(tag + " 更换配图");
        } else diff(tag + " " + labels[field], prior[field], l[field]);
      }
      rows.delete(l.id);
    }
    for (const l of rows.values()) changes.push(b.reference + " 移除 " + l.name);
  }
  for (const b of old.values()) changes.push("移除 " + b.reference);
  return changes;
}
