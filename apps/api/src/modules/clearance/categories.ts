/**
 * 尾货分类（2026-12-14，尾货清仓第 70 轮）。
 *   · 只有 admin 能增、改名、调顺序、删；有发布或审核权限的人（和 admin）能读列表（带每个分类在用的商品件数）；登录客户能读名字。
 *   · 删除只记 deleted_at；还有没删的商品在用就不让删（「还有 N 件商品在这个分类」）。
 *   · 同一家公司没删的分类不许重名。增改删排序都在 lockClearanceCategories 里重读再判；新建、改商品也拿这把锁，删分类和往里放商品排队。
 */
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import {
  AUDIT_CATEGORY, CATEGORY_NAME_MAX, MSG, categoryInUseMessage, charCount, hasControlChar, lockClearanceCategories, parseId,
  writeClearanceAudit, type ClearanceActor, type Parsed, type Tx,
} from "./common";

export interface StaffCategory { id: string; name: string; sortOrder: number; productCount: number }
export interface ClientCategory { id: string; name: string }

const ORDER = [{ sortOrder: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

export async function listStaffCategories(companyId: string): Promise<StaffCategory[]> {
  const rows = await prisma.clearanceCategory.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true, name: true, sortOrder: true },
    orderBy: ORDER,
  });
  const counts = await prisma.clearanceProduct.groupBy({
    by: ["categoryId"],
    where: { companyId, deletedAt: null, categoryId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const n = new Map(counts.map((c) => [c.categoryId, c._count._all]));
  return rows.map((r) => ({ id: r.id, name: r.name, sortOrder: r.sortOrder, productCount: n.get(r.id) ?? 0 }));
}

/** 不用登录的分类列表：公司由调用方按 resolvePublicClearanceCompanyId 定；认不出（null）回空列表。字段跟登录客户一样只有 id、name */
export async function listPublicCategories(companyId: string | null): Promise<ClientCategory[]> {
  return companyId ? listClientCategories(companyId) : [];
}

export async function listClientCategories(companyId: string): Promise<ClientCategory[]> {
  const rows = await prisma.clearanceCategory.findMany({ where: { companyId, deletedAt: null }, select: { id: true, name: true }, orderBy: ORDER });
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

function parseName(raw: unknown): Parsed<string> {
  if (typeof raw !== "string") return { error: "请填写分类名称" };
  const name = raw.trim();
  if (!name) return { error: "请填写分类名称" };
  if (charCount(name) > CATEGORY_NAME_MAX) return { error: `分类名称最多 ${CATEGORY_NAME_MAX} 个字` };
  if (hasControlChar(name)) return { error: "分类名称不能换行" };
  return name;
}

export function parseCategoryCreate(body: unknown): Parsed<{ name: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = parseName(b.name);
  return typeof name === "string" ? { name } : name;
}

export function parseCategoryRename(body: unknown): Parsed<{ id: string; name: string }> {
  const b = (body ?? {}) as Record<string, unknown>;
  const id = parseId(b.id);
  if (!id) return { error: "缺少分类编号" };
  const name = parseName(b.name);
  return typeof name === "string" ? { id, name } : name;
}

export function parseCategoryIdOnly(body: unknown): Parsed<{ id: string }> {
  const id = parseId((body as { id?: unknown } | null)?.id);
  return id ? { id } : { error: "缺少分类编号" };
}

export function parseCategoryOrder(body: unknown): Parsed<{ ids: string[] }> {
  const raw = (body as { ids?: unknown } | null)?.ids;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) return { error: "顺序不对，请刷新后重排" };
  const ids: string[] = [];
  for (const v of raw) {
    const id = parseId(v);
    if (!id) return { error: "顺序不对，请刷新后重排" };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { error: "顺序里有重复的分类，请刷新后重排" };
  return { ids };
}

type Snap = { id: string; name: string; sortOrder: number; deletedAt: Date | null };
const SNAP_SELECT = { id: true, name: true, sortOrder: true, deletedAt: true } as const;
const snap = (s: Snap) => ({ id: s.id, name: s.name, sortOrder: s.sortOrder, deletedAt: s.deletedAt ? s.deletedAt.toISOString() : null });

async function assertNameFree(tx: Tx, companyId: string, name: string, exceptId: string | null): Promise<void> {
  const dup = await tx.clearanceCategory.findFirst({
    where: { companyId, deletedAt: null, name, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (dup) throw new BusinessError(MSG.categoryDuplicate);
}

export async function createCategory(actor: ClearanceActor, name: string): Promise<StaffCategory> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    await assertNameFree(tx, actor.companyId, name, null);
    const alive = await tx.clearanceCategory.findMany({ where: { companyId: actor.companyId, deletedAt: null }, select: { sortOrder: true } });
    const sortOrder = alive.reduce((m, r) => Math.max(m, r.sortOrder), 0) + 1;
    const row = await tx.clearanceCategory.create({ data: { companyId: actor.companyId, name, sortOrder }, select: SNAP_SELECT });
    await writeClearanceAudit(tx, actor, { action: "CREATE", resourceType: AUDIT_CATEGORY, resourceId: row.id, before: null, after: snap(row), remark: `新增尾货分类「${name}」` });
    return { id: row.id, name: row.name, sortOrder: row.sortOrder, productCount: 0 };
  });
}

export async function renameCategory(actor: ClearanceActor, id: string, name: string): Promise<{ id: string; name: string; sortOrder: number }> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    const before = await tx.clearanceCategory.findFirst({ where: { id, companyId: actor.companyId, deletedAt: null }, select: SNAP_SELECT });
    if (!before) throw new BusinessError(MSG.categoryNotFound, 404, "NOT_FOUND");
    if (before.name === name) return { id, name, sortOrder: before.sortOrder };
    await assertNameFree(tx, actor.companyId, name, id);
    const after = await tx.clearanceCategory.update({ where: { id }, data: { name }, select: SNAP_SELECT });
    await writeClearanceAudit(tx, actor, { action: "RENAME", resourceType: AUDIT_CATEGORY, resourceId: id, before: snap(before), after: snap(after), remark: `尾货分类「${before.name}」改名为「${name}」` });
    return { id, name: after.name, sortOrder: after.sortOrder };
  });
}

/** 排序：带上来的必须正好是本公司没删的全部分类，按先后从 1 排起；顺序没变就什么都不写 */
export async function reorderCategories(actor: ClearanceActor, ids: string[]): Promise<void> {
  await prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    const alive = await tx.clearanceCategory.findMany({ where: { companyId: actor.companyId, deletedAt: null }, select: { id: true, sortOrder: true }, orderBy: ORDER });
    const aliveIds = new Set(alive.map((r) => r.id));
    if (ids.length !== alive.length || ids.some((x) => !aliveIds.has(x))) {
      throw new BusinessError("顺序要带上全部分类、每个一次（可能有人刚加了或删了分类），请刷新后重排");
    }
    if (alive.every((r, i) => r.id === ids[i] && r.sortOrder === i + 1)) return;
    const current = new Map(alive.map((r) => [r.id, r.sortOrder]));
    for (const [i, cid] of ids.entries()) {
      if (current.get(cid) !== i + 1) await tx.clearanceCategory.update({ where: { id: cid }, data: { sortOrder: i + 1 } });
    }
    await writeClearanceAudit(tx, actor, {
      action: "REORDER", resourceType: AUDIT_CATEGORY, resourceId: ids.join(","),
      before: { ids: alive.map((r) => r.id) }, after: { ids }, remark: "调整尾货分类顺序",
    });
  });
}

/** 删：只记删除时间。还有没删的商品在用就拒；已经删过的再删照样成功（不再写审计） */
export async function deleteCategory(actor: ClearanceActor, id: string): Promise<{ id: string; alreadyDeleted: boolean }> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockClearanceCategories(tx, actor.companyId);
    const before = await tx.clearanceCategory.findFirst({ where: { id, companyId: actor.companyId }, select: SNAP_SELECT });
    if (!before) throw new BusinessError(MSG.categoryNotFound, 404, "NOT_FOUND");
    if (before.deletedAt) return { id, alreadyDeleted: true };
    const inUse = await tx.clearanceProduct.count({ where: { companyId: actor.companyId, categoryId: id, deletedAt: null } });
    if (inUse > 0) throw new BusinessError(categoryInUseMessage(inUse));
    const after = await tx.clearanceCategory.update({ where: { id }, data: { deletedAt: new Date() }, select: SNAP_SELECT });
    await writeClearanceAudit(tx, actor, { action: "DELETE", resourceType: AUDIT_CATEGORY, resourceId: id, before: snap(before), after: snap(after), remark: `删除尾货分类「${before.name}」（标记删除）` });
    return { id, alreadyDeleted: false };
  });
}
