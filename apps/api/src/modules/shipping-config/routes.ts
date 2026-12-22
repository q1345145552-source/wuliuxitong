import { prisma } from "../../db/prisma";
import type { MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { requireDecimal } from "../core/decimal-guard";
import { parseNumericStrict } from "../core/int-guard";

const DEFAULT_CONFIG = {
  sea_min_volume: "0.5",
  land_min_volume: "0.3",
};

/**
 * 获取计费配置（最低计费体积）。
 */
async function getConfig(): Promise<Record<string, string>> {
  const rows = await prisma.aiStatusLabel.findMany({
    where: { status: { startsWith: "min_volume_" } },
    select: { status: true, labelZh: true },
  });
  const config: Record<string, string> = {};
  for (const row of rows) {
    const key = row.status.replace("min_volume_", "");
    config[key] = row.labelZh;
  }
  return { ...DEFAULT_CONFIG, ...config };
}

/**
 * 保存计费配置。
 */
async function saveConfig(key: string, value: string, db: { aiStatusLabel: typeof prisma.aiStatusLabel } = prisma): Promise<void> {
  const dbKey = `min_volume_${key}`;
  await db.aiStatusLabel.upsert({
    where: { status: dbKey },
    create: { status: dbKey, labelZh: value },
    update: { labelZh: value },
  });
}

export function registerShippingConfigRoutes(app: MinimalHttpApp): void {
  // 获取计费配置（低消）
  // 2026-08-31：去掉 client——低消是计费规则的一部分，按「价格不让客户看」的既定规矩
  // 收回客户权限（运费单价接口 2026-08-07 已收回，这个当时漏了）。客户端没有调用方，不影响页面。
  app.get("/admin/shipping/config", async (req, res) => {
    const auth = requireRole(req, res, ["admin", "staff"]);
    if (!auth) return;
    const config = await getConfig();
    ok(res, config);
  });

  // 更新计费配置（仅管理员）
  app.post("/admin/shipping/config", async (req, res) => {
    const auth = requireRole(req, res, ["admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as {
      sea_min_volume?: unknown;
      land_min_volume?: unknown;
    };
    /* 低消先两个都校验完再存（2026-09-28 审查报告第 22 条）：原来什么都收，
       清空也能存成空的 —— 员工导出算「计费体积」时 Number("") 是 0，等于低消悄悄没了。
       必须是数字、不小于 0（0 = 不设低消）、最多 3 位小数。有一个不对就一个都不存，免得只存了一半。 */
    const toSave: Array<[string, string]> = [];
    for (const [key, label] of [["sea_min_volume", "海运低消"], ["land_min_volume", "陆运低消"]] as const) {
      const raw = body[key];
      if (raw === undefined) continue;
      const text = raw === null ? "" : String(raw).trim();
      if (text === "") { fail(res, 400, "VALIDATION_ERROR", `${label}不能空着（不设低消就填 0）`); return; }
      const issue = requireDecimal(parseNumericStrict(text), label, { precision: 10, scale: 3, min: 0 });
      if (issue) { fail(res, 400, "VALIDATION_ERROR", issue); return; }
      toSave.push([key, text]);
    }
    /* 两个一起存、要么都存要么都不存（2026-09-28 分支审查）：原来两次单独写，两个管理员同时保存会交错成
       「甲的海运 + 乙的陆运」，第二个写失败还会只存一半。放进一个事务，两行按同一顺序（海运 → 陆运）上锁，后存的整套覆盖先存的。 */
    await prisma.$transaction(async (tx) => {
      for (const [key, text] of toSave) await saveConfig(key, text, tx);
    });
    const config = await getConfig();
    ok(res, config);
  });

  /* 原来这里还有「运费价格管理」那几条：/admin/shipping/rates（增删查）、/admin/shipping/client-config（每个客户的单价和「取消低消」）、
     /client/shipping/prices（按客户合并单价，客户端「运费计算器」2026-08-07 下线后只剩员工 / 超管能调，也没人调）。
     2026-06-24 以后就没有地方拿这些价算钱（运费一直是财务系统算）；12-21 老板「还是去掉吧，省得以后误导了」，跟页面上那块一起删了。
     库里 pricing_rules 那张表和旧数据没动（删数据要另外问他）。 */
}
