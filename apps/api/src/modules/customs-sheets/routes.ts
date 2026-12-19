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
    throw new BusinessError(e instanceof Error ? e.message : "请检查报关资料", 400, "VALIDATION_ERROR");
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

const consistent = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
export function registerCustomsSheetRoutes(app: MinimalHttpApp) {
  app.get("/staff/customs-sheets", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const scope = scopeOf(req, auth);
    const version = requestedVersion(req);
    ok(res, forViewer(await prisma.$transaction(async tx => {
      if (version) return view(tx, scope, version);
      return view(tx, scope, 0, await readSource(tx, scope));
    }, consistent), auth.role));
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
      ok(res, forViewer(await prisma.$transaction(tx => save(tx, scope, auth, req.body), { ...consistent, timeout: 30_000 }), auth.role));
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
