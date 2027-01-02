/**
 * 撤销预览认的是哪一步（2027-01-02 装柜管理撤销，Codex 第 3、5、6 轮 / dsh 第 6 轮）。
 *
 * 为什么有这个：撤销是「先看预览 → 员工点确定 → 真撤」两下。原来真撤只核对柜子现在的状态跟页面上看到的一样（expectStatus）。
 * 员工甲点了撤销、预览说「退回已封柜」；这期间员工乙先撤了这一步、又推「延迟开船」「运输中」—— 状态又回到了「运输中」，
 * 甲点确定，状态核对照样过，撤掉的却是乙新推的那一笔，柜子退到「延迟开船」，跟甲确认框里看到的不一样。
 *
 * 现在预览时给一个记号，真撤时带回来，后台按同一个口径再算一遍（锁里也核），对不上就不撤、让员工重新点撤销看新的预览：
 *   - 有推进账本：记号 = 最近一笔的 id（每推一次都是新的一笔，撤了又推回来 id 也不一样）
 *   - 没账本的老柜子：记号 = 柜子 id + 现在的状态 + 运输方式 + 状态时间表 + 封柜时间
 *     + 按它们算出来的「这次推进是什么时候、退到哪」+ 这一步要撤的那批推进记录（每条的 id、哪票货、推之前的状态）。
 *     · 推进时间、退到哪（Codex 第 5 轮）：时间表里没有现在这一步时，推进时间是去柜里货的推进记录里找最后一条，
 *       别人删掉一条重复的推进记录，柜子身上什么都没变，撤的却会变成另一批记录；
 *     · 那批推进记录本身（dsh 第 6 轮）：同一毫秒里两条记录、删掉其中一条，推进时间不变、撤的记录变了，也认得出；
 *     · 封柜时间（Codex 第 6 轮）：单独的「封柜」接口（/staff/loading-manifests/seal）不记账本、不写时间表、不写推进记录，
 *       撤了又重新封，只有封柜时间不一样。
 *     推一次就有账本了，也对不上。
 * 老页面不带记号就不比这一句（撤销那边锁里照样按锁后读到的重算一遍、跟进门时算的比，本次请求自己前后对不上也不撤）。
 */
import { createHash } from "node:crypto";

type PushLogKey = { id: string; shipmentId: string; fromStatus: string };

/** 日期转成字符串：认不出来的日期不许在这里抛错（原来直接 toISOString() 会 500，Codex 第 6 轮） */
const iso = (d: Date | null | undefined): string | null => (d ? (Number.isNaN(d.getTime()) ? "invalid" : d.toISOString()) : null);

export function undoStepToken(
  container: { id: string; currentStatus: string; transportMode: string | null; statusDates: string | null; sealedAt: Date | null },
  latestBatchId: string | null,
  legacyPlan: { prevStatus: string | null; changedAt: Date | null; pushLogs: ReadonlyArray<PushLogKey> } | null,
): string {
  if (latestBatchId) return `ledger:${latestBatchId}`;
  const logs = [...(legacyPlan?.pushLogs ?? [])]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((l) => [l.id, l.shipmentId, l.fromStatus]);
  const digest = createHash("sha256")
    .update(JSON.stringify([
      container.id, container.currentStatus, container.transportMode ?? null, container.statusDates ?? null, iso(container.sealedAt),
      legacyPlan?.prevStatus ?? null, iso(legacyPlan?.changedAt),
      logs,
    ]))
    .digest("hex")
    .slice(0, 32);
  return `legacy:${digest}`;
}

/** 记号对不上、或者这次撤销进门读到的跟加锁以后读到的不一样时给员工的话（不光是「被人撤过推过」，删过记录、改过时间表也算） */
export const UNDO_STEP_CHANGED_MESSAGE = "这个柜子的记录刚刚变了，这次没有撤销。请重新点一次撤销，看清新的提示再确认";
