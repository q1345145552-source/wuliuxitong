/**
 * 2026-09-28 上线前整条分支审查查出来的页面 bug —— 不连库、不起浏览器的回归。
 * 能真跑的都真跑（把仓库里的真函数转译出来调），跑不了的读源码钉住。每条都是「改回去就红」。
 * 后端那几条在 test-branch-review-0928-db.ts；聊天窗口的点击行为在 test-cs-chat-ui-behavior.ts。
 *
 *   V1 员工 / 超管运单列表的筛选（列表搜索和导出弹窗共用）按表上显示的整票数比，不按父单剩余量比
 *   V2 客户批量导入：运输方式没填 / 认不出来标红、不许提交（原来一律悄悄当海运）
 *   V3 整柜询价报价：认「这一次打开的详情」—— 关了 / 换了一张也提示成败、刷新列表；关了又开同一张，旧的保存回来不冲掉新填的
 *   V4 已收货（received）在客户详情、客户导出、超管导出、代理导出里都写中文
 *   V5 运费低消「保存中」真的会显示、按钮会灰（原来那个状态从来没人置成 true）；后端两个一起存
 *   V6 父单轨迹接口查子单派送单明着写 select（上线自检要求；也免得把用不上的列读出来）
 *   V7 日期按北京时间：后端时间是 UTC，直接 .slice(0, 10) 会把北京 0~8 点的记录显示成前一天（2026-09-29 实跑发现：
 *      凌晨 1 点提交的询价列表写 9-28、详情写 9-29）；导出文件名、表单默认日期同理
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import vm from "node:vm";
import ts from "typescript";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
let passed = 0, failed = 0;
function check(name: string, fn: () => void): void {
  try { fn(); passed++; console.log(`✅ ${name}`); }
  catch (e: any) { failed++; console.log(`❌ ${name}\n   ${e?.message ?? e}`); }
}

/** 把一个 .ts / .tsx 模块编译出来直接调（跟 test-shipment-export 同一套办法） */
function loadModule(rel: string): Record<string, any> {
  const filename = join(ROOT, rel);
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const moduleObject = { exports: {} as Record<string, any> };
  vm.runInNewContext("(function(exports,require,module){" + output + "\n})", { console }, { filename })(
    moduleObject.exports, createRequire(filename), moduleObject,
  );
  return moduleObject.exports;
}

/** 从源码里按名字取出一个顶层函数 / 常量声明的原文 */
function topLevelText(rel: string, names: string[]): string {
  const src = ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, rel.endsWith("tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const parts: string[] = [];
  for (const st of src.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && names.includes(st.name.text)) parts.push(st.getText(src));
    if (ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && names.includes(d.name.text))) parts.push(st.getText(src));
  }
  assert.equal(parts.length, names.length, `源码里没找全：${names.join("、")}`);
  return parts.join("\n");
}

check("V1 拆过柜的单（父单剩 30 / 30 kg / 0.3 方，整票 100 / 100 kg / 1 方）：按表上看到的 100 筛得到，按 30 反而筛不到", () => {
  const f = loadModule("apps/web/src/modules/shipment/export-filter.ts");
  const item = {
    trackingNo: "T1", packageCount: 30, weightKg: 30, volumeM3: 0.3,
    totalPackageCount: 100, totalWeightKg: 100, totalVolumeM3: 1, products: [],
  };
  for (const [who, rowFn] of [["员工", f.staffShipmentFilterRow], ["超管", f.adminOrderFilterRow]] as const) {
    const row = rowFn(item);
    assert.equal(row.packageCount, "100", `${who}：件数比的不是整票`);
    assert.equal(row.weightKg, "100", `${who}：重量比的不是整票`);
    assert.equal(row.volumeM3, "1", `${who}：体积比的不是整票`);
    assert.equal(f.matchesShipmentFilter(row, { ...f.EMPTY_SHIPMENT_FILTER, weightKg: "100" }), true, `${who}：按表上的「100」筛不到`);
    assert.equal(f.matchesShipmentFilter(row, { ...f.EMPTY_SHIPMENT_FILTER, weightKg: "30" }), false, `${who}：按父单剩余「30」还筛得到`);
  }
  // 有产品行的：件数按产品行加起来（跟列表那一列同一个函数）
  const withProducts = f.staffShipmentFilterRow({ ...item, products: [{ packageCount: 60 }, { packageCount: 40 }] });
  assert.equal(withProducts.packageCount, "100");
  // 老数据拿不到整票数：照旧退回原字段，不能变成空
  const legacy = f.adminOrderFilterRow({ trackingNo: "T2", packageCount: 8, weightKg: 12.5, volumeM3: 0.2 });
  assert.equal(legacy.packageCount, "8"); assert.equal(legacy.weightKg, "12.5"); assert.equal(legacy.volumeM3, "0.2");
});

check("V2 客户批量导入：运输方式 海运 / 海 / sea / 陆运 / 陆 / land 认得；没填、「空运」「海陆」认不出 → null（标红、不许提交）", () => {
  // 2026-09-29：读表格那段挪到了 modules/client-import/import-rows.ts；提交按钮和预览还在页面里
  const rel = "apps/web/src/modules/client-import/import-rows.ts";
  const page = "apps/web/src/app/client/imports/page.tsx";
  const cargo = loadModule("packages/shared-types/cargo-type.ts");
  const code = topLevelText(rel, ["WAREHOUSE_ZH", "WAREHOUSE_BY_NAME", "readStrictNumber", "isBlankRow", "normalizeRows"]).replace(/^export /gm, "");
  const js = ts.transpileModule(code + "\nmodule.exports = normalizeRows;", { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const sandbox: any = { module: { exports: {} }, parseCargoType: cargo.parseCargoType };
  vm.runInNewContext(js, sandbox);
  const normalizeRows = sandbox.module.exports;
  const row = (tm: string) => ({ "仓库 *": "义乌仓", "品名 *": "鞋", "箱数 *": 2, "运输方式 *（海运/陆运）": tm });
  const cases: Array<[string, string | null]> = [
    ["海运", "sea"], ["海", "sea"], ["SEA", "sea"], [" 陆运 ", "land"], ["陆", "land"], ["land", "land"],
    ["", null], ["空运", null], ["海陆", null], ["陆运/海运", null],
  ];
  for (const [raw, want] of cases) {
    const [r] = normalizeRows([row(raw)]);
    assert.ok(r, `运输方式「${raw}」这一行被悄悄丢掉了（应留在预览里标红）`);
    assert.equal(r.transportMode, want, `运输方式「${raw}」认成了 ${r.transportMode}`);
  }
  const src = read(page);
  assert.match(read(rel), /r\.transportMode === null/, "提交按钮没拦认不出来的运输方式");
  assert.match(src, /\.filter\(\(entry\) => isRowBad\(entry\.row\)\)/, "提交按钮那里没用 isRowBad");
  assert.match(src, /row\.transportMode === null\s*\? \(row\.transportModeRaw \? `「\$\{row\.transportModeRaw\}」认不出来` : "没填"\)/, "预览里没把认不出来的运输方式标出来");
});

check("V3 整柜询价报价（写法钉子；真点的在 test-cs-chat-ui-behavior U8 / U9）：同一张单报价没回来不许再报；刷新现在这一页；详情关了成败照样提示", () => {
  const src = read("apps/web/src/components/client/FclInquiryPanel.tsx");
  const i = src.indexOf("const saveQuote = async () => {");
  const body = src.slice(i, src.indexOf("\n  };", i));
  assert.match(body, /if \(savingQuoteIdsRef\.current\.has\(id\)\) \{ setQuoteMessage\(/, "同一张单上一次报价还没回来，照样能再报");
  assert.match(body, /savingQuoteIdsRef\.current\.add\(id\);/);
  assert.match(body, /finally \{\s*savingQuoteIdsRef\.current\.delete\(id\);/);
  assert.match(body, /const seq = detailSeqRef\.current;/, "报价没记下是哪一次打开的详情");
  // 2026-10-18 小修审查第 1 轮：「现在这一页」= 客户最后要看的那页（wantedPageRef，点翻页那一刻就记），不是屏幕上那页
  assert.match(body, /loadList\(wantedPageRef\.current\);\s*if \(detailSeqRef\.current === seq\) await openDetail\(id\);/, "要刷新「现在这一页」；重新加载详情只在还是同一次打开时做");
  assert.match(body, /if \(detailSeqRef\.current === seq\) setQuoteMessage\(msg\);\s*else props\.onToast\(msg\);/, "详情关了 / 换了，报价失败一声不吭");
  assert.match(src, /listPageRef\.current = listPage;/);
  assert.match(src, /disabled=\{savingQuoteIds\.includes\(detail\.id\)\}/, "按钮没按「这张单在不在保存」变灰");
});

check("V4 已收货（received）写中文：客户详情、客户导出、超管导出、代理导出", () => {
  const client = read("apps/web/src/app/client/page.tsx");
  // 客户导出 2026-10-08 修复第 1 轮改走共用的 prealertApprovalZh（预报单表状态格也用它），到那里去认
  assert.match(client, /审批状态: prealertApprovalZh\(o\.approvalStatus, "-"\),/, "客户导出");
  assert.match(read("apps/web/src/modules/orders/prealert-status.ts"), /received: "已收货"/, "客户导出");
  // 客户「运单查询」的详情正文 2026-10-06 抽到 ShipmentDetailBody（客服对话里点运单卡片也用它），到那里去认
  assert.match(client, /<ShipmentDetailBody item=\{item\}/, "客户详情没用共用的那份正文");
  assert.match(read("apps/web/src/modules/shipment/ShipmentDetailBody.tsx"), /审批状态：<\/span>\{[^\n]*item\.approvalStatus === "received" \? "已收货"/, "客户详情");
  assert.match(read("apps/web/src/app/admin/page.tsx"), /审批状态: [^\n]*o\.approvalStatus === "received" \? "已收货"/, "超管导出");
  assert.match(read("apps/web/src/components/agent/AgentShipments.tsx"), /const APPROVAL_ZH: Record<string, string> = \{[^}]*received: "已收货"/, "代理导出");
});

check("V5 运费低消：点保存后按钮灰、写「保存中…」，结束复原；后端两个值放在一个事务里存", () => {
  const src = read("apps/web/src/components/admin/ShippingConfig.tsx");
  assert.match(src, /disabled=\{props\.configSaving \|\| minSaving\}/);
  assert.match(src, /setMinSaving\(true\);\s*try \{\s*await updateShippingConfig/);
  assert.match(src, /finally \{\s*setMinSaving\(false\);/);
  assert.match(src, /\{props\.configSaving \|\| minSaving \? "保存中…" : "保存配置"\}/);
  const api = read("apps/api/src/modules/shipping-config/routes.ts");
  assert.match(api, /await prisma\.\$transaction\(async \(tx\) => \{\s*for \(const \[key, text\] of toSave\) await saveConfig\(key, text, tx\);/, "两个低消没放进同一个事务");
});

check("V6 父单轨迹查子单派送单：明着写 select，只要派送信息那几列", () => {
  const src = read("apps/api/src/modules/containers/routes.ts");
  const i = src.indexOf("const childLastmileRows = childShipments.length > 0");
  const block = src.slice(i, src.indexOf(": [];", i));
  // 2026-12-24 签收图多张起：父单、子单共用 LASTMILE_TRACK_SELECT，不查图那一列（图走 /client/shipments/sign-photo 单张取）
  assert.match(block, /select: \{ shipmentId: true, \.\.\.LASTMILE_TRACK_SELECT \}/, "子单派送单没有明着写 select");
  const sel = /const LASTMILE_TRACK_SELECT = \{([^}]*)\} as const;/.exec(src);
  assert.ok(sel, "轨迹的派送单 select 常量没了");
  assert.match(sel[1], /id: true, updatedAt: true, carrierName: true, driverName: true, licensePlate: true, phoneNumber: true, status: true/);
  assert.doesNotMatch(sel[1], /signImageBase64/, "轨迹又把签收图那一列查回来了");
});

check("V7 日期按北京时间：助手函数真跑对；网页里不再有「UTC 时间直接切前 10 位」当日期；后端两处默认日期按北京今天", () => {
  const d = loadModule("apps/web/src/modules/shared/beijing-date.ts");
  assert.equal(d.beijingDate("2026-09-28T17:05:00.000Z"), "2026-09-29", "北京 9-29 凌晨 1 点 05 分，应是 9-29");
  assert.equal(d.beijingDate("2026-09-28T15:59:59.000Z"), "2026-09-28", "北京 9-28 晚 23:59，应是 9-28");
  assert.equal(d.beijingDate("2026-09-28T16:00:00.000Z"), "2026-09-29", "北京 9-29 零点整，应是 9-29");
  assert.equal(d.beijingDate("2026-09-28"), "2026-09-28", "本来就是纯日期的不许再换算");
  assert.equal(d.beijingDate(""), ""); assert.equal(d.beijingDate(null), "");
  assert.match(d.beijingToday(), /^\d{4}-\d{2}-\d{2}$/);
  // 扫整个 apps/web/src：时间字段直接切日期、拿 UTC 的今天当日期，一处都不许有
  // （例外：Excel 序号转日期本来就按 UTC 零点算，那两处是对的）
  const { execSync } = require("node:child_process");
  const hits = String(execSync(`grep -rnE "At\\??\\.slice\\(0, 10\\)|new Date\\(\\)\\.toISOString\\(\\)\\.slice\\(0, 10\\)|(loadingDate|departureDate|ata|customsClearedAt)\\.slice\\(0, 10\\)" apps/web/src || true`, { cwd: ROOT }))
    .split("\n").filter(Boolean)
    .filter((l) => !/arrivedAt\.slice\(0, 10\)/.test(l)); // arrivedAt 在这几处是订单的到仓日期（本来就是纯日期字符串）
  assert.deepEqual(hits, [], `还有按 UTC 切日期的地方：\n${hits.join("\n")}`);
  // 后端：没填日期时的默认值按北京今天
  const orders = read("apps/api/src/modules/orders/routes.ts");
  assert.match(orders, /const shipDateText = \(typeof rawShipDate === "string" \? rawShipDate\.trim\(\) : ""\) \|\| new Date\(Date\.now\(\) \+ 8 \* 60 \* 60 \* 1000\)\.toISOString\(\)\.slice\(0, 10\);/);
  const ops = read("apps/api/src/modules/admin-ops/routes.ts");
  assert.match(ops, /effectiveFrom: body\.effectiveFrom\?\.trim\(\) \|\| new Date\(Date\.now\(\) \+ 8 \* 60 \* 60 \* 1000\)\.toISOString\(\)\.slice\(0, 10\),/);
});

console.log(`\n通过 ${passed} / 失败 ${failed}`);
if (failed > 0) process.exit(1);
