import type { Prisma } from "@prisma/client";
import {
  parseForm, parseNote,
  type BillForm, type CustomsBill, type CustomsForm, type CustomsSource, type Snapshot,
} from "../../../../../packages/shared-types/customs-sheet";
import { copyArchivedPhotos } from "./photos";
import { digest, readSource, type Scope, type Tx } from "./source";

/**
 * 两行是不是「同样的货」：唛头、这次装的件数、产品行（ID 和原值）、可选的产品图都一样。
 * 不比单号（清单上是父单号，柜里是拆出来的子单号）、也不比重量方数（两边分摊各算各的，差在零头）。
 */
export function sameGoods(a: CustomsBill, b: CustomsBill): boolean {
  return a.mark === b.mark && a.loaded === b.loaded
    && digest(a.products) === digest(b.products) && digest(a.photos) === digest(b.photos);
}

/**
 * 预装清单确认装柜时，把清单上最新一版报关资料带到新柜子（2026-12-20 老板：先做清单、再装柜，报关资料不用重填）。
 *
 * - 只带「同一票、同样的货」的申报值：清单那一行和柜里那一行是同一张父单装出来的（itemMap：清单行 ID → 柜内行 ID），
 *   sameGoods 才带。单号：员工没改过（还是清单上的父单号）就换成柜里这一票的单号；改过的照员工填的。
 * - **柜子的第 1 版只存带得过来的那几票**（来源也只记这几票）。带不过来的不硬塞：多款产品只装一部分的票，原值起出来件数是 0、
 *   过不了存版本的校验（dsh 第 1 轮必须修：原来兜底时把这种 0 件的整份存了进去，导出会悄悄少一票）。
 *   这样员工打开柜子的报关资料时，柜里的货跟第 1 版对不上 → 走 Codex 原来那套「货有变化、请核对」：
 *   带过来的票原样保留，没带过来的列出来、按柜里原值重新起，核对后存第 2 版。
 * - 存之前整份再过一遍存版本时的校验（parseForm）；万一不过，一版都不存（柜子照原来「待建档」），不让坏数据进柜子。
 * - 第 1 版作者 = 确认装柜的人，配图从清单的留档原样抄过去（原图之后被删也能重导）。
 * - 清单上从没存过版本、或者一票都带不过来，就什么都不存。
 * 必须在确认装柜的同一个事务里跑：柜子刚建、货刚装进去，别人看不到。
 */
export async function carryCustomsToContainer(tx: Tx, args: {
  companyId: string;
  preloadId: string;
  preloadNo: string;
  containerId: string;
  author: { userId: string; name: string };
  itemMap: ReadonlyMap<string, string>;
}): Promise<{ carried: boolean; version?: number; fromVersion?: number; reset: string[] }> {
  const from: Scope = { companyId: args.companyId, sheetKind: "preload", sheetId: args.preloadId };
  const to: Scope = { companyId: args.companyId, sheetKind: "container", sheetId: args.containerId };
  const latest = await tx.customsSheetRevision.findFirst({
    where: from, orderBy: { version: "desc" }, select: { version: true, snapshot: true },
  });
  if (!latest) return { carried: false, reset: [] };
  const old = latest.snapshot as unknown as Snapshot;
  const source = await readSource(tx, to);

  const byContainerItem = new Map<string, { original: CustomsBill; edit: BillForm }>();
  old.source.bills.forEach((b, i) => {
    const target = args.itemMap.get(b.id);
    if (target && old.form.bills[i]) byContainerItem.set(target, { original: b, edit: old.form.bills[i]! });
  });

  const kept: CustomsBill[] = [];
  const edits: BillForm[] = [];
  const reset: string[] = [];
  for (const b of source.bills) {
    const prior = byContainerItem.get(b.id);
    if (!prior || !sameGoods(prior.original, b)) { reset.push(b.shipmentNo); continue; }
    const edit = structuredClone(prior.edit);
    edit.id = b.id;
    if (edit.reference === prior.original.trackingNo) edit.reference = b.trackingNo;
    kept.push(b);
    edits.push(edit);
  }
  const all = source.bills.map((b) => b.shipmentNo);
  if (!kept.length) return { carried: false, reset: all };
  // 第 1 版的来源只记带过来的这几票（柜里其余的票，打开时按「货有变化」列出来请员工核对）
  const part: CustomsSource = { ...source, bills: kept };
  let form: CustomsForm;
  try {
    form = parseForm(part, { date: old.form.date || part.date, bills: edits });
  } catch {
    return { carried: false, reset: all };
  }

  const photos = new Set(form.bills.flatMap((b) => b.lines.map((l) => l.photo)).filter(Boolean));
  await copyArchivedPhotos(tx, from, to, photos);
  const head = `确认装柜时从预装清单 ${args.preloadNo} 第 ${latest.version} 版带入 ${kept.length} 票`;
  const tail = reset.length
    ? `；这几票货跟清单上存的不一样、没带过来，打开柜子的报关资料会列出来请核对：${reset.slice(0, 10).join("、")}${reset.length > 10 ? ` 等 ${reset.length} 票` : ""}`
    : "";
  const note = parseNote((head + tail).slice(0, 300), true);
  const snapshot: Snapshot = reset.length ? { source: part, form, omitted: reset } : { source: part, form };
  await tx.customsSheetRevision.create({
    data: {
      ...to, version: 1, sourceHash: digest(part), authorId: args.author.userId,
      authorName: args.author.name || args.author.userId, note, snapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
    select: { version: true },
  });
  return { carried: true, version: 1, fromVersion: latest.version, reset };
}
