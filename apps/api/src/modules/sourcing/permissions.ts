/**
 * 员工功能权限（2026-12-16，工厂货源第 84 轮）：sourcing_publish 货源发布、sourcing_review 货源审核。
 *
 *   · admin 默认两个都有，不用勾；staff 只有被勾了才有；别的角色一律没有（路由那一步就拒了）。
 *   · 每次调用现读 staff_permissions（不放进令牌、不缓存）：管理员一关，这个员工下一次调用就被拒，不用重新登录。
 *   · 只有 admin 能开关；只能开关本公司 role=staff 的账号（别家公司的、客户、代理、管理员的编号一律「找不到这个员工」）。
 *   · 开 = 插一行；关 = 删掉那一行。每次真的改了都在 audit_logs 写一条（resourceType = StaffPermission，resourceId = 员工编号）。
 */
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import {
  AUDIT_PERMISSION, SOURCING_PERMISSIONS, MSG, isOneOf, lockStaffPermission, parseId, writeSourcingAudit,
  type SourcingActor, type SourcingPermission, type Parsed, type Tx,
} from "./common";

type Auth = { companyId: string; userId: string; role: string };

/** 这个人现在有哪几项（admin 全有；staff 现读；别的角色空） */
export async function loadSourcingPermissions(auth: Auth, db: Pick<Tx, "staffPermission"> = prisma): Promise<Set<SourcingPermission>> {
  if (auth.role === "admin") return new Set(SOURCING_PERMISSIONS);
  if (auth.role !== "staff") return new Set();
  const rows = await db.staffPermission.findMany({
    where: { userId: auth.userId, companyId: auth.companyId },
    select: { permission: true },
  });
  return new Set(rows.map((r) => r.permission).filter((p): p is SourcingPermission => isOneOf(SOURCING_PERMISSIONS, p)));
}

/** 自己查自己：按固定顺序列出有的几项 */
export async function mySourcingPermissions(auth: Auth): Promise<SourcingPermission[]> {
  const set = await loadSourcingPermissions(auth);
  return SOURCING_PERMISSIONS.filter((p) => set.has(p));
}

export interface StaffPermissionRow {
  userId: string;
  status: string;
  permissions: Record<SourcingPermission, boolean>;
}

function toRow(u: { id: string; status: string }, granted: Set<string>): StaffPermissionRow {
  return {
    userId: u.id,
    status: u.status,
    permissions: { sourcing_publish: granted.has("sourcing_publish"), sourcing_review: granted.has("sourcing_review") },
  };
}

/** 管理员：本公司全部员工（role=staff，含停用的）和他们的两项权限 */
export async function listStaffSourcingPermissions(companyId: string): Promise<StaffPermissionRow[]> {
  const staff = await prisma.user.findMany({
    where: { companyId, role: "staff" },
    select: { id: true, status: true },
    orderBy: { id: "asc" },
  });
  const rows = await prisma.staffPermission.findMany({
    where: { companyId, userId: { in: staff.map((s) => s.id) } },
    select: { userId: true, permission: true },
  });
  const byUser = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!byUser.has(r.userId)) byUser.set(r.userId, new Set());
    byUser.get(r.userId)!.add(r.permission);
  }
  return staff.map((s) => toRow(s, byUser.get(s.id) ?? new Set()));
}

export interface PermissionChange { userId: string; permission: SourcingPermission; enabled: boolean }

/** { userId, permission, enabled }：权限只认两个键，enabled 必须是真假值；请求里带的公司一概不看 */
export function parsePermissionChange(body: unknown): Parsed<PermissionChange> {
  const b = (body ?? {}) as Record<string, unknown>;
  const userId = parseId(b.userId);
  if (!userId) return { error: "缺少员工编号" };
  if (!isOneOf(SOURCING_PERMISSIONS, b.permission)) return { error: "权限只能是货源发布或货源审核" };
  if (typeof b.enabled !== "boolean") return { error: "开关的值不对" };
  return { userId, permission: b.permission, enabled: b.enabled };
}

const PERMISSION_LABEL: Record<SourcingPermission, string> = { sourcing_publish: "货源发布", sourcing_review: "货源审核" };

/** 开或关一个员工的一项权限。值没变就什么都不写（不写审计） */
export async function setStaffSourcingPermission(actor: SourcingActor, change: PermissionChange): Promise<StaffPermissionRow> {
  return prisma.$transaction(async (tx: Tx) => {
    await lockStaffPermission(tx, actor.companyId, change.userId);
    const target = await tx.user.findFirst({
      where: { id: change.userId, companyId: actor.companyId, role: "staff" },
      select: { id: true, status: true },
    });
    if (!target) throw new BusinessError(MSG.staffNotFound, 404, "NOT_FOUND");
    const existing = await tx.staffPermission.findUnique({
      where: { userId_permission: { userId: target.id, permission: change.permission } },
      select: { id: true, companyId: true, grantedBy: true, grantedAt: true },
    });
    if (existing && existing.companyId !== actor.companyId) throw new BusinessError(MSG.staffNotFound, 404, "NOT_FOUND");
    if (change.enabled && !existing) {
      const row = await tx.staffPermission.create({
        data: { companyId: actor.companyId, userId: target.id, permission: change.permission, grantedBy: actor.userId },
        select: { grantedAt: true },
      });
      await writeSourcingAudit(tx, actor, {
        action: "GRANT", resourceType: AUDIT_PERMISSION, resourceId: target.id,
        before: { userId: target.id, permission: change.permission, enabled: false },
        after: { userId: target.id, permission: change.permission, enabled: true, grantedBy: actor.userId, grantedAt: row.grantedAt.toISOString() },
        remark: `给员工 ${target.id} 开「${PERMISSION_LABEL[change.permission]}」权限`,
      });
    } else if (!change.enabled && existing) {
      await tx.staffPermission.delete({ where: { id: existing.id } });
      await writeSourcingAudit(tx, actor, {
        action: "REVOKE", resourceType: AUDIT_PERMISSION, resourceId: target.id,
        before: { userId: target.id, permission: change.permission, enabled: true, grantedBy: existing.grantedBy, grantedAt: existing.grantedAt.toISOString() },
        after: { userId: target.id, permission: change.permission, enabled: false },
        remark: `关掉员工 ${target.id} 的「${PERMISSION_LABEL[change.permission]}」权限`,
      });
    }
    const now = await tx.staffPermission.findMany({ where: { userId: target.id, companyId: actor.companyId }, select: { permission: true } });
    return toRow(target, new Set(now.map((r) => r.permission)));
  });
}
