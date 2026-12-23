/**
 * 预装柜清单（2026-12-20）不连库的检查：规则函数真跑、粘贴解析真跑，页面接线读源码卡住。
 * 连库那部分（A 规则在锁里核、确认装柜一个事务、报关资料带过去……）在 test-container-preloads-db.ts。
 *
 * 盯的事：
 *  - 清单号、能放几箱、放不进去的说明（rules.ts）。
 *  - 粘贴的运单号：一行一票、可带箱数，看不懂的行列出来、不悄悄丢（教训 19）。
 *  - 前端调的每个接口后端都有，后端每个接口前端都在用；前端手写的字段后端真的给（教训 22）。
 *  - 谁建的 / 谁确认的只给超管显示（老板 2026-09-15）；白底按钮照全站规矩在 style 里写明白底。
 *  - 确认装柜不走 30 秒就掐断的 apiRequest；装柜管理直接装柜时把预装清单提醒留在页面上。
 *  - 报关资料页认 ?preload=，清单装柜 / 取消后只读，导出文件名用清单号。
 * 用法：npm run test:container-preloads
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  availablePieces, itemProblem, nextPreloadNo, piecesProblem, shipmentProblem, type ShipmentFacts,
} from "../apps/api/src/modules/container-preloads/rules";
import { parsePasted } from "../apps/web/src/modules/staff/preload-paste";
// 第 106 轮起页面文字走员工端词条（中文那份照抄原话）：按词条键认写法，再核中文原话
import { PRELOADS_ZH } from "../apps/web/src/modules/staff-i18n/messages/preloads";

const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf-8");
let failures = 0;
let passed = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${name}\n     ${e instanceof Error ? e.message.split("\n").slice(0, 4).join("\n     ") : String(e)}`);
  }
}

const base: ShipmentFacts = { trackingNo: "YW1", parentTrackingNo: null, currentStatus: "inWarehouseCN", packageCount: 10, transportMode: "sea", inFcl: false };

console.log("【规则】");
check("R1 清单号 YZ-日期-三位：当天最大号 + 1（不数个数，删过 / 取消过的号不重发），别的日期、乱写的不算", () => {
  assert.equal(nextPreloadNo("20261220", []), "YZ-20261220-001");
  assert.equal(nextPreloadNo("20261220", ["YZ-20261220-001", "YZ-20261220-007", "YZ-20261219-099", "乱写", "YZ-20261220-abc"]), "YZ-20261220-008");
  assert.equal(nextPreloadNo("20261220", ["YZ-20261220-999"]), "YZ-20261220-1000");
});

check("R2 A 规则：最多能放 = 还剩的 − 别的预装中清单占的（不会是负数）", () => {
  assert.equal(availablePieces(10, [{ preloadNo: "A", pieces: 6 }, { preloadNo: "B", pieces: 3 }]), 1);
  assert.equal(availablePieces(5, [{ preloadNo: "A", pieces: 9 }]), 0);
  assert.equal(availablePieces(null, []), 0);
});

check("R3 放不下时写清还剩几箱、哪几张占了几箱；放 0 箱（没填箱数又一箱都放不了）也要说明，不能当成放行", () => {
  assert.equal(piecesProblem(4, 10, [{ preloadNo: "YZ-1", pieces: 6 }]), null);
  assert.equal(piecesProblem(5, 10, [{ preloadNo: "YZ-1", pieces: 6 }]), "最多还能放 4 箱：这票货还剩 10 箱，别的预装清单已经占了 6 箱（YZ-1 6 箱）");
  assert.equal(piecesProblem(0, 4, [{ preloadNo: "YZ-1", pieces: 4 }]), "这票货已经没有可预装的箱数了：还剩 4 箱，别的预装清单已经占了 4 箱（YZ-1 4 箱）");
  assert.notEqual(piecesProblem(0, 3, []), null, "0 箱不能放行");
  assert.equal(piecesProblem(1, 0, []), "这票货已经没有可预装的箱数了：还剩 0 箱");
});

check("R4 能不能排进清单：跟装柜同一套闸、同一个先后（子单 → 整柜 → 转出 → 已完结 → 待入库 → 海陆运 → 没箱数）", () => {
  assert.equal(shipmentProblem(base, "sea"), null);
  assert.match(shipmentProblem({ ...base, parentTrackingNo: "YW0", inFcl: true }, "sea")!, /子运单/, "子单排第一");
  assert.match(shipmentProblem({ ...base, inFcl: true, currentStatus: "delivered" }, "sea")!, /整柜/);
  assert.match(shipmentProblem({ ...base, currentStatus: "originTransferPending" }, "sea")!, /转出/);
  assert.match(shipmentProblem({ ...base, currentStatus: "delivered" }, "sea")!, /已签收/);
  assert.match(shipmentProblem({ ...base, currentStatus: "cancelled" }, "sea")!, /已取消/);
  assert.match(shipmentProblem({ ...base, currentStatus: "pendingInbound", transportMode: "land" }, "sea")!, /待入库/);
  assert.match(shipmentProblem({ ...base, transportMode: "land" }, "sea")!, /陆运/);
  assert.match(shipmentProblem({ ...base, packageCount: 0 }, "sea")!, /全部装柜/);
});

check("R5 清单里这一行现在装不装得上：直接装柜装走了一部分（B）→ 放的箱数比还剩的多就标出来", () => {
  assert.equal(itemProblem({ ...base, packageCount: 4 }, "sea", 4), null);
  assert.equal(itemProblem({ ...base, packageCount: 2 }, "sea", 4), "清单里放了 4 箱，这票货现在只剩 2 箱（可能被直接装柜装走了），请改箱数或移出");
  assert.match(itemProblem({ ...base, currentStatus: "delivered" }, "sea", 1)!, /已签收/, "状态问题优先说");
});

console.log("【粘贴解析】");
check("P1 一行一票、可带箱数（空格 / 逗号 / 中文逗号 / 制表符）；同号以后面那次为准；看不懂的行原样列出来", () => {
  const r = parsePasted("YW1 5\r\nYW2\n\n  YW3 ，3  \nYW1\t2\nYW4 x\nYW5 1 2\nYW6 0\n");
  assert.deepEqual(r.items, [{ trackingNo: "YW2" }, { trackingNo: "YW3", pieces: 3 }, { trackingNo: "YW1", pieces: 2 }]);
  assert.deepEqual(r.bad, ["YW4 x", "YW5 1 2", "YW6 0"]);
  assert.deepEqual(parsePasted("   \n\n"), { items: [], bad: [] });
});

console.log("【接线】");
const api = read("apps/api/src/modules/container-preloads/routes.ts");
const svc = read("apps/web/src/services/container-preloads-api.ts");
const page = read("apps/web/src/components/staff/ContainerPreloads.tsx");
const loading = read("apps/web/src/app/staff/container-loading/page.tsx");

check("W1 前端调的每个接口后端都有、后端每个接口前端都在用（一个不多一个不少）", () => {
  const backend = new Set([...api.matchAll(/app\.(get|post)\("(\/staff\/container-preloads[^"]*)"/g)].map((m) => `${m[1].toUpperCase()} ${m[2]}`));
  const front = new Set<string>();
  for (const m of svc.matchAll(/export (?:async )?function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
    const body = m[2];
    // `${base()}/xxx` 带路径；建清单那个直接 apiRequest(base(), …)，就是 /staff/container-preloads 本身
    const suffix = body.match(/\$\{base\(\)\}(\/[\w/-]+)?/) ?? (/\bbase\(\)/.test(body) ? ["", undefined] : null);
    if (!suffix) continue;
    const method = /method: "GET"/.test(body) ? "GET" : "POST";
    front.add(`${method} /staff/container-preloads${suffix[1] ?? ""}`);
  }
  assert.deepEqual([...front].sort(), [...backend].sort());
  assert.equal(backend.size, 9);
});

check("W2 前端手写的字段后端真的给（TypeScript 不核后端，教训 22）：清单行、候选行的每个字段都在后端回包里", () => {
  const fields = (name: string) => {
    const body = svc.match(new RegExp(`export interface ${name}[^{]*\\{([\\s\\S]*?)\\n\\}`))![1];
    return [...body.matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]);
  };
  const detailItems = api.slice(api.indexOf("return {\n      id: r.id, shipmentId: s.id"), api.indexOf("problem, warning: overlap"));
  for (const f of fields("PreloadItem")) {
    if (f === "problem" || f === "warning") continue;
    assert.match(detailItems, new RegExp(`\\b${f}\\b`), `清单行 ${f} 后端没给`);
  }
  const cand = api.slice(api.indexOf("shipmentId: s.id, trackingNo: s.trackingNo, clientId: s.order.clientId, itemNames: itemNamesOf(s),\n          currentStatus"), api.indexOf("maxPieces: availablePieces(s.packageCount, others),\n        };"));
  for (const f of fields("PreloadCandidate")) assert.match(cand + "maxPieces", new RegExp(`\\b${f}\\b`), `候选行 ${f} 后端没给`);
  for (const f of fields("PreloadHead")) assert.match(api.slice(api.indexOf("function headOf"), api.indexOf("async function detailOf")), new RegExp(`\\b${f}\\b`), `抬头 ${f} 后端没给`);
});

check("W3 谁建的 / 谁确认的：后端返回前一律过 hideOperatorIdentity；页面只在超管时显示", () => {
  assert.match(api, /items: rows\.map\(\(p\) => hideOperatorIdentity\(\{ \.\.\.headOf\(p\)/);
  assert.match(api, /ok\(res, hideOperatorIdentity\(await detailOf\(prisma, auth\.companyId, preloadIdOf\(req\)\), auth\.role\)\)/);
  const uses = [...page.matchAll(/detail\.(createdByName|closedByName)/g)];
  assert.ok(uses.length >= 2);
  for (const m of uses) {
    const line = page.slice(page.lastIndexOf("\n", m.index!), page.indexOf("\n", m.index!));
    assert.match(line, /isAdmin &&/, `这一行没挂超管判断：${line.trim()}`);
  }
});

check("W4 白底按钮照全站规矩在 style 里写明白底（不写会被 globals.css 涂成主色）；不写的只许是主按钮", () => {
  for (const m of page.matchAll(/<button[^>]*>/g)) {
    const tag = m[0];
    if (/style=/.test(tag)) continue;
    assert.match(tag, /className=\{s\.primary\}/, `这个按钮既没写 style 也不是主按钮：${tag.slice(0, 90)}`);
  }
  assert.match(page, /const WHITE = \{ background: "var\(--white\)" \} as const;/);
});

check("W5 确认装柜的时限：等连接 3 秒 + 事务 40 秒 + 数据库自己的等锁 5 秒 / 单句 10 秒（Prisma 打断不了等锁的那一句），线上 nginx 60 秒断开前一定回话；P2028 / P2024 回查清单按真实结果说话；前端不走 30 秒就掐断的 apiRequest，等到 75 秒", () => {
  const fn = svc.slice(svc.indexOf("export async function confirmPreload"));
  assert.doesNotMatch(fn, /apiRequest\(/);
  assert.match(fn, /setTimeout\(\(\) => controller\.abort\(\), 75_000\)/);
  assert.match(fn, /别直接再点一次/);
  assert.match(api, /const CONFIRM_TX = \{ maxWait: 3_000, timeout: 35_000 \} as const;/);
  assert.match(api, /\}, CONFIRM_TX\);/);
  assert.match(api, /SET LOCAL lock_timeout = '5s'/);
  assert.match(api, /SET LOCAL statement_timeout = '10s'/);
  const tx = api.slice(api.indexOf("const result = await prisma.$transaction(async (tx) => {"));
  assert.match(tx, /^const result = await prisma\.\$transaction\(async \(tx\) => \{\n\s+started = true;\n\s+await limitWaits\(tx\);\n\s+const p = await lockOpenPreload/, "等锁上限要在第一把锁之前设");
  assert.match(api, /e\.code === "P2028" \|\| e\.code === "P2024"/);
  assert.match(api, /if \(!started \|\| e\.code === "P2024" \|\| \/Unable to start a transaction\/i\.test\(e\.message\)\) \{/, "没开始的不回查，直接说没开始装");
  assert.match(api, /await new Promise\(\(r\) => setTimeout\(r, 500\)\);/, "回查前等半秒（提交可能还在路上）");
  assert.match(api, /new Promise<null>\(\(r\) => setTimeout\(\(\) => r\(null\), 2_000\)\)/, "回查本身最多等 2 秒");
  assert.match(api, /if \(now\.status === "loaded"\) \{/, "回查到已装好就说已装好");
  assert.match(api, /if \(now\.status === "cancelled"\)/);
  assert.match(api, /按说已经全部撤回、一票没装；请先刷新页面看清单状态/, "还看到预装中也不下死结论");
  assert.match(api, /if \(isLockWaitLimit\(e\)\)[\s\S]*刚好有人在改这几票货，等了太久/);
  assert.match(api, /if \(isStatementLimit\(e\)\)[\s\S]*10 秒内没跑完/, "单句超时不说成有人在改");
  const pre = api.slice(api.indexOf('app.post("/staff/container-preloads/confirm"'));
  assert.ok(pre.indexOf("let started = false;\n    try {\n      const before = await detailOf") > 0, "预检在 try 里，等不到连接也走同一套翻译");
});

check("W11 从预装清单带过来、只存了一部分票的那一版：查看时提示缺哪几票、导出按钮锁住、导出时再挡一次", () => {
  const editor = read("apps/web/src/modules/customs-sheets/Editor.tsx");
  assert.match(editor, /if \(stored\.omitted\?\.length\) throw Error\(/);
  assert.match(editor, /disabled=\{!!busy \|\| dirty \|\| !version \|\| !!view\.omitted\?\.length\}/);
  assert.match(editor, /\{!!view\.omitted\?\.length && <div className=\{s\.attention\}/);
  assert.match(read("apps/api/src/modules/customs-sheets/carry-over.ts"), /reset\.length \? \{ source: part, form, omitted: reset \} : \{ source: part, form \}/);
});

check("W6 装柜管理：直接装柜回来的预装清单提醒收起来、留在页面上（员工点了才关），有入口去预装柜清单", () => {
  // noticeNow：中文原样给，泰语对得上才换（提醒类对不上也照原话）
  assert.match(loading, /if \(r\.warning\) preloadWarnings\.push\(noticeNow\(r\.warning\)\);/);
  assert.match(loading, /setPreloadNotice\(reminder\);/);
  assert.match(loading, /\{preloadNotice && \(/);
  assert.ok((loading.match(/href="\/staff\/container-loading\/preloads"/g) ?? []).length >= 2, "顶上的入口和提醒条里的链接");
  assert.match(read("apps/web/src/modules/layout/WorkbenchFrame.tsx"), /"\/staff\/container-loading\/preloads": "预装柜清单"/);
});

check("W7 报关资料页认 ?preload=；清单装柜 / 取消后只读（不显示保存、直接打开最后一版）；导出文件名用清单号", () => {
  const decl = read("apps/web/src/app/staff/container-loading/declaration/page.tsx");
  assert.match(decl, /params\.get\("preload"\)/);
  assert.match(decl, /<Editor key=\{kind \+ ":" \+ target\} kind=\{kind\} id=\{target\} \/>/);
  const editor = read("apps/web/src/modules/customs-sheets/Editor.tsx");
  assert.match(editor, /const readOnly = !!selected \|\| !sheet\.editable;/);
  assert.match(editor, /if \(!version && !data\.sheet\.editable && data\.latest\) \{/);
  assert.match(editor, /\{!readOnly && <button className=\{s\.primary\}/, "只读时不显示保存");
  assert.match(read("apps/web/src/modules/customs-sheets/api.ts"), /scope\.kind === "preload" \? \{ preload: scope\.id \} : \{ id: scope\.id \}/);
  assert.match(read("apps/web/src/modules/customs-sheets/workbook.ts"), /\$\{preload \? "预装清单" : "清单柜号"\}：/);
});

check("W8 连点两下：第二下在按钮变灰之前就到了也挡得住（用 ref 当场挡，不靠下一次渲染才变的 state）", () => {
  const act = page.slice(page.indexOf("const act = async"), page.indexOf("const putAll = async"));
  assert.match(act, /if \(!id \|\| busyRef\.current\) return;\n\s+busyRef\.current = true;/);
  assert.match(act, /finally \{\n\s+busyRef\.current = false;/);
  const create = page.slice(page.indexOf("const handleCreate = async"), page.indexOf("const act = async"));
  assert.match(create, /if \(creatingRef\.current\) return;\n\s+creatingRef\.current = true;/);
  assert.match(create, /finally \{\n\s+creatingRef\.current = false;/);
});

check("W9 dsh 第 1 轮的前端几处：确认时带上屏幕上的清单；候选最多画 200 行并写明共几票；换清单作废候选旧请求、候选 / 放运单回来认「第几次点开」；刷新失败说出来；装柜管理切柜清掉上一柜的提醒", () => {
  assert.match(page, /confirmPreload\(id, \{ containerNo, carrierInfo, expectedItems: detail\.items\.map\(\(i\) => \(\{ id: i\.id, pieces: i\.pieces \}\)\) \}\)/);
  assert.match(api, /expected\.size !== items\.length \|\| items\.some\(\(i\) => expected!\.get\(i\.id\) !== i\.pieces\)/);
  assert.match(page, /const CAND_SHOW = 200;/);
  assert.match(page, /cands\.items\.slice\(0, CAND_SHOW\)\.map/);
  assert.match(page, /limited: cands\.items\.length > CAND_SHOW \? t\("plCandLimited", \{ n: CAND_SHOW \}\) : ""/);
  assert.equal(PRELOADS_ZH.plCandLimited, "，下面只列最新的 {n} 票");
  const select = page.slice(page.indexOf("const select = useCallback"), page.indexOf("// 实时更新：同事改了清单"));
  assert.match(select, /candGate\.begin\(\);/);
  const cands = page.slice(page.indexOf("const loadCands = async"), page.indexOf("const open = detail?.status"));
  assert.match(cands, /viewRef\.current\.seq === seq/);
  const putAll = page.slice(page.indexOf("const putAll = async"), page.indexOf("const loadCands = async"));
  assert.match(putAll, /viewRef\.current\.id !== id \|\| viewRef\.current\.seq !== seq/);
  assert.match(page, /\{detailError && <p className=\{s\.error\} role="alert">\{t\("plRefreshFailed", \{ why: detailError \}\)\}/);
  assert.ok(PRELOADS_ZH.plRefreshFailed.startsWith("清单刷新没成功："));
  const sel = loading.slice(loading.indexOf("const selectManifest = "), loading.indexOf("setDetail(null);", loading.indexOf("const selectManifest = ")));
  assert.match(sel, /setPreloadNotice\(""\);/);
});

check("W10 候选在查询里就按清单的海陆运筛（运单没写看订单的）、不列转出中的（跟 shipmentProblem 一个口径）", () => {
  const cand = api.slice(api.indexOf('app.get("/staff/container-preloads/candidates"'), api.indexOf('app.post("/staff/container-preloads/items"'));
  assert.match(cand, /"pendingInbound", \.\.\.ORIGIN_TRANSFER_STATUSES\]/, "转出状态用共用名单，不另抄一份（dsh 第 2 轮）");
  const status = read("packages/shared-types/shipment-status.ts");
  assert.match(status, /export const ORIGIN_TRANSFER_STATUSES = \["originTransferPending", "originTransferred"\] as const;/);
  assert.match(status, /return \(ORIGIN_TRANSFER_STATUSES as readonly string\[\]\)\.includes\(status \?\? ""\);/, "isOriginTransferStatus 也认这一份");
  assert.match(cand, /\{ OR: \[\{ transportMode: p\.transportMode \}, \{ transportMode: null, order: \{ transportMode: p\.transportMode \} \}\] \}/);
  assert.match(cand, /filter\(\(s\) => !shipmentProblem\(factsOf\(s\), p\.transportMode\)\)/, "查询之后照样再用同一个判断过一遍");
});

console.log(`\n通过 ${passed} 项，失败 ${failures} 项`);
if (failures) process.exit(1);
