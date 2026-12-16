import type { Goods, Line, LineType, Message, Progress, Quote, Unit } from "../../services/sourcing-workbench-api";

export const statuses = { open: "itab_open", following: "itab_following", quoted: "itab_billed", done: "itab_done", cancelled: "istatus_cancelled" } as const;
export const groups = { pending: "itab_billed", ongoing: "sqOngoing", completed: "sqDone", voided: "sqVoid", expired: "sqExpired" } as const;
export const kinds = { product: "sqGoods", sample: "sqSample", other: "sqOther" } as const;
export const steps = {
  confirmed: "sqConfirmed", deposit_paid: "sqPaidDeposit", ordered: "sqOrdered", producing: "sqProducing",
  left_factory: "sqLeft", in_warehouse: "sqWarehouse", shipped: "sqShipped",
} as const;
export const events = {
  submitted: "sqSubmitted", claimed: "ev_claimed", cancelled: "sqCancelled", quote_confirmed: "sqConfirmed",
  quote_expired: "sqExpired", quote_voided: "sqVoid", balance_paid: "sqPaidBalance", balance_revoked: "sqUndoBalance",
  shipment_linked: "sqLinked", ...steps,
} as const;
export const actions = {
  "mark-deposit": "sqMarkDeposit", "unmark-deposit": "sqUndoDeposit", "mark-balance": "sqMarkBalance",
  "unmark-balance": "sqUndoBalance", "link-shipment": "sqLink", rollback: "sqRollback", void: "voidBill", advance: "sqNext",
} as const;
export const money = (fen: number) => "¥" + (fen / 100).toFixed(2);
export const progressLabel = (q: Quote) => q.status === "confirmed" ? steps[q.progress ?? "confirmed"] : groups[q.status];

const sequence = Object.keys(steps) as Progress[];
export function controls(q: Quote, admin: boolean) {
  const index = sequence.findIndex(x => x === q.progress);
  const next = sequence[Math.max(2, index + 1)] as Progress | undefined;
  return {
    next: q.status === "confirmed" ? next : undefined,
    blocked: next === "ordered" && !q.depositPaidAt ? "sqFirstDeposit" : next === "shipped" && !q.balancePaidAt ? "sqFirstBalance" : null,
    voidBlocked: index >= 2 && !admin,
    undoBlocked: index === 1 && !!q.balancePaidAt,
  } as const;
}

export type Draft = { key: number; type: LineType; productId?: string; itemName: string; qty: string; unit: Unit; price: string };
export function draft(key: number, type: LineType, item?: Goods, qty?: number | null): Draft {
  return { key, type, productId: item?.id, itemName: item?.nameTh ?? "", unit: item?.unit ?? (type === "other" ? "item" : "piece"),
    qty: String(qty ?? (type === "product" ? item?.minOrderQty ?? 1 : 1)), price: item ? (item.unitPriceFen / 100).toFixed(2) : "" };
}
export function parseLine(row: Draft): Line | null {
  const { type, unit, productId } = row;
  const itemName = row.itemName.trim();
  const qty = Number(row.qty);
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(row.price.trim());
  if (!itemName || !match || !/^\d+$/.test(row.qty) || qty < 1 || qty > 1e9) return null;
  const unitPriceFen = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!unitPriceFen || unitPriceFen > 1e9) return null;
  return { type, unit, qty, unitPriceFen, ...(productId ? { productId } : { itemName }) };
}
export function calculate(rows: Draft[], percent: string) {
  const lines = rows.map(parseLine).filter((x): x is Line => x !== null);
  const totalFen = lines.reduce((sum, line) => sum + line.qty * line.unitPriceFen, 0);
  const depositPercent = Number(percent);
  const depositFen = Math.floor((totalFen * depositPercent + 50) / 100);
  const error = rows.length !== lines.length ? "sqInvalid" : lines.every(l => l.type === "other") ? "sqNeed"
    : !/^\d+$/.test(percent) || depositPercent > 100 ? "sqPctError" : totalFen > 1e9 ? "sqLimit" : null;
  return { lines, error, totalFen, depositFen, balanceFen: totalFen - depositFen, depositPercent } as const;
}

// 找货提交的 1–9 张图从创建时刻起每张相隔 1ms，之后客户发来的对话图不放进资料栏。
export function requestPhotos(messages: Message[], createdAt: string) {
  const images: string[] = [];
  for (const msg of messages) {
    if (msg.side !== "client" || !msg.imageUrl || images.length >= 9 ||
        Date.parse(msg.createdAt) !== Date.parse(createdAt) + images.length) break;
    images.push(msg.imageUrl);
  }
  return images;
}
