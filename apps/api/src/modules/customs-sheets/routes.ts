import { Prisma } from "@prisma/client";
import {
  describeChanges, initialForm, needsEvidence, parseForm, parseNote,
  type CustomsSource, type SaveSheet, type SheetView, type Snapshot,
} from "../../../../../packages/shared-types/customs-sheet";
import type { HttpRequest, MinimalHttpApp } from "../../server";
import { prisma } from "../../db/prisma";
import { BusinessError } from "../core/business-error";
import { ok, requireRole } from "../core/http-utils";
import { canSeeOperatorIdentity, hideOperatorIdentity } from "../core/operator-visibility";
import { isDbConflict } from "../loading-manifests/routes";
import { archiveSelection, loadPhoto } from "./photos";
import { loadDisplayTrackingNos } from "../shipments/display-tracking-no";
import { readSnapshot } from "../shipments/read-snapshot";
import { conflict, digest, lockSheet, missing, readSource, sheetMeta, type Scope, type Tx } from "./source";

type Author = NonNullable<HttpRequest["auth"]>;
/** ?id=柜ID（原来那样）或 ?preload=预装清单ID（2026-12-20）；两个都给算请求不对 */
function scopeOf(req: HttpRequest, auth: Author): Scope {
  const containerId = req.query.id;
  const preloadId = req.query.preload;
  if (containerId && preloadId) throw new BusinessError("请只选一个柜子或一张预装清单");
  if (preloadId) {
    if (preloadId.length > 150) throw new BusinessError("请选择预装清单");
    return { companyId: auth.companyId, sheetKind: "preload", sheetId: preloadId };
  }
  if (!containerId || containerId.length > 150) throw new BusinessError("请选择柜子");
  return { companyId: auth.companyId, sheetKind: "container", sheetId: containerId };
}

function requestedVersion(req: HttpRequest) {
  if (req.query.version === undefined) return 0;
  if (!/^[1-9]\d{0,8}$/.test(req.query.version)) throw new BusinessError("版本号无效");
  return Number(req.query.version);
}

const meta = { version: true, authorName: true, createdAt: true, note: true } as const;
async function snapshotAt(tx: Tx, scope: Scope, version: number) {
  const saved = await tx.customsSheetRevision.findUnique({
    where: { companyId_sheetKind_sheetId_version: { ...scope, version } },
    select: { snapshot: true, sourceHash: true },
  });
  if (!saved) missing();
  return { snapshot: saved.snapshot as unknown as Snapshot, hash: saved.sourceHash };
}

// 只按柜内关联 ID 保留原值完全一致的票。换柜、重装或产品重建后绝不按行号套旧资料。
function rebase(source: CustomsSource, old: Snapshot | null) {
  const form = initialForm(source);
  const resetBills: string[] = [];
  if (old) {
    const previous = new Map(old.source.bills.map((b, i) => [b.id, { original: b, edit: old.form.bills[i] }]));
    if (old.source.date === source.date) form.date = old.form.date;
    source.bills.forEach((b, i) => {
      const prior = previous.get(b.id);
      if (prior && digest(prior.original) === digest(b)) form.bills[i] = prior.edit;
      else resetBills.push(b.shipmentNo);
      previous.delete(b.id);
    });
    for (const prior of previous.values()) resetBills.push("已移出 " + prior.original.shipmentNo);
  }
  return { form, resetBills };
}

async function view(tx: Tx, scope: Scope, version: number, current?: CustomsSource): Promise<SheetView> {
  const sheet = await sheetMeta(tx, scope);
  const rows = await tx.customsSheetRevision.findMany({ where: scope, orderBy: { version: "desc" }, select: meta });
  const history = rows.map(r => ({ ...r, createdAt: r.createdAt.toISOString() }));
  const latest = history[0]?.version ?? 0;
  const target = version || latest;
  const saved = target ? await snapshotAt(tx, scope, target) : null;
  const sourceHash = current ? digest(current) : saved?.hash ?? "";
  if (saved && sourceHash === saved.hash) {
    const prev = target > 1 ? (await snapshotAt(tx, scope, target - 1)).snapshot : null;
    return {
      ...saved.snapshot, sourceHash, history, latest, version: target, stale: false,
      resetBills: [], changes: describeChanges(prev, saved.snapshot), sheet,
      // 当「当前资料」看（带了 current）且柜里的货跟这一版一模一样：缺的票已经不在柜里了，这一版就是完整的，不再标缺票（dsh 第 3 轮）
      ...(current ? { omitted: undefined } : {}),
    };
  }
  if (!current) missing();
  return {
    source: current, ...rebase(current, saved?.snapshot ?? null), sourceHash,
    version: 0, latest, history, stale: !!saved, changes: [], sheet,
  };
}

async function save(tx: Tx, scope: Scope, author: Author, raw: unknown) {
  const body = raw as Partial<SaveSheet> | null;
  if (!body || !Number.isSafeInteger(body.baseVersion) || typeof body.sourceHash !== "string") {
    throw new BusinessError("缺少版本信息，请重新加载");
  }
  // 先锁这一份（柜子 / 预装清单）再读：预装清单确认装柜、取消以后不能再存（lockSheet 里锁后判断）
  await lockSheet(tx, scope);
  const source = await readSource(tx, scope);
  const sourceHash = digest(source);
  const previous = await tx.customsSheetRevision.findFirst({
    where: scope, orderBy: { version: "desc" }, select: { version: true, sourceHash: true, snapshot: true },
  });
  if (sourceHash !== body.sourceHash || (previous?.version ?? 0) !== body.baseVersion) conflict();
  const rebased = !!previous && previous.sourceHash !== sourceHash;
  if (rebased && body.reviewed !== true) throw new BusinessError("请先核对本柜最新货物");
  let snapshot: Snapshot;
  let note: string;
  try {
    const form = parseForm(source, body.form);
    note = parseNote(body.note, rebased || needsEvidence(source, form));
    snapshot = { source, form };
  } catch (e) {
    let message = e instanceof Error ? e.message : "请检查报关资料";
    /* 报错开头写页面上每票标题那个号（2026-12-30 没分柜不显示 -1 第二批，Codex / dsh 审查第 1 轮）：页面先用同一个 parseForm 校验过，
       到这里多半是货刚变了（「X：货物已变化，请刷新后核对」）。只在报错这条路上查（接下来就是报错回滚）；查不出来照旧 */
    const { shownNos } = await shownNosOf(tx, scope.companyId, scope, source.bills);
    if (Object.keys(shownNos).length > 0) {
      try { parseForm(source, body.form, (b) => shownNos[b.shipmentNo] ?? b.shipmentNo); } catch (again) { if (again instanceof Error) message = again.message; }
    }
    throw new BusinessError(message, 400, "VALIDATION_ERROR");
  }
  if (previous && digest(previous.snapshot) === digest(snapshot)) throw new BusinessError("报关资料没有变化");
  await archiveSelection(tx, scope, snapshot.form);
  const version = body.baseVersion + 1;
  await tx.customsSheetRevision.create({
    data: {
      ...scope, version, sourceHash, authorId: author.userId, authorName: author.name || author.userId,
      note, snapshot: snapshot as Prisma.InputJsonValue,
    }, select: { version: true },
  });
  return view(tx, scope, version);
}

/** 版本列表里「谁存的」只给超级管理员（老板 2026-09-15：员工、客户都不能看到是哪个账号操作的；前端不显示不算，接口里就摘掉） */
function forViewer(v: SheetView, role: string): SheetView {
  return canSeeOperatorIdentity(role) ? v : { ...v, history: v.history.map((r) => hideOperatorIdentity(r, role)) };
}

/** 报关资料页上每一票写哪个号（2026-12-30 没分柜不显示 -1 第二批），见 SheetView.shownNos / parentNos */
type ShownNos = { shownNos: Record<string, string>; parentNos: string[] };

/**
 * 「物流子单」那一格写对外显示的号（2026-12-30 没分柜不显示 -1 第二批，规矩见 packages/shared-types/display-tracking-no.ts）：
 * 没分柜的子单写原单号，跟装柜管理页面上一样。给一张「真号 → 显示号」，只列不一样的；再给一份「本身就是原单」的号
 * （6 月以前原单直接进柜的老样子），页面那两种都写「物流单号」。
 * ⚠️ 不能放进 source：source 要算 sourceHash、存进每一版快照，放进去所有老版本都会变成「货物已变化」。
 * ⚠️ 只换「这一版里那条装柜记录现在还在这个柜里、还是同一张单」的票（Codex 审查第 1 轮）：子单卸掉以后号会被重用，
 *    按号去查会把老版本里那张早就删掉的子单，套上后来另一张同号子单的家底。对不上的照旧写当时的真号。
 * ⚠️ 老版本的缺票名单（omitted）只存了号、没有装柜记录，证明不了还是同一张货（同一个柜卸了重装也会出同号的新子单，dsh 第 2 轮）
 *    —— 一律照写当时的真号，不换。
 * ⚠️ 装柜记录和家底要在同一个时刻读（Codex 审查第 2 轮）：分两次读，中间正好有人卸了重装，就会拿新子单的家底去换老版本那张的号。
 *    调用方把这两句放在同一个「可重复读」的只读事务里（见 shownNosFor；保存报错那条路本来就在可重复读的事务里）。
 * 「本身就是原单」不用证明是同一张货（只决定标题写「物流单号」还是「物流子单」，号照写真号）：老版本里那票已经不在柜里的，
 *    按号查一下现在那张单是不是原单（dsh 第 2 轮：6 月以前原单直接进柜、后来卸出的老版本）；查不到就不标，照旧写「物流子单」。
 * 只读。`db`：调用方给的事务（见上）。
 * 查不出来就是空的，页面照旧写真号。只管柜子那一种（预装清单上写的本来就是原单号）。
 */
async function shownNosOf(
  db: Tx | typeof prisma,
  companyId: string,
  scope: Scope,
  bills: Array<{ id: string; shipmentNo: string }>,
): Promise<ShownNos> {
  const none: ShownNos = { shownNos: {}, parentNos: [] };
  if (scope.sheetKind !== "container" || bills.length === 0) return none;
  try {
    const items = await db.shipmentContainerItem.findMany({
      where: { containerId: scope.sheetId, container: { companyId } },
      select: { id: true, shipment: { select: { trackingNo: true, parentTrackingNo: true, companyId: true } } },
    });
    const mine = items.filter((item) => item.shipment.companyId === companyId);
    const byItem = new Map(mine.map((item) => [item.id, item.shipment]));
    const rows: Array<{ trackingNo: string; parentTrackingNo: string | null }> = [];
    const gone: string[] = [];
    for (const bill of bills) {
      const shipment = byItem.get(bill.id);
      if (shipment && shipment.trackingNo === bill.shipmentNo) rows.push(shipment);
      else gone.push(bill.shipmentNo);
    }
    const shown = await loadDisplayTrackingNos(db, companyId, rows);
    const goneParents = gone.length === 0 ? [] : await db.shipment.findMany({
      where: { companyId, trackingNo: { in: [...new Set(gone)] }, parentTrackingNo: null },
      select: { trackingNo: true },
    });
    return {
      shownNos: Object.fromEntries([...shown].filter(([no, display]) => display !== no)),
      parentNos: [...new Set([...rows.filter((row) => !row.parentTrackingNo).map((row) => row.trackingNo), ...goneParents.map((row) => row.trackingNo)])],
    };
  } catch {
    return none;
  }
}
/** 事务提交以后查：装柜记录和家底放进同一个只读快照（同一个时刻，见 shipments/read-snapshot.ts）；查不出来就是空的，页面照旧写真号 */
async function shownNosFor(companyId: string, scope: Scope, v: SheetView): Promise<ShownNos> {
  if (scope.sheetKind !== "container" || v.source.bills.length === 0) return { shownNos: {}, parentNos: [] };
  try {
    return await readSnapshot((tx) => shownNosOf(tx, companyId, scope, v.source.bills), 10_000);
  } catch {
    return { shownNos: {}, parentNos: [] };
  }
}

const consistent = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
export function registerCustomsSheetRoutes(app: MinimalHttpApp) {
  app.get("/staff/customs-sheets", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const scope = scopeOf(req, auth);
    const version = requestedVersion(req);
    const sheet = await prisma.$transaction(async tx => {
      if (version) return view(tx, scope, version);
      return view(tx, scope, 0, await readSource(tx, scope));
    }, consistent);
    ok(res, forViewer({ ...sheet, ...await shownNosFor(auth.companyId, scope, sheet) }, auth.role));
  });

  app.get("/staff/customs-sheets/photo", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const scope = scopeOf(req, auth);
    const imageId = req.query.imageId;
    if (!imageId || imageId.length > 160) throw new BusinessError("请选择图片");
    const version = requestedVersion(req);
    ok(res, await prisma.$transaction(async tx => {
      await sheetMeta(tx, scope);
      if (version) {
        const { snapshot } = await snapshotAt(tx, scope, version);
        if (!snapshot.form.bills.some(b => b.lines.some(l => l.photo === imageId))) missing();
      }
      return loadPhoto(tx, scope, imageId, !!version);
    }, consistent));
  });

  app.post("/staff/customs-sheets/save", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const scope = scopeOf(req, auth);
    try {
      const saved = await prisma.$transaction(tx => save(tx, scope, auth, req.body), { ...consistent, timeout: 30_000 });
      ok(res, forViewer({ ...saved, ...await shownNosFor(auth.companyId, scope, saved) }, auth.role));
    } catch (e) {
      // 并发首存可共享同一 MVCC 快照，最终由复合主键保证没有人覆盖先提交的版本。
      if (e instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(e.code)) conflict();
      // RepeatableRead 里第一句就锁柜子 / 清单：等锁期间别人改了这一行并提交（确认装柜、取消、放运单、柜子加货），
      // PostgreSQL 回 40001（$queryRaw 包成 P2010）—— 一样是「有人刚改过」，回 409 请重新读取，不是 500（dsh 第 1 轮）
      if (isDbConflict(e)) conflict();
      throw e;
    }
  });
}
