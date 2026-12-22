/**
 * 录入「数不太正常」提醒（2026-12-22 老板）—— 不连库的那一半：阈值、指纹、说法、请求体、源码里各入口都接上了。
 * 连库的（真跑各保存接口：409 / 带确认存进去 / 记下谁确认的 / 回滚）见 test-data-sanity-db.ts。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  WAYBILL_SANITY_LIMITS as L,
  containerSanityIssues,
  isSanityConfirmPayload,
  sanityIssueText,
  sanityKey,
  sanityNeedsConfirm,
  waybillSanityIssues,
  SANITY_DIALOG_TEXT,
} from "../packages/shared-types/waybill-sanity";
import { bodyWithSanityAck } from "../apps/web/src/modules/data-sanity/sanity-fetch";

let failures = 0;
let passed = 0;
function test(label: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${label}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${label}\n     ${e instanceof Error ? e.message.split("\n").slice(0, 8).join("\n     ") : String(e)}`);
  }
}
const codes = (issues: ReturnType<typeof waybillSanityIssues>) => issues.map((i) => i.code).sort().join(",");
const src = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

console.log("【阈值：老板 12-22 定的数】");
test("S1 数没变：整票 60 方、比重 1,500 / 20、单件 3,000、柜子 85（跟财务系统2 那边一致，改要两边一起改）", () => {
  assert.equal(L.maxVolumeM3, 60);
  assert.equal(L.maxDensityKgPerM3, 1500);
  assert.equal(L.minDensityKgPerM3, 20);
  assert.equal(L.maxPieceWeightKg, 3000);
  assert.equal(L.maxContainerVolumeM3, 85);
});
test("S2 整票方数：按库里存的 3 位小数判断 —— 60 / 60.0004（存进去是 60.000）不提醒，60.001 提醒、弹框写 60.001", () => {
  assert.deepEqual(waybillSanityIssues({ volumeM3: 60, weightKg: 6000 }), []);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 60.0004, weightKg: 6000 }), []);
  const i = waybillSanityIssues({ volumeM3: 60.001, weightKg: 6000 });
  assert.equal(codes(i), "VOLUME_HIGH");
  assert.equal(i[0].value, 60.001);
  assert.ok(sanityIssueText(i[0], "zh").includes("60.001"), sanityIssueText(i[0], "zh"));
});
test("S3 比重：正好 1,500 / 20 不提醒；超过 / 低于才提醒；重量或方数没填、是 0 都不算", () => {
  assert.deepEqual(waybillSanityIssues({ volumeM3: 2, weightKg: 3000 }), []);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 2, weightKg: 40 }), []);
  assert.equal(codes(waybillSanityIssues({ volumeM3: 2, weightKg: 3001 })), "DENSITY_HIGH");
  assert.equal(codes(waybillSanityIssues({ volumeM3: 2, weightKg: 39 })), "DENSITY_LOW");
  assert.deepEqual(waybillSanityIssues({ volumeM3: null, weightKg: 99999 }), []);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 0, weightKg: 99999 }), []);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 3, weightKg: null }), []);
  // 比重留一位小数判断：0.6 不会被取整成 1；19.96 存成 20.0 不算低；19.94 → 19.9 算低；1500.04 不算高；1500.06 → 1500.1 算高、弹框写 1500.1
  assert.equal(waybillSanityIssues({ volumeM3: 1.641, weightKg: 1 })[0].value, 0.6);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 1, weightKg: 19.96 }), []);
  assert.equal(waybillSanityIssues({ volumeM3: 1, weightKg: 19.94 })[0].value, 19.9);
  assert.deepEqual(waybillSanityIssues({ volumeM3: 1, weightKg: 1500.04 }), []);
  assert.equal(waybillSanityIssues({ volumeM3: 1, weightKg: 1500.06 })[0].value, 1500.1);
  // 刚超出一点的显示判断用的那一位小数（不写成 1,501）；正好半位的不被浮点尾巴吃掉（dsh 第 2 轮）
  assert.equal(waybillSanityIssues({ volumeM3: 1, weightKg: 1500.5 })[0].value, 1500.5);
  assert.equal(waybillSanityIssues({ volumeM3: 13.4, weightKg: 20100.67 })[0]?.value, 1500.1);
  assert.equal(waybillSanityIssues({ volumeM3: 1, weightKg: 1501 })[0].value, 1501);
});
test("S4 单件重量：看产品行的单件重（3000 正好不提醒，3000.4 提醒、弹框写 3000.4、带品名）；件数没填的行也看；没有产品行重量时用整票重量 ÷ 件数", () => {
  assert.deepEqual(waybillSanityIssues({ volumeM3: 3, weightKg: 4000, products: [{ itemName: "焊条", packageCount: 2, weightKg: 3000 }] }).filter((i) => i.code === "PIECE_WEIGHT_HIGH"), []);
  const p = waybillSanityIssues({ volumeM3: 30, weightKg: 6002, products: [{ itemName: "焊条", packageCount: 2, weightKg: 3000.4 }] });
  assert.equal(codes(p), "PIECE_WEIGHT_HIGH");
  assert.equal(p[0].itemName, "焊条");
  assert.equal(p[0].value, 3000.4);
  // 件数没填（到货通知允许先空着）/ 是 0 的行：单件重已经存进去了，照样看（dsh 第 1 轮）
  assert.equal(codes(waybillSanityIssues({ volumeM3: null, weightKg: null, products: [{ itemName: "钢锭", packageCount: null, weightKg: 5000 }] })), "PIECE_WEIGHT_HIGH");
  assert.equal(codes(waybillSanityIssues({ volumeM3: 30, weightKg: 1500, products: [{ itemName: "空", packageCount: 0, weightKg: 9999 }] })), "PIECE_WEIGHT_HIGH");
  // 没有产品行：6001 ÷ 2 = 3000.5 → 提醒
  assert.equal(codes(waybillSanityIssues({ volumeM3: 30, weightKg: 6001, packageCount: 2 })), "PIECE_WEIGHT_HIGH");
  assert.deepEqual(waybillSanityIssues({ volumeM3: 30, weightKg: 6000, packageCount: 2 }), []);
});

console.log("【拿 12-21 那三票真数对一遍】");
test("S5 YW0001826 原来（500 箱 × 2000 公斤、502.15 方）：整票方数 + 比重都提醒", () => {
  const i = waybillSanityIssues({ volumeM3: 502.15, weightKg: 1_000_000, packageCount: 500, products: [{ itemName: "焊条", packageCount: 500, weightKg: 2000 }] });
  assert.equal(codes(i), "DENSITY_HIGH,VOLUME_HIGH");
  assert.equal(i.find((x) => x.code === "VOLUME_HIGH")!.value, 502.15);
  assert.equal(i.find((x) => x.code === "DENSITY_HIGH")!.value, 1991);
});
test("S6 YW0001775 原来（3 托 × 20,000 公斤、3.013 方）：比重 + 单件都提醒；YW0001790 原来（300 × 6000、301.29 方）三条都提醒", () => {
  assert.equal(codes(waybillSanityIssues({ volumeM3: 3.013, weightKg: 60000, products: [{ itemName: "焊条", packageCount: 3, weightKg: 20000 }] })), "DENSITY_HIGH,PIECE_WEIGHT_HIGH");
  assert.equal(codes(waybillSanityIssues({ volumeM3: 301.29, weightKg: 1_800_000, products: [{ itemName: "焊条", packageCount: 300, weightKg: 6000 }] })), "DENSITY_HIGH,PIECE_WEIGHT_HIGH,VOLUME_HIGH");
});
test("S7 改对以后的焊条（5 托 × 2000 公斤、5.022 方）：只剩比重 1,991 那一条（焊条本来就重，老板：提醒就行）", () => {
  const i = waybillSanityIssues({ volumeM3: 5.022, weightKg: 10000, products: [{ itemName: "焊条", packageCount: 5, weightKg: 2000 }] });
  assert.equal(codes(i), "DENSITY_HIGH");
});
test("S8 柜子：85 正好不提醒；SNBU8368894 改之前 533.11 方提醒", () => {
  assert.deepEqual(containerSanityIssues(85), []);
  assert.deepEqual(containerSanityIssues(null), []);
  const c = containerSanityIssues(533.108);
  assert.equal(c[0].code, "CONTAINER_VOLUME_HIGH");
  assert.equal(c[0].value, 533.108);
  assert.deepEqual(containerSanityIssues(85.0004), [], "合计按 3 位小数是 85.000，不提醒");
  assert.equal(containerSanityIssues(85.001)[0].value, 85.001);
});
test("S8b 弹框上写的「现在多少」一定在界限外面（扫一遍界限附近的数，dsh 第 1 轮：原来 60.001 会写成「60 方，正常不超过 60 方」）", () => {
  for (let k = 1; k <= 2000; k++) {
    const e = k / 100000; // 0.00001 ～ 0.02
    for (const i of [
      ...waybillSanityIssues({ volumeM3: 60 + e, weightKg: 1000 }),
      ...waybillSanityIssues({ volumeM3: 1, weightKg: 1500 + e }),
      ...waybillSanityIssues({ volumeM3: 1, weightKg: 20 - e }),
      ...waybillSanityIssues({ volumeM3: 1, weightKg: 100, products: [{ itemName: "x", packageCount: 1, weightKg: 3000 + e }] }),
      ...containerSanityIssues(85 + e),
    ]) {
      if (i.code === "DENSITY_LOW") assert.ok(i.value < i.limit, `${i.code} 写成 ${i.value}，不在界限 ${i.limit} 外面`);
      else assert.ok(i.value > i.limit, `${i.code} 写成 ${i.value}，不在界限 ${i.limit} 外面`);
    }
  }
});

console.log("【指纹和要不要提醒】");
test("S9 指纹跟顺序无关；值变了指纹就变；只改品名不变（品名不进指纹）；空的是空串", () => {
  const a = waybillSanityIssues({ volumeM3: 502.15, weightKg: 1_000_000 });
  assert.equal(sanityKey(a), sanityKey([...a].reverse()));
  assert.notEqual(sanityKey(a), sanityKey(waybillSanityIssues({ volumeM3: 456.5, weightKg: 1_000_000 })));
  const named = (itemName: string) => waybillSanityIssues({ volumeM3: 3, weightKg: 300, products: [{ itemName, packageCount: 1, weightKg: 5000 }] });
  assert.equal(sanityKey(named("焊条")), sanityKey(named("电焊条")));
  assert.equal(sanityKey([]), "");
});
test("S10 新建有问题就提醒；改单时问题跟原来一模一样不提醒（只改备注）；问题变了 / 新冒出来提醒；没问题不提醒", () => {
  const weld = waybillSanityIssues({ volumeM3: 5.022, weightKg: 10000 });
  assert.equal(sanityNeedsConfirm(weld, null), true);
  assert.equal(sanityNeedsConfirm(weld, weld), false);
  assert.equal(sanityNeedsConfirm(weld, waybillSanityIssues({ volumeM3: 502.15, weightKg: 1_000_000 })), true);
  assert.equal(sanityNeedsConfirm([], weld), false);
  assert.equal(sanityNeedsConfirm([], null), false);
});

console.log("【说法：录入员看得懂、中文泰文都有】");
test("S11 每一条中文 / 泰文 / 英文都写清现在多少、正常多少；框上的字三种齐全", () => {
  const all = [
    ...waybillSanityIssues({ volumeM3: 502.15, weightKg: 1_000_000, products: [{ itemName: "焊条", packageCount: 500, weightKg: 4000 }] }),
    ...waybillSanityIssues({ volumeM3: 1.641, weightKg: 1 }),
    ...containerSanityIssues(171.93),
  ];
  assert.equal(new Set(all.map((i) => i.code)).size, 5);
  for (const i of all) {
    for (const lang of ["zh", "th", "en"] as const) {
      const t = sanityIssueText(i, lang);
      assert.ok(t.includes(i.value.toLocaleString("en-US", { maximumFractionDigits: 3 })), `${lang} ${i.code} 没写现在的数：${t}`);
      assert.ok(t.includes(i.limit.toLocaleString("en-US", { maximumFractionDigits: 3 })), `${lang} ${i.code} 没写正常的数：${t}`);
      if (lang === "th") assert.ok(/[\u0E00-\u0E7F]/.test(t), `泰文那句没有泰文：${t}`);
      else if (lang === "zh") assert.ok(/[\u4E00-\u9FFF]/.test(t), `中文那句没有中文：${t}`);
      else assert.ok(!/[\u4E00-\u9FFF\u0E00-\u0E7F]/.test(i.itemName ? t.replace(i.itemName, "") : t), `英文那句混了中文 / 泰文（品名是数据，不算）：${t}`);
    }
  }
  assert.ok(sanityIssueText(all.find((i) => i.code === "PIECE_WEIGHT_HIGH")!, "zh").includes("「焊条」"));
  assert.equal(SANITY_DIALOG_TEXT.zh.confirm, "我核对过，确实是这个数");
  for (const k of ["title", "intro", "confirm", "cancel", "cancelled"] as const) {
    assert.ok(SANITY_DIALOG_TEXT.th[k] && /[\u0E00-\u0E7F]/.test(SANITY_DIALOG_TEXT.th[k]), `泰文框缺 ${k}`);
    assert.ok(SANITY_DIALOG_TEXT.en[k] && !/[\u4E00-\u9FFF\u0E00-\u0E7F]/.test(SANITY_DIALOG_TEXT.en[k]), `英文框缺 ${k} 或混了别的字`);
  }
});
test("S12 后端回包形状认得出：sanityConfirm + 问题 + 指纹；缺一样就不认", () => {
  const issues = waybillSanityIssues({ volumeM3: 70, weightKg: 100 });
  assert.equal(isSanityConfirmPayload({ sanityConfirm: true, sanityIssues: issues, sanityKey: sanityKey(issues) }), true);
  assert.equal(isSanityConfirmPayload({ sanityIssues: issues, sanityKey: "x" }), false);
  assert.equal(isSanityConfirmPayload({ sanityConfirm: true, sanityKey: "x" }), false);
  assert.equal(isSanityConfirmPayload(null), false);
  assert.equal(isSanityConfirmPayload({ prealertMatches: [] }), false);
});
test("S13 重发时请求体只多一个 sanityAck，别的原样；不是 JSON 对象（表单、数组、坏 JSON）不动", () => {
  const sent = JSON.stringify({ orderId: "o1", products: [{ itemName: "焊条", packageCount: 5 }], acknowledgedPrealertIds: ["p1"] });
  const again = JSON.parse(bodyWithSanityAck(sent, "K")!);
  assert.deepEqual(again, { ...JSON.parse(sent), sanityAck: "K" });
  assert.equal(bodyWithSanityAck("[1,2]", "K"), null);
  assert.equal(bodyWithSanityAck("{坏", "K"), null);
  assert.equal(bodyWithSanityAck(undefined, "K"), null);
  assert.equal(bodyWithSanityAck(new URLSearchParams("a=1"), "K"), null);
});

console.log("【源码：每个能改件数 / 尺寸 / 重量 / 方数的保存口子都接上了（拆掉一处就红）】");
const handlerBody = (file: string, route: string): string => {
  const s = src(file);
  const start = s.indexOf(`app.post("${route}"`);
  assert.ok(start >= 0, `${file} 里找不到 ${route}`);
  const next = s.indexOf("\n  app.", start + 10);
  return s.slice(start, next > 0 ? next : undefined);
};
test("S14 各保存接口都调了 checkSanityAck / checkContainerSanity，并且记下确认", () => {
  const cases: Array<[string, string, string]> = [
    ["apps/api/src/modules/orders/routes.ts", "/client/prealerts", "client_prealerts"],
    ["apps/api/src/modules/orders/routes.ts", "/staff/prealerts/receive", "staff_prealerts_receive"],
    ["apps/api/src/modules/orders/routes.ts", "/staff/orders", "staff_orders"],
    ["apps/api/src/modules/orders/routes.ts", "/staff/orders/patch-shipment-bundle", "staff_patch_shipment_bundle"],
    ["apps/api/src/modules/admin/routes.ts", "/admin/orders/update", "admin_orders_update"],
    ["apps/api/src/modules/arrival-notices/routes.ts", "/staff/arrival-notices/save", "arrival_notices_save"],
  ];
  for (const [file, route, source] of cases) {
    const body = handlerBody(file, route);
    assert.ok(/checkSanityAck\(/.test(body), `${route} 没调 checkSanityAck`);
    assert.ok(body.includes(`source: "${source}"`), `${route} 没记确认（source ${source}）`);
  }
  assert.ok(/checkContainerSanity\(/.test(handlerBody("apps/api/src/modules/loading-manifests/routes.ts", "/staff/loading-manifests/add-shipment")), "往柜里加一票没看柜子合计");
  const preload = src("apps/api/src/modules/container-preloads/routes.ts");
  const confirmStart = preload.indexOf("/confirm");
  assert.ok(confirmStart > 0 && preload.indexOf('source: "container_preloads_confirm"', confirmStart) > confirmStart, "预装柜清单确认装柜没看柜子合计");
  // 到货通知转运单也要问（上线前登记、没确认过的老通知；dsh 第 1 轮）
  const convert = handlerBody("apps/api/src/modules/arrival-notices/routes.ts", "/staff/arrival-notices/convert");
  assert.ok(convert.includes('source: "arrival_notices_convert"') && /checkSanityAck\(/.test(convert), "转运单没接提醒");
  assert.ok(convert.indexOf("checkSanityAck(") < convert.indexOf("copyImagesToOrder(") && convert.indexOf("checkSanityAck(") < convert.indexOf("syncToPendingShipment("), "转运单的提醒要在写库、拷照片之前");
});
test("S14b 往柜里加一票：柜子合计那道在装柜记录写完之后、扣货名单之前（扣货试运行日志不跟事务走，dsh 第 1 轮）", () => {
  const lm = src("apps/api/src/modules/loading-manifests/routes.ts");
  const fn = lm.slice(lm.indexOf("export async function loadShipmentIntoContainer"), lm.indexOf("\nexport ", lm.indexOf("export async function loadShipmentIntoContainer") + 10));
  const hook = fn.indexOf("hooks?.afterItemCreated");
  assert.ok(hook > 0, "装柜函数没调钩子");
  assert.ok(hook > fn.indexOf("shipmentContainerItem.create("), "钩子要在装柜记录写完之后");
  assert.ok(hook < fn.indexOf("assertReleasable("), "钩子要在扣货名单之前");
  assert.ok(/afterItemCreated: \(loadedVolumeM3\) => checkContainerSanity\(/.test(handlerBody("apps/api/src/modules/loading-manifests/routes.ts", "/staff/loading-manifests/add-shipment")), "加一票没用钩子看柜子合计");
});
test("S15 最外层出错回包带上 data；全站请求口子和手机 app 请求口子都接了弹框重发", () => {
  assert.ok(/fail\(res, error\.httpStatus, error\.code, error\.message, error\.data\)/.test(src("apps/api/src/server.ts")), "server.ts 业务错误没把 data 带出去");
  const core = src("apps/web/src/services/core-api.ts");
  const fws = core.slice(core.indexOf("export async function fetchWithSession"), core.indexOf("function readTokenExp"));
  assert.ok(fws.includes("handleSanityConfirm(response, init"), "fetchWithSession 没接弹框重发");
  assert.ok(src("apps/web/src/app/m/mobile-api.ts").includes("handleSanityConfirm(response, init"), "手机 app requestMobileApi 没接弹框重发");
});
test("S16 新写的文件里没有看不见 / 认不出的字符（教训 48）", () => {
  const files = [
    "packages/shared-types/waybill-sanity.ts",
    "apps/api/src/modules/core/data-sanity.ts",
    "apps/web/src/modules/data-sanity/confirm-dialog.ts",
    "apps/web/src/modules/data-sanity/sanity-fetch.ts",
    "apps/api/prisma/migrations/20261227_data_sanity_confirmations/migration.sql",
  ];
  for (const f of files) {
    const text = src(f);
    // 格式字符（零宽空格、方向符这类）和不是普通空格的空白
    const bad = [...text].filter((ch) => /[\p{Cf}\p{Co}\p{Cn}]/u.test(ch) || (/\p{Zs}/u.test(ch) && ch !== " "));
    assert.deepEqual(bad.map((c) => c.codePointAt(0)!.toString(16)), [], `${f} 里有看不见的字符`);
  }
});

console.log(`\n${passed} 项通过，${failures} 项没过`);
if (failures > 0) process.exit(1);
