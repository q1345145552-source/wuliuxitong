/**
 * 员工端泰语版第一批：装柜（第 106 轮，2026-12-23）。不连库、不起服务。
 * 页面真点一遍的验收在浏览器里做（见第 106 轮回复）；这里钉住词条、后端提示对照和源码约定：
 *
 *   S1 词条：每个模块中泰两份键一样、没有空串（只有登记过的分隔符可以只是空格）、占位符一致；泰语是泰文、不混中文；模块之间没有重名的键
 *   S2 菜单 / 顶栏：员工端、管理端所有菜单项（roleMenus + roleFunctionGroups）、所有组名、手机底部入口、顶栏页面标题（尾货 / 货源除外）都有泰语
 *   S3 共用名字：柜子 / 运单状态名全有泰语；海运陆运的判断跟共享的 loadingModeProblem 逐个情况对得上；报关栏目名键跟共享 labels 一样；
 *      原来的中文函数（shipmentStatusZh、loadingModeName、loadingModeProblem）照旧返回中文
 *   S4 后端提示：把装柜几页调到的后端模块（还有前端自己抛的几句）源码里的中文提示逐句抽出来（含 + 拼接、多行、`${}` 模板、三元两头），
 *      每一句泰语都对得上、不走兜底；中文原话照给；对不上的给泰语「没有成功」并附原话
 *   S5 源码：三页 + 顶栏去掉注释后没有写死的中文；豁免逐条列出原因，而且每条豁免都还用得上（没用的要删）
 *   S6 语言开关：默认中文、记在 dh_staff_lang；/client、/m、尾货、货源不出开关
 *   S7 CI 登记了这个测试（build 任务）
 *   S8 新文件里没有看不见的字符
 *
 * 用法：npm run test:staff-i18n
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as msgs from "../apps/web/src/modules/staff-i18n/messages";
import * as lang from "../apps/web/src/modules/staff-i18n/lang";
import * as labelsTh from "../apps/web/src/modules/staff-i18n/labels";
import { isKnownStaffServerText, translateStaffError, translateStaffNotice } from "../apps/web/src/modules/staff-i18n/server-errors";
import { roleFunctionGroups, roleMenus, phoneTabs } from "../apps/web/src/modules/layout/menu-config";
import { SHIPMENT_STATUS_ZH, shipmentStatusZh } from "../apps/web/src/modules/shipment/shipment-status";
import { loadingModeName, loadingModeProblem } from "../packages/shared-types/loading-mode";
import { UNDO_STEP_CHANGED_MESSAGE } from "../apps/api/src/modules/containers/undo-step";
import { labels as CUSTOMS_LABELS } from "../packages/shared-types/customs-sheet";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释（块注释、JSX 注释、行尾 //，网址里的 // 不算） */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const THAI = /[฀-๿]/;
const CJK = /[一-鿿]/;
const FALLBACK_TH = "ทำรายการไม่สำเร็จ";

let passed = 0, failed = 0;
function check(name: string, fn: () => void): void {
  try { fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 8).join("\n   ")}`); }
}

// ---------- S4 用：从源码里把提示抽出来，算出所有可能的句子 ----------

/** 从 i 开始取一个表达式（到同层的 , ; ) } 为止） */
function grabExpr(src: string, i: number): string {
  let depth = 0, quote = "", out = "";
  for (; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      out += c;
      if (c === "\\") { out += src[++i]; continue; }
      if (c === quote) quote = "";
      else if (quote === "`" && c === "$" && src[i + 1] === "{") {
        // 模板里的 ${…}：原样抄到配对的 }
        let d = 0;
        for (i++; i < src.length; i++) { out += src[i]; if (src[i] === "{") d++; else if (src[i] === "}" && --d === 0) break; }
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; out += c; continue; }
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) { if (depth === 0) break; depth--; }
    if ((c === "," || c === ";") && depth === 0) break;
    out += c;
  }
  return out.trim();
}

/** 在同层找某个记号（跳过字符串、括号、正则字面量里的） */
function topLevel(expr: string, test: (i: number) => number): number[] {
  const hits: number[] = [];
  let depth = 0, quote = "";
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (quote) {
      if (c === "\\") { i++; continue; }
      if (c === quote) quote = "";
      else if (quote === "`" && c === "$" && expr[i + 1] === "{") { let d = 0; for (i++; i < expr.length; i++) { if (expr[i] === "{") d++; else if (expr[i] === "}" && --d === 0) break; } }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; continue; }
    if (c === "/" && /[(,=:?!&|]\s*$|^\s*$/.test(expr.slice(0, i))) { const end = expr.indexOf("/", i + 1); if (end > 0) { i = end; continue; } }
    if ("([{".includes(c)) { depth++; continue; }
    if (")]}".includes(c)) { depth--; continue; }
    if (depth === 0) { const n = test(i); if (n) { hits.push(i); i += n - 1; } }
  }
  return hits;
}

/** 变量 → 拿来代进去的样本值（新出现的变量没登记就报错，逼着补样本） */
const MODE_PROBLEMS = [loadingModeProblem(null, "sea"), loadingModeProblem("sea", null), loadingModeProblem("sea", "land"), loadingModeProblem("land", "sea")].filter((x): x is string => !!x);
const SAMPLES: Array<[RegExp, string[]]> = [
  [/^(?:[\w.]+\.)?(?:trackingNo|shipmentNo|reference)$/, ["THCN0001"]],
  [/^tag$/, ["THCN0001-1"]],
  [/^prefix$/, ["THCN0001-1 第1行："]],
  [/^labels\[\w+\]$/, Object.values(CUSTOMS_LABELS)],
  [/^(?:modeProblem|reason)$/, MODE_PROBLEMS],
  [/^CONTAINER_STATUS_LABEL\[/, ["装柜中", "已封柜"]],
  [/^SHIPMENT_STATUS_ZH\[/, ["已入库"]],
  [/^LOADING_TERMINAL_ZH\[/, ["已签收", "已退回", "已取消", "异常"]],
  [/^walkedBlocked\.map\(/, ["「装柜中」", "「已封柜」「到达凭祥口岸」"]],
  [/^sample$/, ["THCN0001「已入库」、THCN0002「运输中」"]],
  [/^(?:[\w.?]+\.)?containerNo$/, ["ZZTH1060001"]],
  [/^childTrackingNo$/, ["THCN0001-1"]],
  [/^otherZh$/, ["海运", "陆运"]],
  // containers/routes.ts 撤销时「运输方式对不上」那句的后半截（nowZh 三种 × otherZh 两种，照源码拼）
  [/^tail$/, [["陆运", "海运"], ["海运", "陆运"], ["未标注运输方式（按海运走）", "陆运"]].map(([now, other]) => `这个柜子现在是${now}，撤了柜子和货会对不上，没有撤销。要撤请先把运输方式改回${other}。`)],
  [/^(?:totalPkg|body\.pieceCount|totalLoaded)$/, ["9"]],
  [/^shipmentStatusZh\(/, ["已入库", "运输中"]],
  [/^raw$/, ["2026-13-01 25:00"]],
  [/^shipmentNextStatus$/, ["LOADED", "IN_TRANSIT"]],
  [/^ids$/, ["THCN0001(LOADED), THCN0002(IN_TRANSIT)"]],
  // 后端拿来拼提示的栏目名：预装清单 text() 的几个，加上 int-guard 调用处传的（箱数、装柜件数、卸柜件数）
  [/^label$/, ["搜索词", "仓库", "备注", "清单行", "柜号", "承运信息", "箱数", "装柜件数", "卸柜件数"]],
  [/^FCL_BLOCKED_MESSAGE$/, ["这是整柜的运单，请到「整柜管理」里处理，普通装柜流程不动它"]],
  [/^before\.problems\.join\(/, ["THCN0001：清单里放了 9 箱，这票货现在只剩 3 箱（可能被直接装柜装走了），请改箱数或移出"]],
  [/^PG_INT_MAX$/, ["2147483647"]],
  [/^(?:sum|a|b)$/, ["9"]],
  [/^taken$/, ["", "，别的预装清单已经占了 5 箱（YZ-20261223-001 3 箱、YZ-20261223-002 2 箱）"]],
  [/^(?:[\w.?]+\.)?(?:length|loaded|pieces|boxes|bills|count|max|n|can|left|total|want|reqPieces|nextSeq|version|i|j|pieceCount)$|^\(?\w+ \+ 1\)?$|^MAX_\w+$|^reservedTotal\(/, ["9"]],
];
/** 没登记样本的变量（S4 最后要求为空：新出现的变量请在 SAMPLES 里补一条） */
const UNKNOWN_VARS: string[] = [];
function sampleOf(expr: string, where: string): string[] {
  const e = expr.trim().replace(/^\((.*)\)$/s, "$1").trim();
  if (/^(?:[\w.]+\.)?message$/.test(e)) return []; // 别处抛的原因，原话在它自己的出处里核
  for (const [re, vals] of SAMPLES) if (re.test(e)) return vals;
  UNKNOWN_VARS.push(`${where}：${e}`);
  return ["9"];
}

/** 一个表达式能拼出来的所有句子（三元两头都算，?? 取左边，左边是 e.message 时取右边） */
function evalExpr(expr: string, where: string): string[] {
  let e = expr.trim();
  while (/^\(.*\)$/s.test(e) && topLevel(e.slice(1, -1), () => 0).length === 0 && balanced(e.slice(1, -1))) e = e.slice(1, -1).trim();
  const q = topLevel(e, (i) => (e[i] === "?" && e[i + 1] !== "?" && e[i + 1] !== "." && e[i - 1] !== "?" ? 1 : 0));
  if (q.length) {
    const rest = e.slice(q[0] + 1);
    const colon = topLevel(rest, (i) => (rest[i] === ":" ? 1 : 0));
    // 嵌套三元：找到跟第一个 ? 配对的那个 :
    let pick = -1, need = 0;
    const marks = topLevel(rest, (i) => (rest[i] === "?" && rest[i + 1] !== "?" && rest[i + 1] !== "." && rest[i - 1] !== "?" ? 1 : rest[i] === ":" ? 1 : 0));
    for (const m of marks) { if (rest[m] === "?") need++; else if (need === 0) { pick = m; break; } else need--; }
    if (pick < 0 && colon.length) pick = colon[0];
    if (pick >= 0) return [...evalExpr(rest.slice(0, pick), where), ...evalExpr(rest.slice(pick + 1), where)];
  }
  const nn = topLevel(e, (i) => (e[i] === "?" && e[i + 1] === "?" ? 2 : 0));
  if (nn.length) {
    const left = e.slice(0, nn[0]);
    return /\.message\s*$/.test(left) ? evalExpr(e.slice(nn[0] + 2), where) : evalExpr(left, where);
  }
  const plus = topLevel(e, (i) => (e[i] === "+" && e[i + 1] !== "+" && e[i - 1] !== "+" ? 1 : 0));
  if (plus.length) {
    let acc = [""];
    let from = 0;
    for (const p of [...plus, e.length]) {
      const part = evalExpr(e.slice(from, p), where);
      if (!part.length) return [];
      acc = acc.flatMap((a) => part.map((b) => a + b)).slice(0, 400);
      from = p + 1;
    }
    return acc;
  }
  if (/^"(?:[^"\\]|\\.)*"$/.test(e) || /^'(?:[^'\\]|\\.)*'$/.test(e)) return [JSON.parse(e[0] === "'" ? `"${e.slice(1, -1).replace(/"/g, '\\"')}"` : e)];
  if (/^`[\s\S]*`$/.test(e)) {
    let acc = [""];
    const body = e.slice(1, -1);
    let i = 0;
    while (i < body.length) {
      const at = body.indexOf("${", i);
      if (at < 0) { acc = acc.map((a) => a + body.slice(i)); break; }
      acc = acc.map((a) => a + body.slice(i, at));
      let d = 0, j = at + 1;
      for (; j < body.length; j++) { if (body[j] === "{") d++; else if (body[j] === "}" && --d === 0) break; }
      const part = evalExpr(body.slice(at + 2, j), where);
      if (!part.length) return [];
      acc = acc.flatMap((a) => part.map((b) => a + b)).slice(0, 400);
      i = j + 1;
    }
    return acc;
  }
  return sampleOf(e, where);
}
function balanced(s: string): boolean { let d = 0; for (const c of s) { if (c === "(") d++; else if (c === ")" && --d < 0) return false; } return d === 0; }

/** 这些写法后面跟的就是给人看的提示 */
const TRIGGER = /(?:error: |BusinessError\(\s*|fail\(res, \d+, "[A-Z_]+", |bad\(res, |new Error\(\s*|throw Error\(\s*|message: |warning: |problem: |reason: |holdNotice: |return )/g;
function extractMessages(rel: string, cut?: (src: string) => string): string[] {
  const src = cut ? cut(code(rel)) : code(rel);
  const out = new Set<string>();
  for (const m of src.matchAll(TRIGGER)) {
    const expr = grabExpr(src, m.index! + m[0].length);
    if (!CJK.test(expr)) continue;
    // return 只收直接返回提示的（loadingModeProblem 这类），返回对象、JSX、数组的不算
    if (m[0] === "return " && !/^["`]/.test(expr) && !/^[\w.]+ \+ "/.test(expr)) continue;
    // 函数调用 / 对象 / 数组：不是一句提示（比如 message: t("..."), problem: f(x)）
    if (/^[\w.]+\(/.test(expr) && !/^[\w.]+\([^)]*\)\s*\+/.test(expr)) continue;
    if (/^[[{]/.test(expr)) continue;
    for (const s of evalExpr(expr, `${rel}:${src.slice(0, m.index).split("\n").length}`)) if (CJK.test(s)) out.add(s);
  }
  return [...out];
}

/** 装柜这几页调到的后端模块，还有前端自己抛的几句 */
const MESSAGE_SOURCES = [
  "apps/api/src/modules/loading-manifests/routes.ts",
  "apps/api/src/modules/loading-manifests/loading-rules.ts",
  "apps/api/src/modules/containers/routes.ts",
  "apps/api/src/modules/containers/status-flow.ts",
  "apps/api/src/modules/containers/status-time.ts",
  "apps/api/src/modules/containers/loading-mode.ts",
  "apps/api/src/modules/containers/track-containers.ts",
  "apps/api/src/modules/container-preloads/routes.ts",
  "apps/api/src/modules/container-preloads/rules.ts",
  "apps/api/src/modules/customs-sheets/routes.ts",
  "apps/api/src/modules/customs-sheets/carry-over.ts",
  "apps/api/src/modules/customs-sheets/photos.ts",
  "apps/api/src/modules/customs-sheets/source.ts",
  "apps/api/src/modules/core/fcl-scope.ts",
  "apps/api/src/modules/core/int-guard.ts",
  "packages/shared-types/loading-mode.ts",
  "apps/web/src/modules/customs-sheets/pictures.ts",
  "apps/web/src/modules/customs-sheets/workbook.ts",
  "apps/web/src/modules/customs-sheets/api.ts",
  "apps/web/src/services/container-preloads-api.ts",
];
/** customs-sheet.ts 里还有修改记录（diff「运单号」「新增」…），那些是数据不翻，只抽 throw 出来的 */
const THROW_ONLY_SOURCES = ["packages/shared-types/customs-sheet.ts"];
function extractThrows(rel: string): string[] {
  const src = code(rel);
  const out = new Set<string>();
  for (const m of src.matchAll(/throw (?:new )?Error\(\s*/g)) {
    const expr = grabExpr(src, m.index! + m[0].length);
    if (!CJK.test(expr)) continue;
    for (const s of evalExpr(expr, `${rel}:${src.slice(0, m.index).split("\n").length}`)) if (CJK.test(s)) out.add(s);
  }
  return [...out];
}

/** 别处组好再抛的（变量传进来的），抽取抽不到，手写样本 */
const HAND_SAMPLES = [
  UNDO_STEP_CHANGED_MESSAGE, // 装柜撤销记号对不上（2027-01-02，常量在 containers/undo-step.ts，路由里按变量传）
  "THCN0001：请先为本柜选择海运或陆运，本次没有装柜",
  "THCN0001：陆运运单不能装入海运柜，请核对柜内运单",
];

// ---------- S5 用：源码里允许留中文的地方 ----------
type Exempt = { file: string; re: RegExp; why: string };
const UI_FILES = [
  "apps/web/src/app/staff/container-loading/page.tsx",
  "apps/web/src/app/staff/container-loading/declaration/page.tsx",
  "apps/web/src/app/staff/container-loading/preloads/page.tsx",
  "apps/web/src/components/staff/ContainerPreloads.tsx",
  "apps/web/src/modules/customs-sheets/Editor.tsx",
  "apps/web/src/modules/customs-sheets/BillRows.tsx",
  "apps/web/src/modules/layout/RoleShell.tsx",
  "apps/web/src/modules/layout/WorkbenchFrame.tsx",
  "apps/web/src/modules/staff-i18n/StaffLangSwitch.tsx",
];
const PAGE = UI_FILES[0], PRE = UI_FILES[3], SHELL = UI_FILES[6], FRAME = UI_FILES[7], SWITCH = UI_FILES[8];
const EXEMPTS: Exempt[] = [
  { file: PAGE, re: /const STATUS_LABEL: Record<string, string> = \{[\s\S]*?\n\};/, why: "柜子状态的中文名表：中文模式照用；泰语由 labels.ts 的 STATUS_NAME_TH 按中文名换" },
  { file: PAGE, re: /const NEXT_STOP_DEFAULT_SEA: Record<string, string> = \{[\s\S]*?\n\};/, why: "「下一站」默认值会写进轨迹给客户看，属于数据，不翻" },
  { file: PAGE, re: /const NEXT_STOP_DEFAULT_LAND: Record<string, string> = \{[\s\S]*?\n\};/, why: "同上（陆运）" },
  { file: PAGE, re: /const WAREHOUSE_ZH: Record<string, string> = \{[\s\S]*?\n\};/, why: "仓库中文名表：中文模式照用；泰语用 WAREHOUSE_TH" },
  { file: PAGE, re: /"未关联客户"/, why: "跟后端数据比较（没挂客户的票 clientId 就是这四个字），不是显示文字" },
  { file: PRE, re: /const WAREHOUSES: Array<\[string, string\]> = \[[\s\S]*?\];/, why: "仓库下拉的中文名：中文模式照用；泰语用 WAREHOUSE_TH" },
  { file: PRE, re: /const MODE_ZH: Record<string, string> = \{[^}]*\};/, why: "海运 / 陆运中文名：中文模式照用；泰语用 LOADING_MODE_TH" },
  { file: PRE, re: /const STATUS_TABS: Array<\[string, string\]> = \[[^\n]*\];/, why: "清单状态页签中文名：中文模式照用；泰语用 PRELOAD_STATUS_TH" },
  { file: SHELL, re: /const ROLE_LABEL: Record<AuthRole, string> = \{[^}]*\};/, why: "角色中文名：中文模式照用；泰语用 shell 词条" },
  { file: SHELL, re: /const info = \{[\s\S]*?\};\s*console\.warn\([^\n]*\);/, why: "被踢回登录页时写到浏览器控制台的排查信息，给开发看，不在页面上" },
  { file: SHELL, re: /\{brand \? brand\.name : "湘泰物流"\}/, why: "品牌名，不翻" },
  { file: SWITCH, re: /btn\("zh", "中文"\)/, why: "语言名本身：「中文」按钮在两种语言下都写中文，跟「ไทย」一样用自己的文字" },
  { file: FRAME, re: /const PAGE_TITLES: Record<string, string> = \{[\s\S]*?\n\};/, why: "顶栏标题中文表：中文模式照用；泰语用 PAGE_TITLE_TH（测试 S2 核过全覆盖）" },
];

function main() {
  console.log("员工端泰语版第一批：装柜（第 106 轮）");

  check("S1 词条：每个模块两份键一样、不空、占位一致；泰语是泰文不混中文；模块之间没有重名", () => {
    const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
    // 只有标点 / 分隔符的词条（泰语那边是空格），不要求有泰文
    const separators = new Set(["clSentenceSep", "clWarnSep", "clColon", "clListSep", "clListComma", "clEtc", "clPeriod", "plColon", "plListComma", "csListComma", "csCountParen", "csLoadedNoticeNo", "csDraftDate", "plRowContainer", "plClosedBy", "plDeclLink", "csLoadedLine", "csPickN", "csVReadOnly", "csCellAria", "csSplitAria", "csRefAria"]);
    const seen = new Map<string, string>();
    let total = 0;
    for (const [name, mod] of Object.entries(msgs.STAFF_MODULES)) {
      const zh = mod.zh as Record<string, string>, th = mod.th as Record<string, string>;
      assert.deepEqual(Object.keys(th).sort(), Object.keys(zh).sort(), `${name}：两份词条键不一样`);
      for (const k of Object.keys(zh)) {
        total++;
        assert.ok(!seen.has(k), `键 ${k} 在 ${seen.get(k)} 和 ${name} 里重名`);
        seen.set(k, name);
        assert.ok(zh[k].length > 0, `${name}.${k} 中文是空串`);
        assert.ok(th[k].length > 0, `${name}.${k} 泰语是空串`);
        if (!separators.has(k)) assert.ok(zh[k].trim() && th[k].trim(), `${name}.${k} 只有空格`);
        assert.equal(ph(th[k]), ph(zh[k]), `${name}.${k} 两边的占位符不一样`);
        assert.ok(!THAI.test(zh[k]), `中文 ${k} 里混了泰文：${zh[k]}`);
        assert.ok(!CJK.test(th[k]), `泰语 ${k} 里混了中文：${th[k]}`);
        const bare = th[k].replace(/\{\w+\}/g, "").replace(/[\s·:;,.()/+\-—↗‹←→⚠️\dVA-Za-z³]/g, "");
        if (!separators.has(k) && bare) assert.ok(THAI.test(th[k]), `泰语 ${k} 里没有泰文：${th[k]}`);
      }
    }
    assert.ok(total >= 350, `词条才 ${total} 条，少得不对`);
    for (const k of separators) assert.ok(k in msgs.STAFF_ZH, `分隔符登记了不存在的键 ${k}`);
    // 占位只换一遍：值里带 {xx} 原样留着
    assert.equal(lang.fillTemplate("{a}-{b}", { a: "{b}", b: "x" }), "{b}-x");
    assert.equal(msgs.staffText("zh", "csSaved", { v: 3 }), "已保存版本 V3，可随时查看或重新导出");
    // 中文那份照抄原话（抽几句关键的）
    assert.equal(msgs.STAFF_ZH.shLogout, "退出账号");
    assert.equal(msgs.STAFF_ZH.csReadingSheet, "正在读取报关资料…");
    assert.equal(msgs.STAFF_ZH.plConfirmLabel, "确认装柜");
  });

  check("S2 菜单 / 顶栏：员工端、管理端所有菜单项、组名、手机底部入口、页面标题都有泰语", () => {
    for (const role of ["staff", "admin"] as const) {
      for (const item of roleMenus[role]) assert.ok(msgs.MENU_ITEM_TH[item.id], `${role} 菜单 ${item.id}「${item.label}」没有泰语`);
      for (const g of roleFunctionGroups[role]) {
        assert.ok(msgs.MENU_GROUP_TH[g.groupLabel], `${role} 组名「${g.groupLabel}」没有泰语`);
        for (const item of g.items) assert.ok(msgs.MENU_ITEM_TH[item.id], `${role} 菜单 ${item.id}「${item.label}」没有泰语`);
      }
      for (const tab of phoneTabs[role]) assert.ok(msgs.PHONE_TAB_TH[tab.label], `${role} 手机底部「${tab.label}」没有泰语`);
    }
    for (const v of [...Object.values(msgs.MENU_ITEM_TH), ...Object.values(msgs.MENU_GROUP_TH), ...Object.values(msgs.PHONE_TAB_TH), ...Object.values(msgs.PAGE_TITLE_TH)]) {
      assert.ok(v.trim() && !CJK.test(v), `菜单泰语里有空的或混了中文：${v}`);
    }
    const frame = read(FRAME);
    const table = frame.match(/const PAGE_TITLES: Record<string, string> = \{([\s\S]*?)\n\};/);
    assert.ok(table, "WorkbenchFrame 里找不到 PAGE_TITLES");
    const paths = [...table[1].matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]);
    const mine = paths.filter((p) => /^\/(staff|admin)(\/|$)/.test(p) && !/^\/staff\/(clearance|sourcing)(\/|$)/.test(p));
    assert.ok(mine.length >= 20, `员工 / 管理端标题才 ${mine.length} 条`);
    for (const p of mine) assert.ok(msgs.PAGE_TITLE_TH[p], `顶栏标题 ${p} 没有泰语`);
    for (const p of Object.keys(msgs.PAGE_TITLE_TH)) assert.ok(!/^\/staff\/(clearance|sourcing)/.test(p) && !/^\/(client|m)(\/|$)/.test(p), `${p} 不该在员工端泰语标题里`);
  });

  check("S3 共用名字：状态名全有泰语；海运陆运判断跟共享函数一致；报关栏目键一样；原中文函数没变", () => {
    for (const [code_, zh] of Object.entries(SHIPMENT_STATUS_ZH)) assert.ok(labelsTh.STATUS_NAME_TH[zh], `运单状态 ${code_}「${zh}」没有泰语`);
    const page = read(PAGE);
    const block = page.match(/const STATUS_LABEL: Record<string, string> = \{([\s\S]*?)\n\};/);
    assert.ok(block, "装柜页里找不到 STATUS_LABEL");
    const names = [...block[1].matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(names.length >= 25);
    for (const zh of names) assert.ok(labelsTh.STATUS_NAME_TH[zh], `柜子状态「${zh}」没有泰语`);
    assert.equal(labelsTh.statusNameIn("zh", "装柜中"), "装柜中");
    assert.equal(labelsTh.shipmentStatusIn("zh", "LOADED"), shipmentStatusZh("LOADED"));
    assert.ok(THAI.test(labelsTh.shipmentStatusIn("th", "LOADED")));
    const modes = [null, undefined, "", "sea", "land", "air"];
    for (const c of modes) for (const s of modes) {
      const zh = loadingModeProblem(c, s), th = labelsTh.loadingModeProblemTh(c, s);
      assert.equal(zh === null, th === null, `loadingModeProblem(${c}, ${s}) 两边一个有问题一个没有`);
      if (zh) { assert.ok(THAI.test(th!) && !CJK.test(th!)); assert.equal(translateStaffError(zh, "th"), th, `后端拼出来的「${zh}」要跟页面自己判的说法一样`); }
    }
    assert.equal(loadingModeName("sea"), "海运");
    assert.equal(loadingModeName("land"), "陆运");
    assert.equal(loadingModeName(null), "未标注");
    assert.equal(labelsTh.loadingModeNameTh("sea"), labelsTh.LOADING_MODE_TH.sea);
    assert.deepEqual(Object.keys(labelsTh.CUSTOMS_FIELD_TH).sort(), Object.keys(CUSTOMS_LABELS).sort(), "报关栏目泰语键跟共享 labels 不一样");
    for (const id of ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"]) assert.ok(labelsTh.WAREHOUSE_TH[id], `仓库 ${id} 没有泰语`);
    for (const st of ["open", "loaded", "cancelled", "all"]) assert.ok(labelsTh.PRELOAD_STATUS_TH[st], `清单状态 ${st} 没有泰语`);
  });

  check("S4 后端提示：源码里每一句都对得上泰语；中文原话照给；对不上的给泰语「没有成功」附原话", () => {
    const all = new Set<string>();
    const perFile: Record<string, number> = {};
    for (const f of MESSAGE_SOURCES) { const got = extractMessages(f); perFile[f] = got.length; got.forEach((s) => all.add(s)); }
    // 顶栏改密码弹窗：只核改密码接口那一段和密码规则（登录、注册那些不在员工端页面上）
    const changePwd = extractMessages("apps/api/src/modules/auth/routes.ts", (src) => {
      const from = src.indexOf('app.post("/auth/change-password"');
      assert.ok(from > 0, "auth/routes.ts 里找不到改密码接口");
      const to = src.indexOf("app.post(", from + 10);
      return src.slice(from, to > 0 ? to : undefined);
    });
    const policy = extractMessages("apps/api/src/modules/auth/password-policy.ts");
    assert.ok(changePwd.length >= 4 && policy.length >= 6, `改密码提示才抽到 ${changePwd.length} + ${policy.length} 句`);
    [...changePwd, ...policy].forEach((s) => all.add(s));
    for (const f of THROW_ONLY_SOURCES) { const got = extractThrows(f); perFile[f] = got.length; got.forEach((s) => all.add(s)); }
    HAND_SAMPLES.forEach((s) => all.add(s));
    assert.equal(UNKNOWN_VARS.length, 0, `这些变量没有样本值，请在 SAMPLES 里补：\n${UNKNOWN_VARS.join("\n")}`);
    // 抽取规则失灵（比如后端换了写法）会一句都抽不到，这里卡数量下限
    assert.ok(all.size >= 180, `才抽到 ${all.size} 句，抽取规则可能失灵了`);
    for (const f of ["apps/api/src/modules/loading-manifests/routes.ts", "apps/api/src/modules/containers/routes.ts", "apps/api/src/modules/container-preloads/routes.ts", "apps/api/src/modules/customs-sheets/routes.ts", "packages/shared-types/customs-sheet.ts"]) {
      assert.ok(perFile[f] >= 5, `${f} 才抽到 ${perFile[f]} 句`);
    }
    const missing: string[] = [];
    for (const s of all) {
      assert.equal(translateStaffError(s, "zh"), s, "中文模式要原话照给");
      assert.equal(translateStaffNotice(s, "zh"), s);
      const th = translateStaffError(s, "th");
      if (!isKnownStaffServerText(s) || th.startsWith(FALLBACK_TH + " (") || CJK.test(th)) missing.push(`${s}  →  ${th}`);
    }
    assert.equal(missing.length, 0, `这 ${missing.length} 句没有泰语：\n${missing.slice(0, 30).join("\n")}`);
    console.log(`   （核了 ${all.size} 句后端 / 前端提示）`);
    // 对不上的：泰语「没有成功」附中文原话；提醒类照原话；已经是泰文的不动；空的给通用泰语
    const unknown = "这是一句以后新加的提示";
    assert.ok(translateStaffError(unknown, "th").startsWith(FALLBACK_TH) && translateStaffError(unknown, "th").includes(unknown));
    assert.equal(translateStaffNotice(unknown, "th"), unknown);
    assert.equal(translateStaffError("ไม่พบตู้นี้", "th"), "ไม่พบตู้นี้");
    assert.ok(THAI.test(translateStaffError("", "th")));
  });

  check("S5 源码：三页 + 顶栏没有写死的中文（豁免逐条列原因，每条都还用得上）", () => {
    const leftovers: string[] = [];
    for (const f of UI_FILES) {
      let src = code(f);
      for (const ex of EXEMPTS.filter((x) => x.file === f)) {
        assert.ok(ex.re.test(src), `${f} 的豁免已经用不上了，请删掉：${ex.re}（${ex.why}）`);
        src = src.replace(new RegExp(ex.re.source, "g"), "");
      }
      src.split("\n").forEach((line, i) => { if (CJK.test(line) && !/console\.(?:warn|error|log|info)\(/.test(line)) leftovers.push(`${f}:${i + 1}  ${line.trim().slice(0, 120)}`); });
    }
    assert.equal(leftovers.length, 0, `还有写死的中文：\n${leftovers.join("\n")}`);
    for (const ex of EXEMPTS) assert.ok(ex.why.length > 4, "豁免要写原因");
    // 共享的中文函数不改：装柜页、预装页不再直接显示 shipmentStatusZh
    assert.ok(!/shipmentStatusZh\(/.test(code(PAGE)) && !/shipmentStatusZh\(/.test(code(PRE)), "页面里显示状态要走 shipmentStatusIn");
    // Finance2HoldPanel 这一轮不动：还在装柜页里用着，文件本身不 import 员工端词条
    assert.match(read(PAGE), /Finance2HoldPanel/);
    for (const f of fs.readdirSync(path.join(ROOT, "apps/web/src/components/finance2"))) assert.ok(!read(`apps/web/src/components/finance2/${f}`).includes("staff-i18n"), `finance2/${f} 不该改`);
  });

  check("S6 语言开关：默认中文、记在 dh_staff_lang；/client、/m、尾货、货源不出开关", () => {
    assert.equal(lang.DEFAULT_STAFF_LANG, "zh");
    assert.equal(lang.STAFF_LANG_STORAGE_KEY, "dh_staff_lang");
    assert.ok(lang.isStaffLang("th") && lang.isStaffLang("zh") && !lang.isStaffLang("en") && !lang.isStaffLang(null));
    const frame = code(FRAME);
    const fn = frame.match(/export function staffLangScope\(pathname: string\)[\s\S]*?\n\}/);
    assert.ok(fn, "WorkbenchFrame 里找不到 staffLangScope");
    // 把函数抠出来跑一遍
    const js = fn[0].replace(/\(pathname: string\)/, "(pathname)").replace(/: \{[^}]*\}\s*\{/, " {").replace(/export function/, "return function");
    const scope = new Function(js)() as (p: string) => { staffArea: boolean; showSwitch: boolean };
    for (const p of ["/staff", "/staff/container-loading", "/staff/container-loading/preloads", "/admin", "/admin/finance"]) assert.equal(scope(p).showSwitch, true, `${p} 要有开关`);
    for (const p of ["/client", "/client/imports", "/m", "/m/login", "/staff/clearance/products", "/staff/sourcing/quotes", "/agent"]) assert.equal(scope(p).showSwitch, false, `${p} 不该有开关`);
    assert.match(frame, /topbarExtra=\{showSwitch \? <StaffLangSwitch/);
    const sw = code(SWITCH);
    assert.match(sw, /"中文"/);
    assert.match(sw, /"ไทย"/);
    const hook = code("apps/web/src/modules/staff-i18n/useStaffLang.ts");
    assert.match(hook, /useSyncExternalStore/);
    assert.match(hook, /STAFF_LANG_STORAGE_KEY/);
  });

  check("S7 CI 登记了这个测试（build 任务）", () => {
    const pkg = JSON.parse(read("package.json"));
    assert.equal(pkg.scripts["test:staff-i18n"], "tsx scripts/test-staff-i18n.ts");
    const ci = read(".github/workflows/ci.yml");
    const buildJob = ci.slice(ci.indexOf("\n  build:"), ci.indexOf("\n  test-db:") > 0 ? ci.indexOf("\n  test-db:") : undefined);
    assert.match(buildJob, /run: npm run test:staff-i18n/);
  });

  check("S8 新文件里没有看不见的字符", () => {
    const dir = "apps/web/src/modules/staff-i18n";
    const files = [...fs.readdirSync(path.join(ROOT, dir)).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f}`),
      ...fs.readdirSync(path.join(ROOT, dir, "messages")).map((f) => `${dir}/messages/${f}`), "scripts/test-staff-i18n.ts", ...UI_FILES];
    for (const f of files) {
      const src = read(f);
      assert.ok(!/[\u200B-\u200D\u2060\uFEFF\u00AD]/.test(src), `${f} 里有零宽字符`);
      assert.ok(![...src].some((ch) => [0x0E3B, 0x0E3C, 0x0E3D, 0x0E3E, 0x0E5C, 0x0E5D].includes(ch.codePointAt(0)!)), `${f} 里有没分配的泰文码位`);
    }
  });

  console.log(`\n${passed} 通过，${failed} 失败`);
  if (failed > 0) process.exit(1);
}

main();
