/**
 * 整柜拆柜派送清单导出的自测（不连数据库、不连网络、不写文件）。
 *
 * 为什么要有这个：2026-08-28 老板实测发现「多尺寸的单子，Excel 长宽高三格全是空白」，
 * 而单尺寸的能导出来 —— 这个模块**一个测试都没有**，所以没人发现。
 *
 * 根因链条（三环，缺一环这三列就是空的）：
 *   ① 后端 loading-manifests/routes.ts:397 给每票货的 products 恒定是空数组
 *      （柜内多是分柜子单，展开产品行会把件数重复算回整票）；
 *      —— 2026-10-07 起整张订单都在一票时会带产品行按产品展开，见第 20~24 项；
 *   ② 于是前端只能用**运单级**的长宽高，而后端把一票货里的多个尺寸合并成
 *      「60/50」这种字符串（orders/routes.ts:1657）；
 *   ③ 前端原来「只认数字」，字符串一律丢成 null → 三格空白。
 *
 * 这个脚本只测第 ③ 环（前端这一层是纯计算，测得动）。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
// ⚠️ jszip 只装在 apps/web 下（前端依赖），根目录没有 —— 必须走相对路径引，
// 否则脚本从仓库根目录跑起来会 MODULE_NOT_FOUND。
import JSZip from "../apps/web/node_modules/jszip";
import {
  buildLastmileTemplateWorkbook,
  expandTemplateLines,
  type LastmileExportData,
} from "../apps/web/src/modules/lastmile/exportDispatchWorkbooks";
import { alignedProductDims } from "../apps/api/src/modules/orders/aligned-product-dims";

const failures: string[] = [];
/** 跑了几项（结尾按这个数报，别写死：加了项忘了改数字，报出来的就对不上） */
let ran = 0;
function check(name: string, body: () => void): void {
  ran += 1;
  try {
    body();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").join("\n     ")}`);
  }
}

/** 造一份跟后端 /loading-manifests 返回结构一致的数据（products 为空 = 货拆在几个柜、不展开产品行的那种） */
function buildData(dims: {
  lengthCm: number | string | null;
  widthCm: number | string | null;
  heightCm: number | string | null;
}): LastmileExportData {
  return {
    // ⚠️ scope 必须是 "container"：buildLastmileTemplateWorkbook 靠它决定走整柜模板
    // 还是客户签收模板，不设的话会去客户模板那条路，报「缺少中文或泰文工作表」
    scope: "container",
    containerNo: "CN2026001",
    origin: "义乌",
    destination: "曼谷",
    carrierInfo: "",
    customers: [
      {
        clientId: "TESTCLIENT",
        // 导出类型里已经没有客户名字这一项了（2026-09-19 删掉），这里故意塞一个：
        // 万一后端哪天又把名字发过来，第 18 项要证明生成器也不会把它印到纸上
        clientName: "测试客户",
        contactName: "张三",
        contactPhone: "0800000000",
        address: "曼谷某路 1 号",
        shipments: [
          {
            lastmileOrderId: "lm_1",
            trackingNo: "SZ260801388",
            parentTrackingNo: "",
            itemName: "耳机",
            packageCount: 7,
            packageUnit: "箱",
            weightKg: 88,
            volumeM3: 1.928,
            ...dims,
            remark: "",
            status: "loaded",
            containerNos: ["CN2026001"],
            receiverName: "李四",
            receiverPhone: "0811111111",
            receiverAddress: "曼谷某路 2 号",
            // 不展开产品行时后端给的就是空数组（整张订单的货全在这一票时才会带产品行，见第 20 项起）
            products: [],
          },
        ],
      },
    ],
  } as unknown as LastmileExportData;
}

/** 异步版的 check：真模板那几项要解压 zip */
async function checkAsync(name: string, body: () => Promise<void>): Promise<void> {
  ran += 1;
  try {
    await body();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures.push(name);
    const message = error instanceof Error ? error.message : String(error);
    console.log(`  ❌ ${name}\n     ${message.split("\n").join("\n     ")}`);
  }
}

console.log("整柜拆柜派送清单导出");

check("1) 单一尺寸：长宽高照常带出来（这条本来就是好的，防改坏）", () => {
  const [line] = expandTemplateLines(buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }));
  assert.ok(line, "没生成明细行");
  assert.equal(line.lengthCm, 60, "长不对");
  assert.equal(line.widthCm, 40, "宽不对");
  assert.equal(line.heightCm, 30, "高不对");
});

check("2) 多尺寸「60/50」：不许再变成空白", () => {
  // 三个方向都用互不相同的值，串了一眼就看得出来
  const [line] = expandTemplateLines(
    buildData({ lengthCm: "60/50", widthCm: "40/35", heightCm: "30/25" }),
  );
  assert.ok(line, "没生成明细行");
  assert.equal(line.lengthCm, "60/50", `长被丢掉了（拿到 ${JSON.stringify(line.lengthCm)}）`);
  assert.equal(line.widthCm, "40/35", `宽被丢掉了（拿到 ${JSON.stringify(line.widthCm)}）`);
  assert.equal(line.heightCm, "30/25", `高被丢掉了（拿到 ${JSON.stringify(line.heightCm)}）`);
});

check("3) 多尺寸时方数仍按后端给的实际装柜体积，不拿字符串去算", () => {
  // 「60/50」拿去做乘法会得到 NaN，印在客户签收单上就是一个假数
  const [line] = expandTemplateLines(
    buildData({ lengthCm: "60/50", widthCm: "40/35", heightCm: "30/25" }),
  );
  assert.equal(line.volumeM3, 1.928, `方数不对（拿到 ${line.volumeM3}）`);
  assert.ok(!Number.isNaN(Number(line.volumeM3)), "方数算成了 NaN");
  assert.equal(line.weightKg, 88, `重量不对（拿到 ${line.weightKg}）`);
});

check("4) 没填尺寸时仍然留空，不许印成 0", () => {
  const [line] = expandTemplateLines(buildData({ lengthCm: null, widthCm: null, heightCm: null }));
  assert.equal(line.lengthCm, null, "空尺寸被填成了别的值");
  assert.equal(line.widthCm, null, "空尺寸被填成了别的值");
  assert.equal(line.heightCm, null, "空尺寸被填成了别的值");
});

check("5) 空字符串按「没填」处理，不许写成一个空格子里的空串", () => {
  const [line] = expandTemplateLines(buildData({ lengthCm: "  ", widthCm: "", heightCm: null }));
  assert.equal(line.lengthCm, null, "只有空格的尺寸没当成没填");
  assert.equal(line.widthCm, null, "空串没当成没填");
});


// ══════════════════════════════════════════════════════════════════════
// 下面这几项走**完整链路**：真模板 xlsx → buildLastmileTemplateWorkbook → 解压读 XML。
//
// ⚠️ 上一版是自己造一张最小工作表 XML 喂给内部函数。复核实测证明那样**太干净**：
// 把「写值时保留样式属性」删掉，9 项照样全绿 —— 因为我造的格子本来就没样式。
// 而且那样测不到模板自带的东西（比如 G35/H35/I35 那三个 SUM），
// 正是那三个 SUM 让导出文件里印出了三个 0。
// 现在直接用 apps/web/public/templates 里的真文件，不再为测试导出内部类。
// ══════════════════════════════════════════════════════════════════════

const TEMPLATE = path.join(
  __dirname,
  "..",
  "apps",
  "web",
  "public",
  "templates",
  "lastmile",
  "internal-dispatch-template.xlsx",
);

async function renderRealWorkbook(dims: {
  lengthCm: number | string | null;
  widthCm: number | string | null;
  heightCm: number | string | null;
}): Promise<{ sheet: string; shared: string }> {
  const bytes = await buildLastmileTemplateWorkbook(buildData(dims), fs.readFileSync(TEMPLATE));
  const zip = await JSZip.loadAsync(bytes);
  const sheetName = Object.keys(zip.files).find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n));
  assert.ok(sheetName, `解压后找不到工作表：${Object.keys(zip.files).join(", ")}`);
  const sheet = await zip.file(sheetName)!.async("string");
  const sharedFile = zip.file("xl/sharedStrings.xml");
  const shared = sharedFile ? await sharedFile.async("string") : "";
  return { sheet, shared };
}

/** 把某个格子的 XML 抠出来（非贪婪，否则会一口气吃到下一个 </c>） */
function cellXml(xml: string, ref: string): string {
  const m = xml.match(new RegExp(`<c\\b[^>]*?\\br="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`));
  assert.ok(m, `找不到单元格 ${ref}`);
  return m[0];
}

/** 按共享字符串下标把文字捞出来，确认客户在 Excel 里看到的就是这个 */
function sharedText(shared: string, index: number): string {
  const items = [...shared.matchAll(/<si>\s*<t[^>]*>([\s\S]*?)<\/t>\s*<\/si>/g)].map((m) => m[1]);
  return items[index] ?? "";
}


// ══════════════════════════════════════════════════════════════════════
// 第 20~24 项：按产品展开（2026-10-07，老板：整柜派送清单「没有分详细」）
//   分柜子单只要「整张订单的货全在这一票」，后端就带上产品行 + productLinesKeepTotals，
//   Excel 里一个产品一行。方数/重量只分摊、不重算 —— 加起来必须还是本票的合计。
//   数字取自 TRHU4325852 柜的 YW0001585：镀膜剂 50 箱 + 喷头 4 箱，2.334 方、1140 kg。
// ══════════════════════════════════════════════════════════════════════

function buildSplitWholeData(
  over: Record<string, unknown> = {},
  products?: Array<Record<string, unknown>>,
): LastmileExportData {
  const data = buildData({ lengthCm: "51.5/56.5", widthCm: "34/43", heightCm: "22.5/37.5" }) as any;
  Object.assign(data.customers[0].shipments[0], {
    trackingNo: "YW0001585-1",
    parentTrackingNo: "YW0001585",
    itemName: "镀膜剂 / 喷头",
    packageCount: 54,
    volumeM3: 2.334,
    weightKg: 1140,
    products: products ?? [
      { itemName: "镀膜剂", packageCount: 50, lengthCm: 51.5, widthCm: 34, heightCm: 22.5, weightKg: 22 },
      { itemName: "喷头", packageCount: 4, lengthCm: 56.5, widthCm: 43, heightCm: 37.5, weightKg: 10 },
    ],
    productLinesKeepTotals: true,
    ...over,
  });
  return data as LastmileExportData;
}
/** 按 3 位小数比合计（方数在库里就是 3 位），避免 0.1+0.2 这种浮点尾巴 */
const total3 = (values: Array<number | null>): number => Math.round(values.reduce<number>((sum, v) => sum + (v ?? 0), 0) * 1000) / 1000;

check("20) 整票在一柜的分柜单：一个产品一行，件数/长宽高是产品自己的，方数/重量合计一分不差", () => {
  const lines = expandTemplateLines(buildSplitWholeData());
  assert.deepEqual(lines.map((l) => l.itemName), ["镀膜剂", "喷头"]);
  assert.deepEqual(lines.map((l) => l.packageCount), [50, 4]);
  assert.deepEqual(lines.map((l) => [l.lengthCm, l.widthCm, l.heightCm]), [[51.5, 34, 22.5], [56.5, 43, 37.5]], "长宽高要按产品配好对，不能再是「51.5/56.5」");
  assert.deepEqual(lines.map((l) => l.trackingNo), ["YW0001585-1", "YW0001585-1"]);
  // 方数按各产品「件数×长×宽×高」占比分：镀膜剂 1.969875、喷头 0.364425 → 分 2.334
  assert.deepEqual(lines.map((l) => l.volumeM3), [1.97, 0.364]);
  assert.equal(total3(lines.map((l) => l.volumeM3)), 2.334, "方数合计变了（应是本票的实际装柜体积）");
  // 重量按「件数×单件重」占比分：1100 : 40
  assert.deepEqual(lines.map((l) => l.weightKg), [1100, 40]);
  assert.equal(total3(lines.map((l) => l.weightKg)), 1140, "重量合计变了");
});

check("21) 有产品缺尺寸 / 缺单件重：整票退回按件数分，合计照样不差（除不尽的也不多不少）", () => {
  const lines = expandTemplateLines(buildSplitWholeData({ packageCount: 10, volumeM3: 1.001, weightKg: 10 }, [
    { itemName: "A", packageCount: 3, lengthCm: 40, widthCm: 30, heightCm: 20, weightKg: 1 },
    { itemName: "B", packageCount: 3, lengthCm: null, widthCm: 30, heightCm: 20, weightKg: null },
    { itemName: "C", packageCount: 4, lengthCm: 40, widthCm: 30, heightCm: 20, weightKg: 1 },
  ]));
  // 按件数 3:3:4 分 1.001 → 0.3 / 0.301 / 0.4（累计取整，最后一行不吃全部零头）
  assert.deepEqual(lines.map((l) => l.volumeM3), [0.3, 0.301, 0.4]);
  assert.equal(total3(lines.map((l) => l.volumeM3)), 1.001);
  assert.deepEqual(lines.map((l) => l.weightKg), [3, 3, 4]);
  assert.equal(lines[1].lengthCm, null, "没填的长就是空，不编");
});

check("22) 本票方数/重量本来就没填：展开后每行也留空，不许印成 0", () => {
  const lines = expandTemplateLines(buildSplitWholeData({ volumeM3: null, weightKg: null }));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => l.volumeM3), [null, null]);
  assert.deepEqual(lines.map((l) => l.weightKg), [null, null]);
});

check("23) 不带标记的产品行（没分过柜的整票）照旧按产品行自己算 —— 老路不许被改", () => {
  const lines = expandTemplateLines(buildSplitWholeData({ productLinesKeepTotals: undefined }));
  assert.deepEqual(lines.map((l) => l.volumeM3), [1.969875, 0.364425], "老路的方数是按尺寸重算的");
  assert.deepEqual(lines.map((l) => l.weightKg), [1100, 40]);
});

// ══════════════════════════════════════════════════════════════════════
// 第 10~13 项：复核独立变异实测出来的两块**没有任何测试**的地方
//   · 超过 25 行会走「克隆工作表」那条路 —— 破坏它，9 项全绿
//   · 客户签收模板（中英泰那张）整条路 —— 破坏它，9 项全绿
// ══════════════════════════════════════════════════════════════════════

const CUSTOMER_TEMPLATE = path.join(
  __dirname, "..", "apps", "web", "public", "templates", "lastmile", "customer-receipt-template.xlsx",
);

/**
 * ⚠️ 客户签收模板的 XML 带 `x:` 前缀（`<x:c r="B6">`），整柜模板不带。
 * 生产代码用 xmlPrefix() 处理了这个差异，测试的正则也必须一起兼容 ——
 * 写这两项时我第一版没加，抠出来全是「找不到单元格」，差点当成 bug 报出去。
 */
function cellXmlAnyNs(xml: string, ref: string): string {
  const m = xml.match(
    new RegExp(`<(?:\\w+:)?c\\b[^>]*?\\br="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</(?:\\w+:)?c>)`),
  );
  assert.ok(m, `找不到单元格 ${ref}`);
  return m[0];
}

/**
 * ⚠️ 必须把**每一个** `<si>` 都数上，哪怕它里面是富文本（多个 `<r><t>`）或者是空的。
 * 第一版写成「<si> 后面紧跟 <t>」的整块匹配，富文本那几条被跳过 → 下标整体错位，
 * 抠出来的是别的格子的文字（实测：想读运单号，读到的是地址）。
 * 下标错位是最阴的一种假绿：断言看起来在比对，比的却是另一格。
 */
function sharedTextAnyNs(shared: string, index: number): string {
  const blocks = [...shared.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)].map((m) => m[1]);
  const block = blocks[index];
  if (block === undefined) return "";
  // 富文本会被拆成多段 <t>，拼起来才是客户看到的整句
  return [...block.matchAll(/<(?:\w+:)?t[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((m) => m[1]).join("");
}

/** 从某个格子里读出「客户在 Excel 里看到的东西」——数字格读数，文本格查共享串 */
function cellValue(sheet: string, shared: string, ref: string): string {
  const cell = cellXmlAnyNs(sheet, ref);
  const v = cell.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];
  if (v === undefined) return "";
  return /t="s"/.test(cell) ? sharedTextAnyNs(shared, Number(v)) : v;
}

/**
 * 造 n 票货。
 * ⚠️ 每一票的件数、方数、重量都**互不相同**（件数 = i+1，方数/重量按下标递增）——
 * 拿相同的数造数据，序号错位、页与页串行、合计漏加这些毛病一个都测不出来。
 */
function buildDataWithLines(n: number, over: Partial<Record<string, unknown>> = {}): LastmileExportData {
  const data = buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }) as any;
  const proto = data.customers[0].shipments[0];
  data.customers[0].shipments = Array.from({ length: n }, (_, i) => ({
    ...proto,
    lastmileOrderId: `lm_${i + 1}`,
    trackingNo: `SZ${String(i + 1).padStart(9, "0")}`,
    itemName: `货品${i + 1}`,
    packageCount: i + 1,
    volumeM3: Number((0.1 * (i + 1)).toFixed(3)),
    weightKg: 10 * (i + 1),
  }));
  Object.assign(data, over);
  return data as LastmileExportData;
}

/** 工作表里全部合并区域（A1:B2 这种），按出现顺序 */
function mergeRefs(sheet: string): string[] {
  return [...sheet.matchAll(/<(?:\w+:)?mergeCell\b[^>]*\bref="([^"]+)"/g)].map((m) => m[1]);
}

/** 任意两个合并区域不许重叠（重叠 = Excel 打开报文件损坏） */
function assertNoOverlap(refs: string[]): void {
  const col = (s: string) => s.split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
  const boxes = refs.map((ref) => {
    const m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref);
    assert.ok(m, `认不出合并区域 ${ref}`);
    return { ref, c1: col(m![1]), r1: Number(m![2]), c2: col(m![3]), r2: Number(m![4]) };
  });
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i], b = boxes[j];
      assert.ok(!(a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2), `合并区域重叠：${a.ref} 和 ${b.ref}`);
    }
  }
}

/** 第 style 号单元格样式指向的 <border> 原文（读 styles.xml 的 cellXfs → borderId → borders） */
function borderXmlOf(stylesXml: string, style: number): string {
  // 客户签收单模板的样式表带 x: 前缀（<x:xf>），整柜的不带，两种都要认
  const xfs = [...(/<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml)?.[1] ?? "").matchAll(/<(?:\w+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)].map((m) => m[0]);
  const borders = [...(/<(?:\w+:)?borders\b[^>]*>([\s\S]*?)<\/(?:\w+:)?borders>/.exec(stylesXml)?.[1] ?? "").matchAll(/<(?:\w+:)?border\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?border>)/g)].map((m) => m[0]);
  assert.ok(xfs[style], `样式表里没有第 ${style} 号样式`);
  const border = borders[Number(/\bborderId="(\d+)"/.exec(xfs[style])?.[1] ?? 0)];
  assert.ok(border, `第 ${style} 号样式指向的边框不存在`);
  return border;
}

/** 某一条边的原文（含线型、颜色），没写这条边返回空串 —— 比外圈边框要连线型颜色一起比 */
function borderEdgeXml(stylesXml: string, style: number, edge: "top" | "bottom" | "left" | "right"): string {
  return new RegExp(`<(?:\\w+:)?${edge}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/(?:\\w+:)?${edge}>)`).exec(borderXmlOf(stylesXml, style))?.[0] ?? "";
}

/** 第 style 号单元格样式的四条边有没有画线 */
function cellBorder(stylesXml: string, style: number): { top: boolean; bottom: boolean; left: boolean; right: boolean } {
  const border = borderXmlOf(stylesXml, style);
  const has = (edge: string) => new RegExp(`<(?:\\w+:)?${edge}\\b[^>]*\\bstyle="[^"]+"`).test(border);
  return { top: has("top"), bottom: has("bottom"), left: has("left"), right: has("right") };
}

/** 取某一行的行高（没写 ht 就返回 null） */
function rowHeight(sheet: string, row: number): number | null {
  const rowTag = new RegExp(`<(?:\\w+:)?row\\b[^>]*\\br="${row}"[^>]*>`).exec(sheet);
  if (!rowTag) return null;
  const ht = /\bht="([\d.]+)"/.exec(rowTag[0]);
  return ht ? Number(ht[1]) : null;
}

/**
 * 生产上真实存在的最长品名（14 个产品、116 个字，WD000254 / SZ260702562-1）。
 * 老板 2026-09-11 第三次报「导出的单品类不全」就是这一类 —— 格子里字是全的，
 * 行高写死导致纸上只看得到前两个名字。
 */
const LONG_NAME = "排气管防摔棒 / 160线束夹支架 / 改装手把胶套 / 气门芯盖 / 龙头压码 / 机油滤芯盖放油螺丝 / 车把堵头 / 后备箱储物盒 / 后备箱垫 / 多功能前挂钩+带钩 / 车把挂钩 / 电门锁盖 / 后备箱隔物板 / 包装袋";
const MEDIUM_NAME = "前仓垫 / 反光牌 / 夜间警示灯 / 屏幕膜 / 方向套盘 / 电门锁盖 / 车把组合 / 防摔棒 / 隔音棉";

/** 三票货：一个超长品名、一个中等、一个短的（短的用来盯「没事别改行高」） */
function buildMixedNameData(scope: "customer" | "container"): LastmileExportData {
  const data = buildDataWithLines(3, { scope }) as any;
  data.customers[0].shipments[0].itemName = LONG_NAME;
  data.customers[0].shipments[1].itemName = MEDIUM_NAME;
  data.customers[0].shipments[2].itemName = "导板 / 电链锯条";
  return data as LastmileExportData;
}

async function renderZip(data: LastmileExportData, templatePath: string) {
  const bytes = await buildLastmileTemplateWorkbook(data, fs.readFileSync(templatePath));
  const zip = await JSZip.loadAsync(bytes);
  const sheetOf = async (name: string): Promise<string> => {
    const f = zip.file(`xl/worksheets/${name}.xml`);
    assert.ok(f, `解压后找不到 ${name}.xml，工作表只有：${Object.keys(zip.files).join(", ")}`);
    return f!.async("string");
  };
  const workbook = await zip.file("xl/workbook.xml")!.async("string");
  const sharedFile = zip.file("xl/sharedStrings.xml");
  const shared = sharedFile ? await sharedFile.async("string") : "";
  const sheetNames = [...workbook.matchAll(/<(?:\w+:)?sheet[^>]*\bname="([^"]*)"/g)].map((m) => m[1]);
  const sheetFiles = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  return { zip, sheetOf, shared, sheetNames, sheetFiles };
}

async function main(): Promise<void> {
  await checkAsync("6) 真模板：单一尺寸写成**数字格**，值就是那个数", async () => {
    const { sheet } = await renderRealWorkbook({ lengthCm: 60, widthCm: 40, heightCm: 30 });
    for (const [ref, val] of [["G10", "60"], ["H10", "40"], ["I10", "30"]] as Array<[string, string]>) {
      const cell = cellXml(sheet, ref);
      assert.ok(!/t="s"/.test(cell), `${ref} 被写成了文本格：${cell}`);
      assert.ok(cell.includes(`<v>${val}</v>`), `${ref} 的值不对：${cell}`);
    }
  });

  await checkAsync("7) 真模板：多尺寸写成**文本格**，Excel 里真能读出「60/50」", async () => {
    const { sheet, shared } = await renderRealWorkbook({
      lengthCm: "60/50",
      widthCm: "40/35",
      heightCm: "30/25",
    });
    // 2026-12-04 起多尺寸一种产品占一行（长宽高三格第几行是同一种产品），所以 Excel 里读出来是「60⏎50」
    for (const [ref, text] of [["G10", "60\n50"], ["H10", "40\n35"], ["I10", "30\n25"]] as Array<[string, string]>) {
      const cell = cellXml(sheet, ref);
      assert.ok(/t="s"/.test(cell), `${ref} 不是文本格，字符串塞进数字格会被写成 0：${cell}`);
      const idx = cell.match(/<v>(\d+)<\/v>/)?.[1];
      assert.ok(idx !== undefined, `${ref} 没有共享字符串下标：${cell}`);
      assert.equal(sharedText(shared, Number(idx)), text, `${ref} 在 Excel 里显示的不是「${text}」`);
    }
  });

  await checkAsync("8) 真模板：写值时**保留原有样式**（上一版的假绿就出在这）", async () => {
    // 复核变异：把写值时的样式属性删掉，旧测试照样全绿 —— 因为自造的 fixture 本来就没样式。
    // 真模板的格子是带 s="..." 的，这一项能抓住。
    const { sheet } = await renderRealWorkbook({ lengthCm: 60, widthCm: 40, heightCm: 30 });
    const styled = ["G10", "H10", "I10", "B10", "D10"].filter((ref) => /\bs="\d+"/.test(cellXml(sheet, ref)));
    assert.ok(
      styled.length > 0,
      "写完值之后一个带样式的格子都没有了 —— 样式属性被写值那一步吃掉了，导出文件会掉格式",
    );
  });

  await checkAsync("9) 真模板：长宽高那三个合计格必须被清掉，不能留 SUM", async () => {
    /**
     * 模板自带 G35=SUM(G10:G34) / H35 / I35。多尺寸时长宽高是文本，
     * SUM 对文本求和就是 0 —— 客户签收单上印出三个 0，是实打实的错数。
     * 而且就算全是数字，把各行的长加起来（60+50=110cm）也是个没意义的数。
     */
    const { sheet } = await renderRealWorkbook({ lengthCm: "60/50", widthCm: "40/35", heightCm: "30/25" });
    for (const ref of ["G35", "H35", "I35"]) {
      const cell = cellXml(sheet, ref);
      assert.ok(!/<f>/.test(cell), `${ref} 还留着合计公式：${cell}`);
      assert.ok(!/<v>/.test(cell), `${ref} 还留着一个值：${cell}`);
    }
    // 件数/方数/重量的合计**必须还在**，别把该有的也清了
    assert.ok(cellXml(sheet, "E35").includes("SUM(E10:E34)"), "方数合计公式丢了");
    assert.ok(cellXml(sheet, "F35").includes("SUM(F10:F34)"), "重量合计公式丢了");
    assert.ok(cellXml(sheet, "E35").includes("<v>1.928</v>"), "方数合计被尺寸重算改掉了");
  });

  await checkAsync("10) 超过 25 行：还是一张表，在第 34 行前面加行；合计挪到最后、算全部；每张纸都印表头", async () => {
    /**
     * 2026-12-04 老板：「东一个西一个」—— 原来 26 票就复制出第二张表、两张各自合计，客户 / 司机拿到的是两张单。
     * 现在一个柜只有一张：第 26 票接在第 35 行，合计从第 35 行挪到第 36 行、加的是全部 26 票。
     * 每一行自己的 J:K（电话）、L:M（地址）横向合并，加出来的行也要有，不然那两格是拆开的。
     */
    const { sheetOf, shared, sheetNames, sheetFiles, zip } = await renderZip(buildDataWithLines(26), TEMPLATE);
    assert.equal(sheetFiles.length, 1, `26 票货应该只有 1 张工作表，实际 ${sheetFiles.length} 张`);
    assert.equal(sheetNames.length, 1, `workbook.xml 里应该只登记 1 张表，实际：${sheetNames.join(" | ")}`);
    const sheet = await sheetOf("sheet1");
    assert.equal(cellValue(sheet, shared, "A10"), "TESTCLIENT", "第一行 A 列不是唛头");
    assert.equal(cellValue(sheet, shared, "B10"), "SZ000000001", "第一票运单号不对");
    assert.equal(cellValue(sheet, shared, "B34"), "SZ000000025", "第 25 票运单号不对");
    assert.equal(cellValue(sheet, shared, "B35"), "SZ000000026", "第 26 票没接在第 35 行");
    assert.equal(cellValue(sheet, shared, "A35"), "TESTCLIENT", "加出来那行 A 列不是唛头");
    // 合计挪到第 36 行，公式范围盖住第 10~35 行：0.1+…+2.6 = 35.1 方，10+…+260 = 3510 kg
    assert.ok(cellXmlAnyNs(sheet, "E36").includes("SUM(E10:E35)"), `方数合计公式没跟着改：${cellXmlAnyNs(sheet, "E36")}`);
    assert.ok(cellXmlAnyNs(sheet, "F36").includes("SUM(F10:F35)"), "重量合计公式没跟着改");
    assert.equal(Number(cellValue(sheet, shared, "E36")), 35.1, "方数合计没算全部 26 票");
    assert.equal(Number(cellValue(sheet, shared, "F36")), 3510, "重量合计没算全部 26 票");
    for (const ref of ["G36", "H36", "I36"]) assert.ok(!/<(?:\w+:)?[fv]>/.test(cellXmlAnyNs(sheet, ref)), `${ref}（长宽高合计）又冒出来了`);
    assert.ok(!/<(?:\w+:)?f>/.test(cellXmlAnyNs(sheet, "E35")), "第 35 行变成了明细行，不该还留着合计公式");
    const refs = mergeRefs(sheet);
    for (const ref of ["J34:K34", "L34:M34", "J35:K35", "L35:M35"]) assert.ok(refs.includes(ref), `加行后 ${ref} 没合并`);
    assertNoOverlap(refs);
    assert.equal(rowHeight(sheet, 35), 60, "加出来的行行高不对");
    assert.match(sheet, /<dimension ref="A1:T36"\/>/, "dimension 没跟着加行");
    // 打印标题：货多一张纸印不下时，每张纸顶上都重复第 1~9 行表头
    const workbook = await zip.file("xl/workbook.xml")!.async("string");
    assert.match(workbook, /<definedName name="_xlnm\.Print_Titles" localSheetId="0">[^<]*!\$1:\$9<\/definedName>/, "整柜清单没设打印标题");
  });

  await checkAsync("14) A 列放唛头（表头也要改）、备注格只放真备注", async () => {
    /**
     * 老板 2026-08-29 反馈：「唛头应该是放在序列号那个位置。备注也是有真实的备注信息的。」
     *
     * 原来：A 列写 1、2、3… 序号；N 列写 `唛头：XHH6651；<备注>`。
     * 于是备注这一列常年只看得到「唛头：XHH6651」，
     * 司机真正要看的「周一不收货」这种交代被挤在后面。
     *
     * 现在：A 列 = 唛头（表头 A9 也从「序列号」改成「唛头」），N 列 = 只放真备注。
     */
    const data = buildDataWithLines(2) as any;
    data.customers[0].shipments[0].remark = "周一不收货";
    data.customers[0].shipments[1].remark = "";
    const { sheetOf, shared } = await renderZip(data, TEMPLATE);
    const page = await sheetOf("sheet1");

    assert.equal(cellValue(page, shared, "A9"), "唛头", "表头还写着「序列号」，列名和内容对不上");
    assert.equal(cellValue(page, shared, "A10"), "TESTCLIENT", "A 列没放唛头");
    assert.equal(cellValue(page, shared, "A11"), "TESTCLIENT", "第二行 A 列没放唛头");

    assert.equal(
      cellValue(page, shared, "N10"),
      "周一不收货",
      "备注格不是纯备注 —— 唛头又被拼进去了，司机得从一串系统信息里找交代",
    );
    assert.equal(cellValue(page, shared, "N11"), "", "没有备注的那行不该凭空多出内容");
  });

  await checkAsync("11) 正好 25 行时不许多开一页（边界）", async () => {
    // ⚠️ 只测 26 会漏掉「25 也开了第二页」这种错法：客户会拿到一张全空的第 2 页
    const { sheetFiles } = await renderZip(buildDataWithLines(25), TEMPLATE);
    assert.equal(sheetFiles.length, 1, `25 票货应该只有 1 张工作表，实际 ${sheetFiles.length} 张`);
  });

  await checkAsync("12) 客户签收模板：中文页的明细、序号和三个合计都要对", async () => {
    /**
     * 复核独立变异实测：把客户签收模板那条路破坏掉，**9 项照样全绿** ——
     * 前 9 项走的全是整柜模板（scope: "container"），客户这张一次都没跑过。
     * 这张是**给客户签字的纸质单据**，印错了是拿着错单去要签名。
     */
    const data = buildDataWithLines(3, {
      scope: "customer",
      deliveryDate: "2026-08-29",
      driverName: "王五",
      phoneNumber: "0899999999",
    });
    const { sheetOf, shared } = await renderZip(data, CUSTOMER_TEMPLATE);
    const cn = await sheetOf("sheet1");

    // 三票货的件数是 1 / 2 / 3，方数 0.1 / 0.2 / 0.3，重量 10 / 20 / 30 —— 互不相同
    assert.equal(cellValue(cn, shared, "B6"), "1", "第 1 行序号不对");
    assert.equal(cellValue(cn, shared, "B8"), "3", "第 3 行序号不对");
    assert.equal(cellValue(cn, shared, "C6"), "SZ000000001", "第 1 行运单号不对");
    assert.equal(cellValue(cn, shared, "D6"), "货品1", "第 1 行品名不对");
    assert.equal(cellValue(cn, shared, "E6"), "1", "第 1 行件数不对");
    assert.equal(cellValue(cn, shared, "E8"), "3", "第 3 行件数不对");

    // 合计：件数 1+2+3=6，方数 0.1+0.2+0.3=0.6，重量 10+20+30=60
    assert.equal(cellValue(cn, shared, "E16"), "6", "件数合计不对");
    assert.equal(cellValue(cn, shared, "F16"), "0.6", "方数合计不对");
    assert.equal(cellValue(cn, shared, "G16"), "60", "重量合计不对");
    for (const ref of ["E16", "F16", "G16"]) {
      assert.ok(
        /<(?:\w+:)?f>SUM\(/.test(cellXmlAnyNs(cn, ref)),
        `${ref} 的 SUM 公式没了，客户在 Excel 里改一行数字合计就不会跟着变`,
      );
    }

    // 司机和日期印在单子上（客户是照着这个联系人的）
    assert.equal(cellValue(cn, shared, "G18"), "2026-08-29", "派送日期没印上");
    assert.ok(cellValue(cn, shared, "G19").includes("王五"), "司机信息没印上");
  });

  await checkAsync("13) 客户签收模板：泰文页要清掉预置的 1..20 序号", async () => {
    /**
     * 泰文模板 A8:A27 预置了 1..20。只填 3 票货时，剩下 17 行如果不清，
     * 客户手上那张纸就有 20 个序号、只有 3 行有内容 ——
     * 看起来像「还有 17 件货没写上」。生产代码有这段清理（clearRange），
     * 但一直没有测试守着。
     */
    const data = buildDataWithLines(3, {
      scope: "customer",
      deliveryDate: "2026-08-29",
      driverName: "王五",
      phoneNumber: "0899999999",
    });
    const { sheetOf, shared } = await renderZip(data, CUSTOMER_TEMPLATE);
    const th = await sheetOf("sheet2");

    // 有货的那三行要有内容
    assert.notEqual(cellValue(th, shared, "A8"), "", "泰文页第 1 行是空的");
    // 第 4 行往后（A11 起）必须全空 —— 预置序号被清掉了
    for (const ref of ["A11", "A15", "A27"]) {
      assert.equal(
        cellValue(th, shared, ref),
        "",
        `泰文页 ${ref} 还留着预置序号，客户会以为还有没写上的货`,
      );
    }
  });

  await checkAsync("18) 客户签收单上只印唛头、不印客户名字（这张要交给收货人签字）", async () => {
    /**
     * 2026-09-18 老板：「唛头=账号，客户名字是只有我们内部看的」。
     * 泰文页「ลูกค้า（客户）」那一列原来印的是客户名字（「杨先」这种），
     * 而这张签收单是交给收货人签字的 —— 名字不能出现在往外给的纸上，改印唛头。
     * 夹具里客户名字叫「测试客户」、唛头叫 TESTCLIENT：两页里都不许出现「测试客户」。
     * 「收货人」那格退到客户名字的那条路在后端（已删，test-mark-display 第 10 项盯着），见下面第 19 项。
     */
    const data = buildDataWithLines(2, {
      scope: "customer",
      deliveryDate: "2026-09-18",
      driverName: "王五",
      phoneNumber: "0899999999",
    });
    const { sheetOf, shared } = await renderZip(data, CUSTOMER_TEMPLATE);
    const cn = await sheetOf("sheet1");
    const th = await sheetOf("sheet2");
    assert.equal(cellValue(th, shared, "B8"), "TESTCLIENT", "泰文页「客户」那列没印唛头");
    assert.equal(cellValue(th, shared, "C8"), "TESTCLIENT", "泰文页「唛头」那列被改坏了");
    assert.equal(cellValue(cn, shared, "A6"), "TESTCLIENT", "中文页「唛头」那格被改坏了");
    for (const [page, xml] of [["中文页", cn], ["泰文页", th]] as Array<[string, string]>) {
      for (const ref of ["A6", "B8", "C8", "B9", "C9", "C3"]) {
        assert.notEqual(cellValue(xml, shared, ref), "测试客户", `${page} ${ref} 印了客户名字`);
      }
    }
    assert.ok(!shared.includes("测试客户"), "整张签收单的文字里还有客户名字");
  });

  await checkAsync("19) 客户签收单：泰国收货人和地址簿联系人都没填时，「收货人」那格留空（不印唛头、不印名字）", async () => {
    /**
     * 2026-09-19：后端原来在这种情况下退到客户名字（线上 1651 张订单全都没填泰国收货人，265 张会印出名字）。
     * 现在后端给的收货人就是空的，这一格留给收货人现场写。
     * 这里按后端真实会给的样子造数据：每票的 receiverName 和客户的 contactName 都是空串。
     */
    const data = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-09-19" }) as any;
    data.customers[0].contactName = "";
    for (const s of data.customers[0].shipments) s.receiverName = "";
    const { sheetOf, shared } = await renderZip(data as LastmileExportData, CUSTOMER_TEMPLATE);
    const th = await sheetOf("sheet2");
    assert.equal(cellValue(th, shared, "E31"), "", `泰文页「收货人」没留空，印的是「${cellValue(th, shared, "E31")}」`);
    assert.ok(!shared.includes("测试客户"), "签收单上出现了客户名字");
    assert.ok(!/undefined|null/.test(shared), "签收单上印出了 undefined / null");

    // 反过来：填了泰国收货人就照印，别把正常情况也改成空
    const filled = buildDataWithLines(1, { scope: "customer", deliveryDate: "2026-09-19" }) as any;
    filled.customers[0].contactName = "";
    filled.customers[0].shipments[0].receiverName = "李四";
    const r2 = await renderZip(filled as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(cellValue(await r2.sheetOf("sheet2"), r2.shared, "E31"), "李四", "填了泰国收货人却没印出来");
  });

  await checkAsync("15) 客户签收单：长品名把行高撑开到放得下，短品名行高一个像素不动", async () => {
    const { sheetOf, shared } = await renderZip(buildMixedNameData("customer"), CUSTOMER_TEMPLATE);
    const cn = await sheetOf("sheet1");
    const th = await sheetOf("sheet2");

    // 字必须是全的（这是 2026-09-10 修好的部分，防改坏）
    assert.equal(cellValue(cn, shared, "D6"), LONG_NAME, "中文页第 1 行品名被截断了");
    assert.equal(cellValue(th, shared, "D8"), LONG_NAME, "泰文页第 1 行品名被截断了");

    // 中文页：D 列宽 16.29、模板原行高 35（约 2.6 行）；116 字要 13 行，必须撑开
    const cnLong = rowHeight(cn, 6);
    assert.ok(cnLong != null && cnLong >= 13 * 13.5, `中文页长品名那行没撑开（行高 ${cnLong}，至少要 ${13 * 13.5}）`);
    const cnMedium = rowHeight(cn, 7);
    assert.ok(cnMedium != null && cnMedium >= 6 * 13.5, `中文页中等品名那行没撑开（行高 ${cnMedium}）`);
    assert.equal(rowHeight(cn, 8), 35, "短品名那行的行高被动了，短单子的单据样式不该变");
    for (const row of [9, 15]) {
      assert.equal(rowHeight(cn, row), 35, `中文页空白行 ${row} 的行高被动了`);
    }

    // 泰文页：D 列宽 18、模板原行高 20（约 1.4 行），比中文页更挤
    const thLong = rowHeight(th, 8);
    assert.ok(thLong != null && thLong >= 11 * 13.5, `泰文页长品名那行没撑开（行高 ${thLong}）`);
    assert.equal(rowHeight(th, 10), 20, "泰文页短品名那行的行高被动了");
  });

  await checkAsync("16) 整柜拆柜派送清单：同样按换行行数撑开，短品名保持模板行高 60", async () => {
    const { sheetOf, shared } = await renderZip(buildMixedNameData("container"), TEMPLATE);
    const sheet = await sheetOf("sheet1");
    assert.equal(cellValue(sheet, shared, "C10"), LONG_NAME, "整柜清单第 1 行品名被截断了");
    const long = rowHeight(sheet, 10);
    // C 列宽 25.48、原行高 60（约 4.4 行）；116 字要 8 行
    assert.ok(long != null && long >= 8 * 13.5, `长品名那行没撑开（行高 ${long}）`);
    assert.equal(rowHeight(sheet, 12), 60, "短品名那行的行高被动了");
    assert.equal(rowHeight(sheet, 34), 60, "空白明细行的行高被动了");
  });

  await checkAsync("24) 真模板：整柜清单按产品一行一行写，运单号/唛头写在这票第一行（下面几行合并进来），方数合计还是本票的", async () => {
    const data = buildSplitWholeData() as any;
    // 再放一票不展开的，确认它接在产品行后面、没被挤掉
    data.customers[0].shipments.push({ ...buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }).customers[0].shipments[0] });
    const { sheetOf, shared } = await renderZip(data, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    assert.equal(cellValue(sheet, shared, "C10"), "镀膜剂");
    assert.equal(cellValue(sheet, shared, "C11"), "喷头");
    assert.equal(cellValue(sheet, shared, "C12"), "耳机", "后面那票不展开的被挤掉了");
    // 2026-10-07 起照仓库装柜表：一票的运单号/唛头只写一次，第 11 行并进第 10 行那格（合并见第 25 项）
    assert.equal(cellValue(sheet, shared, "B10"), "YW0001585-1", "这票第一行的运单号丢了");
    assert.equal(cellValue(sheet, shared, "A10"), "TESTCLIENT", "这票第一行的唛头丢了");
    assert.equal(cellValue(sheet, shared, "B11"), "", "被合并的格子里还藏着一份运单号");
    assert.equal(cellValue(sheet, shared, "A11"), "", "被合并的格子里还藏着一份唛头");
    assert.equal(cellValue(sheet, shared, "B12"), "SZ260801388", "下一票的运单号丢了");
    assert.equal(cellValue(sheet, shared, "D10"), "50");
    assert.equal(cellValue(sheet, shared, "D11"), "4");
    assert.equal(cellValue(sheet, shared, "G11"), "56.5", "喷头的长要是它自己的，不是「51.5/56.5」");
    // 第二行的产品列每格都要有（只有唛头/运单号/电话/地址/备注才合并跳过）—— 复核实测：把「高」当成合并列跳过，原来测不出来
    assert.deepEqual(["E11", "F11", "H11", "I11"].map((ref) => cellValue(sheet, shared, ref)), ["0.364", "40", "43", "37.5"], "喷头那行的方数/重量/宽/高缺了");
    assert.equal(cellValue(sheet, shared, "L3"), "2", "总票数按运单号数，展开成几行也还是 2 票");
    assert.equal(cellValue(sheet, shared, "L5"), "61", "总件数 54 + 7");
    assert.equal(Number(cellValue(sheet, shared, "E35")), 4.262, "方数合计应是 2.334 + 1.928");
    assert.equal(Number(cellValue(sheet, shared, "F35")), 1228, "重量合计应是 1140 + 88");
  });

  // ══════════════════════════════════════════════════════════════════════
  // 第 25~29 项：一票几行时照仓库装柜表合并格子、一票不跨页（2026-10-07，老板：「参考一下这个表格的」）
  // ══════════════════════════════════════════════════════════════════════

  await checkAsync("25) 真模板：一票几行时唛头/运单号/电话/地址/备注竖着合并（照仓库装柜表），模板别的合并一个不少、不许重叠", async () => {
    /**
     * 2026-10-07 老板：「参考一下这个表格的」—— 仓库装柜表里一票几个产品时，唛头、运单号竖着合并成一格。
     * 模板每个明细行本来有 J:K（电话）、L:M（地址）两个横向合并，被竖向合并包住的必须删掉，
     * 留着就是重叠合并，Excel 打开报「文件已损坏」—— 这个只有读 XML 才看得出来。
     */
    const data = buildSplitWholeData() as any;
    data.customers[0].shipments[0].remark = "周日不收货";
    data.customers[0].shipments.push({ ...buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }).customers[0].shipments[0] });
    const { sheetOf, shared } = await renderZip(data, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    const original = await (await JSZip.loadAsync(fs.readFileSync(TEMPLATE))).file("xl/worksheets/sheet1.xml")!.async("string");
    const refs = mergeRefs(sheet);
    const templateRefs = mergeRefs(original);

    for (const ref of ["A10:A11", "B10:B11", "J10:K11", "L10:M11", "N10:N11"]) {
      assert.ok(refs.includes(ref), `同一票的 ${ref} 没合并，现有：${refs.filter((r) => /1[01]\b/.test(r)).join(" ")}`);
    }
    for (const ref of ["J10:K10", "J11:K11", "L10:M10", "L11:M11"]) {
      assert.ok(!refs.includes(ref), `${ref} 被新合并包住了却没删 → 合并重叠，Excel 会报文件损坏`);
    }
    for (const ref of ["C10:C11", "D10:D11", "E10:E11", "F10:F11", "G10:G11"]) {
      assert.ok(!refs.includes(ref), `产品自己的列 ${ref} 不该合并`);
    }
    // 只有一行的那票（第 12 行）跟模板一模一样
    for (const ref of ["J12:K12", "L12:M12"]) assert.ok(refs.includes(ref), `一票一行的 ${ref} 被动了`);
    assert.ok(!refs.some((r) => /^[ABN]12:/.test(r)), "一票一行的不该有竖向合并");
    // 模板原有的合并：除了被包住的那 4 个，一个不少
    const removed = templateRefs.filter((r) => !refs.includes(r));
    assert.deepEqual(removed.sort(), ["J10:K10", "J11:K11", "L10:M10", "L11:M11"], `模板合并少了不该少的：${removed.join(" ")}`);
    // 任意两个合并区域不许重叠；count 跟实际条数一致
    assertNoOverlap(refs);
    assert.equal(Number(/<(?:\w+:)?mergeCells\b[^>]*\bcount="(\d+)"/.exec(sheet)?.[1]), refs.length, "mergeCells 的 count 跟实际条数对不上");
    // 值只在这票第一行：电话、地址、备注
    assert.equal(cellValue(sheet, shared, "J10"), "0811111111");
    assert.equal(cellValue(sheet, shared, "L10"), "曼谷某路 2 号");
    assert.equal(cellValue(sheet, shared, "N10"), "周日不收货");
    for (const ref of ["J11", "L11", "N11"]) assert.equal(cellValue(sheet, shared, ref), "", `${ref} 被合并了却还藏着值`);
  });

  await checkAsync("26) 一票几行的落在加出来的行里：还是一张表，这票整块合并，总票数/件数、合计都算全部", async () => {
    /** 24 票各一行 + 第 25 票两行 = 26 行：原来整票挪到第 2 张表，现在接在第 34、35 行 */
    const data = buildDataWithLines(24) as any;
    const split = buildSplitWholeData().customers[0].shipments[0];
    data.customers[0].shipments.push(split);
    const { sheetOf, shared, sheetFiles } = await renderZip(data, TEMPLATE);
    assert.equal(sheetFiles.length, 1, `应该只有 1 张表，实际 ${sheetFiles.length} 张`);
    const sheet = await sheetOf("sheet1");
    assert.equal(cellValue(sheet, shared, "B33"), "SZ000000024");
    assert.equal(cellValue(sheet, shared, "B34"), "YW0001585-1", "两行那票没接在第 34 行");
    assert.equal(cellValue(sheet, shared, "C34"), "镀膜剂");
    assert.equal(cellValue(sheet, shared, "C35"), "喷头", "两行那票的第二行不在加出来的第 35 行");
    assert.ok(mergeRefs(sheet).includes("B34:B35"), "这票两行没合并");
    assertNoOverlap(mergeRefs(sheet));
    assert.equal(cellValue(sheet, shared, "L3"), "25", "总票数不对");
    assert.equal(cellValue(sheet, shared, "L5"), String((24 * 25) / 2 + 54), "总件数不对");
    // 合计：24 票 0.1+…+2.4 = 30 方，加这票 2.334
    assert.equal(Number(cellValue(sheet, shared, "E36")), 32.334, "方数合计没算全部");
  });

  const bigProducts = Array.from({ length: 27 }, (_, i) => ({
    itemName: `配件${i + 1}`, packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 10 + i, weightKg: 1,
  }));

  await checkAsync("27) 一票自己超过 25 行：一张表整票放下、合并成一块；前面有 20 行时大票接着往下排，后面的票接在大票后面", async () => {
    const data = buildSplitWholeData({ packageCount: 27, volumeM3: 0.5, weightKg: 27 }, bigProducts);
    const { sheetOf, shared, sheetFiles } = await renderZip(data, TEMPLATE);
    assert.equal(sheetFiles.length, 1, "一票 27 行也应该只有 1 张表");
    const sheet = await sheetOf("sheet1");
    assert.equal(cellValue(sheet, shared, "C10"), "配件1");
    assert.equal(cellValue(sheet, shared, "C34"), "配件25");
    assert.equal(cellValue(sheet, shared, "C36"), "配件27");
    assert.ok(mergeRefs(sheet).includes("B10:B36"), "27 行没合并成一格");
    assertNoOverlap(mergeRefs(sheet));
    assert.equal(Number(cellValue(sheet, shared, "E37")), 0.5, "合计不等于本票");

    // 前面已经有 20 行：大票接着排在第 30~56 行，尾票在第 57 行，合计第 58 行
    const withHead = buildDataWithLines(20) as any;
    withHead.customers[0].shipments.push(buildSplitWholeData({ packageCount: 27, volumeM3: 0.5, weightKg: 27 }, bigProducts).customers[0].shipments[0]);
    withHead.customers[0].shipments.push({ ...withHead.customers[0].shipments[0], trackingNo: "TAIL0001", itemName: "尾票" });
    const r = await renderZip(withHead, TEMPLATE);
    assert.equal(r.sheetFiles.length, 1, `应该只有 1 张表，实际 ${r.sheetFiles.length} 张`);
    const h = await r.sheetOf("sheet1");
    assert.equal(cellValue(h, r.shared, "C29"), "货品20");
    assert.equal(cellValue(h, r.shared, "C30"), "配件1", "大票没接在第 20 票后面");
    assert.equal(cellValue(h, r.shared, "C56"), "配件27");
    assert.equal(cellValue(h, r.shared, "B57"), "TAIL0001", "大票后面那票没接在尾巴后面");
    assert.ok(mergeRefs(h).includes("B30:B56"), "大票没合并成一格");
    assert.ok(!mergeRefs(h).some((ref) => ref.startsWith("B57:")), "尾票只有一行，不该合并");
    // 合计：0.1+…+2.0 = 21 方 + 大票 0.5 + 尾票 0.1
    assert.equal(Number(cellValue(h, r.shared, "E58")), 21.6, "合计没算全部");
    // 引用的样式必须真的在 styles.xml 里；合并块里面的横线去掉、外圈留着
    const styles = await r.zip.file("xl/styles.xml")!.async("string");
    const xfCount = Number(/<cellXfs\b[^>]*\bcount="(\d+)"/.exec(styles)?.[1]);
    for (const m of h.matchAll(/<c\b[^>]*\bs="(\d+)"/g)) assert.ok(Number(m[1]) < xfCount, `有格子引用了不存在的样式 s=${m[1]}（cellXfs 只有 ${xfCount} 条）`);
    const edgesOn = (ref: string) => cellBorder(styles, Number(/\bs="(\d+)"/.exec(cellXml(h, ref))?.[1] ?? 0));
    assert.deepEqual([edgesOn("B30").top, edgesOn("B30").bottom], [true, false], "大票首行：应留上框、去下框");
    assert.deepEqual([edgesOn("B40").top, edgesOn("B40").bottom], [false, false], "大票中间行：上下框都该去掉");
    assert.deepEqual([edgesOn("B56").top, edgesOn("B56").bottom], [false, true], "大票末行：应去上框、留下框");
    assert.deepEqual([edgesOn("B57").top, edgesOn("B57").bottom], [true, true], "尾票只有一行，框被动了");
  });

  await checkAsync("28) 两个客户的票挨着：各算各的票，不许合并到一起（编号要跨客户连续）", async () => {
    /**
     * 复核实测的回归：要是 shipmentIndex 每个客户从 0 重数，上一个客户最后一票和下一个客户第一票都是 0，
     * 会被当成同一票合并 —— 第二个客户的唛头/运单号/电话/地址整格消失。真柜 TRHU4325852 好几个唛头只有一票，
     * 照这样改坏，第 3 页 7 票被并成一票（件数 14 → 284）。之前的用例全是单客户，抓不到。
     */
    const data = buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }) as any;
    const second = JSON.parse(JSON.stringify(data.customers[0]));
    second.clientId = "SECOND";
    second.shipments = [
      { ...buildSplitWholeData().customers[0].shipments[0], receiverPhone: "0822222222", receiverAddress: "清迈某路 3 号" },
      { ...data.customers[0].shipments[0], trackingNo: "SZ260809999", receiverPhone: "0822222222", receiverAddress: "清迈某路 3 号" },
    ];
    data.customers.push(second);
    const { sheetOf, shared } = await renderZip(data, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    const refs = mergeRefs(sheet);
    assert.equal(cellValue(sheet, shared, "B10"), "SZ260801388");
    assert.equal(cellValue(sheet, shared, "B11"), "YW0001585-1", "第二个客户第一票的运单号被并进上一票了");
    assert.equal(cellValue(sheet, shared, "A11"), "SECOND", "第二个客户的唛头被并进上一票了");
    assert.equal(cellValue(sheet, shared, "J11"), "0822222222", "第二个客户的电话丢了");
    assert.equal(cellValue(sheet, shared, "B13"), "SZ260809999", "第二个客户第二票的运单号丢了");
    assert.ok(refs.includes("B11:B12"), "第二个客户那票两行没合并");
    // 第 10 行那票只有一行：不许有从第 10 行往下跨的合并（模板自己的 J10:K10、L10:M10 横向合并要原样在）
    const spanning = refs.filter((ref) => /^[A-Z]+10:[A-Z]+(\d+)$/.test(ref) && Number(/(\d+)$/.exec(ref)![1]) > 10);
    assert.deepEqual(spanning, [], `第一个客户那票只有一行，却跟下面的票合并了：${spanning.join(" ")}`);
    for (const ref of ["J10:K10", "L10:M10"]) assert.ok(refs.includes(ref), `一票一行的 ${ref} 被动了`);
    assertNoOverlap(refs);
  });

  await checkAsync("29) 模板里有跟同一票合并「交叉」的区域时直接报错，不出一张错乱的表", async () => {
    // 真模板走不到这条路（它的 J:K、L:M 都会被整个包住）；造一个 J10:L10 这种横跨电话和地址两块的合并
    const zipped = await JSZip.loadAsync(fs.readFileSync(TEMPLATE));
    const xml = await zipped.file("xl/worksheets/sheet1.xml")!.async("string");
    zipped.file("xl/worksheets/sheet1.xml", xml.replace('<mergeCell ref="J10:K10"/>', '<mergeCell ref="J10:L10"/>').replace('<mergeCell ref="L10:M10"/>', ""));
    const broken = await zipped.generateAsync({ type: "uint8array" });
    await assert.rejects(buildLastmileTemplateWorkbook(buildSplitWholeData(), broken), /合并区域 J10:L10 跟同一票的合并交叉/);
    // 一票一行的不受影响（不会去碰合并区域），照样能导
    await buildLastmileTemplateWorkbook(buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }), broken);
  });

  await checkAsync("30) 合并块里面不许有横线：合并列的格子去掉块内的上/下边框，产品列行与行之间的线照旧", async () => {
    /**
     * 老板 2026-10-07：「并没有真的实现合并，因为我发现还有一条线」。
     * 模板每个格子四周都是细边框，合并后上一格的下边框、下一格的上边框还留在文件里 ——
     * Excel、苹果预览会藏起来，老板用的看表软件照画，合并格中间一条横线，看着跟没合并一样 —— 所以从样式上真正去掉。
     * 3 个产品的票：第一行去下边框、中间行上下都去、最后一行去上边框；块的外框（第一行上、最后一行下）要留。
     */
    const products = [
      { itemName: "甲", packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 10, weightKg: 1 },
      { itemName: "乙", packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 20, weightKg: 1 },
      { itemName: "丙", packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 30, weightKg: 1 },
    ];
    const data = buildSplitWholeData({ packageCount: 3, volumeM3: 0.006, weightKg: 3 }, products) as any;
    data.customers[0].shipments.push({ ...buildData({ lengthCm: 60, widthCm: 40, heightCm: 30 }).customers[0].shipments[0] });
    const { zip, sheetOf } = await renderZip(data, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    const styles = await zip.file("xl/styles.xml")!.async("string");
    const templateStyles = await (await JSZip.loadAsync(fs.readFileSync(TEMPLATE))).file("xl/styles.xml")!.async("string");
    const edges = (ref: string) => cellBorder(styles, Number(/\bs="(\d+)"/.exec(cellXml(sheet, ref))?.[1] ?? 0));

    for (const column of ["A", "B", "J", "K", "L", "M", "N"]) {
      assert.deepEqual([edges(`${column}10`).top, edges(`${column}10`).bottom], [true, false], `${column}10（块第一行）应留上框、去下框`);
      assert.deepEqual([edges(`${column}11`).top, edges(`${column}11`).bottom], [false, false], `${column}11（块中间行）上下框都该去掉`);
      assert.deepEqual([edges(`${column}12`).top, edges(`${column}12`).bottom], [false, true], `${column}12（块最后一行）应去上框、留下框`);
      // 下一票只有一行：四周的框原样
      assert.deepEqual([edges(`${column}13`).top, edges(`${column}13`).bottom], [true, true], `${column}13（一票一行）的框被动了`);
    }
    // 左右框不受影响（J:K、L:M 中间那条竖线模板里本来就没有，左右两边要在）
    assert.equal(edges("J11").left, true, "电话块左框丢了");
    assert.equal(edges("K11").right, true, "电话块右框丢了");
    // 产品列：行与行之间的线照旧（跟仓库装柜表一样，每个产品一格）
    for (const column of ["C", "D", "E", "F", "G", "H", "I"]) {
      for (const row of [10, 11, 12]) {
        assert.deepEqual([edges(`${column}${row}`).top, edges(`${column}${row}`).bottom], [true, true], `产品列 ${column}${row} 的横线被去掉了`);
      }
    }
    // 样式表只在末尾追加：模板原有的 xf / border 条目一个字不改（单元格按下标引用，改了会连带改掉别处）
    const list = (xml: string, block: string, item: string) => [...(new RegExp(`<${block}\\b[^>]*>([\\s\\S]*?)<\\/${block}>`).exec(xml)?.[1] ?? "")
      .matchAll(new RegExp(`<${item}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${item}>)`, "g"))].map((m) => m[0]);
    for (const [block, item] of [["cellXfs", "xf"], ["borders", "border"]]) {
      const before = list(templateStyles, block, item), after = list(styles, block, item);
      assert.deepEqual(after.slice(0, before.length), before, `${block} 原有条目被改了`);
      assert.ok(after.length > before.length, `${block} 没有追加新条目`);
      assert.equal(Number(new RegExp(`<${block}\\b[^>]*\\bcount="(\\d+)"`).exec(styles)?.[1]), after.length, `${block} 的 count 跟实际条数对不上`);
    }
    assert.equal(styles.replace(/<cellXfs\b[\s\S]*?<\/cellXfs>/, "").replace(/<borders\b[\s\S]*?<\/borders>/, ""),
      templateStyles.replace(/<cellXfs\b[\s\S]*?<\/cellXfs>/, "").replace(/<borders\b[\s\S]*?<\/borders>/, ""), "样式表里 cellXfs / borders 以外的部分被动了");
  });

  await checkAsync("31) 两种单子每个合并区域（表头/标题/签字栏 + 同一票的块）里面都没有边框，外圈和字体对齐等跟模板一样（加了行也一样）；整柜表头补上 C3:C4、C5:C6；有意改的样式只许改那三样", async () => {
    /**
     * 老板 2026-10-07 截图：整柜清单表头「柜号：」「TRHU4325852」「起运地：」中间一条线 ——「这里的也还是不合并状态」。
     * ① 那几格是模板自带的合并（A3:A4、B3:B4、D3:D4…），格子自己四周有边框，他的看表软件把块里面的边也画出来了；
     * ② C3/C4、C5/C6 在模板里根本没合并（第 3~6 行别的列都合并了），那条线 Excel 里也看得见。
     * 接着老板定了客户签收单也「合并去线」。规矩（两种单子、所有页）：合并区域里面的边一律去掉；
     * 朝外的边（连线型颜色）、以及边框/底色以外的一切（字体/对齐/数字格式）跟模板同一格一模一样；
     * 底色整块统一成模板里左上角那格的（跟 Excel 显示一致）；合并区域以外的格子样式不动。
     * 2026-12-04 起：明细装不下往下加行，下面的行整体下挪 —— 比的时候按「模板里对应的那一格」比：明细区照样板行
     * （整柜第 10 行；中文页第一行照第 6 行、其余照第 7 行；泰文页隔行照第 8、9 行），明细区下面的按加了几行往回挪。
     * 有意改的只许这几样：有泰文的格子字体换 Tahoma；整柜明细电话格、备注格、多尺寸长宽高格自动换行；整柜总票数、总件数整数格式。
     */
    const xfList = (xml: string) => [...(/<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(xml)?.[1] ?? "").matchAll(/<(?:\w+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)].map((m) => m[0]);
    const withoutBorderAndFill = (xf: string) => xf.replace(/\s+borderId="\d+"/, "").replace(/\s+applyBorder="[^"]*"/, "").replace(/\s+fillId="\d+"/, "").replace(/\s+applyFill="[^"]*"/, "");
    const fillOf = (xf: string | undefined) => Number(/\bfillId="(\d+)"/.exec(xf ?? "")?.[1] ?? 0);
    const styleOf = (xml: string, ref: string) => {
      const m = new RegExp(`<(?:\\w+:)?c\\b[^>]*?\\br="${ref}"[^>]*?(?:\\/>|>)`).exec(xml);
      return m ? Number(/\bs="(\d+)"/.exec(m[0])?.[1] ?? 0) : null;
    };
    const col = (s: string) => s.split("").reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0);
    const name = (c: number) => { let s = ""; while (c > 0) { c -= 1; s = String.fromCharCode(65 + (c % 26)) + s; c = Math.floor(c / 26); } return s; };
    const box = (ref: string) => { const [, c1, r1, c2, r2] = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(ref)!; return [col(c1), Number(r1), col(c2), Number(r2)]; };
    const fontList = (xml: string) => [...(/<(?:\w+:)?fonts\b[^>]*>([\s\S]*?)<\/(?:\w+:)?fonts>/.exec(xml)?.[1] ?? "").matchAll(/<(?:\w+:)?font\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?font>)/g)].map((m) => m[0]);
    const fontNameOf = (fonts: string[], xf: string | undefined) => /<(?:\w+:)?name\b[^>]*\bval="([^"]*)"/.exec(fonts[Number(/\bfontId="(\d+)"/.exec(xf ?? "")?.[1] ?? 0)] ?? "")?.[1] ?? "";
    type Allow = { font?: boolean; wrap?: boolean; numFmt?: boolean };
    /** 去掉边框、底色，再去掉这一格允许改的那几样，剩下的（字体、对齐、数字格式……）必须跟模板一字不差 */
    const comparable = (xf: string, allow: Allow) => {
      let x = withoutBorderAndFill(xf);
      if (allow.font) x = x.replace(/\s+fontId="\d+"/, "").replace(/\s+applyFont="[^"]*"/, "");
      if (allow.wrap) x = x.replace(/\s+wrapText="[^"]*"/, "").replace(/\s+applyAlignment="[^"]*"/, "").replace(/<(?:\w+:)?alignment\s*\/>/, "").replace(/<((?:\w+:)?xf\b[^>]*?)\s*><\/(?:\w+:)?xf>/, "<$1/>");
      if (allow.numFmt) x = x.replace(/\s+numFmtId="\d+"/, "").replace(/\s+applyNumberFormat="[^"]*"/, "");
      return x;
    };
    /** 每种表的明细区：模板第 first~last 行，样板行（明细格子样式照哪一行） */
    const LAYOUT = {
      internal: { first: 10, last: 34, pattern: (_row: number) => 10 },
      cn: { first: 6, last: 15, pattern: (row: number) => (row === 6 ? 6 : 7) },
      th: { first: 8, last: 27, pattern: (row: number) => 8 + ((row - 8) % 2) },
    } as const;

    const customerSplit = (() => {
      const d = buildDataWithLines(8, { scope: "customer", deliveryDate: "2026-10-07" }) as any;
      // 备注要有字：「新加的共享字符串都得有格子引用」这条检查只有真写了字才查得出「写了又清掉」（复核实测）
      d.customers[0].shipments.push({ ...buildSplitWholeData().customers[0].shipments[0], remark: "易碎" }, { ...buildSplitWholeData().customers[0].shipments[0], remark: "轻放" });
      return d as LastmileExportData;
    })();
    // 有泰文的数据（地址、备注）+ 长电话：管「有泰文的格子换 Tahoma」「电话格自动换行」只改这几样
    const withThai = (d: any) => {
      for (const c of d.customers) for (const sh of c.shipments) Object.assign(sh, { receiverAddress: "บริษัท วายวายนา 10/30 ม.2 สมุทรปราการ 10570", receiverPhone: "063-2125258，063-0026795", remark: "โทรนัดก่อนส่ง" });
      return d as LastmileExportData;
    };
    const scenarios: Array<[string, LastmileExportData, string]> = [
      ["整柜一票一行", buildDataWithLines(3), TEMPLATE],
      ["整柜一票多行、加行", (() => {
        const d = buildDataWithLines(24) as any;
        d.customers[0].shipments.push(buildSplitWholeData().customers[0].shipments[0]);
        return d as LastmileExportData;
      })(), TEMPLATE],
      ["整柜一票超过 25 行", buildSplitWholeData({ packageCount: 27, volumeM3: 0.5, weightKg: 27 }, bigProducts), TEMPLATE],
      ["整柜泰文地址、长电话、加行", withThai(buildDataWithLines(30)), TEMPLATE],
      ["客户签收单一票一行、加行", buildDataWithLines(12, { scope: "customer", deliveryDate: "2026-10-07" }), CUSTOMER_TEMPLATE],
      ["客户签收单一票多行、加行", customerSplit, CUSTOMER_TEMPLATE],
      ["客户签收单泰文地址、泰文页也加行", withThai(buildDataWithLines(23, { scope: "customer", deliveryDate: "2026-10-07" })), CUSTOMER_TEMPLATE],
    ];
    for (const [label, data, templatePath] of scenarios) {
      const isContainer = templatePath === TEMPLATE;
      const templateZip = await JSZip.loadAsync(fs.readFileSync(templatePath));
      const templateStyles = await templateZip.file("xl/styles.xml")!.async("string");
      const templateXfs = xfList(templateStyles);
      const templateFonts = fontList(templateStyles);
      const { zip, sheetFiles, shared } = await renderZip(data, templatePath);
      const styles = await zip.file("xl/styles.xml")!.async("string");
      const xfs = xfList(styles);
      const fonts = fontList(styles);
      // 这几个场景都只有一个收货地址：整柜只有 sheet1；签收单 sheet1 中文、sheet2 泰文
      const lineCount = expandTemplateLines(data).length;
      let checkedMerges = 0;
      for (const file of sheetFiles) {
        const sheet = await zip.file(file)!.async("string");
        const n = Number(/sheet(\d+)\.xml$/.exec(file)![1]);
        const kind = isContainer ? "internal" : (n === 1 ? "cn" : "th");
        const layout = LAYOUT[kind];
        const extra = Math.max(0, lineCount - (layout.last - layout.first + 1));
        const templateRowOf = (row: number) => (row < layout.first ? row : row <= layout.last + extra ? layout.pattern(row) : row - extra);
        const templateRefOf = (ref: string) => { const [, c, r] = /^([A-Z]+)(\d+)$/.exec(ref)!; return `${c}${templateRowOf(Number(r))}`; };
        const templateSheet = await templateZip.file(`xl/worksheets/sheet${isContainer ? 1 : (n === 1 ? 1 : 2)}.xml`)!.async("string");
        /** 这一格允许改哪几样；允许改的同时要真改对（泰文格子必须是 Tahoma、电话格必须换行、总票数总件数必须整数） */
        const allowFor = (ref: string, s: number): Allow => {
          const [, c, r] = /^([A-Z]+)(\d+)$/.exec(ref)!;
          const allow: Allow = {};
          if (/[\u0E00-\u0E7F]/.test(cellValue(sheet, shared, ref))) {
            assert.equal(fontNameOf(fonts, xfs[s]), "Tahoma", `${label} ${file} ${ref} 有泰文却不是 Tahoma（微软雅黑里没有泰文字，老板的看表软件会把字拆散）`);
            allow.font = true;
          }
          if (kind === "internal" && (c === "J" || c === "N") && Number(r) >= layout.first && Number(r) <= layout.last + extra) {
            assert.match(xfs[s], /\bwrapText="1"/, `${label} ${file} ${ref} ${c === "J" ? "电话" : "备注"}格没开自动换行`);
            allow.wrap = true;
          }
          // 多尺寸的长宽高一种产品占一行，格子要开自动换行
          if (kind === "internal" && ["G", "H", "I"].includes(c) && cellValue(sheet, shared, ref).includes("\n")) {
            assert.match(xfs[s], /\bwrapText="1"/, `${label} ${file} ${ref} 多尺寸格没开自动换行`);
            allow.wrap = true;
          }
          if (kind === "internal" && (ref === "L3" || ref === "L5")) {
            assert.match(xfs[s], /\bnumFmtId="1"/, `${label} ${file} ${ref} 不是整数格式`);
            allow.numFmt = true;
          }
          return allow;
        };
        for (const m of sheet.matchAll(/<(?:\w+:)?c\b[^>]*\bs="(\d+)"/g)) assert.ok(Number(m[1]) < xfs.length, `${label} ${file} 有格子引用不存在的样式 s=${m[1]}`);
        const refs = mergeRefs(sheet);
        if (isContainer) for (const ref of ["C3:C4", "C5:C6"]) assert.ok(refs.includes(ref), `${label} ${file} 表头 ${ref} 没合并`);
        for (const ref of refs) {
          const [c1, r1, c2, r2] = box(ref);
          checkedMerges += 1;
          // 合并格的底色跟左上角那格走（Excel 显示合并格就用左上角那格）：取模板里那格的底色；
          // 导出后左上角那格不存在（签收单 A55 / A64 那句回传话是按老板要求整格删掉的）= 没有底色
          const topLeftTemplateStyle = styleOf(templateSheet, templateRefOf(`${name(c1)}${r1}`));
          const wantFill = topLeftTemplateStyle === null || styleOf(sheet, `${name(c1)}${r1}`) === null ? 0 : fillOf(templateXfs[topLeftTemplateStyle]);
          for (let r = r1; r <= r2; r += 1) {
            for (let c = c1; c <= c2; c += 1) {
              const cellRef = `${name(c)}${r}`;
              const s = styleOf(sheet, cellRef);
              const t = styleOf(templateSheet, templateRefOf(cellRef));
              const where = `${label} ${file} 合并区域 ${ref} 的 ${cellRef}`;
              if (isContainer) assert.ok(s !== null && t !== null, `${where} 这一格不见了`); // 整柜模板合并区域里每格都写着 <c>
              // 带底色的合并（如签收单深红底白字的「重要声明」横幅）：模板缺的格子要补上，不然逐格画的软件只涂得到 A 那一格
              if (wantFill !== 0) assert.ok(s !== null, `${where} 带底色的合并区域缺格子，整条横幅涂不满`);
              if (s === null) continue; // 没底色的合并里缺的格子（签收单模板是稀疏写法；A55/A64 是导出时故意删的）不用补
              if (fillOf(xfs[s]) !== (t === null ? 0 : fillOf(templateXfs[t]))) {
                assert.match(xfs[s], /\bapplyFill="1"/, `${where} 底色换了却没标 applyFill="1"，严格按规范的软件会不上底色`);
              }
              if (t === null) {
                // 导出补上的格子：Excel 里那里本来没有格子、没有边 —— 只带底色，不带任何边框
                const added = cellBorder(styles, s);
                assert.deepEqual([added.top, added.bottom, added.left, added.right], [false, false, false, false], `${where} 补上的格子不该带边框`);
                assert.equal(fillOf(xfs[s]), wantFill, `${where} 补上的格子底色跟左上角不一样`);
                continue;
              }
              // 边框、底色以外的样式（字体、对齐、数字格式…）跟模板对应那一格一字不差（有意改的那三样除外） —— 复核实测：克隆时丢了字体/对齐，之前的测试全绿
              const allow = allowFor(cellRef, s);
              assert.equal(comparable(xfs[s], allow), comparable(templateXfs[t], allow), `${where} 除边框、底色外的样式被改了`);
              // 底色整块一样（泰文签收单明细隔行浅蓝，不统一的话逐格画的软件里合并格中间一道深浅交界 —— 复核指出）
              assert.equal(fillOf(xfs[s]), wantFill, `${where} 底色跟这块合并格左上角不一样`);
              const got = cellBorder(styles, s);
              // 外圈的边连线型、颜色一起比原文（只比「有没有线」的话，细线被改成粗线 / 换了颜色也抓不到）
              const outer = (edge: "top" | "bottom" | "left" | "right", side: string) =>
                assert.equal(borderEdgeXml(styles, s, edge).replace(/\s+\/>/g, "/>"), borderEdgeXml(templateStyles, t, edge).replace(/\s+\/>/g, "/>"), `${where} 外圈${side}边框跟模板不一样`);
              if (r > r1) assert.equal(got.top, false, `${where} 里面还有上边框（一条横线）`);
              else outer("top", "上");
              if (r < r2) assert.equal(got.bottom, false, `${where} 里面还有下边框（一条横线）`);
              else outer("bottom", "下");
              if (c > c1) assert.equal(got.left, false, `${where} 里面还有左边框（一条竖线）`);
              else outer("left", "左");
              if (c < c2) assert.equal(got.right, false, `${where} 里面还有右边框（一条竖线）`);
              else outer("right", "右");
            }
          }
        }
        // 不在任何合并区域里的格子：样式跟模板对应那一格一样（写值不改样式；有意改的那三样除外）
        const inMerge = (cellRef: string) => {
          const [, cs, rs] = /^([A-Z]+)(\d+)$/.exec(cellRef)!;
          return refs.some((ref) => { const [c1, r1, c2, r2] = box(ref); return c1 <= col(cs) && col(cs) <= c2 && r1 <= Number(rs) && Number(rs) <= r2; });
        };
        let checkedCells = 0;
        for (const m of sheet.matchAll(/<(?:\w+:)?c\b[^>]*?\br="([A-Z]+\d+)"/g)) {
          if (inMerge(m[1])) continue;
          const got = styleOf(sheet, m[1]);
          const want = styleOf(templateSheet, templateRefOf(m[1]));
          if (got === null || want === null) continue;
          checkedCells += 1;
          const allow = allowFor(m[1], got);
          assert.equal(comparable(xfs[got], allow), comparable(templateXfs[want], allow), `${label} ${file} 合并区域以外的 ${m[1]} 样式被改了（对照模板 ${templateRefOf(m[1])}）`);
          if (!allow.font && !allow.wrap && !allow.numFmt) assert.equal(fontNameOf(fonts, xfs[got]), fontNameOf(templateFonts, templateXfs[want]), `${label} ${file} ${m[1]} 没有泰文却换了字体`);
        }
        assert.ok(checkedCells > 50, `${label} ${file} 只核了 ${checkedCells} 个合并区域以外的格子`);
      }
      // 门槛是「模板的合并确实读到了」：一票 27 行合成一大块时整张表 29 个合并区域（原来拆两张表时多一些）
      assert.ok(checkedMerges > 20, `${label} 只查到 ${checkedMerges} 个合并区域，模板的合并没读到`);
      // 导出新加进共享字符串表的每一条都得有格子在用：合并块下面几行不写（而不是写了再清），清掉的字会成为没人引用的垃圾
      const sharedXml = await zip.file("xl/sharedStrings.xml")!.async("string");
      const templateShared = await templateZip.file("xl/sharedStrings.xml")!.async("string");
      const siCount = (xml: string) => (xml.match(/<(?:\w+:)?si\b/g) ?? []).length;
      const used = new Set<number>();
      for (const file of sheetFiles) {
        const xml = await zip.file(file)!.async("string");
        for (const m of xml.matchAll(/<(?:\w+:)?c\b[^>]*\bt="s"[^>]*>\s*<(?:\w+:)?v>(\d+)<\/(?:\w+:)?v>/g)) used.add(Number(m[1]));
      }
      const unused = [];
      for (let i = siCount(templateShared); i < siCount(sharedXml); i += 1) if (!used.has(i)) unused.push(i);
      assert.deepEqual(unused, [], `${label} 共享字符串表里有导出新加、却没有格子引用的条目（写了又清掉了？）`);
    }

    // 截图里那几格点名查一下：整柜表头 A3:A4（柜号）、B3:B4（柜号值）、C3:C4（原来没合并）、A1:N2（标题）
    const { zip, sheetOf } = await renderZip(buildDataWithLines(1), TEMPLATE);
    const sheet = await sheetOf("sheet1");
    const styles = await zip.file("xl/styles.xml")!.async("string");
    const edgesOf = (ref: string) => cellBorder(styles, Number(/\bs="(\d+)"/.exec(cellXml(sheet, ref))?.[1] ?? 0));
    for (const ref of ["A3", "B3", "C3", "C5"]) assert.equal(edgesOf(ref).bottom, false, `${ref}（表头合并格上半）还有下边框`);
    for (const ref of ["A4", "B4", "C4", "C6"]) assert.equal(edgesOf(ref).top, false, `${ref}（表头合并格下半）还有上边框`);
    assert.equal(edgesOf("C1").bottom, false, "标题 A1:N2 中间还有横线");
  });

  await checkAsync("33) 客户签收单：一个收货地址中文、泰文各一张，货多往下加行；同一票几行合并、序号按票编；多个地址时中文全在前、泰文全在后", async () => {
    /**
     * 2026-12-04 老板：「东一个西一个」—— 原来中文页一张 10 行装满就复制一张，排成中文、泰文、中文、泰文，合计各算各的。
     * 数据：7 票各一行 + 两票各两个产品（镀膜剂 / 喷头）共 11 行。中文页模板 10 行 → 加 1 行，合计挪到第 17 行；
     * 泰文页模板 20 行放得下，不加行。中文页合并 B 序号、C 单号、H 备注；泰文页合并 A 序号、B 客户、C 唛头、I 备注（2026-10-07）。
     */
    const d = buildDataWithLines(7, { scope: "customer", deliveryDate: "2026-10-07", driverName: "王五", phoneNumber: "0899999999" }) as any;
    const split = buildSplitWholeData().customers[0].shipments[0];
    d.customers[0].shipments.push({ ...split, remark: "易碎" }, { ...split, trackingNo: "YW0001601-1", remark: "" });
    const { sheetOf, shared, sheetFiles, sheetNames, zip } = await renderZip(d as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(sheetFiles.length, 2, `一个收货地址应该只有中文、泰文各 1 张，实际 ${sheetFiles.length} 张`);
    assert.deepEqual(sheetNames, ["到货通知签收单(中文)", "到货通知签收单(泰语)"], "表名或顺序不对");
    const [cn, th] = [await sheetOf("sheet1"), await sheetOf("sheet2")];

    // 中文页：第 8 票占第 13~14 行，第 9 票占第 15~16 行（第 16 行是加出来的）
    assert.equal(cellValue(cn, shared, "B12"), "7");
    assert.equal(cellValue(cn, shared, "B13"), "8", "序号要按票编：第 8 票");
    assert.equal(cellValue(cn, shared, "C13"), "YW0001585-1");
    assert.equal(cellValue(cn, shared, "H13"), "易碎");
    assert.equal(cellValue(cn, shared, "D13"), "镀膜剂");
    assert.equal(cellValue(cn, shared, "D14"), "喷头");
    // 第二行的产品列每格都要有 —— 复核实测：把体积当成合并列跳过，原来测不出来
    assert.deepEqual(["E14", "F14", "G14"].map((ref) => cellValue(cn, shared, ref)), ["4", "0.364", "40"], "中文页喷头那行的件数/体积/重量缺了");
    for (const ref of ["B14", "C14", "H14"]) assert.equal(cellValue(cn, shared, ref), "", `中文页 ${ref} 被合并了却还藏着值`);
    for (const ref of ["B13:B14", "C13:C14", "H13:H14", "B15:B16", "C15:C16"]) assert.ok(mergeRefs(cn).includes(ref), `中文页同一票 ${ref} 没合并`);
    for (const ref of ["D13:D14", "E13:E14", "F13:F14", "G13:G14"]) assert.ok(!mergeRefs(cn).includes(ref), `中文页产品列 ${ref} 不该合并`);
    assert.equal(cellValue(cn, shared, "B15"), "9", "第 9 票序号不对");
    assert.equal(cellValue(cn, shared, "C15"), "YW0001601-1");
    assert.equal(cellValue(cn, shared, "D16"), "喷头", "第 9 票第二行不在加出来的第 16 行");
    assert.ok(mergeRefs(cn).includes("A6:A16"), "唛头那一列没跟着加的行合并到底");
    assertNoOverlap(mergeRefs(cn));
    // 合计在第 17 行，算全部 9 票：1+…+7 = 28 件 + 54 + 54
    assert.ok(cellXmlAnyNs(cn, "E17").includes("SUM(E6:E16)"), "中文页件数合计公式没盖住加出来的行");
    assert.equal(cellValue(cn, shared, "E17"), String(28 + 54 + 54), "中文页件数合计不对");
    for (const ref of ["F17", "G17"]) assert.ok(/<(?:\w+:)?f>SUM\(/.test(cellXmlAnyNs(cn, ref)), `中文页 ${ref} 的合计公式丢了`);
    // 签字栏、免责声明整块往下挪了 1 行
    assert.equal(cellValue(cn, shared, "G19"), "2026-10-07", "派送日期没跟着签字栏挪到第 19 行");
    assert.ok(cellValue(cn, shared, "G20").includes("王五"), "司机没跟着挪到第 20 行");
    assert.ok(cellValue(cn, shared, "A22").includes("重要声明"), "免责声明的横幅没跟着往下挪");

    // 泰文页：20 行放得下，不加行，第 8 票第 15~16 行、第 9 票第 17~18 行，合计还在第 28 行
    assert.equal(cellValue(th, shared, "A15"), "8");
    assert.equal(cellValue(th, shared, "B15"), "TESTCLIENT");
    assert.equal(cellValue(th, shared, "C15"), "TESTCLIENT");
    assert.equal(cellValue(th, shared, "I15"), "易碎");
    for (const ref of ["A16", "B16", "C16", "I16"]) assert.equal(cellValue(th, shared, ref), "", `泰文页 ${ref} 被合并了却还藏着值`);
    assert.deepEqual(["D16", "E16", "F16", "G16"].map((ref) => cellValue(th, shared, ref)), ["喷头", "4", "0.364", "40"], "泰文页喷头那行的品名/件数/体积/重量缺了");
    for (const ref of ["A15:A16", "B15:B16", "C15:C16", "I15:I16", "A17:A18"]) assert.ok(mergeRefs(th).includes(ref), `泰文页同一票 ${ref} 没合并`);
    for (const ref of ["H15:H16", "J15:J16", "D15:D16"]) assert.ok(!mergeRefs(th).includes(ref), `泰文页 ${ref}（每行手写/打勾或产品列）不该合并`);
    assert.equal(cellValue(th, shared, "A17"), "9");
    assertNoOverlap(mergeRefs(th));
    assert.equal(cellValue(th, shared, "E28"), String(28 + 54 + 54), "泰文页件数合计不对");
    // 泰文页体积、重量合计也是活公式（2026-12-04；原来写死成数值，改了明细不跟着变）
    assert.ok(cellXmlAnyNs(th, "F28").includes("SUM(F8:F27)"), "泰文页体积合计不是公式");
    assert.ok(cellXmlAnyNs(th, "G28").includes("SUM(G8:G27)"), "泰文页重量合计不是公式");
    // 打印标题：中文页第 1~5 行、泰文页第 1~7 行
    const workbook = await zip.file("xl/workbook.xml")!.async("string");
    assert.match(workbook, /<x:definedName name="_xlnm\.Print_Titles" localSheetId="0">&apos;到货通知签收单\(中文\)&apos;!\$1:\$5<\/x:definedName>/, "中文页没设打印标题");
    assert.match(workbook, /<x:definedName name="_xlnm\.Print_Titles" localSheetId="1">&apos;到货通知签收单\(泰语\)&apos;!\$1:\$7<\/x:definedName>/, "泰文页没设打印标题");

    // 多个收货地址：一个地址一张，中文全在前、泰文全在后；序号按单子上出现的先后编 —— 复核实测：改成按数据顺序编、或分组前就编号，前面全绿。
    // 四票交替发往 X、Y，第 3 票两个产品：地址 X 那张是第 1、3 票 → 序号 1、2；地址 Y 那张是第 2、4 票 → 序号 3、4
    const multi = buildDataWithLines(4, { scope: "customer", deliveryDate: "2026-10-07" }) as any;
    const toX = { receiverPhone: "0811111111", receiverAddress: "曼谷某路 2 号" };
    const toY = { receiverPhone: "0822222222", receiverAddress: "清迈某路 3 号" };
    Object.assign(multi.customers[0].shipments[0], toX, { trackingNo: "S1" });
    Object.assign(multi.customers[0].shipments[1], toY, { trackingNo: "S2" });
    multi.customers[0].shipments[2] = { ...split, ...toX, trackingNo: "S3" };
    Object.assign(multi.customers[0].shipments[3], toY, { trackingNo: "S4" });
    const m = await renderZip(multi as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.deepEqual(m.sheetNames, ["到货通知签收单(中文)", "到货通知签收单(中文)-地址2", "到货通知签收单(泰语)", "到货通知签收单(泰语)-地址2"], "多个地址时应该中文全在前、泰文全在后");
    // 模板原来那两张（sheet1 中文、sheet2 泰文）是地址 X；复制出来的 sheet3 中文、sheet4 泰文是地址 Y
    const [mcnX, mcnY, mthY] = [await m.sheetOf("sheet1"), await m.sheetOf("sheet3"), await m.sheetOf("sheet4")];
    assert.deepEqual([cellValue(mcnX, m.shared, "C6"), cellValue(mcnX, m.shared, "B6"), cellValue(mcnX, m.shared, "C7"), cellValue(mcnX, m.shared, "B7")], ["S1", "1", "S3", "2"], "地址 X 那张的序号不对");
    assert.ok(mergeRefs(mcnX).includes("B7:B8"), "地址 X 那张第 3 票（两行）没合并");
    assert.equal(cellValue(mcnX, m.shared, "C4"), "曼谷某路 2 号", "地址 X 那张印的不是地址 X");
    assert.deepEqual([cellValue(mcnY, m.shared, "C6"), cellValue(mcnY, m.shared, "B6"), cellValue(mcnY, m.shared, "C7"), cellValue(mcnY, m.shared, "B7")], ["S2", "3", "S4", "4"], "地址 Y 那张的序号没接着按单子顺序编");
    assert.equal(cellValue(mcnY, m.shared, "C4"), "清迈某路 3 号", "地址 Y 那张印的不是地址 Y");
    assert.equal(cellValue(mthY, m.shared, "A9"), "4", "地址 Y 泰文那张序号不对");
    // 每张只合计自己那个地址的货（dsh 12-04 第 2 轮建议：原来只验了序号和地址，把整个客户的货塞进每张，序号照样对）
    const mthX = await m.sheetOf("sheet2");
    assert.equal(cellValue(mcnX, m.shared, "E16"), String(1 + 54), "地址 X 中文那张的件数合计不是自己的");
    assert.equal(cellValue(mcnY, m.shared, "E16"), String(2 + 4), "地址 Y 中文那张的件数合计不是自己的");
    assert.equal(cellValue(mthX, m.shared, "E28"), String(1 + 54), "地址 X 泰文那张的件数合计不是自己的");
    assert.equal(cellValue(mthY, m.shared, "E28"), String(2 + 4), "地址 Y 泰文那张的件数合计不是自己的");
    const mWorkbook = await m.zip.file("xl/workbook.xml")!.async("string");
    const titled = [...mWorkbook.matchAll(/localSheetId="(\d+)">&apos;([^&]+)&apos;!\$1:\$(\d+)</g)].map((x) => `${x[1]}:${x[2]}:${x[3]}`);
    assert.deepEqual(titled, ["0:到货通知签收单(中文):5", "1:到货通知签收单(中文)-地址2:5", "2:到货通知签收单(泰语):7", "3:到货通知签收单(泰语)-地址2:7"], "打印标题跟表的位置对不上");
  });

  await checkAsync("32) 表头补合并的两条保护：下半格有字不补（字会被藏起来）；模板已经有跟它交叉的合并就不补，照样能导", async () => {
    // 真模板走不到这两条路，改一份模板造出来。复核实测：去掉这两条保护，前 31 项照样全绿
    const original = await (await JSZip.loadAsync(fs.readFileSync(TEMPLATE))).file("xl/worksheets/sheet1.xml")!.async("string");
    const exportWith = async (sheetXml: string) => {
      const zipped = await JSZip.loadAsync(fs.readFileSync(TEMPLATE));
      zipped.file("xl/worksheets/sheet1.xml", sheetXml);
      const out = await JSZip.loadAsync(await buildLastmileTemplateWorkbook(buildDataWithLines(1), await zipped.generateAsync({ type: "uint8array" })));
      return out.file("xl/worksheets/sheet1.xml")!.async("string");
    };

    // ① C4（下半格）有字：不补 C3:C4，字原样留着；C5:C6 不受影响照补
    const withText = original.replace('<c r="C4" s="8"/>', '<c r="C4" s="8" t="inlineStr"><is><t>手写备注</t></is></c>');
    assert.notEqual(withText, original, "模板 C4 的写法变了，这项没造出数据");
    const a = await exportWith(withText);
    assert.ok(!mergeRefs(a).includes("C3:C4"), "C4 有字还补了 C3:C4 —— 合并会把 C4 的字藏起来");
    assert.ok(mergeRefs(a).includes("C5:C6"), "C5:C6 应该照补");
    assert.ok(a.includes("手写备注"), "C4 的字丢了");

    // ② 模板自己把 C3:D4 合并了：不再补 C3:C4（会跟它交叉），也不许因此报错导不出来
    const crossed = original.replace('<mergeCell ref="D3:D4"/>', '<mergeCell ref="C3:D4"/>');
    assert.notEqual(crossed, original, "模板 D3:D4 的写法变了，这项没造出数据");
    const b = await exportWith(crossed);
    assert.ok(mergeRefs(b).includes("C3:D4"), "模板自己的 C3:D4 被动了");
    assert.ok(!mergeRefs(b).includes("C3:C4"), "跟模板 C3:D4 交叉了还补 C3:C4");
    assert.ok(mergeRefs(b).includes("C5:C6"), "C5:C6 应该照补");
    assertNoOverlap(mergeRefs(b));
  });

  await checkAsync("34) 签收单横幅左上角那格带边框时照样能导出：补上的格子只带底色、不带边", async () => {
    /**
     * 复核实测：补格子用的样式是「左上角样式去掉四条边」。左上角本来就没边时它就是原样式；
     * 一旦左上角带边（有人在 Excel 里给「重要声明」横幅加一圈框再存回模板），它就是新追加的样式，
     * 后面去内框时再查它，原来只在模板原有样式里找 → 抛「找不到第 N 号单元格样式」，整张签收单导不出来。
     * 造法：把签收单模板 styles.xml 里第 16 号样式（中文页 A21「重要声明」、泰文页 A38 用的）的 borderId 从 0 改成 1（四边细线）。
     */
    const zipped = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
    const stylesXml = await zipped.file("xl/styles.xml")!.async("string");
    let index = -1;
    const patched = stylesXml.replace(/<(?:\w+:)?cellXfs\b[^>]*>[\s\S]*?<\/(?:\w+:)?cellXfs>/, (block) =>
      block.replace(/<(?:\w+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g, (xf) => {
        index += 1;
        return index === 16 ? xf.replace(/\bborderId="\d+"/, 'borderId="1"') : xf;
      }));
    assert.notEqual(patched, stylesXml, "没改到第 16 号样式，这项没造出数据");
    zipped.file("xl/styles.xml", patched);
    const template = await zipped.generateAsync({ type: "uint8array" });
    const out = await JSZip.loadAsync(await buildLastmileTemplateWorkbook(buildDataWithLines(3, { scope: "customer", deliveryDate: "2026-10-07" }), template));
    const sheet = await out.file("xl/worksheets/sheet1.xml")!.async("string");
    const styles = await out.file("xl/styles.xml")!.async("string");
    const sOf = (ref: string) => Number(/\bs="(\d+)"/.exec(cellXml(sheet.replace(/<x:/g, "<").replace(/<\/x:/g, "</"), ref))?.[1] ?? 0);
    const fillOf = (style: number) => Number(/\bfillId="(\d+)"/.exec([...(/<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(styles)?.[1] ?? "").matchAll(/<(?:\w+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)][style]?.[0] ?? "")?.[1] ?? 0);
    const banner = fillOf(sOf("A21"));
    assert.notEqual(banner, 0, "A21 横幅应该有底色");
    for (const ref of ["B21", "E21", "H21"]) {
      assert.equal(fillOf(sOf(ref)), banner, `${ref} 没补上横幅底色`);
      const edges = cellBorder(styles, sOf(ref));
      assert.deepEqual([edges.top, edges.bottom, edges.left, edges.right], [false, false, false, false], `${ref} 补上的格子不该带边`);
    }
    assert.equal(cellBorder(styles, sOf("A21")).right, false, "A21 是合并块左上角，右边框（块里面）应该去掉");
  });

  // ══════════════════════════════════════════════════════════════════════
  // 第 35~37 项：2026-12-04 老板「东一个西一个」—— 一家客户 / 一个柜只出一张，货多往下加行；顺手修的样式
  // ══════════════════════════════════════════════════════════════════════

  /** 某一格样式的字体名、底色、字的颜色、数字格式、是否自动换行（读 styles.xml） */
  async function styleInfo(zip: JSZip, sheet: string, ref: string) {
    const stylesXml = await zip.file("xl/styles.xml")!.async("string");
    const block = (name: string, item: string) => [...(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?${name}>`).exec(stylesXml)?.[1] ?? "")
      .matchAll(new RegExp(`<(?:\\w+:)?${item}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/(?:\\w+:)?${item}>)`, "g"))].map((m) => m[0]);
    const xf = block("cellXfs", "xf")[Number(/\bs="(\d+)"/.exec(cellXmlAnyNs(sheet, ref))?.[1] ?? 0)] ?? "";
    const font = block("fonts", "font")[Number(/\bfontId="(\d+)"/.exec(xf)?.[1] ?? 0)] ?? "";
    return {
      font: /<(?:\w+:)?name\b[^>]*\bval="([^"]*)"/.exec(font)?.[1] ?? "",
      color: /<(?:\w+:)?color\b[^>]*\brgb="([^"]*)"/.exec(font)?.[1] ?? "",
      fill: Number(/\bfillId="(\d+)"/.exec(xf)?.[1] ?? 0),
      numFmt: Number(/\bnumFmtId="(\d+)"/.exec(xf)?.[1] ?? 0),
      wrap: /\bwrapText="(?:1|true)"/.test(xf),
    };
  }

  await checkAsync("35) 客户签收单一家货很多（30 票、每票 3 种产品 = 90 行）：中文、泰文还是各一张；合计算全部；签字栏、免责声明整块挪到最下面；泰文隔行底色接着排", async () => {
    const products = [
      { itemName: "甲", packageCount: 1, lengthCm: 10, widthCm: 10, heightCm: 10, weightKg: 1 },
      { itemName: "乙", packageCount: 2, lengthCm: 10, widthCm: 10, heightCm: 20, weightKg: 2 },
      { itemName: "丙", packageCount: 3, lengthCm: 10, widthCm: 10, heightCm: 30, weightKg: 3 },
    ];
    const one = buildSplitWholeData({ packageCount: 6, volumeM3: 0.014, weightKg: 14 }, products).customers[0].shipments[0];
    const data = buildDataWithLines(1, { scope: "customer", deliveryDate: "2026-12-04", driverName: "王五", phoneNumber: "0899999999" }) as any;
    data.customers[0].shipments = Array.from({ length: 30 }, (_, i) => ({ ...one, trackingNo: `BIG${String(i + 1).padStart(3, "0")}`, remark: i === 29 ? "最后一票" : "" }));
    const { sheetOf, shared, sheetFiles, sheetNames, zip } = await renderZip(data as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(sheetFiles.length, 2, `90 行也只能有中文、泰文各 1 张，实际 ${sheetFiles.length} 张`);
    assert.deepEqual(sheetNames, ["到货通知签收单(中文)", "到货通知签收单(泰语)"]);
    const [cn, th] = [await sheetOf("sheet1"), await sheetOf("sheet2")];
    const templateZip = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
    const [tcn, tth] = [await templateZip.file("xl/worksheets/sheet1.xml")!.async("string"), await templateZip.file("xl/worksheets/sheet2.xml")!.async("string")];
    const maxRow = (xml: string) => Math.max(...[...xml.matchAll(/<(?:\w+:)?row\b[^>]*\br="(\d+)"/g)].map((m) => Number(m[1])));

    // 中文页：明细第 6~95 行（加了 80 行），合计第 96 行，签字栏第 98、99 行，模板最后一行（第 55 行）挪到第 135 行
    assert.equal(cellValue(cn, shared, "C6"), "BIG001");
    assert.equal(cellValue(cn, shared, "C93"), "BIG030", "第 30 票没在第 93 行");
    assert.equal(cellValue(cn, shared, "D95"), "丙", "最后一行不是第 30 票的第 3 种产品");
    assert.equal(cellValue(cn, shared, "B93"), "30", "序号没按票编到 30");
    assert.equal(cellValue(cn, shared, "H93"), "最后一票");
    assert.ok(mergeRefs(cn).includes("A6:A95"), "唛头那一列没合并到底");
    assert.ok(mergeRefs(cn).includes("C93:C95"), "最后一票没合并");
    assertNoOverlap(mergeRefs(cn));
    assert.ok(cellXmlAnyNs(cn, "E96").includes("SUM(E6:E95)"), "中文页件数合计公式没盖住全部明细");
    assert.equal(cellValue(cn, shared, "E96"), String(30 * 6), "中文页件数合计不对");
    assert.equal(Number(cellValue(cn, shared, "G96")), 30 * 14, "中文页重量合计不对");
    assert.equal(cellValue(cn, shared, "G98"), "2026-12-04", "派送日期没挪到第 98 行");
    assert.ok(cellValue(cn, shared, "G99").includes("王五"), "司机没挪到第 99 行");
    assert.equal(maxRow(cn), maxRow(tcn) + 80, "免责声明没有整块挪下去（最后一行对不上）");
    assert.ok(cellValue(cn, shared, "A101").includes("重要声明"), "「重要声明」横幅没挪到第 101 行");
    for (const row of [6, 50, 95]) assert.equal(rowHeight(cn, row), 35, `中文页第 ${row} 行行高不对`);
    // 泰文页：明细第 8~97 行（加了 70 行），合计第 98 行，签收栏第 101 行
    assert.equal(cellValue(th, shared, "A95"), "30", "泰文页第 30 票没在第 95 行");
    assert.equal(cellValue(th, shared, "D97"), "丙");
    assert.ok(cellXmlAnyNs(th, "E98").includes("SUM(E8:E97)"), "泰文页件数合计公式没盖住全部明细");
    assert.equal(cellValue(th, shared, "E98"), String(30 * 6), "泰文页件数合计不对");
    assert.ok(cellXmlAnyNs(th, "F98").includes("SUM(F8:F97)"), "泰文页体积合计不是公式或没盖住全部");
    assert.equal(cellValue(th, shared, "B101"), "2026-12-04", "泰文页签收栏的日期没挪到第 101 行");
    assert.equal(maxRow(th), maxRow(tth) + 70, "泰文页免责声明没有整块挪下去");
    // 隔行浅蓝底色接着排：跟第 8 行同一种的是第 10、96 行，跟第 9 行同一种的是第 11、97 行（只看不合并的产品列）
    const [even, odd] = [(await styleInfo(zip, th, "D8")).fill, (await styleInfo(zip, th, "D9")).fill];
    assert.notEqual(even, odd, "泰文页明细本来就是隔行两种底色");
    for (const row of [10, 50, 96]) assert.equal((await styleInfo(zip, th, `D${row}`)).fill, even, `泰文页第 ${row} 行底色没按隔行排`);
    for (const row of [11, 51, 97]) assert.equal((await styleInfo(zip, th, `D${row}`)).fill, odd, `泰文页第 ${row} 行底色没按隔行排`);
  });

  await checkAsync("36) 整柜清单明细每一行格子样式统一：运单号不再无故变红、品名不带底色；电话格自动换行；总票数总件数是整数", async () => {
    /**
     * 老板 2026-12-04 截图：YW0001826-2、YW0001850-1 两个运单号是红字 —— 模板第 19~22 行运单号格子本来就是红字，
     * 谁的货落到这几行谁就变红。模板各行样式还有别的乱：第 16~18 行品名带底色、第 19~33 行备注是小号红字。现在统一照第 10 行。
     */
    const data = buildDataWithLines(30) as any;
    data.customers[0].shipments[0].receiverPhone = "063-2125258，063-0026795";
    const { sheetOf, shared, zip } = await renderZip(data as LastmileExportData, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    for (const column of ["A", "B", "C", "D", "E", "F", "G", "N"]) {
      const first = await styleInfo(zip, sheet, `${column}10`);
      for (let row = 11; row <= 39; row += 1) {
        assert.deepEqual(await styleInfo(zip, sheet, `${column}${row}`), first, `第 ${row} 行 ${column} 列的样式跟第 10 行不一样`);
      }
    }
    for (const row of [10, 19, 20, 21, 22, 39]) assert.notEqual((await styleInfo(zip, sheet, `B${row}`)).color, "FFFF0000", `第 ${row} 行运单号是红字`);
    assert.equal((await styleInfo(zip, sheet, "C17")).fill, 0, "第 17 行品名还带着底色");
    for (const row of [10, 35, 39]) assert.equal((await styleInfo(zip, sheet, `J${row}`)).wrap, true, `第 ${row} 行电话格没开自动换行`);
    assert.equal(cellValue(sheet, shared, "J10"), "063-2125258\n063-0026795", "两个电话没有一行一个号码（从号码中间断开，司机照着拨容易拨错）");
    for (const ref of ["L3", "L5"]) assert.equal((await styleInfo(zip, sheet, ref)).numFmt, 1, `${ref} 不是整数格式（总件数会印成「2051.00」）`);
    assert.equal(cellValue(sheet, shared, "L5"), String((30 * 31) / 2), "总件数不对");
    // 备注格也开换行，长备注、好几个电话都按行数把行高撑开（dsh 12-04 第 1 轮建议：原来统一样式后备注不换行，4 个电话最后一个被裁掉）
    const busy = buildDataWithLines(2) as any;
    busy.customers[0].shipments[0].remark = "易碎品，轻拿轻放，周一不收货，送货前先打电话联系仓库，卸货要叉车，下午五点以后不收货";
    busy.customers[0].shipments[1].receiverPhone = "081-1111111，082-2222222，083-3333333，084-4444444";
    const b = await renderZip(busy as LastmileExportData, TEMPLATE);
    const bs = await b.sheetOf("sheet1");
    assert.equal((await styleInfo(b.zip, bs, "N10")).wrap, true, "备注格没开自动换行");
    assert.ok((rowHeight(bs, 10) ?? 0) > 60, `长备注那行没撑高（${rowHeight(bs, 10)}）`);
    assert.equal(cellValue(bs, b.shared, "J11").split("\n").length, 4, "四个电话没有一行一个");
    assert.ok((rowHeight(bs, 11) ?? 0) >= 4 * 14 * 1.35, `四个电话那行没撑高（${rowHeight(bs, 11)}）`);
  });

  await checkAsync("37) 有泰文的格子用 Tahoma（模板自带的泰文字和导出写进去的泰文都管），纯中文的格子还是微软雅黑；样式表原有的字体一个不动", async () => {
    /**
     * 老板 2026-12-04 截图：泰文页标题、表头、地址、「ผู้ส่งสินค้า」在他的看表软件里上下标跟字母拆开、带虚线圈；
     * 同一张单上本来用 Tahoma 的「ใบจัดส่งสินค้า」「ผู้ลงนามรับสินค้า」显示正常 —— 散掉的全是微软雅黑（里面没有泰文字）。
     */
    const thaiAddress = "บริษัท วายวายนา อินเตอร์เนชั่นแนล (ไทยแลนด์) จำกัด 10/30 ม.2 สมุทรปราการ 10570";
    const customer = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    for (const sh of customer.customers[0].shipments) sh.receiverAddress = thaiAddress;
    const c = await renderZip(customer as LastmileExportData, CUSTOMER_TEMPLATE);
    const [cn, th] = [await c.sheetOf("sheet1"), await c.sheetOf("sheet2")];
    for (const [page, xml, ref] of [["中文页", cn, "C4"], ["中文页", cn, "E19"], ["中文页", cn, "A21"], ["中文页", cn, "A2"], ["泰文页", th, "A1"], ["泰文页", th, "A7"], ["泰文页", th, "C4"]] as Array<[string, string, string]>) {
      assert.ok(/[\u0E00-\u0E7F]/.test(cellValue(xml, c.shared, ref)), `${page} ${ref} 里没有泰文，这项数据造错了`);
      assert.equal((await styleInfo(c.zip, xml, ref)).font, "Tahoma", `${page} ${ref} 有泰文却不是 Tahoma`);
    }
    for (const [page, xml, ref] of [["中文页", cn, "A1"], ["中文页", cn, "D6"], ["中文页", cn, "C6"]] as Array<[string, string, string]>) {
      assert.equal((await styleInfo(c.zip, xml, ref)).font, "微软雅黑", `${page} ${ref} 没有泰文却被换了字体`);
    }
    const container = buildDataWithLines(1) as any;
    container.customers[0].shipments[0].receiverAddress = thaiAddress;
    const k = await renderZip(container as LastmileExportData, TEMPLATE);
    const ks = await k.sheetOf("sheet1");
    assert.equal((await styleInfo(k.zip, ks, "L10")).font, "Tahoma", "整柜清单泰文地址不是 Tahoma");
    assert.equal((await styleInfo(k.zip, ks, "C10")).font, "微软雅黑", "整柜清单中文品名被换了字体");
    // 样式表：原有的字体条目一个字不改，只在末尾追加
    const fontsOf = (xml: string) => [...(/<(?:\w+:)?fonts\b[^>]*>([\s\S]*?)<\/(?:\w+:)?fonts>/.exec(xml)?.[1] ?? "").matchAll(/<(?:\w+:)?font\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?font>)/g)].map((m) => m[0]);
    const before = fontsOf(await (await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE))).file("xl/styles.xml")!.async("string"));
    const afterXml = await c.zip.file("xl/styles.xml")!.async("string");
    const after = fontsOf(afterXml);
    assert.deepEqual(after.slice(0, before.length), before, "样式表原有的字体被改了");
    assert.ok(after.length > before.length, "没有追加 Tahoma 字体");
    assert.equal(Number(/<(?:\w+:)?fonts\b[^>]*\bcount="(\d+)"/.exec(afterXml)?.[1]), after.length, "fonts 的 count 跟实际条数对不上");
    for (const font of after.slice(before.length)) assert.ok(!/charset/.test(font), `追加的字体还带着字符集（原来是 GB2312）：${font}`);
    // 换成 Tahoma 只换字体名：字号、粗细、颜色跟模板那一格原来的字体一样（dsh 12-04 第 1 轮建议：原来只核了名字）
    const templateZip = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
    const templateStyles = await templateZip.file("xl/styles.xml")!.async("string");
    const templateTh = await templateZip.file("xl/worksheets/sheet2.xml")!.async("string");
    const fontDetail = (stylesXml: string, sheet: string, ref: string) => {
      const xfs = [...(/<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(stylesXml)?.[1] ?? "").matchAll(/<(?:\w+:)?xf\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:\w+:)?xf>)/g)].map((m) => m[0]);
      const style = Number(/\bs="(\d+)"/.exec(cellXmlAnyNs(sheet, ref))?.[1] ?? 0);
      const font = fontsOf(stylesXml)[Number(/\bfontId="(\d+)"/.exec(xfs[style] ?? "")?.[1] ?? 0)] ?? "";
      return {
        size: /<(?:\w+:)?sz\b[^>]*\bval="([^"]+)"/.exec(font)?.[1],
        bold: /<(?:\w+:)?b\s*\/>|<(?:\w+:)?b\b[^>]*val="(?:1|true)"/.test(font),
        color: /<(?:\w+:)?color\b[^>]*\b(?:rgb|theme|indexed)="([^"]+)"/.exec(font)?.[1],
      };
    };
    for (const ref of ["A1", "A7", "C4"]) {
      assert.deepEqual(fontDetail(afterXml, th, ref), fontDetail(templateStyles, templateTh, ref), `泰文页 ${ref} 换成 Tahoma 时字号 / 粗细 / 颜色变了`);
    }
  });

  await checkAsync("38) 整柜清单一票不展开时，长宽高按产品对齐：第 k 个长/宽/高是同一种产品的，三列个数一样", async () => {
    /**
     * 老板 12-04 的真单子 OOCU7179239：YW0001860-1（卡箍 / 水带，货拆在两个柜，这一票不展开产品行）
     * 原来长宽高各自去重再拼：长 9 个数、宽 8 个、高 7 个，看不出哪个尺寸是哪件货的。下面是这张订单 10 种产品的真实尺寸。
     */
    const real = [
      [35, 26, 16], [26, 26.5, 12], [51, 26, 24.5], [38.5, 39, 38.5], [37, 37, 38.5],
      [38.5, 40, 36.5], [39, 39, 35.5], [55, 53, 26.5], [44.5, 43, 38.5], [44, 44, 35.5],
    ].map(([lengthCm, widthCm, heightCm]) => ({ lengthCm, widthCm, heightCm }));
    const dims = alignedProductDims(real);
    const parts = (v: unknown) => String(v).split("/");
    assert.deepEqual([parts(dims.lengthCm).length, parts(dims.widthCm).length, parts(dims.heightCm).length], [10, 10, 10], `三列个数对不上：${JSON.stringify(dims)}`);
    assert.equal(dims.lengthCm, "35/26/51/38.5/37/38.5/39/55/44.5/44");
    assert.equal(dims.widthCm, "26/26.5/26/39/37/40/39/53/43/44");
    assert.equal(dims.heightCm, "16/12/24.5/38.5/38.5/36.5/35.5/26.5/38.5/35.5");
    // 长宽高三样都一样的产品只列一次；全都一样就是三个数字（数字格，不是文本）
    assert.deepEqual(alignedProductDims([{ lengthCm: 60, widthCm: 40, heightCm: 30 }, { lengthCm: 60, widthCm: 40, heightCm: 30 }]), { lengthCm: 60, widthCm: 40, heightCm: 30 });
    assert.deepEqual(alignedProductDims([{ lengthCm: 60, widthCm: 40, heightCm: 30 }, { lengthCm: 50, widthCm: 40, heightCm: 30 }, { lengthCm: 60, widthCm: 40, heightCm: 30 }]), { lengthCm: "60/50", widthCm: "40/40", heightCm: "30/30" });
    // 某一样没填写「-」占位，位置不错开；三样都没填的产品不占位置；整票都没填就是没有
    assert.deepEqual(alignedProductDims([{ lengthCm: 60, widthCm: 40, heightCm: null }, { lengthCm: null, widthCm: null, heightCm: null }, { lengthCm: 50, widthCm: 35, heightCm: 25 }]), { lengthCm: "60/50", widthCm: "40/35", heightCm: "-/25" });
    assert.deepEqual(alignedProductDims([{ lengthCm: null, widthCm: null, heightCm: null }]), {});
    assert.deepEqual(alignedProductDims([]), {});
    // 空字符串是「没填」，不是 0（dsh 12-04 第 1 轮建议）
    assert.deepEqual(alignedProductDims([{ lengthCm: "", widthCm: " ", heightCm: null }, { lengthCm: "60", widthCm: "40", heightCm: "30" }] as any), { lengthCm: 60, widthCm: 40, heightCm: 30 });
    // 导到整柜清单上：一种产品占一行，长宽高三格都是 10 行、开自动换行，行高撑到放得下 10 行
    const data = buildData({ lengthCm: dims.lengthCm ?? null, widthCm: dims.widthCm ?? null, heightCm: dims.heightCm ?? null });
    const { sheetOf, shared, zip } = await renderZip(data, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    for (const ref of ["G10", "H10", "I10"]) {
      assert.equal(cellValue(sheet, shared, ref).split("\n").length, 10, `${ref} 不是一种产品一行`);
      assert.equal((await styleInfo(zip, sheet, ref)).wrap, true, `${ref} 没开自动换行，10 行挤在一行里看不全`);
    }
    assert.equal(cellValue(sheet, shared, "G10").split("\n")[3], "38.5", "第 4 种产品的长不对");
    assert.equal(cellValue(sheet, shared, "H10").split("\n")[3], "39", "第 4 种产品的宽不对");
    assert.equal(cellValue(sheet, shared, "I10").split("\n")[3], "38.5", "第 4 种产品的高不对");
    const height = rowHeight(sheet, 10);
    assert.ok(height != null && height >= 10 * 13 * 1.35, `行高 ${height} 放不下 10 行`);
    // 产品再多，行高也不超过 Excel 的上限 409.5（写超了打开会出错）
    const many = alignedProductDims(Array.from({ length: 40 }, (_, i) => ({ lengthCm: 10 + i, widthCm: 20, heightCm: 30 })));
    const tall = await renderZip(buildData({ lengthCm: many.lengthCm ?? null, widthCm: many.widthCm ?? null, heightCm: many.heightCm ?? null }), TEMPLATE);
    const tallHeight = rowHeight(await tall.sheetOf("sheet1"), 10);
    assert.ok(tallHeight != null && tallHeight <= 409.5 && tallHeight > 300, `40 种尺寸时行高 ${tallHeight}，应撑高但不超过 409.5`);
    // 整柜清单接口真的用的是它（超管运单列表照旧用 summarizeOrderProductDims，不归这里管）
    const route = fs.readFileSync(path.join(__dirname, "..", "apps", "api", "src", "modules", "loading-manifests", "routes.ts"), "utf8");
    assert.match(route, /const sizes = alignedProductDims\(products\);/, "整柜清单接口没用按产品对齐的长宽高");
    for (const key of ["lengthCm", "widthCm", "heightCm"]) assert.match(route, new RegExp(`${key}: sizes\\.${key} \\?\\? null,`), `整柜清单的 ${key} 不是按产品对齐的那份`);
  });

  await checkAsync("39) 模板里别的公式也跟着加行挪：引用明细区的范围撑长，引用明细区上面的不动", async () => {
    // 现在模板的公式只有合计（代码会重写），这项防的是以后有人往模板里加公式：不跟着挪就静默算错行
    const zipped = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
    const xml = await zipped.file("xl/worksheets/sheet1.xml")!.async("string");
    // ⚠️ 用函数替换：替换串里的「$E$16」会被当成「第 1 段匹配 + 6」（第一版就这么把模板写坏了）
    const patched = xml.replace(/(<x:c r="H17"[^>]*?)\s*\/>/, (_m, open: string) => `${open}><x:f>SUM(E6:E15)+E3+$E$16</x:f><x:v>0</x:v></x:c>`);
    assert.notEqual(patched, xml, "模板 H17 的写法变了，这项没造出数据");
    zipped.file("xl/worksheets/sheet1.xml", patched);
    const template = await zipped.generateAsync({ type: "uint8array" });
    const data = buildDataWithLines(12, { scope: "customer", deliveryDate: "2026-12-04" });
    const out = await JSZip.loadAsync(await buildLastmileTemplateWorkbook(data, template));
    const cn = await out.file("xl/worksheets/sheet1.xml")!.async("string");
    // 12 行 → 加 2 行：第 17 行挪到第 19 行；SUM(E6:E15) → SUM(E6:E17)；E3 在上面不动；$E$16（合计）→ $E$18
    assert.ok(cellXmlAnyNs(cn, "H19").includes("SUM(E6:E17)+E3+$E$18"), `公式没跟着挪：${cellXmlAnyNs(cn, "H19")}`);
  });

  await checkAsync("40) 同一个地址、两票填的电话或收货人不一样：还是只有中文、泰文各一张，两个电话、两个收货人都印上", async () => {
    // dsh 12-04 第 1 轮必须改：原来连电话、收货人一起当分组依据，同一个地址照样拆成「…-地址2」两套表
    const data = buildDataWithLines(3, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    const same = "曼谷某路 2 号";
    Object.assign(data.customers[0].shipments[0], { receiverAddress: same, receiverPhone: "0811111111", receiverName: "李四" });
    Object.assign(data.customers[0].shipments[1], { receiverAddress: `  ${same} `, receiverPhone: "0822222222", receiverName: "王五" });
    // 第三票的电话、收货人跟第一票一样：只印一次
    Object.assign(data.customers[0].shipments[2], { receiverAddress: same, receiverPhone: "0811111111", receiverName: "李四" });
    const r = await renderZip(data as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.deepEqual(r.sheetNames, ["到货通知签收单(中文)", "到货通知签收单(泰语)"], "同一个地址被拆成了好几张");
    const [cn, th] = [await r.sheetOf("sheet1"), await r.sheetOf("sheet2")];
    assert.deepEqual(["C6", "C7", "C8"].map((ref) => cellValue(cn, r.shared, ref)), ["SZ000000001", "SZ000000002", "SZ000000003"], "三票没在同一张上");
    assert.equal(cellValue(cn, r.shared, "H3"), "0811111111\n0822222222", "中文页电话没把两个号码都印上（一行一个）");
    // 模板里这几格本来就自动换行，换样式（统一明细、换字体）时不许把它弄丢
    for (const [page, xml, ref] of [["中文页", cn, "H3"], ["泰文页", th, "I3"], ["泰文页", th, "H31"]] as Array<[string, string, string]>) {
      assert.equal((await styleInfo(r.zip, xml, ref)).wrap, true, `${page} ${ref} 电话格不换行了，两个号码看不全`);
    }
    assert.equal(cellValue(th, r.shared, "I3"), "0811111111\n0822222222", "泰文页电话没把两个号码都印上");
    assert.equal(cellValue(th, r.shared, "H31"), "0811111111\n0822222222", "泰文页签收栏电话没把两个号码都印上");
    assert.equal(cellValue(th, r.shared, "E31"), "李四，王五", "泰文页签收人没把两个收货人都印上");
    assert.equal(cellValue(cn, r.shared, "C4"), same, "地址不对");

    // dsh 12-04 第 2 轮必须改：地址只差中间多一个空格、全角空格、全角括号数字、英文大小写，也是同一个地址（印第一票的原文）
    for (const [what, a, b] of [
      ["中间多空格", "曼谷某路2号", "曼谷  某路 2号"],
      ["全角空格", "曼谷 某路2号", "曼谷\u3000某路2号"],
      ["全角括号数字", "曼谷（Ａ）路２号", "曼谷(A)路2号"],
      ["英文大小写", "Bangkok Rd 2", "BANGKOK RD 2"],
    ] as Array<[string, string, string]>) {
      const variant = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
      variant.customers[0].shipments[0].receiverAddress = a;
      variant.customers[0].shipments[1].receiverAddress = b;
      const v = await renderZip(variant as LastmileExportData, CUSTOMER_TEMPLATE);
      assert.deepEqual(v.sheetNames, ["到货通知签收单(中文)", "到货通知签收单(泰语)"], `地址${what}被当成两个地址拆开了`);
      assert.equal(cellValue(await v.sheetOf("sheet1"), v.shared, "C4"), a, `地址${what}：印的不是第一票的原文`);
    }
    // dsh 12-04 第 3 轮：看不见的零宽空格、泰文「ํ + 声调」两种录法（น้ำ / นํ้า）也是同一个地址
    for (const [what, a, b] of [
      ["中间夹了零宽空格", "曼谷路2号", "曼谷路\u200B2号"],
      ["泰文 น้ำ / นํ้า 两种录法", "บ้าน น้ำใส 2", "บ้าน นํ้าใส 2"],
      // 第 4 轮：软连字符、右到左标记这类看不见的格式字符；门牌用泰文数字录和用 0-9 录
      ["中间夹了软连字符", "曼谷路2号", "曼谷\u00AD路2号"],
      ["末尾带了方向标记", "曼谷路2号", "曼谷路2号\u200F"],
      ["门牌用泰文数字", "曼谷 123 号", "曼谷 ๑๒๓ 号"],
    ] as Array<[string, string, string]>) {
      const variant = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
      variant.customers[0].shipments[0].receiverAddress = a;
      variant.customers[0].shipments[1].receiverAddress = b;
      assert.equal((await renderZip(variant as LastmileExportData, CUSTOMER_TEMPLATE)).sheetNames.length, 2, `地址${what}被当成两个地址拆开了`);
    }
    // 地址只粘进来一个零宽空格 = 没填：退到客户地址，跟填了客户地址的那票是同一张（不单独分一张、印一个看不见的地址）
    const invisible = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    invisible.customers[0].address = "曼谷某路 2 号";
    invisible.customers[0].shipments[0].receiverAddress = "\u200B\u00AD";
    invisible.customers[0].shipments[1].receiverAddress = "曼谷某路 2 号";
    const iv = await renderZip(invisible as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(iv.sheetNames.length, 2, "只有零宽空格的地址单独分出了一张");
    assert.equal(cellValue(await iv.sheetOf("sheet1"), iv.shared, "C4"), "曼谷某路 2 号", "只有零宽空格的地址没退到客户地址");
    // 真不一样的地址还是要分开（别把比较放得太宽）：门牌号不同；数字中间的空格也算数（「12 3」和「123」是两个门牌，dsh 12-04 第 3 轮必须改）
    for (const [a, b] of [["曼谷某路2号", "曼谷某路12号"], ["曼谷 12 3", "曼谷 123"], ["曼谷 ๑๒ ๓", "曼谷 ๑๒๓"]]) {
      const apart = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
      apart.customers[0].shipments[0].receiverAddress = a;
      apart.customers[0].shipments[1].receiverAddress = b;
      assert.equal((await renderZip(apart as LastmileExportData, CUSTOMER_TEMPLATE)).sheetNames.length, 4, `「${a}」和「${b}」是两个地址，被并成一张了`);
    }
  });

  await checkAsync("41) 签收单电话一行一个号码：一格里写了几个号码的拆开，几票合在一起同一个号码只印一次；号码多了行高撑开", async () => {
    // 12-04 本机走查：同一个地址两票电话不一样，表头印成「063-2125258，063-0026795，⏎063-1234567」——
    // 第一行挤了两个号码（第一票那一格本来就写了两个），中文页第 3 行只有 33 磅
    const data = buildDataWithLines(3, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    Object.assign(data.customers[0].shipments[0], { receiverPhone: "063-2125258，063-0026795" });
    Object.assign(data.customers[0].shipments[1], { receiverPhone: "063-1234567" });
    // 第三票的号码，第一票那一格里已经有了（只是没写横线）：按数字比，只印一次，印第一次出现的写法（dsh 12-04 第 2 轮建议）
    Object.assign(data.customers[0].shipments[2], { receiverPhone: " 0630026795 " });
    const r = await renderZip(data as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.deepEqual(r.sheetNames, ["到货通知签收单(中文)", "到货通知签收单(泰语)"], "同一个地址被拆成了好几张");
    const [cn, th] = [await r.sheetOf("sheet1"), await r.sheetOf("sheet2")];
    const templateZip = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
    const [tcn, tth] = [await templateZip.file("xl/worksheets/sheet1.xml")!.async("string"), await templateZip.file("xl/worksheets/sheet2.xml")!.async("string")];
    const three = "063-2125258\n063-0026795\n063-1234567";
    assert.equal(cellValue(cn, r.shared, "H3"), three, "中文页表头电话没拆成一行一个号码");
    assert.equal(cellValue(th, r.shared, "I3"), three, "泰文页表头电话没拆成一行一个号码");
    assert.equal(cellValue(th, r.shared, "H31"), three, "泰文页签收栏电话没拆成一行一个号码");
    // 中文页第 3 行模板只放得下两行 10 号字：三个号码要撑高（三行，不多撑 —— 号码后面不带逗号，一个号码一行放得下）；
    // 泰文页这两处模板本来就够高，不许动
    assert.ok((rowHeight(cn, 3) ?? 0) > (rowHeight(tcn, 3) ?? 0) && (rowHeight(cn, 3) ?? 0) >= 3 * 10 * 1.35, `中文页第 3 行没撑高（模板 ${rowHeight(tcn, 3)}，导出 ${rowHeight(cn, 3)}）`);
    assert.ok((rowHeight(cn, 3) ?? 0) < 4 * 10 * 1.35 + 4, `中文页第 3 行撑过头了，三个号码按四行以上算（${rowHeight(cn, 3)}）`);
    assert.equal(rowHeight(th, 3), rowHeight(tth, 3), "泰文页第 3 行本来放得下，行高被改了");
    assert.equal(rowHeight(th, 31), rowHeight(tth, 31), "泰文页签收栏本来放得下，行高被改了");

    // 线上客户电话的几种写法（125 个里 15 个一格不止一个号码）：「，」「,」「/」「备用:」；运单没填电话时用客户电话
    const many = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    many.customers[0].contactPhone = "0811111111 备用:0822222222/0833333333,0844444444，0855555555、0866666666";
    for (const shipment of many.customers[0].shipments) shipment.receiverPhone = "";
    const m = await renderZip(many as LastmileExportData, CUSTOMER_TEMPLATE);
    const [mcn, mth] = [await m.sheetOf("sheet1"), await m.sheetOf("sheet2")];
    const six = ["0811111111", "备用:0822222222", "0833333333", "0844444444", "0855555555", "0866666666"];
    for (const [page, xml, ref] of [["中文页", mcn, "H3"], ["泰文页", mth, "I3"], ["泰文页签收栏", mth, "H31"]] as Array<[string, string, string]>) {
      assert.deepEqual(cellValue(xml, m.shared, ref).split("\n"), six, `${page} ${ref} 电话没拆成一行一个号码`);
    }
    // 六行：三处都要撑高（泰文页表头 9 号字、签收栏 10 号字，模板行高放不下六行）。
    // 中文页 H3 只有 H 一列宽，「备用:0822222222」估成两行，所以中文页是按七行撑的（估宽偏保守，宁高不裁，dsh 第 3 轮可不改第 11 条）。
    // 泰文页两处是合并格（I3:J3、H31:J31）：按合并的几列宽算，「备用:0822222222」一行放得下，不许按一列宽算成七行
    assert.ok((rowHeight(mcn, 3) ?? 0) >= 6 * 10 * 1.35, `中文页第 3 行没撑够六行（${rowHeight(mcn, 3)}）`);
    assert.ok((rowHeight(mth, 3) ?? 0) >= 6 * 9 * 1.35 && (rowHeight(mth, 3) ?? 0) > (rowHeight(tth, 3) ?? 0), `泰文页第 3 行没撑够六行（${rowHeight(mth, 3)}）`);
    assert.ok((rowHeight(mth, 3) ?? 0) < 7 * 9 * 1.35 + 4, `泰文页第 3 行撑过头了，没按 I:J 两列宽算（${rowHeight(mth, 3)}）`);
    assert.ok((rowHeight(mth, 31) ?? 0) >= 6 * 10 * 1.35 && (rowHeight(mth, 31) ?? 0) > (rowHeight(tth, 31) ?? 0), `泰文页签收栏没撑够六行（${rowHeight(mth, 31)}）`);
    assert.ok((rowHeight(mth, 31) ?? 0) < 7 * 10 * 1.35 + 4, `泰文页签收栏撑过头了，没按 H:J 三列宽算（${rowHeight(mth, 31)}）`);
    // 签收人（收货人）好几个、名字长：签收栏那一行也按名字撑高（E31:F31 合并格）
    const names = buildDataWithLines(4, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    ["สมชาย ใจดีมาก", "สมหญิง รักษ์ไทย", "ประเสริฐ ศรีสุข", "วิไลวรรณ ทองดี"].forEach((name, i) => { names.customers[0].shipments[i].receiverName = name; });
    const n = await renderZip(names as LastmileExportData, CUSTOMER_TEMPLATE);
    const nth = await n.sheetOf("sheet2");
    assert.equal(cellValue(nth, n.shared, "E31"), "สมชาย ใจดีมาก，สมหญิง รักษ์ไทย，ประเสริฐ ศรีสุข，วิไลวรรณ ทองดี", "四个签收人没都印上");
    assert.ok((rowHeight(nth, 31) ?? 0) > (rowHeight(tth, 31) ?? 0), `四个长名字，签收栏没撑高（${rowHeight(nth, 31)}）`);
    // 撑高的行 customHeight 要在，不然 Excel 不看 ht
    for (const [page, xml, row] of [["中文页", mcn, 3], ["泰文页", mth, 3], ["泰文页", mth, 31]] as Array<[string, string, number]>) {
      assert.match(new RegExp(`<(?:\\w+:)?row\\b[^>]*\\br="${row}"[^>]*>`).exec(xml)?.[0] ?? "", /customHeight="1"/, `${page}第 ${row} 行撑高了却没带 customHeight`);
    }

    // 加了行以后签收栏挪到下面：撑的是挪下去的那一行，不是模板第 31 行
    const big = buildDataWithLines(25, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    big.customers[0].contactPhone = many.customers[0].contactPhone;
    for (const shipment of big.customers[0].shipments) shipment.receiverPhone = "";
    const b = await renderZip(big as LastmileExportData, CUSTOMER_TEMPLATE);
    const bth = await b.sheetOf("sheet2");
    assert.deepEqual(cellValue(bth, b.shared, "H36").split("\n"), six, "加了 5 行后签收栏电话不在第 36 行");
    assert.ok((rowHeight(bth, 36) ?? 0) >= 6 * 10 * 1.35, `挪下去的签收栏没撑高（${rowHeight(bth, 36)}）`);
    // 签收栏的合并（签收人 E:F、电话 H:J）也要跟着挪到第 36 行；没挪的话电话只按 H 一列宽算，会撑成七行（dsh 12-04 第 4 轮建议）
    for (const ref of ["E36:F36", "H36:J36"]) assert.ok(mergeRefs(bth).includes(ref), `签收栏的合并 ${ref} 没跟着挪下去`);
    assert.ok((rowHeight(bth, 36) ?? 0) < 7 * 10 * 1.35 + 4, `挪下去的签收栏撑过头了，没按 H:J 三列宽算（${rowHeight(bth, 36)}）`);
  });

  await checkAsync("42) 整柜清单电话也一行一个号码：「备用:」「/」「,」都拆，号码多了按 J:K 两列宽撑行高", async () => {
    const data = buildDataWithLines(30) as any;
    data.customers[0].shipments[0].receiverPhone = "0811111111 备用:0822222222/0833333333,0844444444";
    // 30 票比模板多 5 行，加在模板第 34 行前面（第 34~38 行是加出来的）：第 25 票落在加出来的第 34 行，电话格的 J:K 合并也要有
    data.customers[0].shipments[24].receiverPhone = "063-2125258，063-0026795，063-1234567";
    const { sheetOf, shared } = await renderZip(data as LastmileExportData, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    assert.deepEqual(cellValue(sheet, shared, "J10").split("\n"), ["0811111111", "备用:0822222222", "0833333333", "0844444444"], "整柜清单电话没拆成一行一个号码");
    assert.ok((rowHeight(sheet, 10) ?? 0) >= 4 * 14 * 1.35, `四个号码那行没撑高（${rowHeight(sheet, 10)}）`);
    // 电话格是 J:K 两列合并：按两列宽算是四行，只按 J 一列算会变成八行（dsh 12-04 第 2 轮建议：原来只有下限，改成只按 J 算照样全绿）
    assert.ok((rowHeight(sheet, 10) ?? 0) < 5 * 14 * 1.35 + 4, `四个号码那行撑过头了，没按 J:K 两列宽算（${rowHeight(sheet, 10)}）`);
    assert.equal(cellValue(sheet, shared, "J34"), "063-2125258\n063-0026795\n063-1234567", "加出来的那一行电话没拆");
    assert.ok(mergeRefs(sheet).includes("J34:K34"), "加出来的那一行电话格没有 J:K 合并");
    assert.ok((rowHeight(sheet, 34) ?? 0) >= 3 * 14 * 1.35, `加出来的那一行三个号码没撑高（${rowHeight(sheet, 34)}）`);
  });

  await checkAsync("43) 电话只在「两边都是完整号码」的地方分行：空格、括号、+66、分机「/9」不拆，全角斜杠、换行拆，孤零零的逗号不留", async () => {
    // dsh 12-04 第 3 轮必须改：原来见「/」就拆，分机「081-234-5678/9」印成两行、第二行只有「9」；括号里的斜杠也被拆开。
    // 线上那一个用「/」的长这样：「99-9999999999/99-9999999999」（两边都是带国家码的完整号码）—— 照拆
    const cases: Array<[string, string[]]> = [
      ["081 234 5678", ["081 234 5678"]],
      ["+66 81 234 5678", ["+66 81 234 5678"]],
      ["081-234-5678 (คุณสมชาย)", ["081-234-5678 (คุณสมชาย)"]],
      ["081-234-5678 (คุณสมชาย/คุณสมหญิง)", ["081-234-5678 (คุณสมชาย/คุณสมหญิง)"]],
      // 括号里两个完整号码：括号外面才切，不然切成「…(ร้าน 02-123-4567」「02-123-4568)」两截，括号对不上
      ["081-234-5678 (ร้าน 02-123-4567, 02-123-4568)", ["081-234-5678 (ร้าน 02-123-4567, 02-123-4568)"]],
      ["081-234-5678/9", ["081-234-5678/9"]],
      ["02-123-4567/123", ["02-123-4567/123"]],
      ["0811111111, ต่อ 12", ["0811111111, ต่อ 12"]],
      ["0811111111 备用", ["0811111111 备用"]],
      ["86-13800000000/86-13900000000", ["86-13800000000", "86-13900000000"]],
      ["0811111111／0822222222", ["0811111111", "0822222222"]],
      ["0811111111\r\n0822222222", ["0811111111", "0822222222"]],
      ["，0811111111，，0822222222，", ["0811111111", "0822222222"]],
      ["0811111111备用:0822222222", ["0811111111", "备用:0822222222"]],
      // 第 4 轮：全角括号也算括号；没配对的左括号不算（不然后面的逗号全失效，两个号码粘成一行）；泰文数字 ๐-๙ 也是数字；
      // 软连字符这类看不见的字符去掉
      ["081-234-5678（ร้าน 02-123-4567, 02-123-4568）", ["081-234-5678（ร้าน 02-123-4567, 02-123-4568）"]],
      ["0811111111（备用:0822222222）", ["0811111111（备用:0822222222）"]],
      ["(0811111111，0822222222", ["(0811111111", "0822222222"]],
      ["๐๘๑๑๑๑๑๑๑๑，๐๘๒๒๒๒๒๒๒๒", ["๐๘๑๑๑๑๑๑๑๑", "๐๘๒๒๒๒๒๒๒๒"]],
      ["0811111111\u00AD，0822222222", ["0811111111", "0822222222"]],
      // 第 5 轮：中英文括号混着配也算一对；括号套括号；多出来的右括号不让后面的逗号失效
      ["(0811111111，0822222222）", ["(0811111111，0822222222）"]],
      ["(0811111111，(0822222222))", ["(0811111111，(0822222222))"]],
      ["0811111111)，0822222222", ["0811111111)", "0822222222"]],
      // 号码中间夹的看不见的字符删掉，号码不变；两个号码中间只隔一个看不见的字符时当成一个（注释里写明了，线上没有这种写法）
      ["081111\u00AD1111", ["0811111111"]],
      ["0811111111\u200B0822222222", ["08111111110822222222"]],
    ];
    const data = buildDataWithLines(cases.length) as any;
    cases.forEach(([phone], i) => { data.customers[0].shipments[i].receiverPhone = phone; });
    const { sheetOf, shared } = await renderZip(data as LastmileExportData, TEMPLATE);
    const sheet = await sheetOf("sheet1");
    cases.forEach(([phone, expected], i) => {
      assert.deepEqual(cellValue(sheet, shared, `J${10 + i}`).split("\n"), expected, `整柜清单电话「${JSON.stringify(phone)}」拆得不对`);
    });
    // 签收单表头：一票是换行写的两个号码（Excel 里 Alt+Enter），另一票是其中一个 —— 拆开以后按号码去重，只印两行
    const receipt = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    receipt.customers[0].shipments[0].receiverPhone = "0811111111\n0822222222";
    receipt.customers[0].shipments[1].receiverPhone = "0811111111";
    const r = await renderZip(receipt as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(cellValue(await r.sheetOf("sheet1"), r.shared, "H3"), "0811111111\n0822222222", "换行写的号码没拆开去重，同一个号码印了两遍");
    // 同一个号码一票用泰文数字录、一票用 0-9 录：按数字比是同一个，只印第一次的写法（第 4 轮；换算错了这里就会印两遍）
    const thaiDigits = buildDataWithLines(2, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    thaiDigits.customers[0].shipments[0].receiverPhone = "0811111111";
    thaiDigits.customers[0].shipments[1].receiverPhone = "๐๘๑๑๑๑๑๑๑๑";
    const t = await renderZip(thaiDigits as LastmileExportData, CUSTOMER_TEMPLATE);
    assert.equal(cellValue(await t.sheetOf("sheet1"), t.shared, "H3"), "0811111111", "泰文数字写的同一个号码没认出来，印了两遍");
  });

  await checkAsync("44) 撑行高认「包住这一格的合并区域」：宽度按合并的几列算；这一格不是合并块左上角就报错（写进去的字会被盖住）", async () => {
    // dsh 12-04 第 3 轮建议：原来只认左上角，模板以后改成合并时会静默按一列宽算。第 4 轮建议：不是左上角时字会被 Excel 盖住，要报错
    const withMerge = async (ref: string) => {
      const zipped = await JSZip.loadAsync(fs.readFileSync(CUSTOMER_TEMPLATE));
      const xml = await zipped.file("xl/worksheets/sheet1.xml")!.async("string");
      // 模板的 <x:mergeCells> 现在不带 count；带的话也一起加 1
      const merged = xml.replace(/<x:mergeCells(?:\s+count="(\d+)")?>/, (_m, n: string | undefined) =>
        `<x:mergeCells${n === undefined ? "" : ` count="${Number(n) + 1}"`}><x:mergeCell ref="${ref}"/>`);
      assert.notEqual(merged, xml, "模板合并区域的写法变了，这项没造出数据");
      zipped.file("xl/worksheets/sheet1.xml", merged);
      return zipped.generateAsync({ type: "uint8array" });
    };
    const data = buildDataWithLines(1, { scope: "customer", deliveryDate: "2026-12-04" }) as any;
    data.customers[0].shipments[0].receiverPhone = "0811111111，备用:0822222222，0833333333";
    // ① H3:I3 合并（H3 是左上角）：按 H、I 两列宽，三个号码各一行 = 三行；只按 H 一列宽，「备用:0822222222」放不下会估成四行
    const out = await JSZip.loadAsync(await buildLastmileTemplateWorkbook(data as LastmileExportData, await withMerge("H3:I3")));
    const cn = await out.file("xl/worksheets/sheet1.xml")!.async("string");
    const shared = (await out.file("xl/sharedStrings.xml")?.async("string")) ?? "";
    const height = rowHeight(cn, 3) ?? 0;
    assert.ok(height >= 3 * 10 * 1.35 && height < 4 * 10 * 1.35 + 4, `H3 是 H3:I3 合并块的左上角，行高没按两列宽算（${height}）`);
    assert.equal(cellValue(cn, shared, "H3"), "0811111111\n备用:0822222222\n0833333333", "号码没写在合并块左上角");
    // ② G3:H3 合并（H3 在右半边）：号码写进 H3 会被盖住看不见 —— 必须报错，说清是哪一格
    const badTemplate = await withMerge("G3:H3");
    await assert.rejects(
      async () => buildLastmileTemplateWorkbook(data as LastmileExportData, badTemplate),
      (error: Error) => error.message.includes("H3") && error.message.includes("G3:H3") && error.message.includes("左上角"),
      "号码格在合并块右半边时没报错（字会被盖住）",
    );
    // ③ 竖着合并、写在下半格（第 5 轮：原来只造了横着的，改成只查列不查行照样全绿）：整柜模板把 N9:N10 合并，第 10 行的备注写进 N10
    const zippedInternal = await JSZip.loadAsync(fs.readFileSync(TEMPLATE));
    const internalXml = await zippedInternal.file("xl/worksheets/sheet1.xml")!.async("string");
    const internalMerged = internalXml.replace(/<mergeCells count="(\d+)">/, (_m, n: string) => `<mergeCells count="${Number(n) + 1}"><mergeCell ref="N9:N10"/>`);
    assert.notEqual(internalMerged, internalXml, "整柜模板合并区域的写法变了，这项没造出数据");
    zippedInternal.file("xl/worksheets/sheet1.xml", internalMerged);
    const verticalTemplate = await zippedInternal.generateAsync({ type: "uint8array" });
    const manifest = buildDataWithLines(1) as any;
    manifest.customers[0].shipments[0].remark = "易碎，轻放";
    await assert.rejects(
      async () => buildLastmileTemplateWorkbook(manifest as LastmileExportData, verticalTemplate),
      (error: Error) => error.message.includes("N10") && error.message.includes("N9:N10") && error.message.includes("左上角"),
      "备注格在竖着合并的下半格时没报错（字会被盖住）",
    );
  });

  await checkAsync("17) 撑开行高不许把 row 标签写坏：customHeight 在、序号件数合计照旧", async () => {
    const { sheetOf, shared } = await renderZip(buildMixedNameData("customer"), CUSTOMER_TEMPLATE);
    const cn = await sheetOf("sheet1");
    // 改过的那一行必须带 customHeight="1"，否则 Excel 压根不看 ht
    const rowTag = /<(?:\w+:)?row\b[^>]*\br="6"[^>]*>/.exec(cn);
    assert.ok(rowTag, "找不到第 6 行");
    assert.match(rowTag![0], /customHeight="1"/, "撑开行高后 customHeight 丢了，Excel 会忽略 ht");
    assert.equal((rowTag![0].match(/\bht="/g) ?? []).length, 1, `row 标签里出现了多个 ht：${rowTag![0]}`);
    // 同一行其它格子和页内合计不受影响
    assert.equal(cellValue(cn, shared, "B6"), "1", "序号被改坏了");
    assert.equal(cellValue(cn, shared, "C6"), "SZ000000001", "运单号被改坏了");
    assert.equal(cellValue(cn, shared, "E6"), "1", "件数被改坏了");
    assert.equal(cellValue(cn, shared, "E16"), "6", "件数合计被改坏了");
  });
}

main()
  .then(() => {
    if (failures.length > 0) {
      console.error(`\n${failures.length}/${ran} 项不通过：${failures.join("；")}`);
      process.exit(1);
    }
    console.log(`整柜拆柜派送清单导出：${ran} 项全部通过`);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
