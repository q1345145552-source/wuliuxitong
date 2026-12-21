/**
 * 唛头就是账号，客户名字只给内部看（2026-09-18 老板拍板，09-19 补全）。
 *
 * 老板原话：「唛头=账号，客户名字是只有我们内部看的」「标着『唛头』还是显示唛头……除了登录页是显示账号，内部其他地方都是显示唛头」。
 * 09-19 又定了两条：显示唛头时旁边**不带名字**（「显示唛头就行了」）；
 * 客户下预报单时自己填的那个「唛头」（mark 字段，常跟账号不一样）**原样不动**（「都标着『唛头』了，为什么还要改」）。
 *
 * 起因：超管「运单管理」→「详情」里的「唛头」写成了「有名字就显示名字」，XHH6700 显示成了「杨先」——
 * 而「杨先」名下有 3 个账号，线上 12 个名字对应了 37 个账号，只看名字分不清是哪个唛头。
 * 同一个写法还在打印标签、派送签收单「收货人」格、仓库版 / 普通版集货、财务、柜子收款、充值审核等十几处。
 *
 * ⚠️ 第一版测试是「按原来那几种写法逐字找」，两位复核一换写法（`||` 代替 `??`、多个空格、先赋给变量再显示）就拦不住。
 * 这一版反过来：**把页面和接口里每一处读客户名字的地方都找出来，逐处对「允许清单」**——
 * 允许的只有：类型声明、搜索（按名字也能搜）、客户管理页、老板点名保留名字的两处、以及内部接口给这些用的字段。
 * 多出任何一处（不管怎么写）都报错，报错里写清是哪个文件第几行，由改的人决定是改掉还是（问过老板后）加进清单。
 *
 * 代理端不在这份测试里：代理看的是他自己的客户，老板说带名字没事（components/agent、app/agent、[agentSlug]、agent-portal）。
 * 派送签收单上真印出来的是什么，由 test-lastmile-export 第 18、19 项真生成一张来核。
 * 用法：npm run test:mark-display
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { operatorNameForDisplay } from "../apps/api/src/modules/core/operator-visibility";
import { activeMarkOptions, withCurrentMark } from "../apps/web/src/modules/shared/client-ban";

const ROOT = process.cwd();
const read = (p: string): string => readFileSync(path.join(ROOT, p), "utf-8");
let failures = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✅ ${name}`);
  } catch (e) {
    failures++;
    console.log(`  ❌ ${name}\n     ${(e instanceof Error ? e.message : String(e)).split("\n").join("\n     ")}`);
  }
}

/** 去掉注释，但保留换行（行号还要对得上）。`//` 前面是 `:` 的不算（网址）。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(?<![:\\])\/\/.*$/gm, "");
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...walk(rel));
    else if (/\.(ts|tsx)$/.test(name) && !/\.d\.ts$/.test(name)) out.push(rel);
  }
  return out;
}

type Hit = { file: string; line: number; text: string };
/**
 * 任何 `X.name` / `X?.name` / `X!.name`（包括折行后行首的 `?.name`）都算「可能在读名字」，
 * 除非「X」在这个文件里明确不是客户（文件名、报错、品牌、代理……，见各自的 NOT_CLIENT 清单）。
 * ⚠️ 第 2 版只认一组写死的变量名，两位复核换个变量名（`selectedCl?.name`、`hit?.name`、`owner?.name`）就绕过去了，
 *    所以反过来：默认可疑，只放行点名的非客户对象。
 */
const DOT_NAME = /([\w$\])]*)\s*[?!]?\.name\b/g;
type NotClient = { file: RegExp; recv: RegExp; why: string };
/**
 * 不用「.name」也能读到名字的写法（第 3 轮两位实测绕过）：`row["name"]`、`const { name } = row`、`({ name }) => …`。
 * 现在代码里一处都没有，出现就算可疑（要用就改成唛头，或问过老板后加进允许清单）。
 */
const NAME_KEY = String.raw`(?:name|clientName|customerName)`;
const OTHER_NAME_READ = new RegExp(
  String.raw`\[\s*["'\x60]` + NAME_KEY + String.raw`["'\x60]\s*\]` +
  String.raw`|\b(?:const|let|var)\s*\{[^}]*\b` + NAME_KEY + String.raw`\b[^}]*\}\s*=` +
  String.raw`|\(\s*\{[^}]*\b` + NAME_KEY + String.raw`\b[^}]*\}[^)]*\)\s*=>`,
);
function suspiciousLine(file: string, text: string, field: RegExp, notClient: NotClient[]): boolean {
  const exempt = notClient.filter((n) => n.file.test(file));
  return field.test(text) || OTHER_NAME_READ.test(text) ||
    [...text.matchAll(DOT_NAME)].some((m) => !exempt.some((n) => n.recv.test(m[1])));
}
function scan(files: string[], field: RegExp, notClient: NotClient[]): Hit[] {
  const hits: Hit[] = [];
  for (const file of files) {
    stripComments(read(file)).split("\n").forEach((text, i) => {
      if (suspiciousLine(file, text, field, notClient)) hits.push({ file, line: i + 1, text: text.trim() });
    });
  }
  return hits;
}
type Allow = { file: string; re: RegExp; why: string };
/** 整行原样放行（别的写法照样拦），省得手写一长串转义 */
const exactLine = (line: string): RegExp => new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
function assertAllAllowed(hits: Hit[], allow: Allow[], generic: Array<{ re: RegExp; why: string }> = []): void {
  const bad = hits.filter((h) =>
    !generic.some((g) => g.re.test(h.text)) &&
    !allow.some((a) => a.file === h.file && a.re.test(h.text)));
  assert.equal(bad.length, 0, `这些地方在读客户名字，不在允许清单里（显示客户要用唛头 clientId）：\n${bad.map((h) => `${h.file}:${h.line}  ${h.text.slice(0, 160)}`).join("\n")}`);
}

/* ─────────────────────────── 页面 ─────────────────────────── */

const AGENT_SIDE = /\/components\/agent\/|\/app\/agent\/|\[agentSlug\]|\/services\/agent-api\.ts$/;
const webFiles = walk("apps/web/src").filter((f) => !AGENT_SIDE.test(f));

/** 页面里「读客户名字」：clientName / customerName 字段，或者任何不在 WEB_NOT_CLIENT 里的 `.name` */
const WEB_FIELD = /\bclientName\b|\bcustomerName\b/;
const WEB_NOT_CLIENT: NotClient[] = [
  { file: /./, recv: /^(?:file|f|certFile|error|e|err)$/, why: "文件名 / 报错名" },
  { file: /\/modules\/branding\/|\/app\/login\/page\.tsx$|\/app\/register\/page\.tsx$|\/modules\/layout\/RoleShell\.tsx$/, recv: /^(?:brand|info|current|state|r|a|b)$/, why: "品牌名" },
  { file: /\/app\/client\/track\/page\.tsx$/, recv: /^sessionBrand$/, why: "品牌名" },
  { file: /\/app\/admin\/agents\/|\/components\/admin\/agents\//, recv: /^(?:a|agent|resetFor)$/, why: "代理名" },
  { file: /\/app\/admin\/page\.tsx$/, recv: /^(?:clientForm|staffForm)$/, why: "客户管理 / 员工管理的编辑表单" },
  { file: /\/app\/admin\/page\.tsx$/, recv: /^(?:a|agentId\))$/, why: "开客户时选代理（代理名）" },
  { file: /\/services\/business-api\.ts$/, recv: /^a$/, why: "代理下拉（fetchAgentOptions）" },
  { file: /\/app\/client\/consolidation\/page\.tsx$/, recv: /^s$/, why: "品名汇总" },
  { file: /\/modules\/clearance-admin\//, recv: /^(?:c|r|p|item|form|detail|target|editing|confirmDelete|viewing|offlineTarget)$/, why: "尾货品名 / 分类名（商品内容，不是客户名字；只在后台尾货清仓页面）" },
  // 2026-12-14 第 74 轮询单工作台：handler = 跟进这张询单的员工（「跟进人：xx」「接手 xx 的询单」），不是客户；客户在这里只显示唛头 clientMark
  { file: /\/app\/m\/(?:clearance\/|clearance-data\.ts$)/, recv: /^(?:item|product|category|c|r)$/, why: "第 75 轮 App 尾货栏目：尾货品名 / 分类名（商品内容，不是客户名字）" },
  { file: /\/modules\/clearance-admin\//, recv: /^handler$/, why: "询单跟进人（员工名字，只在后台尾货清仓页面）" },
  // 2026-12-18 第 100 轮商品改动对照：product = 商品现在的样子、fields = 卖家改后的内容，.name 都是品名
  { file: /\/modules\/client-clearance\//, recv: /^(?:p|c|form|detail|offlineFor|product|content)$/, why: "第 101 轮 网站客户后台「我的尾货」：卖家自己上传的尾货品名 / 分类名（商品内容，不是客户名字）" },
  { file: /\/modules\/clearance-admin\/RevisionsPanel\.tsx$/, recv: /^(?:product|fields)$/, why: "尾货品名（商品改动对照，不是客户名字）" },
];

const WEB_GENERIC: Array<{ re: RegExp; why: string }> = [
  { re: /^\s*(?:readonly\s+)?(?:clientName|customerName)\??:\s*string\b[^,;]*[;,]?\s*$/, why: "类型声明（单独一行）" },
  { re: /^(?:[\w?]+:\s*[\w| ]+;\s*)*(?:clientName|customerName)\??:\s*string(?:\s*\|\s*null)?;/, why: "类型声明（一行里好几个字段）" },
];

const WEB_ALLOW: Allow[] = [
  // 报关资料（2026-12-16 Codex 建、12-20 Claude 接手）：这几处的 name 是「产品名称」（CustomsProduct.name / 申报行 name），不是客户名字；
  // 报关清单上客户那一格写的是唛头（mark = clientId）
  { file: "apps/web/src/modules/customs-sheets/BillRows.tsx", re: exactLine('{cell("name", p.name)}'), why: "报关资料：产品名称" },
  { file: "apps/web/src/modules/customs-sheets/Editor.tsx", re: exactLine("&& (!query || [bill.reference, base.mark, base.shipmentNo, ...bill.lines.map(l => l.name)].some(x => x.toLowerCase().includes(query))));"), why: "报关资料搜索：申报产品名称" },
  { file: "apps/web/src/modules/customs-sheets/workbook.ts", re: exactLine("while (j < lines.length && product.name === lines[j].name && product.photo === lines[j].photo"), why: "报关清单导出：同名产品合并" },
  { file: "apps/web/src/modules/customs-sheets/workbook.ts", re: /^Object\.assign\(values, \{ A: detail\.mark, B: detail\.reference, D: l\.name, E: t\.count, F: num\(l\.pcs\),$/, why: "报关清单导出：D 列产品名称（A 列是唛头）" },
  // ── 搜索：按名字也能搜，但不显示 ──
  { file: "apps/web/src/app/admin/prealerts/page.tsx", re: /^const searchText = `.*\$\{item\.clientName \?\? ""\}`\.toLowerCase\(\);$/, why: "预报单搜索" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^const searchText = `.*\$\{item\.clientName \?\? ""\}`\.toLowerCase\(\);$/, why: "预报单搜索" },
  { file: "apps/web/src/app/admin/consolidation/page.tsx", re: /^list = list\.filter\(\(t\) => .*\(t\.clientName \?\? ""\)\.toLowerCase\(\)\.includes\(s\)\);$/, why: "普通版集货搜索" },
  { file: "apps/web/src/app/staff/consolidation/page.tsx", re: /^list = list\.filter\(\(t\) => .*\(t\.clientName \?\? ""\)\.toLowerCase\(\)\.includes\(s\)\);$/, why: "普通版集货搜索" },
  { file: "apps/web/src/app/admin/whr-consolidation/page.tsx", re: /^\(cl\.name \?\? ""\)\.toLowerCase\(\)\.includes\(q\) \|\|$/, why: "建柜选客户搜索" },
  { file: "apps/web/src/app/admin/whr-consolidation/page.tsx", re: /^!q \|\| cl\.id\.toLowerCase\(\)\.includes\(q\) \|\| \(cl\.name \?\? ""\)\.toLowerCase\(\)\.includes\(q\)$/, why: "加客户搜索" },
  { file: "apps/web/src/app/staff/whr-consolidation/page.tsx", re: /^\.filter\(cl => !q \|\| cl\.id\.toLowerCase\(\)\.includes\(q\) \|\| \(cl\.name \?\? ""\)\.toLowerCase\(\)\.includes\(q\)\);$/, why: "加客户搜索" },
  { file: "apps/web/src/components/lastmile/LastmileAddressPanel.tsx", re: /^!keyword \|\| c\.id\.toLowerCase\(\)\.includes\(keyword\.toLowerCase\(\)\) \|\| c\.name\.toLowerCase\(\)\.includes\(keyword\.toLowerCase\(\)\)\);$/, why: "地址簿搜索" },
  { file: "apps/web/src/modules/lastmile/viewModel.ts", re: /^order\.clientName,$/, why: "派送工作台搜索（searchable 数组里的一项）" },
  // 运单列表「唛头 / 客户名」那一格筛选：拼的是「名字 + 唛头」一起搜
  { file: "apps/web/src/app/admin/page.tsx", re: /^trackingNo: "", domesticTrackingNo: "", clientName: "", warehouseId: "",$/, why: "运单筛选的初始值" },
  { file: "apps/web/src/app/admin/page.tsx", re: /^const cn = `\$\{item\.clientName \?\? ""\} \$\{item\.clientId \?\? ""\}`\.toLowerCase\(\);$/, why: "运单筛选" },
  { file: "apps/web/src/app/admin/page.tsx", re: /^if \(s\.clientName && !cn\.includes\(s\.clientName\.toLowerCase\(\)\)\) return false;$/, why: "运单筛选" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^clientName: "",$/, why: "运单筛选的初始值" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^const clientNameKeyword = shipmentSearch\.clientName\.trim\(\)\.toLowerCase\(\);$/, why: "运单筛选" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^const clientName = `\$\{item\.clientName \?\? ""\} \$\{item\.clientId \?\? ""\}`\.toLowerCase\(\);$/, why: "运单筛选" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^if \(clientNameKeyword && !clientName\.includes\(clientNameKeyword\)\) return false;$/, why: "运单筛选" },
  { file: "apps/web/src/modules/shipment/ShipmentSearch.tsx", re: /^clientName: "唛头 \/ 客户名",$|^const BASIC_FILTER_FIELDS = new Set<SearchField>\(\[.*"clientName".*\]\);$|^\{textField\("clientName"\)\}$/, why: "筛选格子的字段名 / 标签" },
  // 导出弹窗里的「唛头 / 客户名」那一格（2026-09-23）：跟运单筛选同一个格子，按唛头和名字都能搜，不显示名字
  { file: "apps/web/src/app/admin/page.tsx", re: /^\{ key: "clientName", label: "唛头 \/ 客户名", type: "text", placeholder: "唛头或客户名" \},$/, why: "导出条件里的搜索格" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^\{ key: "clientName", label: "唛头 \/ 客户名", type: "text", placeholder: "唛头或客户名" \},$/, why: "导出条件里的搜索格" },
  /* 筛选判断那份共用模块（modules/shipment/export-filter.ts）：整份都是「拿条件比数据」，不渲染任何东西。
     它把「名字 + 唛头」拼成一串只为了让搜索两样都能命中 —— 页面上显示什么不归它管。 */
  { file: "apps/web/src/modules/shipment/export-filter.ts", re: /^trackingNo: "", domesticTrackingNo: "", clientName: "", warehouseId: "", batchNo: "",$/, why: "空条件常量" },
  { file: "apps/web/src/modules/shipment/export-filter.ts", re: /^if \(has\(s\.clientName\) && !row\.clientName\.includes\(lower\(s\.clientName\)\)\) return false;$/, why: "按「唛头 / 客户名」筛" },
  { file: "apps/web/src/modules/shipment/export-filter.ts", re: /^clientName: `\$\{item\.clientName \?\? ""\} \$\{item\.clientId \?\? ""\}`\.toLowerCase\(\),$/, why: "搜索用的草堆：名字 + 唛头" },
  { file: "apps/web/src/modules/shipment/export-filter.ts", re: /^clientName: "",$/, why: "客户端那份没有这一项（客户只看自己的单）" },

  // ── 老板点名保留名字的两处（2026-09-18「这两个不要换」）──
  // 员工运单导出 2026-12-21 搬进 modules/shipment/waybill-excel-export.ts（一种产品一行），「归属用户」照旧写名字
  { file: "apps/web/src/modules/shipment/waybill-excel-export.ts", re: /^client: item\.clientName \?\? item\.clientId \?\? "-",$/, why: "员工运单导出「归属用户」" },
  { file: "apps/web/src/modules/shipment/waybill-excel-export.ts", re: /^\| "trackingNo" \| "itemName" \| "cargoType" \| "clientName" \| "clientId" \| "receivableAmountCny" \| "receivableCurrency"$/, why: "员工运单导出要用到哪些字段（类型声明）" },
  { file: "apps/web/src/app/staff/page.tsx", re: /^value=\{item\.clientName \?\? item\.clientId \?\? "—"\}$/, why: "员工运单「运单所属用户」" },

  // ── 客户管理页：名字就是在这里给内部看、给内部改的 ──
  // 客户管理搜索（2026-11-08 跟按归属筛一起挪进 modules/admin-clients/agent-filter.ts，搜的东西没变）
  { file: "apps/web/src/modules/admin-clients/agent-filter.ts", re: /^&& \(!q \|\| \[u\.id, u\.name, u\.companyName, u\.phone, u\.email\]\.some\(\(v\) => \(v \?\? ""\)\.toLowerCase\(\)\.includes\(q\)\)\),$/, why: "客户管理搜索" },
  // 按归属筛的下拉：这三行读的是代理名（代理名单那一行），逐行放行，同一个文件里别的 .name 照样拦（Codex 第 2 轮）
  { file: "apps/web/src/modules/admin-clients/agent-filter.ts", re: exactLine("rows.push({ id: a.id, name: a.name, loginId: a.loginId });"), why: "代理名（按归属筛的下拉）" },
  { file: "apps/web/src/modules/admin-clients/agent-filter.ts", re: exactLine("for (const r of rows) sameName.set(r.name, (sameName.get(r.name) ?? 0) + 1);"), why: "代理名（同名代理计数）" },
  { file: "apps/web/src/modules/admin-clients/agent-filter.ts", re: exactLine("label: (sameName.get(r.name) ?? 0) > 1 ? `${r.name}（${r.loginId ? `账号 ${r.loginId}` : `编号尾 ${r.id.slice(-6)}`}）` : r.name,"), why: "代理名（同名带账号）" },
  { file: "apps/web/src/app/admin/page.tsx", re: /^<span><strong>客户名字<\/strong> \{u\.name\}<\/span>$/, why: "客户管理卡片" },
  { file: "apps/web/src/app/admin/page.tsx", re: /^name: u\.name,$/, why: "客户管理「编辑」带出原名字" },
  { file: "apps/web/src/app/admin/page.tsx", re: /^<span><strong>姓名<\/strong> \{u\.name\}<\/span>$|^onClick=\{\(\) => void confirmToggleBan\(u\.id, u\.name, u\.status, loadStaff, "员工"\)\}$/, why: "员工管理（员工不是客户）" },

  // ── 尾货客户上传（第 100 轮任务书）：员工端尾货页面显示卖家「唛头 + 名字 + 电话」，只从这一个函数读（接口第 99 轮只在员工端给）──
  { file: "apps/web/src/modules/clearance-admin/ProductDetails.tsx", re: exactLine('return s?.name ?? "";'), why: "尾货卖家名字（员工端商品详情、改动、结算、举报共用，第 100 轮）" },

  // ── 不是客户名字 ──
  { file: "apps/web/src/app/admin/page.tsx", re: /^<Cell key=\{item\.name\} fill=\{item\.color\} \/>$/, why: "图表色块" },
  { file: "apps/web/src/app/client/page.tsx", re: /^<Cell key=\{item\.name\} fill=\{item\.color\} \/>$/, why: "图表色块" },
  { file: "apps/web/src/app/client/track/page.tsx", re: /^if \(option\.name\.toLowerCase\(\)\.includes\(normalized\)\) return true;$|^\{item\.name\}（\{item\.code\}）$/, why: "查件页的选项名" },

];

/* ─────────────────────────── 接口 ─────────────────────────── */

/** 代理端接口（代理看自己的客户）、登录（登录返回自己的名字，老板知道，不在这次改） */
const API_EXEMPT = /\/modules\/agent-portal\/|\/modules\/auth\//;
const apiFiles = walk("apps/api/src").filter((f) => !API_EXEMPT.test(f));
const API_FIELD = /\bclientName\w*\b|\bcustomerName\b/;
const API_NOT_CLIENT: NotClient[] = [
  { file: /./, recv: /^(?:this|target|error|e|err)$/, why: "报错类名" },
  // 当前登录的人：写进记录的「操作人 / 建柜人」。员工 / 管理员接口里是员工自己的名字；
  // 客户接口里不许用（客户自己操作记唛头，第 2b 项盯着），老记录显示时走 operatorNameForDisplay（第 11 项）
  { file: /./, recv: /^auth$/, why: "当前登录的人（员工 / 管理员）" },
  { file: /\/modules\/branding\//, recv: /^(?:brand|row)$/, why: "品牌名" },
  // input = 开代理 / 代理申请通过时填的那份（代理名字，2026-11-08 抽成共用函数）；reviewer = 处理代理申请的超管
  { file: /\/modules\/agents\//, recv: /^(?:a|agent|body|actor|input|reviewer)$/, why: "代理名 / 代理管理的输入 / 返现单操作人 / 代理申请的处理人" },
  { file: /\/modules\/admin\/routes\.ts$/, recv: /^(?:agent|body|updateData|created|updated|reviewer)$/, why: "客户管理 / 员工管理的增改、代理名、审核人" },
  { file: /\/modules\/shipments\/routes\.ts$/, recv: /^u$/, why: "轨迹操作人名字表" },
  { file: /\/modules\/shipments\/unload-item\.ts$/, recv: /^operator$/, why: "卸柜操作人（员工）" },
  // 国内仓整票转出（2026-12-18）：actor 是办转出的员工 / 管理员（客户调这些接口会 403），写轨迹「操作人」用
  { file: /\/modules\/origin-transfer\/routes\.ts$/, recv: /^actor$/, why: "办转出的员工 / 管理员（轨迹操作人）" },
  // 2026-10-06 从 /staff/orders 抽出来的建单拼装：operator 是调用方传进来的当前登录员工（auth），写轨迹「操作人」用
  { file: /\/modules\/orders\/new-order-rows\.ts$/, recv: /^operator$/, why: "建单 / 到货通知转运单的员工（轨迹操作人）" },
  // 2026-12-14 Double H App 尾货清仓（第 70 轮）：品名、分类名（商品 / 分类那一行、读请求的 body），
  // 以及员工权限列表 / 发布人的员工名字（u = 员工账号，只给后台）。客户的名字这个模块一处都不读
  { file: /\/modules\/clearance\//, recv: /^(?:r|row|p|s|b|u|out|before|after|category)$/, why: "尾货品名 / 分类名、员工名（发布人、权限列表，只给后台）" },
  // 2026-12-18 尾货客户上传（第 99 轮）：卖家填的商品内容（f = 读好的栏目、base = 借员工那套校验的结果、o = 待审改动里存的 JSON），都是品名，不是客户名字
  { file: /\/modules\/clearance\/(?:seller|revisions|revision-view)\.ts$/, recv: /^(?:f|base|o)$/, why: "卖家填的品名（商品内容，不是客户名字）" },
];
/**
 * 接口里允许出现客户名字的只有这些：都是**员工 / 超管**的列表接口，给上面那些「按名字也能搜」和老板保留的两处用。
 * ⚠️ 往外发的（派送签收单、客户自己的接口、财务 / 柜子收款的显示值）一处都不许有。
 */
const API_ALLOW: Allow[] = [
  // 报关资料版本的「谁存的」（2026-12-16 Codex 建）：员工 / 管理员自己的名字，只在内部历史里显示；客户、代理调不到这个接口
  { file: "apps/api/src/modules/customs-sheets/routes.ts", re: exactLine("...scope, version, sourceHash, authorId: author.userId, authorName: author.name || author.userId,"), why: "报关资料版本作者（内部员工）" },
  { file: "apps/api/src/modules/customs-sheets/carry-over.ts", re: exactLine("authorName: args.author.name || args.author.userId, note, snapshot: snapshot as unknown as Prisma.InputJsonValue,"), why: "预装清单确认装柜时带到柜子的报关资料第 1 版：作者是确认装柜的员工（内部员工名字，只给超管看）" },
  // 2026-12-18 尾货客户上传（第 99 轮任务书第 2 条）：员工 / 超管的尾货商品、结算、举报列表要给「卖家名字和电话」，好联系卖家取货、转账。
  // 只在要尾货审核权限（或超管）的后台接口里出；买家接口、卖家自己的接口一律不带（test-clearance-seller-db 盯着）
  { file: "apps/api/src/modules/clearance/products.ts", re: exactLine("seller: row.sellerId ? { id: row.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null } : null,"), why: "尾货商品员工端：卖家名字电话（第 99 轮）" },
  { file: "apps/api/src/modules/clearance/settlements.ts", re: exactLine("seller: { id: r.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null },"), why: "卖家结算列表：卖家名字电话（第 99 轮）" },
  { file: "apps/api/src/modules/clearance/reports.ts", re: exactLine("seller: p?.sellerId ? { id: p.sellerId, name: seller?.name ?? null, phone: seller?.phone ?? null } : null,"), why: "举报列表：卖家名字电话（第 99 轮）" },
  { file: "apps/api/src/modules/shipments/routes.ts", re: /^clientName: r\.order\?\.client\?\.name \?\? undefined,$/, why: "员工运单列表（运单所属用户 / 归属用户 / 搜索）" },
  { file: "apps/api/src/modules/admin/routes.ts", re: /^clientName: r\.order\?\.client\?\.name \?\? undefined,$/, why: "超管运单列表（搜索）" },
  { file: "apps/api/src/modules/admin/routes.ts", re: /^name: r\.name,$/, why: "客户管理 / 员工管理列表（/admin/users）" },
  { file: "apps/api/src/modules/orders/routes.ts", re: /^clientName: o\.client\?\.name \?\? null,$/, why: "员工预报单列表（搜索）" },
  { file: "apps/api/src/modules/consolidation/routes.ts", re: /^clientName: (?:t|task)\.client\.name,$/, why: "普通版集货员工 / 超管接口（搜索）" },
  { file: "apps/api/src/modules/admin-ops/routes.ts", re: /^clientName: order\?\.client\?\.name \?\? null,$/, why: "尾端派送列表（搜索）" },
  { file: "apps/api/src/modules/shipping-config/routes.ts", re: /^customerName: null as string \| null,$/, why: "运费配置：恒为空，没发名字" },
  // 对接海外仓财务系统（2026-11-04）：字段名沿用两边约定（修改清单 5.4），值一律是唛头，客户名字不出物流系统
  { file: "apps/api/src/modules/finance-link/views.ts", re: /^(clientName\?: string;|if \(isAgent\) item\.clientName = row\.clientId;)$/, why: "财务系统对接：字段名沿用约定，值是唛头" },
  // 给财务系统2 的只读接口（2026-11-19）：约定 2.7 客户名单带 name（老板 2026-11-19 定：只在财务新建客户档案时带过去参考，客户主要认唛头），
  // 只给财务系统2 后端（专用密钥），不给客户 / 代理看；代理名单的 name 是代理名字，不是客户名字
  { file: "apps/api/src/modules/finance2/views.ts", re: exactLine(`return { customerMark: user.id, name: user.name === "" ? null : user.name, agentId: user.agentId, active: user.status === "active" };`), why: "财务系统2 客户名单（约定 2.7）" },
  { file: "apps/api/src/modules/finance2/views.ts", re: exactLine("return { agentId: agent.id, name: agent.name };"), why: "财务系统2 代理名单：代理名字" },
];
/** 每个文件最多几处（防止在同一个文件里「照着允许的那行再抄一份」给客户接口） */
const API_MAX_PER_FILE: Record<string, number> = {
  "apps/api/src/modules/customs-sheets/routes.ts": 1, // 报关资料版本作者（员工自己的名字），见 API_ALLOW
  "apps/api/src/modules/customs-sheets/carry-over.ts": 1, // 同上：确认装柜带过去的第 1 版的作者
  "apps/api/src/modules/shipments/routes.ts": 1,
  "apps/api/src/modules/admin/routes.ts": 2,
  "apps/api/src/modules/orders/routes.ts": 1,
  "apps/api/src/modules/consolidation/routes.ts": 3,
  "apps/api/src/modules/admin-ops/routes.ts": 1,
  "apps/api/src/modules/shipping-config/routes.ts": 1,
  "apps/api/src/modules/finance-link/views.ts": 2,
  "apps/api/src/modules/finance2/views.ts": 2,
  "apps/api/src/modules/clearance/products.ts": 1,
  "apps/api/src/modules/clearance/settlements.ts": 1,
  "apps/api/src/modules/clearance/reports.ts": 1,
};

console.log("唛头显示（唛头=账号，客户名字只给内部看）");

check("1) 页面里每一处读客户名字的地方都在允许清单里（换写法也拦得住）", () => {
  const hits = scan(webFiles, WEB_FIELD, WEB_NOT_CLIENT);
  assert.ok(hits.length >= 20, `只扫到 ${hits.length} 处，扫描本身可能坏了`);
  assertAllAllowed(hits, WEB_ALLOW, WEB_GENERIC);
});

check("2) 接口里每一处读客户名字的地方都在允许清单里，且每个文件不超过该有的处数", () => {
  const hits = scan(apiFiles, API_FIELD, API_NOT_CLIENT);
  assert.ok(hits.length >= 8, `只扫到 ${hits.length} 处，扫描本身可能坏了`);
  assertAllAllowed(hits, API_ALLOW);
  const perFile = new Map<string, number>();
  for (const h of hits) perFile.set(h.file, (perFile.get(h.file) ?? 0) + 1);
  for (const [file, n] of perFile) {
    assert.ok(n <= (API_MAX_PER_FILE[file] ?? 0), `${file} 里有 ${n} 处客户名字，应该最多 ${API_MAX_PER_FILE[file] ?? 0} 处`);
  }
  // 往外发的、给客户的、财务的：一处都不许有（上面清单里本来就没有它们，这里点名再钉一次）
  for (const file of [
    "apps/api/src/modules/loading-manifests/routes.ts",
    "apps/api/src/modules/finance/routes.ts",
    "apps/api/src/modules/whr-consolidation/client-routes.ts",
    "apps/api/src/modules/whr-consolidation/long-term-price.ts",
    "apps/api/src/modules/agents/admin-routes.ts",
    "apps/api/src/modules/whr-consolidation/routes.ts",
    "apps/api/src/modules/whr-consolidation/staff-routes.ts",
  ]) {
    assert.ok(!perFile.has(file), `${file} 里出现了客户名字`);
  }
});

/**
 * 客户能调的接口（路径以 /client/ 开头）：查询里不许带名字、不许把客户整行带出来。
 * ⚠️ 上面那道扫描只看得见 `.name`，看不见「查询里 select 了 name，再把整个 client 对象原样返回」
 *    —— Opus 第 2 轮实测过这样能绕过（CLAUDE.md #31：接口返回里有就是泄漏）。
 */
const CLIENT_ROUTE_BAD = /\bname\s*:\s*true\b|\b(?:client|user|users|owner|customer)\s*:\s*true\b|\.\.\.\s*[\w.?]*\bclient\b|\[\s*["'\x60]name["'\x60]\s*\]|\{[^}]*\bname\b[^}]*\}\s*=\s*auth\b|([\w$\])]*)\s*[?!]?\.name\b/g;
/**
 * 「客户能调的接口」按**放不放客户进来**认：路径以 /client/ 开头，或者 requireRole 的名单里有 "client"
 * （第 3 轮两位报：/staff/shipments/images、/staff/orders/product-images 这种员工路径也放客户进来，原来只认路径前缀扫不到）。
 * 另外把名字叫 xxxForClient 的函数整个扫一遍（formatTaskForClient 这类写在接口外面、专给客户用的）。
 */
function bodyOfFunction(code: string, start: number): string {
  const open = code.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) return code.slice(start, i + 1);
  }
  return code.slice(start);
}
function clientRouteViolations(file: string, src: string): string[] {
  const code = stripComments(src);
  const routes = [...code.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*"([^"]+)"/g)];
  const out: string[] = [];
  const scanBody = (label: string, at: number, body: string, isBrand: boolean) => {
    for (const b of body.matchAll(CLIENT_ROUTE_BAD)) {
      // /client/brand 的品牌名不算。⚠️ auth.name 也算：客户自己操作时记唛头，不记客户名字（2026-09-19）
      if (isBrand && b[1] === "brand") continue;
      out.push(`${file}:${code.slice(0, at + b.index!).split("\n").length}  ${label}  ${b[0]}`);
    }
  };
  routes.forEach((m, i) => {
    const body = code.slice(m.index!, i + 1 < routes.length ? routes[i + 1].index! : undefined);
    const letsClientIn = m[1].startsWith("/client/") || /requireRole\([^)]*\[[^\]]*"client"/.test(body);
    if (letsClientIn) scanBody(m[1], m.index!, body, m[1] === "/client/brand");
  });
  for (const f of code.matchAll(/function\s+(\w*ForClient)\s*\(/g)) scanBody(f[1], f.index!, bodyOfFunction(code, f.index!), false);
  return out;
}
let clientRouteCount = 0;

check("2b) 客户能调的接口（/client/... 或放客户进来的）：查询里不带名字、不整行带出客户、不读名字（包括写记录时的 auth.name）", () => {
  const bad: string[] = [];
  for (const file of apiFiles) {
    const src = read(file);
    clientRouteCount += [...src.matchAll(/app\.(?:get|post|put|patch|delete)\(\s*"\/client\//g)].length;
    bad.push(...clientRouteViolations(file, src));
  }
  assert.ok(clientRouteCount >= 30, `只找到 ${clientRouteCount} 个客户接口，扫描本身可能坏了`);
  assert.equal(bad.length, 0, `客户接口里有名字：\n${bad.join("\n")}`);
});

check("3) 派送签收单「收货人」：没填就留空，不许退到客户名字（接口两条路都查）", () => {
  const ops = stripComments(read("apps/api/src/modules/admin-ops/routes.ts"));
  const lm = stripComments(read("apps/api/src/modules/loading-manifests/routes.ts"));
  // 收货人 / 联系人那几条兜底链上不许挂客户对象上的任何字段名 name（不管中间怎么写）
  for (const [who, src] of [["尾端派送", ops], ["装柜清单", lm]] as Array<[string, string]>) {
    for (const m of src.matchAll(/(?:contactName|receiverName)\s*[:=][^\n]*/g)) {
      assert.ok(!/client\??\.name|\.name\b/.test(m[0]), `${who}的收货人兜底里有名字：${m[0].trim()}`);
    }
  }
  // 往外发的两个导出接口连客户名字都不查（查了就容易被人顺手用上）
  const exportRoute = ops.slice(ops.indexOf('"/admin/lastmile/customer-export-data"'));
  const exportBody = exportRoute.slice(0, exportRoute.indexOf("app.get(", 10) > 0 ? exportRoute.indexOf("app.get(", 10) : undefined);
  assert.ok(!/client:\s*\{\s*select:\s*\{[^}]*\bname:\s*true/.test(exportBody), "客户签收单导出接口还在查客户名字");
  assert.ok(!/client:\s*\{\s*select:\s*\{[^}]*\bname:\s*true/.test(lm), "装柜清单导出接口还在查客户名字");
});

check("4) 超管运单详情、打印标签（超管、员工）上的唛头是账号", () => {
  assert.match(read("apps/web/src/components/admin/AdminShipmentDetail.tsx"), /\["唛头", display\(order\.clientId\)\]/, "详情「唛头」没用 clientId");
  for (const [who, file] of [["超管", "apps/web/src/app/admin/page.tsx"], ["员工", "apps/web/src/app/staff/page.tsx"]]) {
    const marks = [...read(file).matchAll(/openPrintLabel\(\{\s*marks:\s*([^,]+),/g)].map((m) => m[1]);
    assert.ok(marks.length >= 1, `${who}端找不到打印标签`);
    for (const m of marks) assert.match(m, /^\s*\w+\.clientId\b/, `${who}端标签唛头印的是 ${m}`);
  }
});

check("5) 选客户的下拉只显示唛头：选项值就是唛头，选中后按唛头认", () => {
  const staff = read("apps/web/src/app/staff/page.tsx");
  // 2026-10-08 起唛头下拉换成自己画的 MarkPicker（老板：浏览器自带的 datalist「太丑了」）。选项只有唛头：mark-options.ts 的 MarkOption 只有 id
  const pickers = [...staff.matchAll(/<MarkPicker\b[\s\S]*?\/>/g)].map((m) => m[0]);
  assert.equal(pickers.length, 2, `员工创建订单的两个客户下拉应该各有一处，找到 ${pickers.length} 处`);
  for (const p of pickers) assert.match(p, /options=\{allClientOptions\}/, "员工创建订单的唛头下拉选项不是 allClientOptions（只含唛头）");
  /* 2026-10-17 封禁的唛头不进挂单的下拉：选项改由 activeMarkOptions 出（去掉封禁的，只留 { id }）—— 函数真调一遍，确认只有唛头 */
  assert.match(staff, /activeMarkOptions\(staffClients\)\.forEach\(\(item\) => byId\.set\(item\.id, item\)\)/, "allClientOptions 里带了唛头以外的东西");
  assert.deepEqual(activeMarkOptions([{ id: "A1", name: "名字", status: "active" } as any]), [{ id: "A1" }], "activeMarkOptions 出来的选项带了唛头以外的东西");
  assert.match(read("apps/web/src/modules/layout/mark-options.ts"), /export type MarkOption = \{ id: string \};/, "唛头下拉的选项不能带客户名字");
  assert.ok(!/\.name\b/.test(stripComments(read("apps/web/src/modules/layout/MarkPicker.tsx"))), "唛头下拉组件里在读名字");
  // 跟唛头一字不差才算选中；⚠️ 不能先去空格再比：打到「XPP-0015 」（空格是长账号的一部分）会被当成短账号（Opus 第 3 轮）
  assert.equal([...staff.matchAll(/allClientOptions\.find\(\(c\) => c\.id === v\)/g)].length, 2, "选中后不是按唛头一字不差认的");
  assert.ok(!/allClientOptions\.find\(\(c\) => c\.id === v\.trim\(\)\)/.test(staff), "选客户先去了空格再比，打到一半的长账号会被当成短账号");
  // 不是完整唛头就清空「已选唛头」：线上有「XPP-0015」和「XPP-0015 XHH-6698」这种，一个是另一个的开头，
  // 只选不清的话打到一半会停在短的那个账号上（Opus 第 2 轮报）
  assert.equal([...staff.matchAll(/setForm\(\(f\) => \(\{ \.\.\.f, clientId: match \? match\.id : "" \}\)\)/g)].length, 2, "输入框不是完整唛头时没把「已选唛头」清空");
  // 超管两处、整柜询价一处：选项也只给唛头
  const admin = read("apps/web/src/app/admin/page.tsx");
  // 编辑运单 2026-10-19 搬进共用的 WaybillEditDialog（超管页 / 员工页都挂它）
  assert.match(read("apps/web/src/modules/orders/WaybillEditDialog.tsx"), /<MarkPicker value=\{form\.clientId\}[^\n]*options=\{withCurrentMark\(activeMarkOptions\(clientList\), snapshot\?\.form\.clientId\)\}/, "编辑运单的唛头下拉选项不是只有唛头");
  assert.deepEqual(withCurrentMark([{ id: "A1" }], "B2"), [{ id: "B2" }, { id: "A1" }], "留下原来那个唛头时也只带唛头");
  assert.match(admin, /<MarkPicker value=\{createForm\.clientId\}[^\n]*options=\{activeMarkOptions\(clientList\)\}/, "超管创建订单的唛头下拉选项不是只有唛头");
  assert.match(read("apps/web/src/components/client/FclInquiryPanel.tsx"), /options=\{\(props\.clients \?\? \[\]\)\.map\(\(c\) => \(\{ id: c\.id \}\)\)\}/, "整柜询价的唛头下拉选项不是只有唛头");
  // 下拉里一个字都不许拼名字（`${id} - ${name}`、`{c.id} - {c.name}` 这种）
  for (const file of ["apps/web/src/app/staff/page.tsx", "apps/web/src/app/admin/page.tsx", "apps/web/src/components/client/FclInquiryPanel.tsx"]) {
    const src = stripComments(read(file));
    // 只看客户对象（c / cl / item / client / u）上的 name；超管建客户时那个「开在代理『{a.name}』名下」是代理名字，不算
    const CLIENT_NAME = String.raw`\b(?:c|cl|item|client|u)\??\.name\b`;
    assert.ok(!new RegExp(String.raw`<option\b[^>]*>[^<]*` + CLIENT_NAME).test(src) && !new RegExp(String.raw`<option\b[^>]*value=\{\`[^\`]*` + CLIENT_NAME).test(src), `${file} 的下拉选项里还拼着名字`);
  }
});

check("6) 财务、柜子收款、尾端派送工作台、客户自己的仓库版页面：显示的是唛头", () => {
  assert.match(read("apps/api/src/modules/finance/routes.ts"), /client: t\.clientId \|\| "—",/, "财务页普通版那一行没显示唛头");
  // 仓库版那一行显示的是客户自填的唛头，按账号搜要靠单独发的 clientId
  assert.match(read("apps/api/src/modules/finance/routes.ts"), /clientId: p\.planCustomer\?\.clientId \?\? "",/, "财务页仓库版那一行没带账号，按账号搜不到");
  assert.match(read("apps/web/src/app/admin/finance/page.tsx"), /\(r\.clientId \?\? ""\)\.toLowerCase\(\)\.includes\(kw\)/, "财务页搜索不能按账号搜");
  const ops = read("apps/api/src/modules/admin-ops/routes.ts");
  assert.match(ops, /clientId: c\.clientId \|\| "—",/, "柜子收款仓库版客户明细没显示唛头");
  assert.match(ops, /clientId: t\.clientId \|\| "—",/, "柜子收款普通版客户明细没显示唛头");
  assert.match(read("apps/web/src/app/admin/settlement/page.tsx"), /↳ \{c\.clientId\}/, "柜子收款页面没显示唛头");
  assert.match(read("apps/web/src/modules/lastmile/LastmileDispatchWorkspace.tsx"), /<strong>\{customer\.clientId\}<\/strong>/, "尾端派送工作台客户标题没显示唛头");
  assert.match(read("apps/api/src/modules/whr-consolidation/client-routes.ts"), /clientId: auth\.userId,/, "客户仓库版接口没发唛头");
  assert.match(read("apps/web/src/app/client/whr-consolidation/page.tsx"), /\{detail\.clientId\}/, "客户仓库版页面顶上没显示唛头");
});

check("7) 员工仓库版导出表：「客户」列和小计行是唛头；客户自己填的「唛头」列原样不动", () => {
  const src = read("apps/web/src/app/staff/whr-consolidation/page.tsx");
  assert.match(src, /"目的地", "客户", "预报单号", "唛头"/, "导出表头不对");
  assert.equal([...src.matchAll(/p\.destinationTh, c\.clientId,/g)].length, 3, "导出三种行的「客户」列不全是唛头");
  assert.match(src, /`\$\{c\.clientId\} 小计`/, "小计行不是唛头");
  // 客户自己填的唛头（pa.mark）老板说不动（2026-09-19）
  assert.match(src, /c\.clientId, pa\.trackingNo, pa\.mark,/, "导出表「唛头」列被改了（客户自己填的唛头原样不动）");
});

check("8) 客户自己填的「唛头」原样显示，没被换成账号（2026-09-19 老板：「都标着『唛头』了，为什么还要改」）", () => {
  assert.match(read("apps/api/src/modules/finance/routes.ts"), /client: p\.mark \|\| "—",/, "财务页仓库版那一行被改了");
  const staffWhr = read("apps/web/src/app/staff/whr-consolidation/page.tsx");
  assert.match(staffWhr, /唛头：\{reviewTarget\.prealert\.mark \|\| "-"\}/, "员工仓库版审核弹窗里的唛头被改了");
});

check("9) 老板说保留名字的两处原样不动：员工运单「运单所属用户」、员工运单导出「归属用户」", () => {
  const staff = read("apps/web/src/app/staff/page.tsx");
  assert.match(staff, /label="运单所属用户"[\s\S]{0,200}value=\{item\.clientName \?\? item\.clientId \?\? "—"\}/, "「运单所属用户」被改了（老板说这个不换）");
  const staffExport = read("apps/web/src/modules/shipment/waybill-excel-export.ts");
  assert.match(staffExport, /\{ key: "client", header: "归属用户", level: "waybill"/, "导出「归属用户」这一列没了（老板说这个不换）");
  assert.match(staffExport, /client: item\.clientName \?\? item\.clientId \?\? "-"/, "导出「归属用户」被改了（老板说这个不换）");
  assert.ok(staff.includes("buildWaybillExcelSheet(source, minVolumeMap)"), "员工运单导出没接上那张表");
});

check("10) 自检：扫描真能抓到换了写法的「名字当唛头」（含两位复核第 2 轮实测绕过的写法）", () => {
  const WEB_AT = "apps/web/src/app/staff/page.tsx";
  for (const variant of [
    "<dd>{order.clientName || order.clientId}</dd>",
    "<dd>{ order.clientName  ??  order.clientId }</dd>",
    "const who = row.clientName; return <b>{who}</b>;",
    "{allClientOptions.find((c) => c.id === row.clientId)?.name ?? row.clientId}",
    "<option value={c.id}>{c.id} - {c.name}</option>",
    "value={`${item.id} - ${item.name}`}",
    "<strong>{selectedCl?.name}</strong>",
    "const hit = staffClients.find((c) => c.id === id); return hit?.name;",
    "?.name ?? \"\"}",
    "<td>{target.name}</td>",
    "const zzLeak = (row: any) => <td>{row[\"name\"]}</td>;",
    "const { name } = row;",
    "const { id, name: who } = row;",
    "rows.map(({ name }) => <td>{name}</td>)",
  ]) {
    assert.ok(suspiciousLine(WEB_AT, variant, WEB_FIELD, WEB_NOT_CLIENT), `页面扫描抓不到：${variant}`);
    assert.ok(!WEB_GENERIC.some((g) => g.re.test(variant.trim())), `页面扫描把它当成了类型声明放行：${variant}`);
    assert.ok(!WEB_ALLOW.some((a) => a.file === WEB_AT && a.re.test(variant.trim())), `页面允许清单把它放行了：${variant}`);
  }
  const API_AT = "apps/api/src/modules/admin/routes.ts";
  for (const variant of [
    "contactName: order?.receiverNameTh?.trim() || defaultAddress?.contactName || order?.client?.name || \"\",",
    "client: t.client?.name ?? t.clientId,",
    "customerName: customer.client.name,",
    "owner: users.find((u) => u.id === clientId)?.name ?? \"\",",
    "who: row.client!.name,",
    "owner: owner?.name,",
  ]) {
    assert.ok(suspiciousLine(API_AT, variant, API_FIELD, API_NOT_CLIENT), `接口扫描抓不到：${variant}`);
    assert.ok(!API_ALLOW.some((a) => a.file === API_AT && a.re.test(variant.trim())), `接口允许清单把它放行了：${variant}`);
  }
  // 客户接口：select 了 name 再整个 client 原样返回、include client: true、展开 client —— 都要抓到
  for (const route of [
    'app.get("/client/x", async (req, res) => { const c = await prisma.a.findFirst({ include: { client: { select: { name: true, phone: true } } } }); ok(res, { client: c.client }); });',
    'app.get("/client/x", async (req, res) => { const c = await prisma.a.findFirst({ include: { client: true } }); ok(res, c); });',
    'app.get("/client/x", async (req, res) => { const c = await prisma.a.findFirst({}); ok(res, { ...c.client }); });',
    'app.get("/client/x", async (req, res) => { const { name } = auth; ok(res, { who: name }); });',
    'app.get("/client/x", async (req, res) => { ok(res, { who: auth["name"] }); });',
    'app.get("/staff/x", async (req, res) => { const auth = requireRole(req, res, ["client", "staff"]); ok(res, { who: u.name }); });',
    'function formatThingForClient(t: any) { return { who: t.client.name }; }',
  ]) {
    assert.ok(clientRouteViolations("x.ts", route).length > 0, `客户接口扫描抓不到：${route}`);
  }
  // 已知抓不到的：解构（`({ name }) => name`）。这类写法靠代码复查，不靠这份测试。
});

check("11) 超管看记录时，客户自己操作的那几步「操作人」显示唛头（2026-09-19 老板：「改吧」）", () => {
  // 统一规则本身：客户那步给唛头，员工 / 管理员照旧给名字；缺 operatorId 的不瞎编
  const vis = read("apps/api/src/modules/core/operator-visibility.ts");
  assert.match(vis, /if \(log\.operatorRole === "client" && log\.operatorId\) return log\.operatorId;\s*return log\.operatorName \?\? "";/, "operatorNameForDisplay 规则被改了");
  assert.equal(operatorNameForDisplay({ operatorRole: "client", operatorId: "XHH6700", operatorName: "杨先" }), "XHH6700", "客户那步没显示唛头");
  assert.equal(operatorNameForDisplay({ operatorRole: "staff", operatorId: "u_staff1", operatorName: "小王" }), "小王", "员工那步被改成了账号");
  assert.equal(operatorNameForDisplay({ operatorRole: "admin", operatorId: "u_admin", operatorName: "老板" }), "老板", "管理员那步被改成了账号");
  assert.equal(operatorNameForDisplay({ operatorRole: "client", operatorId: "", operatorName: "杨先" }), "杨先", "缺账号时不该显示空白");
  // 发操作人给页面的每一处都要走这条规则（老记录里存的是客户名字，线上 9 条，库里不改）
  const uses: Array<[string, RegExp]> = [
    ["apps/api/src/modules/consolidation/routes.ts", /hideOperatorIdentity\(\{ \.\.\.formatted, operatorName: operatorNameForDisplay\(formatted\) \}, viewerRole\)/],
    ["apps/api/src/modules/whr-consolidation/routes.ts", /operatorName: canSeeOperatorIdentity\(auth\.role\) \? operatorNameForDisplay\(sl\) : undefined,/],
    ["apps/api/src/modules/whr-consolidation/staff-routes.ts", /operatorName: canSeeOperatorIdentity\(auth\.role\) \? operatorNameForDisplay\(sl\) : undefined,/],
    ["apps/api/src/modules/containers/routes.ts", /operatorName: operatorNameForDisplay\(log\),/],
    // 超管「删过的轨迹」：被删那条原样发回，客户那步也要换（第 3 轮 Opus）
    ["apps/api/src/modules/shipments/routes.ts", /log = \{ \.\.\.log, operatorName: operatorNameForDisplay\(log as /],
    // 2026-11-27 给财务系统2 的余额流水（/integrations/finance2-balance/v1/ledger）：客户自己付的那笔也给唛头
    ["apps/api/src/modules/finance2-balance/views.ts", /const shown = operatorNameForDisplay\(\{\s*operatorRole: r\.operator_id !== null && r\.operator_id === r\.client_id \? "client" : "staff",/],
    // 2026-11-27 员工 / 管理员按客户看余额流水（/staff/wallet/ledger）：只给管理员、客户自己付的那步给唛头
    ["apps/api/src/modules/wallet/admin-adjust-routes.ts", /operatorName: seeOperator\s*\? operatorNameForDisplay\(\{ operatorRole: r\.operatorId !== null && r\.operatorId === clientId \? "client" : "staff", operatorId: r\.operatorId, operatorName: r\.operatorName \}\)/],
  ];
  for (const [file, re] of uses) assert.match(stripComments(read(file)), re, `${file} 发操作人没走 operatorNameForDisplay`);
  // 除了上面这几处和两处「恢复被删的记录」原样搬回（不是显示），接口里不许再有人直接把 xx.operatorName 发出去
  const raw: string[] = [];
  for (const file of apiFiles) {
    stripComments(read(file)).split("\n").forEach((line, n) => {
      if (file.endsWith("/core/operator-visibility.ts")) return; // 规则本身
      // 任何对象上读 operatorName 都算，只放行：恢复被删记录时原样搬回（shipments / containers 两处的 before.），
      // 余额流水写入时透传参数（args.）
      const restoreFile = file.endsWith("/shipments/routes.ts") || file.endsWith("/containers/routes.ts");
      for (const m of line.matchAll(/([\w$\])]*)\s*[?!]?\.operatorName\b/g)) {
        if ((m[1] === "before" && restoreFile) || (m[1] === "args" && file.endsWith("/wallet/consolidation-balance.ts"))) continue;
        // 按客户看余额流水：把 r.operatorName 交给 operatorNameForDisplay 的那一处（上面 uses 里钉住了整句）
        if (m[1] === "r" && file.endsWith("/wallet/admin-adjust-routes.ts") && /operatorNameForDisplay\(\{ operatorRole: r\.operatorId/.test(line)) continue;
        raw.push(`${file}:${n + 1}  ${line.trim()}`);
      }
      // 方括号取值、解构（第 3 轮 Opus 实测绕过）
      if (/\[\s*["'\x60]operatorName["'\x60]\s*\]|\{[^}]*\boperatorName\b[^}]*\}\s*(?:=(?!=)|\)\s*=>)|\(\s*\{[^}]*\boperatorName\b[^}]*\}[^)]*\)\s*=>/.test(line)) raw.push(`${file}:${n + 1}  ${line.trim()}`);
      // 把一整条记录展开（...log / ...sl）发出去 = 连存的操作人一起带出去（第 3 轮 Opus：这个项目最常见的漏法）。
      // 现有 4 处逐个核过：普通版 formatStatusLog（后面马上换成 operatorNameForDisplay）、删掉的轨迹（同一行就换）、
      // 删轨迹时写审计原文（进库不发页面）、客户仓库版时间线（后面逐个字段挑，不带操作人）
      if (/\.\.\.\s*(?:log|sl|l|row|entry|record|lockedLog|before)\b/.test(line)) {
        const ok = (file.endsWith("/consolidation/routes.ts") && /^\.\.\.log,$/.test(line.trim())) ||
          (file.endsWith("/shipments/routes.ts") && /\{ \.\.\.log, operatorName: operatorNameForDisplay\(/.test(line)) ||
          (file.endsWith("/shipments/routes.ts") && /beforeJson: JSON\.stringify\(\{ \.\.\.lockedLog, /.test(line)) ||
          (file.endsWith("/whr-consolidation/client-routes.ts") && /\(\{ \.\.\.sl, trackingNo: pa\.trackingNo \}\)/.test(line));
        if (!ok) raw.push(`${file}:${n + 1}  ${line.trim()}（整条展开）`);
      }
    });
  }
  assert.equal(raw.length, 0, `这些地方直接发了记录里存的操作人（客户那步会是名字）：\n${raw.join("\n")}`);
  // 客户接口写记录：记唛头（第 2b 项已经不许客户接口里出现 auth.name，这里再点名钉住 5 处）
  const writes: Array<[string, number]> = [
    ["apps/api/src/modules/orders/routes.ts", 1],
    ["apps/api/src/modules/consolidation/routes.ts", 2],
    ["apps/api/src/modules/whr-consolidation/client-routes.ts", 2],
  ];
  for (const [file, n] of writes) {
    const got = [...stripComments(read(file)).matchAll(/operatorName: auth\.userId,/g)].length;
    assert.equal(got, n, `${file} 客户自己操作时记唛头的地方应该有 ${n} 处，找到 ${got} 处`);
  }
});

if (failures > 0) {
  console.log(`❌ 失败 ${failures} 项`);
  process.exit(1);
}
console.log("✅ 唛头显示：12 项全部通过");
