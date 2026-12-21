/**
 * 录入「数不太正常」提醒 —— 后端这一半（2026-12-22 老板定；数和说法在 packages/shared-types/waybill-sanity.ts）。
 *
 * 用法（每个能改件数 / 尺寸 / 重量 / 方数的保存接口）：
 *   1. 用**最终要写进库的数**算 next = waybillSanityIssues(...)；改单的再用库里原来的数算 before（新建传 null）。
 *   2. const ack = checkSanityAck(next, before, body.sanityAck, "YW0001826");
 *      —— 问题跟原来一模一样（只改了备注之类）或者没问题 → null，照常存；
 *      —— 有新问题、请求里没带对上的 sanityAck → 抛 SanityConfirmRequired（409，带提醒清单），一个字不写；
 *      —— 带对了 → 返回要记的那一份。
 *   3. 在**同一个事务里**存完以后 recordSanityConfirmation(tx, ...) 记下谁、什么时候确认的。
 *
 * 前台：全站请求都过 fetchWithSession（手机端 requestMobileApi），碰到这个 409 就弹提醒框，
 * 点「我核对过，确实是这个数」把 sanityKey 放进请求体的 sanityAck 重发。
 * 上线那一刻还开着的老页面不认识这个 409，只会把 message 原样显示 —— 所以 message 里写清「刷新页面再存」。
 */
import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import { BusinessError } from "./business-error";
import {
  containerSanityIssues,
  sanityIssueText,
  sanityKey,
  sanityNeedsConfirm,
  waybillSanityIssues,
  type SanityConfirmPayload,
  type WaybillSanityIssue,
} from "../../../../../packages/shared-types/waybill-sanity";

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(typeof v === "object" ? String(v) : v);
  return Number.isFinite(n) ? n : null;
};

/**
 * 一张订单（整票数 + 产品行）有哪些不正常 —— 新建拿要写进库的那份、改单拿库里原来那份都用这个，口径一样。
 * 重量 / 方数可能是 Prisma 的 Decimal，这里统一转成数。产品行 weightKg 是单件的。
 */
export function orderSanityIssues(
  order: { packageCount?: number | null; weightKg?: unknown; volumeM3?: unknown },
  products: ReadonlyArray<{ itemName?: string | null; packageCount?: number | null; weightKg?: unknown }> | null | undefined,
): WaybillSanityIssue[] {
  return waybillSanityIssues({
    volumeM3: toNum(order.volumeM3),
    weightKg: toNum(order.weightKg),
    packageCount: order.packageCount ?? null,
    products: (products ?? []).map((p) => ({ itemName: p.itemName ?? null, packageCount: p.packageCount ?? null, weightKg: toNum(p.weightKg) })),
  });
}

export class SanityConfirmRequired extends BusinessError {
  constructor(public readonly issues: WaybillSanityIssue[], label?: string) {
    const payload: SanityConfirmPayload = {
      sanityConfirm: true,
      ...(label ? { sanityLabel: label } : {}),
      sanityIssues: issues,
      sanityKey: sanityKey(issues),
    };
    super(
      `${label ? `${label}：` : ""}这个数不太正常 —— ${issues.map((i) => sanityIssueText(i, "zh")).join("；")}。` +
        "这次没有保存。请再核对一遍；确实没错的话，请刷新页面后再保存一次，会弹出核对提示让你确认。",
      409,
      "VALIDATION_ERROR",
      payload,
    );
  }
}

export interface SanityAck {
  issues: WaybillSanityIssue[];
  key: string;
}

/**
 * 要不要确认、确认对不对。返回 null = 不用记；返回 SanityAck = 录入员确认过、存完要记一条；
 * 需要确认却没带对 → 抛 SanityConfirmRequired（调用方别吞掉它，让它冒到最外层变成 409）。
 */
export function checkSanityAck(
  next: WaybillSanityIssue[],
  before: WaybillSanityIssue[] | null,
  ack: unknown,
  label?: string,
): SanityAck | null {
  if (next.length === 0) return null;
  const key = sanityKey(next);
  /* 带着对的确认来的：记下来 —— 哪怕跟库里原来一样（两个人前后脚改成同一份数，第二个人点过的确认也要留痕；dsh 第 1 轮） */
  if (typeof ack === "string" && ack === key) return { issues: next, key };
  if (!sanityNeedsConfirm(next, before)) return null;
  throw new SanityConfirmRequired(next, label);
}

export type SanityTargetType = "order" | "arrival_notice" | "container";

/** 记一条「谁、什么时候、对哪张单 / 哪个柜、确认了哪几项」（跟保存同一个事务里调） */
export async function recordSanityConfirmation(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    auth: { userId: string; role: string; name?: string | null };
    targetType: SanityTargetType;
    targetId: string;
    /** 运单号 / 柜号，给人看的 */
    label: string;
    /** 从哪个入口存的（查问题用） */
    source: string;
    ack: SanityAck;
  },
): Promise<void> {
  await tx.dataSanityConfirmation.create({
    data: {
      id: `dsc_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
      companyId: input.companyId,
      targetType: input.targetType,
      targetId: input.targetId,
      label: input.label,
      issues: input.ack.issues as unknown as Prisma.InputJsonValue,
      sanityKey: input.ack.key,
      actorId: input.auth.userId,
      actorRole: input.auth.role,
      actorName: input.auth.name ?? "",
      source: input.source,
    },
  });
}

/**
 * 往柜子里装了货以后：这个柜装进去的方数合计（装柜记录 loaded_volume_m3 之和）超没超（2026-12-22 老板：一个柜超过 85 方提醒）。
 * 在装柜的事务里、装完之后调（柜子行装柜那段已经锁着，读到的就是准数）。addedVolumeM3 = 这次装进去的方数，
 * 「装之前」= 现在合计 − 这次装的（新柜子就是 0）。跟装之前比问题没变（比如本来就没超）就不提醒。
 */
export async function checkContainerSanity(
  tx: Prisma.TransactionClient,
  input: {
    companyId: string;
    auth: { userId: string; role: string; name?: string | null };
    containerId: string;
    /** 这次装进去的方数；newContainer = 这次新建的柜子（装之前是 0），不用传 */
    addedVolumeM3?: number;
    newContainer?: boolean;
    ack: unknown;
    source: string;
  },
): Promise<void> {
  const box = await tx.container.findUnique({ where: { id: input.containerId }, select: { containerNo: true, isFcl: true } });
  if (!box || box.isFcl) return; // 整柜本来就是一整柜，不管
  const agg = await tx.shipmentContainerItem.aggregate({ where: { containerId: input.containerId }, _sum: { loadedVolumeM3: true } });
  const after = toNum(agg._sum.loadedVolumeM3) ?? 0;
  const before = input.newContainer ? 0 : Math.max(0, after - (input.addedVolumeM3 ?? 0));
  const ack = checkSanityAck(containerSanityIssues(after), containerSanityIssues(before), input.ack, `柜子 ${box.containerNo}`);
  if (ack) {
    await recordSanityConfirmation(tx, { companyId: input.companyId, auth: input.auth, targetType: "container", targetId: input.containerId, label: box.containerNo, source: input.source, ack });
  }
}

