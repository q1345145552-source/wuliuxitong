/**
 * 装柜管理：点「搜索」以后右边自动打开搜出来的柜（2027-01-02 老板「改成搜完自动打开搜出来的柜子」）。
 *
 * 为什么有这个：原来搜索只换左边的列表，右边还开着搜索前的柜。老板搜一个 31 票、12 个客户的海运柜，
 * 右边开的却是另一个只装了 1 票的柜，点「按客户导出派送单」只看到 1 个客户，以为少了客户。
 *
 * 现在的规矩（只管员工点「搜索」那一下）：
 *   - 右边开着的柜还在结果里 → 不换
 *   - 不在 → 换成结果里的第一个
 *   - 一个都没搜到 → 右边马上收起来（显示「选择左侧装柜任务查看详情」；手机上正看详情就回到列表）
 *   - 搜索发出去以后员工自己又换了柜 → 听他的，不替他换
 *   - 有变化时悄悄重拉、建柜 / 删柜 / 撤销 / 改运输方式后的刷新：照旧不替员工换柜（只有右边空着时开第一个）
 *
 * 第 2 轮（第 1 轮审查 dsh A1 / Codex 1～3、6、7）顺带挡住几条「请求还在路上就换了柜」的路：
 *   - 悄悄重拉让路后补发时用的是旧闭包：不能再调一次 selectManifest 把刚开的柜清掉、卡在「加载中…」，也不能把员工刚点的柜换回去
 *   - 等撤销预览时换了柜：不弹这个柜的确认框、不撤（不然看着 B、撤的是 A）
 *   - 删柜 / 改运输方式请求在路上时换了柜：删完不把新柜关掉，改完不清新柜刚填的目标状态、下一站
 * 第 3 轮（第 2 轮审查 Codex 1 + 建议）：撤销预览单独一把门闩 —— 手机点「返回柜子列表」、离开这一页、再点一次撤销都作废旧预览；
 *   预览失败时人不在这个柜上就不报；弹框前再核对页面上现在看到的状态。收起右边（没搜到、删了这个柜）都回手机列表。
 * 第 4 轮（第 3 轮审查 Codex 4）：页面自己已经刷成新状态时只提示、不再非静默重拉（不清员工刚给下一步推进填的备注）。
 * 第 5 轮（第 3 轮审查 Codex 1～3，原来就有的撤销毛病，老板 1-2「接着改吧」）：
 *   - 手机上看不见详情（横屏转竖屏自动变成列表，没点「返回柜子列表」）也作废撤销预览
 *   - 预览回来时页面上盖着别的弹窗（另一个柜的超方提醒、物流轨迹、卸柜 / 选件数）：不弹撤销确认框，说一声
 *   - 页面上的状态等预览时变了又变回来也不弹；后台预览给记号（undoToken），真撤时带回去核对是不是同一笔
 *   测试顺带补了第 3 轮审查 Codex 5～7 说的缺口（撤第二个柜、手机正常撤、两份不同的预览、删柜 / 卸柜弹窗的先后）。
 *
 * 不连库、不起服务。S 开头：纯函数 + 从真源码原样抽出来跑；P 开头：在内存里真跑整个页面（假接口、回包先后由测试定，
 * hooks 和装模块的小工具照 test-search-loading.ts 那份）。
 * 用法：npm run test:cl-search-open（第一个参数可以换成别的页面文件，拿旧代码跑一遍看它红不红）
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { pickContainerAfterSearch } from "../apps/web/src/modules/staff/container-search-open";
import { LOADING_ZH } from "../apps/web/src/modules/staff-i18n/messages/container-loading";
import { undoStepToken } from "../apps/api/src/modules/containers/undo-step";

let pass = 0;
let failCount = 0;
const cases: Array<[string, () => void | Promise<void>]> = [];
const check = (name: string, fn: () => void | Promise<void>) => cases.push([name, fn]);

const REAL_PAGE = "apps/web/src/app/staff/container-loading/page.tsx";
const pagePath = process.argv[2] ?? REAL_PAGE;
const page = fs.readFileSync(pagePath, "utf8");

/** 从 from 开始、到 to 为止（不含 to）的那一段；找不到就报错 */
function between(src: string, from: string, to: string, startAt = 0): string {
  const a = src.indexOf(from, startAt);
  assert.ok(a >= 0, `找不到「${from.slice(0, 60)}」`);
  const b = src.indexOf(to, a + from.length);
  assert.ok(b > a, `「${from.slice(0, 40)}」后面找不到「${to.slice(0, 40)}」`);
  return src.slice(a, b);
}

const loadListBody = () => between(page, "const loadList = useCallback(", "}, [query, searchTrackingNo, statusFilter, modeFilter, selectedId, listGate]);");
const selectManifestBody = () => between(page, "const selectManifest = (id: string) => {", "\n  };\n");

// ======================= S：纯函数 + 从真源码原样抽出来跑 =======================

check("S1 纯函数：开着的柜还在结果里不换；不在换成第一个；没搜到收起来；本来没开、也没搜到不动", () => {
  assert.equal(pickContainerAfterSearch("A", ["B", "A", "C"]), null);
  assert.equal(pickContainerAfterSearch("A", ["A"]), null);
  assert.equal(pickContainerAfterSearch("A", ["B", "C"]), "B");
  assert.equal(pickContainerAfterSearch("A", []), "");
  assert.equal(pickContainerAfterSearch("", ["B", "C"]), "B");
  assert.equal(pickContainerAfterSearch("", []), null);
});

check("S2 「搜索」按钮点了走「搜完换柜」那条路；整页只有这一处带 fromSearch", () => {
  assert.equal(LOADING_ZH.clSearch, "搜索");
  const btnEnd = page.indexOf('{t("clSearch")}</button>');
  assert.ok(btnEnd > 0, "找不到「搜索」按钮");
  const btn = page.slice(page.lastIndexOf("<button", btnEnd), btnEnd);
  assert.match(btn, /^<button onClick=\{\(\) => void loadList\(\{ fromSearch: true \}\)\}/, "「搜索」按钮没交 fromSearch");
  assert.equal(page.split("fromSearch: true").length - 1, 1, "别的地方也交了 fromSearch：建柜、删柜、悄悄重拉都不该替员工换柜");
});

check("S3 别的刷新照旧：只有「loadList()」和「loadList({ silent: true })」两种，不带 fromSearch", () => {
  const calls = [...page.matchAll(/loadList\(([^)]*)\)/g)].map((m) => m[1].trim());
  const others = calls.filter((arg) => arg !== "" && arg !== "{ silent: true }" && arg !== "{ fromSearch: true }");
  assert.deepEqual(others, [], "有别的写法的 loadList 调用，去核一下它该不该换柜");
  assert.ok(calls.filter((arg) => arg === "").length >= 5, "建柜 / 删柜 / 撤销 / 改运输方式后的刷新应该都还是 loadList()");
});

check("S4 出发时记号：只有员工点「搜索」、不是悄悄重拉才记；记在发请求之前", () => {
  const body = loadListBody();
  const line = "const pickedAt = opts?.fromSearch === true && !silent ? selectSeqRef.current : -1;";
  assert.ok(body.includes(line), "记号那一句变了");
  assert.ok(body.indexOf(line) < body.indexOf("await fetchLoadingManifests(filter)"), "记号要在发请求之前记（记在回来以后就认不出搜索路上换过柜）");
  const run = new Function("opts", "silent", "selectSeqRef", `${line}\nreturn pickedAt;`) as (o: unknown, s: boolean, r: { current: number }) => number;
  assert.equal(run({ fromSearch: true }, false, { current: 7 }), 7);
  assert.equal(run(undefined, false, { current: 7 }), -1, "建柜 / 删柜后的 loadList() 不该记");
  assert.equal(run({ silent: true }, true, { current: 7 }), -1, "悄悄重拉不该记");
  assert.equal(run({ fromSearch: true, silent: true }, true, { current: 7 }), -1, "悄悄重拉就算带了也不记");
});

check("S5 回来时换柜：从真源码抽出来跑 —— 换 / 不换 / 收起来 / 搜索路上换过柜不动 / 看 ref / 旧闭包不再开 / 别的刷新照旧", () => {
  const snippet = between(loadListBody(), "setList(items);", "} catch (e) {");
  type Env = { pickedAt: number; openId: string; seqNow: number; items: string[]; selectedId: string };
  const run = (env: Env) => {
    const picked: string[] = [];
    const phone: boolean[] = [];
    const fn = new Function(
      "pickedAt", "selectedIdRef", "selectSeqRef", "items", "selectedId", "selectManifest", "pickContainerAfterSearch", "setList", "setPhoneShowDetail",
      snippet,
    );
    fn(env.pickedAt, { current: env.openId }, { current: env.seqNow }, env.items.map((id) => ({ id })), env.selectedId,
      (id: string) => picked.push(id), pickContainerAfterSearch, () => {}, (v: boolean) => phone.push(v));
    return { picked, phone };
  };
  const picked = (env: Env) => run(env).picked;
  // 员工点「搜索」、路上没换过柜（出发记的 3，回来还是 3）
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 3, openId: "L26", selectedId: "L26", items: ["MSDU"] }), ["MSDU"], "右边开着的柜不在结果里，要换成搜出来的");
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 3, openId: "L26", selectedId: "L26", items: ["X", "L26"] }), [], "开着的柜还在结果里，不换");
  assert.deepEqual(run({ pickedAt: 3, seqNow: 3, openId: "L26", selectedId: "L26", items: [] }), { picked: [""], phone: [] }, "一个都没搜到，右边收起来（手机回列表在 selectManifest 里，见 S8）");
  assert.deepEqual(run({ pickedAt: 3, seqNow: 3, openId: "L26", selectedId: "L26", items: ["MSDU"] }).phone, [], "搜到了就不动手机上看的是列表还是详情");
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 3, openId: "", selectedId: "", items: ["A", "B"] }), ["A"], "右边本来空着，开第一个");
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 3, openId: "", selectedId: "", items: [] }), [], "本来空着、也没搜到，不动");
  // 搜索路上员工自己点了别的柜（出发记的 3，回来变成 4）
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 4, openId: "B", selectedId: "B", items: ["MSDU"] }), [], "搜索路上员工自己换了柜，听他的");
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 4, openId: "B", selectedId: "B", items: [] }), [], "搜索路上员工自己换了柜，没搜到也不收");
  // 用的是回来那一刻开着的柜（ref），不是出发时拍下的 selectedId
  assert.deepEqual(picked({ pickedAt: 3, seqNow: 3, openId: "MSDU", selectedId: "L26", items: ["MSDU"] }), [], "要看回来那一刻右边开着哪个柜（selectedIdRef）");
  // 不是「搜索」那一下（建柜 / 删柜 / 撤销后的刷新、悄悄重拉）：照旧只在右边空着时开第一个
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 3, openId: "L26", selectedId: "L26", items: ["MSDU"] }), [], "别的刷新不替员工换柜");
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 3, openId: "", selectedId: "", items: ["A", "B"] }), ["A"], "一进页面右边空着，照旧开第一个");
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 3, openId: "", selectedId: "", items: [] }), [], "一进页面一个柜都没有，不动");
  // 第 2 轮（dsh A1 / Codex 1）：悄悄重拉让路后补发，用的是旧闭包 —— selectedId 还是空的，其实 ref 已经是搜出来的柜
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 5, openId: "X", selectedId: "", items: ["X"] }), [], "旧闭包说右边空着、ref 说开着 X：不能再开一次（会清掉详情卡在加载中）");
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 5, openId: "C", selectedId: "", items: ["B", "C"] }), [], "员工刚点了 C：旧闭包不能把右边换回第一个");
  // 删柜后：selectedId 是被删的旧柜、ref 已经清空 —— 照旧不自动开（原来的样子，这次不改）
  assert.deepEqual(picked({ pickedAt: -1, seqNow: 5, openId: "", selectedId: "OLD", items: ["X"] }), [], "删柜后照旧不自动开第一个");
});

check("S6 换柜都走 selectManifest，每换一次记号加一（只在真换的时候加；重复点当前柜不加）", () => {
  const body = selectManifestBody();
  const early = body.indexOf("return;\n    }");
  const sync = body.indexOf("selectedIdRef.current = id;");
  const bump = body.indexOf("selectSeqRef.current += 1;");
  assert.ok(early > 0 && sync > early, "selectManifest 开头「重复点当前柜」那段变了，去核一下");
  assert.ok(bump > sync && bump - sync < 120, "记号要紧跟在同步认主人那一句后面加");
  assert.equal(page.split("selectSeqRef.current +=").length - 1, 1, "别的地方也在改记号");
  assert.equal([...page.matchAll(/selectSeqRef\.current\s*(=(?!=)|-=|\+\+|--)/g)].length, 0, "别的地方把记号直接改了");
  assert.match(page, /const selectSeqRef = useRef\(0\);/);
});

check("S7 没搜到收起来以后右边显示的那句话还在", () => {
  assert.equal(LOADING_ZH.clPickManifest, "选择左侧装柜任务查看详情");
  assert.ok(page.includes('{t("clPickManifest")}'), "右边空着时没显示提示");
});

check("S8 selectManifest 从真源码抽出来跑：重复点（认 ref）不清详情、旧闭包再调同一个柜也不清；真换记号 +1；收起时马上收掉加载态", () => {
  const body = selectManifestBody();
  const inner = body.slice(body.indexOf("{") + 1);
  const names = ["selectedId", "selectedIdRef", "detailError", "loadDetail", "selectSeqRef", "cancelCustomerExport", "setSelectedShipments",
    "setBulkPieceDialog", "setUnloadDialog", "setBulkPieceCount", "setAddFailure", "setPreloadNotice", "setDetail", "setDetailError", "setLoadingDetail", "setPhoneShowDetail", "setSelectedId"];
  const run = (id: string, env: { selectedId: string; ref: string; seq: number; detailError?: string }) => {
    const log: string[] = [];
    const ref = { current: env.ref };
    const seq = { current: env.seq };
    const rec = (name: string) => (v?: unknown) => { log.push(v === undefined ? name : `${name}(${JSON.stringify(v)})`); };
    const fn = new Function(...names, "id", inner);
    fn(env.selectedId, ref, env.detailError ?? "", (x: string) => log.push(`loadDetail(${x})`), seq, rec("cancelCustomerExport"), rec("setSelectedShipments"),
      rec("setBulkPieceDialog"), rec("setUnloadDialog"), rec("setBulkPieceCount"), rec("setAddFailure"), rec("setPreloadNotice"), rec("setDetail"), rec("setDetailError"),
      rec("setLoadingDetail"), rec("setPhoneShowDetail"), rec("setSelectedId"), id);
    return { log, ref: ref.current, seq: seq.current };
  };
  const same = run("A", { selectedId: "A", ref: "A", seq: 4 });
  assert.deepEqual(same, { log: [], ref: "A", seq: 4 }, "重复点当前柜：什么都不动");
  const stale = run("A", { selectedId: "", ref: "A", seq: 4 });
  assert.deepEqual(stale, { log: [], ref: "A", seq: 4 }, "旧闭包（selectedId 还是空的）再调同一个柜：不能清详情、挂加载态（第 2 轮 dsh A1）");
  assert.deepEqual(run("A", { selectedId: "A", ref: "A", seq: 4, detailError: "网断了" }).log, ["loadDetail(A)"], "上次没加载出来，点它等于重试");
  const sw = run("B", { selectedId: "A", ref: "A", seq: 4 });
  assert.equal(sw.seq, 5, "真换柜记号要 +1");
  assert.equal(sw.ref, "B");
  for (const want of ["cancelCustomerExport", "setSelectedShipments({})", "setBulkPieceDialog(null)", "setUnloadDialog(null)", 'setBulkPieceCount("")', 'setAddFailure("")', 'setPreloadNotice("")', "setDetail(null)", "setLoadingDetail(true)", 'setSelectedId("B")']) {
    assert.ok(sw.log.includes(want), `换柜没做「${want}」（上一个柜的勾选、弹窗、提醒会带到新柜上）：` + sw.log.join("、"));
  }
  assert.ok(!sw.log.some((x) => x.startsWith("setPhoneShowDetail")), "换到别的柜不该动手机上看的是列表还是详情");
  const close = run("", { selectedId: "A", ref: "A", seq: 4 });
  assert.equal(close.seq, 5);
  assert.ok(close.log.includes("setLoadingDetail(false)") && close.log.includes('setSelectedId("")'), "收起来要马上收掉加载态：" + close.log.join("、"));
  assert.ok(close.log.includes("setPhoneShowDetail(false)"), "收起来时手机要回列表（第 3 轮 dsh 3）：" + close.log.join("、"));
});

check("S9 搜索失败（catch）不换柜：那一段里没有 selectManifest", () => {
  const catchPart = between(loadListBody(), "} catch (e) {", "} finally {");
  assert.ok(!catchPart.includes("selectManifest"), "搜索失败时不该动右边开着的柜");
});

/** 很小的假 DOM：假元素 + 只认 tag、.class、[attr]、[attr="v"] 这几种写法的选择器匹配（够测弹窗检查那几个选择器、外壳常驻的元素） */
type FakeEl = { tag: string; classes: string[]; attrs: Record<string, string>; visibility: string; getClientRects: () => unknown[] };
function parseSimple(sel: string) {
  const m = sel.trim().match(/^([a-z][a-z0-9-]*)?((?:\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/i);
  if (!m) throw new Error(`假 DOM 不认这个选择器：${sel}`);
  return {
    tag: (m[1] ?? "").toLowerCase(),
    classes: [...(m[2] ?? "").matchAll(/\.([\w-]+)/g)].map((x) => x[1]),
    attrs: [...(m[2] ?? "").matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map((x) => [x[1], x[2] ?? null] as const),
  };
}
function fakeEl(sel: string, shown = true, visibility = "visible"): FakeEl {
  const q = parseSimple(sel);
  return { tag: q.tag || "div", classes: q.classes, attrs: Object.fromEntries(q.attrs.map(([k, v]) => [k, v ?? ""])), visibility, getClientRects: () => (shown ? [{}] : []) };
}
function matchesSel(el: FakeEl, sel: string): boolean {
  const q = parseSimple(sel);
  if (q.tag && q.tag !== el.tag) return false;
  if (!q.classes.every((c) => el.classes.includes(c))) return false;
  return q.attrs.every(([k, v]) => k in el.attrs && (v === null || el.attrs[k] === v));
}
const queryAllFake = (els: FakeEl[], selList: string) => els.filter((el) => selList.split(",").some((one) => matchesSel(el, one)));
/** 全站外壳、这一页一直在的东西（都显示着）：弹窗检查绝不能把它们当成弹窗，不然所有撤销都被挡（第 5 轮审查 Codex 7）。
    左边菜单的遮罩没展开时也算显示着 —— 故意严一点：选择器要是把没展开的遮罩也认进去，这里就会挡 */
const SHELL_ELS = () => [
  "main.dashboard-layout.ledger-shell.has-phone-tabs", 'div.sidebar-overlay[aria-hidden="true"]', 'aside.dashboard-sidebar[aria-label="导航"]', "div.dashboard-content",
  "div.glass-topbar", 'button.mobile-hamburger[aria-expanded="false"]', 'nav.phone-tabbar[aria-label="常用入口"]', "span.phone-tab-badge",
  "div.cl-grid", "div.cl-list", "div.cl-detail", 'div[role="status"]', 'div[role="region"]', 'p[role="alert"]', "dialog", 'div[aria-modal="false"]',
].map((sel) => fakeEl(sel));

check("S10 页面上盖着的弹窗（blocking-dialog.ts）：超方提醒、aria-modal 弹窗、<dialog open>、外壳的修改密码框 / 手机菜单遮罩 / 底栏小面板都算；藏起来的不算；外壳常驻的东西不算", () => {
  let els: FakeEl[] = [];
  const doc = { querySelectorAll: (sel: string) => queryAllFake(els, sel) };
  // 故意改坏验证时可以换成改坏的副本（环境变量）；平时就是真文件
  const helper = process.env.CL_BLOCKING_DIALOG_FILE ?? "apps/web/src/modules/layout/blocking-dialog.ts";
  const mod = loadModule(helper, { document: doc, getComputedStyle: (el: any) => ({ visibility: el.visibility }) }, {}, () => undefined);
  els = SHELL_ELS();
  assert.equal(mod.blockingDialogOpen(), false, "只有外壳常驻的东西，不该算有弹窗");
  for (const sel of ["div[data-sanity-dialog]", 'div[role="alertdialog"][aria-modal="true"]', 'div[role="dialog"][aria-modal="true"]', "dialog[open]",
    "div[data-blocking-dialog]", 'div.sidebar-overlay.open[aria-hidden="true"]', 'div.phone-tab-sheet[role="dialog"]']) {
    els = [...SHELL_ELS(), fakeEl(sel)];
    assert.equal(mod.blockingDialogOpen(), true, `${sel} 显示着，该算有弹窗`);
    els = [...SHELL_ELS(), fakeEl(sel, false)];
    assert.equal(mod.blockingDialogOpen(), false, `${sel} 不占地方（display:none），不该算`);
    els = [...SHELL_ELS(), fakeEl(sel, true, "hidden")];
    assert.equal(mod.blockingDialogOpen(), false, `${sel} visibility:hidden，不该算`);
  }
  // 好几个同时在（第 6 轮审查 Codex 7）：藏着的在前、显示着的在后也得算；两个都藏着不算
  els = [...SHELL_ELS(), fakeEl("[data-sanity-dialog]", false), fakeEl('div[role="dialog"][aria-modal="true"]')];
  assert.equal(mod.blockingDialogOpen(), true, "藏着的在前、显示着的在后，该算有弹窗（不能只看第一个）");
  els = [...SHELL_ELS(), fakeEl('div[role="dialog"][aria-modal="true"]'), fakeEl("[data-sanity-dialog]", false)];
  assert.equal(mod.blockingDialogOpen(), true);
  els = [...SHELL_ELS(), fakeEl("[data-sanity-dialog]", false), fakeEl("div[data-blocking-dialog]", true, "hidden")];
  assert.equal(mod.blockingDialogOpen(), false, "两个都藏着，不该算");
  // 外壳真代码里那几个标记还在（第 6 轮审查 Codex 7 / dsh E1）：这里认的名字跟真页面对不上，上面测得再全也白测
  // 故意改坏验证时可以换成改坏的副本（环境变量）；平时就是真文件
  const shell = fs.readFileSync(process.env.CL_ROLESHELL_FILE ?? "apps/web/src/modules/layout/RoleShell.tsx", "utf8");
  const tabbar = fs.readFileSync("apps/web/src/modules/layout/PhoneTabBar.tsx", "utf8");
  assert.match(shell, /\{pwdOpen && \(\n        <div\n          data-blocking-dialog=""\n/, "修改密码框上没有 data-blocking-dialog 了");
  assert.ok(shell.includes('<div className={`sidebar-overlay ${sidebarOpen ? "open" : ""}`}'), "手机菜单遮罩展开时的 class 变了（弹窗检查认的是 .sidebar-overlay.open）");
  assert.ok(tabbar.includes('<div className="phone-tab-sheet" role="dialog"'), "底栏选一项的小面板 class 变了（弹窗检查认的是 .phone-tab-sheet）");
  assert.ok(tabbar.includes('<nav className="phone-tabbar"') && shell.includes("className={`dashboard-layout ledger-shell"), "外壳常驻元素的名字变了，上面假外壳要跟着改");
});

check("S11 撤销预览记号（后台 undo-step.ts）：有账本 = 最近一笔的 id；老柜子 = 柜子 + 状态 + 运输方式 + 时间表 + 封柜时间 + 推进时间 + 退到哪 + 这批推进记录，哪样变了都不一样、都没变就一样", () => {
  const box = { id: "a", currentStatus: "IN_TRANSIT", transportMode: "sea", statusDates: '{"SEALED":"2026-08-25T00:00:00.000Z"}', sealedAt: new Date("2026-08-25T00:00:00.000Z") as Date | null };
  const logs = [{ id: "sl_ctn_1", shipmentId: "s1", fromStatus: "loaded" }, { id: "sl_ctn_2", shipmentId: "s2", fromStatus: "loaded" }];
  const plan = { prevStatus: "SEALED", changedAt: new Date("2026-09-01T00:00:00.000Z"), pushLogs: logs };
  assert.equal(undoStepToken(box, "cpb_1", null), "ledger:cpb_1");
  assert.equal(undoStepToken(box, "cpb_1", plan), "ledger:cpb_1", "有账本只看是哪一笔");
  assert.notEqual(undoStepToken(box, "cpb_2", null), undoStepToken(box, "cpb_1", null), "撤了又推回来是新的一笔，记号得不一样");
  const legacy = undoStepToken(box, null, plan);
  assert.match(legacy, /^legacy:[0-9a-f]{32}$/);
  assert.equal(undoStepToken({ ...box, sealedAt: new Date(box.sealedAt!.getTime()) }, null, { ...plan, changedAt: new Date(plan.changedAt.getTime()), pushLogs: [logs[1], logs[0]] }), legacy,
    "什么都没变（记录的先后换一下也算没变），记号得一样（不然正常撤销会被误挡）");
  const boxChanges: Array<Record<string, unknown>> = [
    { id: "b" }, { currentStatus: "ARRIVED" }, { transportMode: "land" }, { transportMode: null }, { statusDates: null }, { statusDates: '{"SEALED":"2026-08-26T00:00:00.000Z"}' },
    { sealedAt: null }, { sealedAt: new Date("2026-08-25T00:00:00.001Z") }, // 第 6 轮审查 Codex 2：单独的封柜接口撤了又封，只有封柜时间不一样
  ];
  for (const change of boxChanges) assert.notEqual(undoStepToken({ ...box, ...change } as typeof box, null, plan), legacy, `改了 ${JSON.stringify(change)} 记号还一样`);
  // 第 5 轮审查 Codex 2：删掉一条重复的推进记录，柜子身上什么都没变，「这次推进是什么时候」变了 —— 记号得跟着变
  const planChanges: Array<{ prevStatus: string | null; changedAt: Date | null; pushLogs: typeof logs }> = [
    { ...plan, prevStatus: "LOADING" }, { ...plan, prevStatus: null },
    { ...plan, changedAt: new Date("2026-09-02T00:00:00.000Z") }, { ...plan, changedAt: null },
    // dsh 第 6 轮：推进时间不变、要撤的那批记录变了（同一毫秒两条删掉一条、多了一票的记录、推之前的状态不一样）
    { ...plan, pushLogs: [logs[1]] }, { ...plan, pushLogs: [...logs, { id: "sl_ctn_3", shipmentId: "s3", fromStatus: "loaded" }] },
    { ...plan, pushLogs: [logs[0], { ...logs[1], fromStatus: "departed" }] }, { ...plan, pushLogs: [] },
  ];
  for (const other of planChanges) assert.notEqual(undoStepToken(box, null, other), legacy, `计划改成 ${JSON.stringify(other)} 记号还一样`);
  // 认不出来的日期（线上 0 个，Codex 第 6 轮）：算记号不许抛错（原来 toISOString() 直接 500）
  const bad = new Date("bad");
  assert.doesNotThrow(() => undoStepToken({ ...box, sealedAt: bad }, null, { ...plan, changedAt: bad }));
});

check("S12 真请求封装（services/business-api.ts）：预览拿到的记号原样带回撤销；有账本 / 老柜子两种记号都原样交上去，没记号就不带这个字段；页面撤销交的是 preview.undoToken", async () => {
  const sent: Array<{ url: string; method: string; body: any }> = [];
  const core = {
    apiBaseUrl: () => "http://api.test", authHeaders: () => ({ Authorization: "Bearer t" }), apiRequest: async () => ({}),
    parseApiResponse: async (r: { json: () => Promise<unknown> }) => r.json(),
    fetchWithSession: async (url: string, init: { method: string; body: string }) => { sent.push({ url, method: init.method, body: JSON.parse(init.body) }); return { json: async () => ({ ok: true }) }; },
  };
  const previewPayload = { mode: "legacy", currentStatus: "ARRIVED", prevStatus: "IN_TRANSIT", revertCount: 1, keep: [], undoToken: "legacy:fedcba9876543210fedcba9876543210" };
  const gets: string[] = [];
  (core as any).fetchWithSession = async (url: string, init: { method: string; body?: string }) => {
    if (init.method === "GET") { gets.push(url); return { json: async () => previewPayload }; }
    sent.push({ url, method: init.method, body: JSON.parse(init.body!) });
    return { json: async () => ({ ok: true }) };
  };
  // 故意改坏验证时可以换成改坏的副本（环境变量；相对路径照真文件的位置找）；平时就是真文件
  const realApi = "apps/web/src/services/business-api.ts";
  const api = loadModule(process.env.CL_BUSINESS_API_FILE ?? realApi, { URLSearchParams, encodeURIComponent, setTimeout, clearTimeout }, {}, (name) => (name.endsWith("/core-api") ? core : undefined), realApi);
  // 预览（GET）拿到的记号原样带回撤销（POST）—— 预览那一层把记号丢了，新页面就退化成不带记号的老页面（第 6 轮审查 Codex 7）
  const pv = await api.fetchUndoPreview("d");
  assert.deepEqual(gets, ["http://api.test/admin/containers/status/undo-preview?id=d"]);
  assert.equal(pv.undoToken, previewPayload.undoToken, "预览封装把 undoToken 丢了");
  await api.undoContainerStatus("d", pv.currentStatus, pv.undoToken);
  assert.deepEqual(sent.pop()?.body, { id: "d", expectStatus: "ARRIVED", undoToken: previewPayload.undoToken });
  await api.undoContainerStatus("a", "IN_TRANSIT", "ledger:cpb_1");
  await api.undoContainerStatus("b", "ARRIVED", "legacy:0123456789abcdef0123456789abcdef");
  await api.undoContainerStatus("c", "SEALED");
  assert.deepEqual(sent.map((x) => x.body), [
    { id: "a", expectStatus: "IN_TRANSIT", undoToken: "ledger:cpb_1" },
    { id: "b", expectStatus: "ARRIVED", undoToken: "legacy:0123456789abcdef0123456789abcdef" },
    { id: "c", expectStatus: "SEALED" },
  ], "撤销请求交上去的不对：" + JSON.stringify(sent));
  assert.ok(sent.every((x) => x.method === "POST" && x.url === "http://api.test/admin/containers/status/undo"), JSON.stringify(sent));
  assert.equal(page.split("undoContainerStatus(").length - 1, 1, "页面里撤销请求不止一处，去核一下每处都带记号");
  assert.ok(page.includes("await undoContainerStatus(selectedId, detail.status, preview.undoToken);"), "页面撤销没带预览给的记号");
});

check("S13 「详情看不看得见」跟详情区的显示条件一个口径（手机列表、加载中、加载失败、没详情、详情不是选中的柜）；渲染时同步、stillOnIt 看它", () => {
  const still = page.split("\n").find((l) => l.includes("const stillOnIt = () =>"));
  assert.ok(still, "找不到 stillOnIt");
  assert.ok(still!.includes("detailShownRef.current &&"), "stillOnIt 没看详情现在看不看得见：" + still);
  assert.match(page, /\n  const detailHidden = \(isPhone && !phoneShowDetail\) \|\| loadingDetail \|\| Boolean\(detailError\) \|\| !detail \|\| detail\.id !== selectedId;\n/);
  assert.match(page, /\n  detailShownRef\.current = !detailHidden;\n/);
  // 详情区自己：加载中 → 失败 → 没详情 → 详情，跟上面那句一个口径
  assert.ok(page.includes('{loadingDetail ? <p style={{ color: "var(--t-strong)", fontSize: 13 }}>{t("clLoading")}</p> : detailError ? ('), "详情区的显示条件变了，去核一下 detailHidden 还对不对");
});

// ======================= P：在内存里真跑整个页面 =======================
// 一个最小的 hooks 实现 + 装模块的小工具，照 test-search-loading.ts 那份（多了 useSyncExternalStore；入口文件可以换成旧代码，
// 它的相对路径照真页面的位置找）。

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type Rec = { value?: any; deps?: any[]; cleanup?: any };
function createRuntime() {
  let hooks: Rec[] = []; let cursor = 0; let effects: Array<() => void> = []; let dirty = false; let scratch = false;
  const same = (a?: any[], b?: any[]) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  const react: any = {
    useState(init: any) {
      if (scratch) return [typeof init === "function" ? init() : init, () => {}];
      const i = cursor++; if (!(i in hooks)) hooks[i] = { value: typeof init === "function" ? init() : init };
      const rec = hooks[i];
      return [rec.value, (v: any) => { const next = typeof v === "function" ? v(rec.value) : v; if (Object.is(next, rec.value)) return; rec.value = next; dirty = true; }];
    },
    useRef(v: any) { if (scratch) return { current: v }; const i = cursor++; if (!(i in hooks)) hooks[i] = { value: { current: v } }; return hooks[i].value; },
    useMemo(fn: () => any, deps: any[]) {
      if (scratch) return fn();
      const i = cursor++; const rec = hooks[i];
      if (rec && same(rec.deps, deps)) return rec.value;
      hooks[i] = { value: fn(), deps }; return hooks[i].value;
    },
    useCallback(fn: any, deps: any[]) { return react.useMemo(() => fn, deps); },
    useEffect(fn: () => any, deps?: any[]) {
      if (scratch) return;
      const i = cursor++; const rec = hooks[i];
      if (rec && deps && same(rec.deps, deps)) return;
      if (!rec) hooks[i] = { deps }; else rec.deps = deps;
      effects.push(() => { const r = hooks[i]; if (typeof r.cleanup === "function") r.cleanup(); r.cleanup = fn(); });
    },
    useSyncExternalStore(_subscribe: unknown, getSnapshot: () => any) { return getSnapshot(); },
  };
  react.useLayoutEffect = react.useEffect;
  react.Fragment = "fragment";
  function mount(Component: (p: any) => any, props: any) {
    hooks = []; let tree: any = null; const current = props;
    /** 先不跑 effect（模拟「页面已经画好、useEffect 还没跑」那一下，第 5 轮审查 Codex 7）：攒着，runHeldEffects 时再跑 */
    let hold = false; let held: Array<() => void> = [];
    const once = () => { cursor = 0; dirty = false; effects = []; tree = Component(current); const run = effects; effects = []; if (hold) held.push(...run); else run.forEach((e) => e()); };
    const flush = () => { let n = 0; do { once(); if (++n > 30) throw new Error("一直在重画，停不下来"); } while (dirty); };
    flush();
    const expand = (node: any): any => {
      if (Array.isArray(node)) return node.map(expand);
      if (!node || typeof node !== "object") return node;
      if (typeof node.type === "function") { scratch = true; let out: any; try { out = node.type(node.props); } finally { scratch = false; } return expand(out); }
      return { ...node, props: { ...node.props, children: expand(node.props?.children) } };
    };
    const all = (node: any): any[] => (Array.isArray(node) ? node.flatMap(all) : node && typeof node === "object" ? [node, ...all(node.props?.children)] : []);
    const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join("") : node && typeof node === "object" ? textOf(node.props?.children) : node == null || typeof node === "boolean" ? "" : String(node));
    return {
      flush,
      nodes: () => all(expand(tree)),
      text: () => textOf(expand(tree)),
      textOf,
      all,
      async settle() { for (let r = 0; r < 3; r++) { for (let i = 0; i < 6; i++) await tick(); flush(); } },
      holdEffects(v: boolean) { hold = v; },
      runHeldEffects() { const run = held; held = []; run.forEach((e) => e()); flush(); },
      /** 页面卸掉（离开这一页）：跑一遍所有 effect 的收尾 */
      unmount() { for (const r of hooks) if (r && typeof r.cleanup === "function") r.cleanup(); },
    };
  }
  return { react, mount };
}

/** 把一个 TSX / TS 文件装进 vm：相对路径照真文件加载，stubs 返回非 undefined 的就用桩；入口文件的相对路径按 resolveAs 的位置找 */
function loadModule(entry: string, globals: Record<string, any>, react: any, stubs: (name: string) => any, resolveAs = entry) {
  const ctx = vm.createContext({ console, Error, TypeError, Map, Set, WeakMap, Promise, JSON, Date, Math, Object, Array, String, Number, Boolean, RegExp, Symbol, ...globals });
  const cache = new Map<string, { exports: any }>();
  const jsx = (type: any, props: any, key?: any) => ({ type, props: props ?? {}, key });
  const entryAbs = path.resolve(entry);
  const dirOf = (file: string) => path.dirname(file === entryAbs ? path.resolve(resolveAs) : file);
  const resolveFile = (from: string, name: string): string => {
    const base = path.resolve(dirOf(from), name);
    for (const cand of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    throw new Error(`找不到 ${name}（从 ${path.basename(from)}）`);
  };
  const load = (file: string): any => {
    const hit = cache.get(file); if (hit) return hit.exports;
    const code = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} as any }; cache.set(file, mod);
    vm.runInContext(`(function(require,module,exports){${code}\n})`, ctx, { filename: file })((name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
      const stub = stubs(name);
      if (stub !== undefined) return stub;
      if (!name.startsWith(".")) throw new Error(`没备桩的 import：${name}（${path.basename(file)}）`);
      return load(resolveFile(file, name));
    }, mod, mod.exports);
    return mod.exports;
  };
  return load(entryAbs);
}

/** 假接口：要控制先后的都挂着，测试里一个个放；别的马上回 */
function makeApi(shipments: unknown[] = []) {
  const waiting: Record<string, Array<{ args: any[]; resolve: (v: unknown) => void; reject: (e: unknown) => void }>> = {};
  const calls: Record<string, any[][]> = {};
  const later = (name: string) => (...args: any[]) => {
    (calls[name] ??= []).push(args);
    return new Promise((resolve, reject) => { (waiting[name] ??= []).push({ args, resolve, reject }); });
  };
  const now = (name: string, value: unknown) => async (...args: any[]) => { (calls[name] ??= []).push(args); return value; };
  return {
    count: (name: string) => (calls[name] ?? []).length,
    pending: (name: string) => (waiting[name] ?? []).length,
    next(name: string) {
      const w = waiting[name]?.shift();
      assert.ok(w, `没有在等的 ${name} 请求（一共发过 ${(calls[name] ?? []).length} 次）`);
      return w!;
    },
    module: {
      fetchLoadingManifests: later("list"),
      fetchLoadingManifestDetail: later("detail"),
      fetchLoadingShipmentMap: now("map", []),
      fetchStaffShipments: now("shipments", shipments),
      fetchUndoPreview: later("undoPreview"),
      undoContainerStatus: later("undo"),
      deleteContainer: later("delete"),
      setManifestTransportMode: later("mode"),
      createLoadingManifest: later("create"),
      addShipmentToManifest: later("add"),
      removeShipmentFromManifest: later("remove"),
      updateContainerStatus: later("push"),
    },
  };
}

const item = (id: string, no: string, extra: Record<string, unknown> = {}) => ({
  id, manifestNo: no, warehouse: "wh_yiwu_01", status: "LOADING", transportMode: "sea", isFcl: false,
  carrierInfo: null, sealedAt: null, totalBills: 0, createdAt: "2027-01-01T00:00:00.000Z", ...extra,
});
const detailOf = (it: ReturnType<typeof item>, extra: Record<string, unknown> = {}) => ({ ...it, cargoRevision: "r1", statusChangedAt: null, bills: [], ...extra });
const A = item("a", "CLA001");
const B = item("b", "CLB002");
const C = item("c", "CLC003");
const NOS = ["CLA001", "CLB002", "CLC003"];

function openPage(opts: { phone?: boolean; shipments?: unknown[] } = {}) {
  const rt = createRuntime();
  const api = makeApi(opts.shipments);
  let live: null | (() => unknown) = null;
  const confirms: string[] = [];
  const answer = { ok: true };
  const win: any = {
    confirm: (m: string) => { confirms.push(m); return answer.ok; },
    dispatchEvent: () => true, addEventListener() {}, removeEventListener() {}, setInterval: () => 0, clearInterval() {}, setTimeout, clearTimeout,
  };
  /** 挂在 document.body 上的弹窗（超方提醒、物流轨迹、外壳的遮罩……）：测试里往这儿放假的，页面经 blocking-dialog.ts 查；
      外壳、这一页一直在的东西（SHELL_ELS）也放着 —— 正常撤销不能被它们挡（第 5 轮审查 Codex 7） */
  const overlays: FakeEl[] = [];
  const shell = SHELL_ELS();
  const doc = {
    activeElement: null, visibilityState: "visible", addEventListener() {}, removeEventListener() {},
    querySelectorAll: (sel: string) => queryAllFake([...shell, ...overlays], sel),
  };
  /** 手机宽度（转屏时测试里改它，再重画一遍） */
  const phone = { value: opts.phone === true };
  class Ev { type: string; constructor(type: string) { this.type = type; } }
  const Page = loadModule(pagePath, {
    window: win, document: doc, confirm: win.confirm, setTimeout, clearTimeout, Intl, AbortController, Event: Ev, queueMicrotask,
    getComputedStyle: (el: { visibility: string }) => ({ visibility: el.visibility }),
  }, rt.react, (name) => {
    if (name.endsWith("/services/business-api")) return api.module;
    if (name.endsWith("/modules/realtime/useRealtime")) return { useLiveRefresh: (o: { refresh: () => unknown }) => { live = o.refresh; } };
    if (name.endsWith("/modules/layout/useIsPhone")) return { useIsPhone: () => phone.value };
    if (name.endsWith("/auth/auth-session")) return { getOptionalSession: () => ({ role: "admin" }) };
    if (name.endsWith("/modules/shipment/ShipmentTrackModal")) return { openShipmentTrack() {} };
    if (name.endsWith("/modules/lastmile/exportDispatchWorkbooks")) return { downloadContainerCustomerWorkbook: async () => {}, downloadContainerDispatchWorkbook: async () => {} };
    if (name.endsWith("/components/finance2/Finance2HoldPanel")) return { Finance2HoldPanel: () => null };
    if (name.endsWith("/services/finance2-holds-api")) return { FINANCE2_HOLD_EVENT: "finance2-hold-change" };
    if (name.endsWith("/modules/layout/Toast")) return { __esModule: true, default: () => null };
    return undefined;
  }, REAL_PAGE).default;
  const h = rt.mount(Page, {});
  const find = (pred: (n: any) => boolean) => h.nodes().find(pred);
  const t = {
    h, api, confirms, answer,
    /** 同事动了东西、服务器推过来：页面悄悄重拉（不等它拉完） */
    live() { assert.ok(live, "页面没挂实时刷新"); void live!(); },
    text: () => h.text(),
    /** 右边开着的柜（标题）；没开就是 null */
    openNo(): string | null {
      const head = find((n) => n.props?.className === "cl-detail-head");
      const h2 = head ? h.all(head).find((n: any) => n.type === "h2") : undefined;
      return h2 ? h.textOf(h2).trim() : null;
    },
    /** 左边的卡片：柜号 + 是不是选中底色 */
    cards(): Array<{ no: string; on: boolean; node: any }> {
      const list = find((n) => n.props?.className === "cl-list");
      const kids = [list?.props?.children].flat(Infinity).filter((c: any) => c && typeof c === "object" && c.type === "div");
      return kids.map((c: any) => ({ no: NOS.find((no) => h.textOf(c).includes(no)) ?? "?", on: c.props.style?.background === "var(--c-blue-bg)", node: c }));
    },
    type(value: string) {
      const n = find((x) => x.type === "input" && x.props.placeholder === LOADING_ZH.clSearchContainer);
      assert.ok(n, "找不到柜号搜索框");
      assert.ok(!n.props.disabled, "柜号搜索框是灰的");
      n.props.onChange({ target: { value } }); h.flush();
    },
    search() {
      const b = find((x) => x.type === "button" && h.textOf(x).trim() === LOADING_ZH.clSearch);
      assert.ok(b, "找不到「搜索」按钮");
      assert.ok(!b.props.disabled, "「搜索」按钮是灰的");
      b.props.onClick(); h.flush();
    },
    clickCard(no: string) {
      const c = t.cards().find((x) => x.no === no);
      assert.ok(c, `左边没有 ${no}`);
      c!.node.props.onClick(); h.flush();
    },
    phoneView: () => find((n) => n.props?.className === "cl-grid")?.props["data-phone-view"],
    /** 转屏：宽度变成手机 / 电脑（useIsPhone 跟着变），页面重画 */
    setPhone(v: boolean) { phone.value = v; h.flush(); },
    /** 往页面上盖一个挂在 body 上的弹窗 / 遮罩（sel 写它长什么样，比如 ".sidebar-overlay.open"），返回「关掉它」 */
    overlay(sel: string, shown = true) {
      const o = fakeEl(sel, shown);
      overlays.push(o);
      return () => { overlays.splice(overlays.indexOf(o), 1); };
    },
    /** 按字找按钮（可以只给开头）、核对它没变灰再点 */
    press(label: string, prefix = false) {
      const b = find((x) => x.type === "button" && (prefix ? h.textOf(x).trim().startsWith(label) : h.textOf(x).trim() === label));
      assert.ok(b, `找不到「${label}」按钮`);
      assert.ok(!b.props.disabled, `「${label}」按钮是灰的`);
      void b.props.onClick(); h.flush();
    },
    undo() { t.press(LOADING_ZH.clUndo.split("{")[0], true); },
    /** 一进页面：列表回 items、右边自动开第一个、详情回来 */
    async start(items: Array<ReturnType<typeof item>>, firstDetail?: Record<string, unknown>) {
      await h.settle();
      api.next("list").resolve(items); await h.settle();
      const d = api.next("detail");
      assert.equal(d.args[0], items[0].id, "一进页面该开列表第一个");
      d.resolve(detailOf(items[0], firstDetail)); await h.settle();
      assert.equal(t.openNo(), items[0].manifestNo);
    },
    async resolveDetail(it: ReturnType<typeof item>, extra?: Record<string, unknown>) {
      const d = api.next("detail");
      assert.equal(d.args[0], it.id, `该拉 ${it.manifestNo} 的详情，拉的却是 ${d.args[0]}`);
      d.resolve(detailOf(it, extra)); await h.settle();
    },
  };
  return t;
}

check("P1 真页面：开着 A 搜出 B、C → 右边换成第一个 B、左边 B 是选中底色；再搜到一堆（B 也在里面）→ 不换、不重拉；搜 A → 换回 A", async () => {
  const t = openPage();
  await t.start([A, B, C]);
  t.type("CLB"); t.search(); await t.h.settle();
  const req = t.api.next("list");
  assert.equal(req.args[0]?.query, "CLB", "搜索没带框里的柜号");
  req.resolve([B, C]); await t.h.settle();
  await t.resolveDetail(B);
  assert.equal(t.openNo(), "CLB002");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLB002", true], ["CLC003", false]]);
  t.type(""); t.search(); await t.h.settle();
  t.api.next("list").resolve([A, B, C]); await t.h.settle();
  assert.equal(t.openNo(), "CLB002");
  assert.equal(t.api.pending("detail"), 0, "开着的还在结果里，不该重拉详情");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLA001", false], ["CLB002", true], ["CLC003", false]]);
  t.type("CLA001"); t.search(); await t.h.settle();
  t.api.next("list").resolve([A]); await t.h.settle();
  await t.resolveDetail(A);
  assert.equal(t.openNo(), "CLA001");
});

check("P2 真页面：一个都没搜到 → 右边马上收起来（哪怕上一个柜的详情还在路上），它后到也不落地", async () => {
  const t = openPage();
  await t.h.settle();
  t.api.next("list").resolve([A]); await t.h.settle();
  const slow = t.api.next("detail"); // A 的详情一直不回
  t.type("NOPE"); t.search(); await t.h.settle();
  t.api.next("list").resolve([]); await t.h.settle();
  assert.equal(t.openNo(), null);
  assert.ok(t.text().includes(LOADING_ZH.clPickManifest), "右边要马上显示「选择左侧装柜任务查看详情」，不能一直转加载中");
  slow.resolve(detailOf(A)); await t.h.settle();
  assert.equal(t.openNo(), null, "A 的详情后到不能再落地");
});

check("P3 真页面（第 2 轮 dsh A1 / Codex 1）：没搜到收起来 → 再搜 B 时同事动了东西 → 补发的悄悄重拉回来，B 的详情不能被清掉卡在「加载中」", async () => {
  const t = openPage();
  await t.start([A, B]);
  t.type("NOPE"); t.search(); await t.h.settle();
  t.api.next("list").resolve([]); await t.h.settle();
  assert.equal(t.openNo(), null);
  t.type("CLB002"); t.search(); await t.h.settle();
  t.live(); await t.h.settle(); // 搜索还在路上：悄悄重拉先让路，排到后面
  assert.equal(t.api.pending("list"), 1, "悄悄重拉该让路，不该跟搜索同时发");
  t.api.next("list").resolve([B]); await t.h.settle(); // 搜索回来 → 开 B；补发的悄悄重拉出发
  await t.resolveDetail(B);
  assert.equal(t.openNo(), "CLB002");
  t.api.next("list").resolve([B]); await t.h.settle(); // 补发的悄悄重拉回来
  assert.equal(t.openNo(), "CLB002", "B 的详情被清掉了（卡在加载中）");
  assert.equal(t.api.pending("detail"), 0);
});

check("P4 真页面（第 2 轮 Codex 1）：搜出一堆、开了第一个，员工马上点了 C → 补发的悄悄重拉回来不能把右边换回第一个", async () => {
  const t = openPage();
  await t.start([A, B, C]);
  t.type("NOPE"); t.search(); await t.h.settle();
  t.api.next("list").resolve([]); await t.h.settle();
  t.type(""); t.search(); await t.h.settle();
  t.live(); await t.h.settle();
  t.api.next("list").resolve([A, B, C]); await t.h.settle(); // 搜索回来 → 开 A；补发的悄悄重拉出发
  t.clickCard("CLC003"); await t.h.settle();
  t.api.next("detail").resolve(detailOf(A)); await t.h.settle(); // A 的详情后到，不落地
  await t.resolveDetail(C);
  assert.equal(t.openNo(), "CLC003");
  t.api.next("list").resolve([A, B, C]); await t.h.settle();
  assert.equal(t.openNo(), "CLC003", "员工刚点的 C 被换回去了");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLA001", false], ["CLB002", false], ["CLC003", true]]);
});

check("P5 真页面（第 2 轮 Codex 2）：在 A 上点撤销、预览还没回来就搜到 B → 预览回来不弹 A 的确认框、不撤 A", async () => {
  const sa = item("a", "CLA001", { status: "SEALED" });
  const sb = item("b", "CLB002", { status: "SEALED" });
  const t = openPage();
  await t.start([sa, sb]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  assert.equal(preview.args[0], "a");
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").resolve([sb]); await t.h.settle();
  await t.resolveDetail(sb);
  assert.equal(t.openNo(), "CLB002");
  preview.resolve({ currentStatus: "SEALED", prevStatus: "LOADING", revertCount: 0, keep: [] }); await t.h.settle();
  assert.deepEqual(t.confirms, [], "屏幕上是 B，却弹了 A 的撤销确认框");
  assert.equal(t.api.count("undo"), 0, "撤了 A");
});

check("P6 真页面（第 2 轮 Codex 3）：删 A 的请求还在路上就搜到 B → 删完不把 B 关掉", async () => {
  const t = openPage();
  await t.start([A, B]);
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  assert.equal(t.confirms.length, 1, "空柜删之前要确认一次");
  const req = t.api.next("delete");
  assert.equal(req.args[0], "a");
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").resolve([B]); await t.h.settle();
  await t.resolveDetail(B);
  req.resolve({}); await t.h.settle();
  assert.equal(t.openNo(), "CLB002", "删完把刚打开的 B 关掉了");
  if (t.api.pending("list") > 0) { t.api.next("list").resolve([B]); await t.h.settle(); }
  assert.equal(t.openNo(), "CLB002");
});

check("P7 真页面（第 2 轮 Codex 3）：改 A 运输方式的请求还在路上就搜到 B、在 B 上选好目标状态和下一站 → 改完不清 B 的", async () => {
  const ua = item("a", "CLA001", { transportMode: null });
  const t = openPage();
  await t.start([ua, B]);
  const modeSel = t.h.nodes().find((n: any) => {
    if (n.type !== "select") return false;
    const vals = t.h.all(n).filter((o: any) => o.type === "option").map((o: any) => o.props.value);
    return vals.includes("sea") && vals.includes("land") && !vals.includes("none");
  });
  assert.ok(modeSel, "找不到详情里改运输方式的下拉");
  void modeSel.props.onChange({ target: { value: "sea" } }); await t.h.settle();
  const req = t.api.next("mode");
  assert.deepEqual(req.args, ["a", "sea"]);
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").resolve([B]); await t.h.settle();
  await t.resolveDetail(B);
  const targetSel = () => t.h.nodes().find((n: any) => n.type === "select" && t.h.all(n).some((o: any) => o.type === "option" && t.h.textOf(o) === LOADING_ZH.clPickTarget));
  assert.ok(targetSel(), "B 上找不到目标状态下拉");
  targetSel().props.onChange({ target: { value: "SEALED" } }); t.h.flush();
  const stop = () => t.h.nodes().find((n: any) => n.type === "input" && n.props.placeholder === LOADING_ZH.clNextStop);
  stop().props.onChange({ target: { value: "曼谷" } }); t.h.flush();
  assert.equal(targetSel().props.value, "SEALED");
  req.resolve({}); await t.h.settle();
  if (t.api.pending("list") > 0) { t.api.next("list").resolve([B]); await t.h.settle(); }
  assert.equal(t.openNo(), "CLB002");
  assert.equal(targetSel().props.value, "SEALED", "B 上选好的目标状态被 A 的改运输方式清掉了");
  assert.equal(stop().props.value, "曼谷", "B 上填的下一站被清掉了");
});

check("P8 真页面（第 2 轮 Codex 6）：手机上正看 A 的详情时搜不到 → 回到列表", async () => {
  const t = openPage({ phone: true });
  await t.start([A]);
  t.clickCard("CLA001"); await t.h.settle();
  assert.equal(t.phoneView(), "detail");
  t.type("NOPE"); t.search(); await t.h.settle();
  t.api.next("list").resolve([]); await t.h.settle();
  assert.equal(t.phoneView(), "list", "手机上没搜到还停在详情（那边没有「左侧」）");
});

check("P9 真页面：手机上在列表里搜到 B → 只选中 B、不自己跳进详情；点进去是 B", async () => {
  const t = openPage({ phone: true });
  await t.start([A, B]);
  assert.equal(t.phoneView(), "list");
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").resolve([B]); await t.h.settle();
  await t.resolveDetail(B);
  assert.equal(t.phoneView(), "list");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLB002", true]]);
  t.clickCard("CLB002"); await t.h.settle();
  assert.equal(t.phoneView(), "detail");
  assert.equal(t.openNo(), "CLB002");
});

check("P10 真页面：同事动了东西悄悄重拉，开着的 A 不在新列表里 → 照旧不替员工换柜", async () => {
  const t = openPage();
  await t.start([A, B]);
  t.live(); await t.h.settle();
  t.api.next("list").resolve([B]); await t.h.settle();
  if (t.api.pending("detail") > 0) { await t.resolveDetail(A); }
  assert.equal(t.openNo(), "CLA001");
});

check("P11 真页面：搜索失败 → 右边照旧开着原来的柜、报错显示出来", async () => {
  const t = openPage();
  await t.start([A, B]);
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").reject(new Error("网断了")); await t.h.settle();
  assert.equal(t.openNo(), "CLA001");
  assert.ok(t.text().includes("网断了"), "搜索失败要把原因显示出来");
});

check("P12 真页面：连点两次搜索（先搜 B、再搜 C），先发的 B 后回来 → 不算数，右边还是 C", async () => {
  const t = openPage();
  await t.start([A, B, C]);
  t.type("CLB002"); t.search(); await t.h.settle();
  const first = t.api.next("list");
  t.type("CLC003"); t.search(); await t.h.settle();
  t.api.next("list").resolve([C]); await t.h.settle();
  await t.resolveDetail(C);
  first.resolve([B]); await t.h.settle();
  assert.equal(t.openNo(), "CLC003", "先发的那次搜索后回来，把右边换成了 B");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLC003", true]]);
  assert.equal(t.api.pending("detail"), 0);
});

check("P13 真页面：没换柜时撤销照常 —— 预览回来弹确认框（写的是这个柜的状态）、点确定撤的就是这个柜，带上预览给的记号", async () => {
  const sa = item("a", "CLA001", { status: "SEALED" });
  const t = openPage();
  await t.start([sa, B]);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve({ currentStatus: "SEALED", prevStatus: "LOADING", revertCount: 0, keep: [], undoToken: "tok-a1" }); await t.h.settle();
  assert.equal(t.confirms.length, 1, "没换柜也不弹确认框了");
  assert.ok(t.confirms[0].includes("已封柜"), t.confirms[0]);
  const req = t.api.next("undo");
  assert.deepEqual(req.args, ["a", "SEALED", "tok-a1"], "撤销要带上页面看到的状态和预览给的记号（第 5 轮）");
});

check("P14 真页面：没换柜时删柜照常 —— 删完右边收起来", async () => {
  const t = openPage();
  await t.start([A, B]);
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  t.api.next("delete").resolve({}); await t.h.settle();
  assert.equal(t.openNo(), null, "删完右边该收起来");
  assert.ok(t.text().includes(LOADING_ZH.clPickManifest));
  // 删完那一下的刷新：照旧不自动开下一个柜（原来的样子）
  t.api.next("list").resolve([B]); await t.h.settle();
  assert.equal(t.api.pending("detail"), 0, "删完那一下的刷新不该自己开柜");
  assert.equal(t.openNo(), null);
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLB002", false]]);
  // 删柜会推实时消息：之后的悄悄重拉看到右边空着会开第一个（原来就这样）—— 但绝不能再去拉被删的 A
  t.live(); await t.h.settle();
  t.api.next("list").resolve([B]); await t.h.settle();
  const d = t.api.next("detail");
  assert.equal(d.args[0], "b", "删完还拿被删的 A 去拉详情（选中没真清掉）");
});

check("P15 真页面：没换柜时改运输方式照常 —— 改完清掉这个柜的目标状态、下一站", async () => {
  const t = openPage();
  await t.start([A, B]);
  const targetSel = () => t.h.nodes().find((n: any) => n.type === "select" && t.h.all(n).some((o: any) => o.type === "option" && t.h.textOf(o) === LOADING_ZH.clPickTarget));
  targetSel().props.onChange({ target: { value: "SEALED" } }); t.h.flush();
  const stop = () => t.h.nodes().find((n: any) => n.type === "input" && n.props.placeholder === LOADING_ZH.clNextStop);
  stop().props.onChange({ target: { value: "曼谷" } }); t.h.flush();
  const modeSel = t.h.nodes().find((n: any) => {
    if (n.type !== "select") return false;
    const vals = t.h.all(n).filter((o: any) => o.type === "option").map((o: any) => o.props.value);
    return vals.includes("sea") && vals.includes("land") && !vals.includes("none");
  });
  assert.ok(!modeSel.props.disabled, "改运输方式的下拉是灰的");
  void modeSel.props.onChange({ target: { value: "land" } }); await t.h.settle();
  const modeReq = t.api.next("mode");
  assert.deepEqual(modeReq.args, ["a", "land"], "改运输方式交的不是选的那个");
  modeReq.resolve({}); await t.h.settle();
  await t.resolveDetail(A, { transportMode: "land" }); // 改完重拉这个柜的详情（陆运流程里也有「已封柜」，不会因为目标作废被清）
  if (t.api.pending("list") > 0) { t.api.next("list").resolve([A, B]); await t.h.settle(); }
  assert.ok(targetSel() && stop(), "详情回来了，目标状态和下一站该画出来（不然下面两句等于没测）");
  assert.equal(targetSel().props.value, "", "改完运输方式没清目标状态");
  assert.equal(stop().props.value, "", "改完运输方式没清下一站");
});

const SA = item("a", "CLA001", { status: "SEALED" });
const SB = item("b", "CLB002", { status: "SEALED" });
const PREVIEW = { currentStatus: "SEALED", prevStatus: "LOADING", revertCount: 0, keep: [] };

check("P16 真页面（第 3 轮 Codex 1）：手机上在 A 的详情里点撤销、预览还没回来就点「返回柜子列表」→ 预览回来不弹、不撤", async () => {
  const t = openPage({ phone: true });
  await t.start([SA, SB]);
  t.clickCard("CLA001"); await t.h.settle();
  assert.equal(t.phoneView(), "detail");
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.press(LOADING_ZH.clBackToList); await t.h.settle();
  assert.equal(t.phoneView(), "list");
  preview.resolve(PREVIEW); await t.h.settle();
  assert.deepEqual(t.confirms, [], "回到列表以后还弹了 A 的撤销确认框");
  assert.equal(t.api.count("undo"), 0);
});

check("P16b 真页面（第 3 轮审查 Codex 6）：手机上点撤销后回到列表，预览失败 → 不报错（人已经不在这个柜的详情里）", async () => {
  const t = openPage({ phone: true });
  await t.start([SA, SB]);
  t.clickCard("CLA001"); await t.h.settle();
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.press(LOADING_ZH.clBackToList); await t.h.settle();
  preview.reject(new Error("预览网断了")); await t.h.settle();
  assert.ok(!t.text().includes("预览网断了"), "回到列表以后，A 的预览失败还报到页面上");
});

check("P17 真页面（第 3 轮 Codex 1）：点撤销、预览还没回来就离开这一页 → 预览回来不弹、不撤", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.h.unmount();
  preview.resolve(PREVIEW); await tick(); await tick(); await tick();
  assert.deepEqual(t.confirms, [], "离开这一页以后还弹了 A 的撤销确认框");
  assert.equal(t.api.count("undo"), 0);
});

check("P18 真页面（第 3 轮 Codex 2 / 第 3 轮审查 Codex 5）：连点两次撤销 → 只认第二次：第二份预览一回来就弹、写的是第二份；第一份后到不再弹，只撤一次、带第二份的记号", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  t.undo(); await t.h.settle();
  const first = t.api.next("undoPreview");
  const second = t.api.next("undoPreview");
  second.resolve({ ...PREVIEW, revertCount: 2, undoToken: "tok-2" }); await t.h.settle();
  assert.equal(t.confirms.length, 1, "第二份预览回来没弹框");
  assert.ok(t.confirms[0].includes("2 票货跟着退回"), "确认框写的不是第二份预览：" + t.confirms[0]);
  first.resolve({ ...PREVIEW, revertCount: 7, undoToken: "tok-1" }); await t.h.settle();
  assert.equal(t.confirms.length, 1, `弹了 ${t.confirms.length} 次确认框`);
  assert.equal(t.api.count("undo"), 1);
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-2"]);
});

check("P18b 真页面（第 3 轮审查 Codex 5）：连点两次撤销，第一份先回来（已作废）、第二份失败 → 不弹框、不撤，报第二份的错", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  t.undo(); await t.h.settle();
  const first = t.api.next("undoPreview");
  const second = t.api.next("undoPreview");
  first.resolve({ ...PREVIEW, undoToken: "tok-1" }); await t.h.settle();
  assert.deepEqual(t.confirms, [], "第一次的预览已经作废了，还弹框");
  second.reject(new Error("第二次预览网断了")); await t.h.settle();
  assert.deepEqual(t.confirms, []);
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes("第二次预览网断了"), "第二次（算数的那次）失败要报出来");
});

check("P19 真页面（第 3 轮 dsh 2 / Codex 2）：预览失败 —— 人已经换到 B 就不把 A 的报错挂到 B 上；没换柜照常报", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.type("CLB002"); t.search(); await t.h.settle();
  t.api.next("list").resolve([SB]); await t.h.settle();
  await t.resolveDetail(SB);
  preview.reject(new Error("预览网断了")); await t.h.settle();
  assert.ok(!t.text().includes("预览网断了"), "A 的撤销报错挂到了 B 的页面上");
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").reject(new Error("预览又断了")); await t.h.settle();
  assert.ok(t.text().includes("预览又断了"), "没换柜时预览失败要报出来");
});

check("P20 真页面：预览回来说状态已经不是页面上那个了 → 不弹框、不撤，提示状态刚被改过", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve({ ...PREVIEW, currentStatus: "IN_TRANSIT" }); await t.h.settle();
  assert.deepEqual(t.confirms, []);
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoChanged), "要提示状态刚被别人改过");
  const d = t.api.next("detail");
  assert.equal(d.args[0], "a", "提示说「已刷新」，就得真去重拉这个柜的详情");
  d.resolve(detailOf(SA, { status: "IN_TRANSIT" })); await t.h.settle();
  assert.equal(t.openNo(), "CLA001");
});

check("P21 真页面（第 3 轮 Codex 2）：等预览时实时刷新已经把页面上的状态改了 → 不拿旧状态弹框", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([{ ...SA, status: "IN_TRANSIT" }, SB]); await t.h.settle();
  await t.resolveDetail(SA, { status: "IN_TRANSIT" });
  // 员工看着「运输中」给下一步填了目标状态、备注
  const targetSel = () => t.h.nodes().find((n: any) => n.type === "select" && t.h.all(n).some((o: any) => o.type === "option" && t.h.textOf(o) === LOADING_ZH.clPickTarget));
  const remark = () => t.h.nodes().find((n: any) => n.type === "input" && n.props.placeholder === LOADING_ZH.clRemark);
  targetSel().props.onChange({ target: { value: "ARRIVED" } }); t.h.flush();
  remark().props.onChange({ target: { value: "到港前先电话" } }); t.h.flush();
  const detailsBefore = t.api.count("detail");
  preview.resolve(PREVIEW); await t.h.settle();
  assert.deepEqual(t.confirms, [], "页面上已经是运输中，确认框却问撤不撤已封柜");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoChanged), "要提示状态刚被别人改过");
  assert.equal(t.api.count("detail"), detailsBefore, "页面上已经是新的了，不该再重拉（第 4 轮）");
  assert.equal(remark().props.value, "到港前先电话", "员工刚给下一步填的备注被清掉了（第 3 轮审查 Codex 4）");
  assert.equal(targetSel().props.value, "ARRIVED");
});

check("P21b 真页面：预览和实时刷新都说已经是运输中（点撤销那一刻还是已封柜）→ 不弹框，提示并重拉（原来的样子）", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([{ ...SA, status: "IN_TRANSIT" }, SB]); await t.h.settle();
  await t.resolveDetail(SA, { status: "IN_TRANSIT" });
  preview.resolve({ ...PREVIEW, currentStatus: "IN_TRANSIT", prevStatus: "SEALED" }); await t.h.settle();
  assert.deepEqual(t.confirms, [], "拿点撤销那一刻的旧状态（已封柜）弹了框");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoChanged));
  const d = t.api.next("detail");
  assert.equal(d.args[0], "a");
  d.resolve(detailOf(SA, { status: "IN_TRANSIT" })); await t.h.settle();
});

check("P22 真页面：撤销确认框点取消 → 不撤", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.answer.ok = false;
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(PREVIEW); await t.h.settle();
  assert.equal(t.confirms.length, 1);
  assert.equal(t.api.count("undo"), 0, "点了取消还是撤了");
});

check("P23 真页面（第 3 轮 dsh 3 / 第 3 轮审查 Codex 7）：手机上在 A 的详情里删 A —— 请求路上还停在详情，删成功才回列表", async () => {
  const t = openPage({ phone: true });
  await t.start([A, B]);
  t.clickCard("CLA001"); await t.h.settle();
  assert.equal(t.phoneView(), "detail");
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  const req = t.api.next("delete");
  assert.equal(req.args[0], "a");
  assert.equal(t.phoneView(), "detail", "删柜请求刚发出去就回列表了（还不知道删没删成）");
  req.resolve({}); await t.h.settle();
  assert.equal(t.phoneView(), "list", "手机上删完还停在详情里（那边没有「左侧」）");
});

check("P23b 真页面（第 3 轮审查 Codex 7）：手机上删 A —— 点了取消不删、停在详情；删失败停在详情、报错", async () => {
  const t = openPage({ phone: true });
  await t.start([A, B]);
  t.clickCard("CLA001"); await t.h.settle();
  t.answer.ok = false;
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  assert.equal(t.api.count("delete"), 0, "点了取消还是删了");
  assert.equal(t.phoneView(), "detail");
  t.answer.ok = true;
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  t.api.next("delete").reject(new Error("删柜网断了")); await t.h.settle();
  if (t.api.pending("list") > 0) { t.api.next("list").resolve([A, B]); await t.h.settle(); }
  assert.equal(t.phoneView(), "detail", "删失败也回列表了");
  assert.equal(t.openNo(), "CLA001");
  assert.ok(t.text().includes("删柜网断了"), "删失败要报出来");
});

check("P23c 真页面（第 3 轮审查 Codex 7）：手机上删 A 的请求路上，回列表点开 B → 删完停在 B 的详情，不被拉回列表", async () => {
  const t = openPage({ phone: true });
  await t.start([A, B]);
  t.clickCard("CLA001"); await t.h.settle();
  t.press(LOADING_ZH.clDeleteContainer); await t.h.settle();
  const req = t.api.next("delete");
  t.press(LOADING_ZH.clBackToList); await t.h.settle();
  t.clickCard("CLB002"); await t.h.settle();
  await t.resolveDetail(B);
  assert.equal(t.phoneView(), "detail");
  req.resolve({}); await t.h.settle();
  if (t.api.pending("list") > 0) { t.api.next("list").resolve([B]); await t.h.settle(); }
  assert.equal(t.openNo(), "CLB002", "删完把刚打开的 B 关掉了");
  assert.equal(t.phoneView(), "detail", "删 A 完成把正看 B 的人拉回了列表");
});

check("P24 真页面（第 3 轮审查 Codex 7 改了先后）：先点搜索 B（还在路上）、再在 A 上打开卸柜弹窗 → 搜索回来换到 B 时弹窗关掉，没卸也没删", async () => {
  const bill = { id: "it1", shipmentId: "s1", trackingNo: "CLT0001", displayTrackingNo: "CLT0001", familyParentTrackingNo: null, batchNo: null, itemName: "鞋",
    clientId: "U1", productQuantity: 1, cargoType: null, packageCount: 5, transportMode: "sea", currentStatus: "loaded", parentTrackingNo: null, loadedPieces: 5, loadedVolume: 1 };
  const t = openPage();
  await t.start([A, B], { bills: [bill] });
  t.type("CLB002"); t.search(); await t.h.settle(); // 搜索发出去了，弹窗还没开（开了以后遮罩会挡住搜索框）
  const req = t.api.next("list");
  t.press(LOADING_ZH.clUnload); await t.h.settle();
  const heading = LOADING_ZH.clUnloadHeading.replace("{no}", "CLT0001");
  assert.ok(t.text().includes(heading), "卸柜弹窗没打开");
  req.resolve([B]); await t.h.settle();
  await t.resolveDetail(B);
  assert.equal(t.openNo(), "CLB002");
  assert.ok(!t.text().includes(heading), "A 的卸柜弹窗带到了 B 上");
  assert.equal(t.api.count("remove"), 0);
  assert.equal(t.api.count("delete"), 0);
});

check("P25 真页面：详情没加载出来 → 再点一下这个柜就重拉", async () => {
  const t = openPage();
  await t.h.settle();
  t.api.next("list").resolve([A, B]); await t.h.settle();
  t.api.next("detail").reject(new Error("详情网断了")); await t.h.settle();
  assert.ok(t.text().includes("详情网断了"));
  t.clickCard("CLA001"); await t.h.settle();
  await t.resolveDetail(A);
  assert.equal(t.openNo(), "CLA001");
});

check("P26 真页面：连点两次搜索，先发的那次后来失败 → 不算数，不报错，右边还是后搜的 C", async () => {
  const t = openPage();
  await t.start([A, B, C]);
  t.type("CLB002"); t.search(); await t.h.settle();
  const first = t.api.next("list");
  t.type("CLC003"); t.search(); await t.h.settle();
  t.api.next("list").resolve([C]); await t.h.settle();
  await t.resolveDetail(C);
  first.reject(new Error("旧搜索网断了")); await t.h.settle();
  assert.equal(t.openNo(), "CLC003");
  assert.ok(!t.text().includes("旧搜索网断了"), "作废的旧搜索把报错挂上来了");
  assert.deepEqual(t.cards().map((c) => [c.no, c.on]), [["CLC003", true]]);
});

// ---------------- 第 5 轮（第 3 轮审查 Codex 1～3：原来就有的撤销毛病） ----------------
const TOK = (undoToken: string, extra: Record<string, unknown> = {}) => ({ ...PREVIEW, undoToken, ...extra });
const BILL = { id: "it1", shipmentId: "s1", trackingNo: "CLT0001", displayTrackingNo: "CLT0001", familyParentTrackingNo: null, batchNo: null, itemName: "鞋",
  clientId: "U1", productQuantity: 1, cargoType: null, packageCount: 5, transportMode: "sea", currentStatus: "loaded", parentTrackingNo: null, loadedPieces: 5, loadedVolume: 1 };

check("P27 真页面（第 3 轮审查 Codex 1）：电脑宽度开着 A 点撤销，预览还没回来就转成手机竖屏（自己变成列表，没点「返回柜子列表」）→ 预览回来不弹、不撤", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  assert.equal(t.phoneView(), undefined, "电脑宽度不该有手机排版");
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.setPhone(true); await t.h.settle();
  assert.equal(t.phoneView(), "list", "转成手机宽度该只显示列表（详情藏起来）");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "详情已经看不见了（手机列表），还弹了 A 的撤销确认框");
  assert.equal(t.api.count("undo"), 0);
});

check("P28 真页面（第 3 轮审查 Codex 1）：转成手机竖屏又转回来，预览才回来 → 也不弹（看不见详情那一下就作废了）；再点一次撤销照常", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.setPhone(true); await t.h.settle();
  t.setPhone(false); await t.h.settle();
  assert.equal(t.phoneView(), undefined);
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "详情藏起来过一下，那次撤销就该作废");
  assert.equal(t.api.count("undo"), 0);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a2")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "再点一次撤销该照常弹框");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a2"]);
});

check("P29 真页面（第 3 轮审查 Codex 1 不误挡）：手机上在 A 的详情里点撤销、转成横屏（电脑宽度，详情还看得见）→ 照常弹框、撤 A", async () => {
  const t = openPage({ phone: true });
  await t.start([SA, SB]);
  t.clickCard("CLA001"); await t.h.settle();
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.setPhone(false); await t.h.settle();
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "详情一直看得见，转横屏不该挡撤销");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a"]);
});

check("P30 真页面（第 3 轮审查 Codex 2）：等预览时页面上盖上了别的柜的超方提醒 → 不弹撤销确认框、不撤，说一声先处理那个框；关掉再点撤销照常", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  const close = t.overlay("[data-sanity-dialog]");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "超方提醒还盖着，又弹了撤销确认框");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoDialogOpen), "要说一声先处理那个框");
  close();
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a2")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "框关了再点撤销该照常弹");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a2"]);
});

check("P31 真页面（第 3 轮审查 Codex 2）：盖着的是物流轨迹那种 aria-modal 弹窗也挡；藏起来的（不占地方）不挡", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  const hidden = t.overlay('[aria-modal="true"]', false);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "藏起来的弹窗不该挡撤销");
  t.api.next("undo").resolve({ containerNo: "CLA001", undoneStatus: "SEALED", currentStatus: "LOADING", deletedLogs: 0, affectedShipmentCount: 0 }); await t.h.settle();
  while (t.api.pending("list") > 0) { t.api.next("list").resolve([{ ...SA, status: "LOADING" }, SB]); await t.h.settle(); }
  while (t.api.pending("detail") > 0) { await t.resolveDetail(SA, { status: "LOADING" }); }
  hidden();
  // 换个已封柜的 B 再来：这回盖着一个显示着的 aria-modal 弹窗
  t.clickCard("CLB002"); await t.h.settle();
  await t.resolveDetail(SB);
  t.undo(); await t.h.settle();
  const pv = t.api.next("undoPreview");
  assert.equal(pv.args[0], "b");
  t.overlay('[aria-modal="true"]');
  pv.resolve(TOK("tok-b")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "物流轨迹弹窗盖着，又弹了撤销确认框");
  assert.equal(t.api.count("undo"), 1);
  assert.ok(t.text().includes(LOADING_ZH.clUndoDialogOpen));
});

check("P32 真页面（第 3 轮审查 Codex 2 建议）：等预览时在这个柜上打开了卸柜弹窗 → 不弹撤销确认框、不撤", async () => {
  const t = openPage();
  await t.start([SA, SB], { bills: [BILL] });
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.press(LOADING_ZH.clUnload); await t.h.settle();
  assert.ok(t.text().includes(LOADING_ZH.clUnloadHeading.replace("{no}", "CLT0001")), "卸柜弹窗没打开");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "卸柜弹窗开着，又弹了撤销确认框");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoDialogOpen));
});

check("P33 真页面（第 3 轮审查 Codex 2 建议）：等预览时在「选运单」里勾了一票、弹出选件数的框 → 不弹撤销确认框、不撤", async () => {
  const ship = { id: "s9", trackingNo: "CLT0009", clientId: "U9", packageCount: 5, totalPackageCount: 5, transportMode: "sea", currentStatus: "inWarehouseCN", parentTrackingNo: null };
  const t = openPage({ shipments: [ship] });
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  const row = t.h.nodes().find((n: any) => n.type === "div" && [n.props?.children].flat(Infinity).some((c: any) => c?.type === "input" && c.props?.type === "checkbox") && t.h.textOf(n).includes("CLT0009"));
  assert.ok(row, "「选运单」里找不到 CLT0009 那一行");
  const box = [row.props.children].flat(Infinity).find((c: any) => c?.type === "input" && c.props?.type === "checkbox");
  assert.ok(!box.props.disabled, "CLT0009 的勾选框是灰的");
  box.props.onChange(); t.h.flush();
  assert.ok(t.text().includes(LOADING_ZH.clPieceDialog.replace("{no}", "CLT0009")), "选件数的框没弹出来");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "选件数的框开着，又弹了撤销确认框");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoDialogOpen));
});

check("P34 真页面（第 3 轮审查 Codex 3）：点撤销时是运输中，等预览时页面跟着实时刷新变成已封柜、又变回运输中 → 预览回来不弹、提示刚被改过、不重拉", async () => {
  const ta = item("a", "CLA001", { status: "IN_TRANSIT" });
  const t = openPage();
  await t.start([ta, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([{ ...ta, status: "SEALED" }, SB]); await t.h.settle();
  await t.resolveDetail(ta, { status: "SEALED" });
  t.live(); await t.h.settle();
  t.api.next("list").resolve([ta, SB]); await t.h.settle();
  await t.resolveDetail(ta, { status: "IN_TRANSIT" });
  const details = t.api.count("detail");
  preview.resolve({ currentStatus: "IN_TRANSIT", prevStatus: "SEALED", revertCount: 0, keep: [], undoToken: "tok-old" }); await t.h.settle();
  assert.deepEqual(t.confirms, [], "状态变过又变回来，预览说的「退到哪」已经不一定对，还弹了框");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoChanged), "要提示状态刚被别人改过");
  assert.equal(t.api.count("detail"), details, "页面上已经是最新的，不该再重拉（会清掉员工填的备注）");
});

check("P35 真页面（第 3 轮审查 Codex 3 / 6 不误挡）：等预览时实时刷新了一下但状态没变 → 照常弹框、照常撤", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([SA, SB]); await t.h.settle();
  await t.resolveDetail(SA, { cargoRevision: "r2" });
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "状态没变的正常刷新把撤销挡住了");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a"]);
});

check("P36 真页面（第 3 轮审查 Codex 5）：打开列表第二个柜 B（运输中）撤销 → 预览问 B、确认框写运输中退回已封柜、撤的是 B 并带 B 的记号", async () => {
  const tb = item("b", "CLB002", { status: "IN_TRANSIT" });
  const t = openPage();
  await t.start([SA, tb]);
  t.clickCard("CLB002"); await t.h.settle();
  await t.resolveDetail(tb);
  t.undo(); await t.h.settle();
  const pv = t.api.next("undoPreview");
  assert.equal(pv.args[0], "b", "预览问的不是 B");
  pv.resolve({ currentStatus: "IN_TRANSIT", prevStatus: "SEALED", revertCount: 2, keep: [], undoToken: "tok-b" }); await t.h.settle();
  assert.equal(t.confirms.length, 1);
  assert.ok(t.confirms[0].includes("「运输中」") && t.confirms[0].includes("退回「已封柜」"), t.confirms[0]);
  assert.deepEqual(t.api.next("undo").args, ["b", "IN_TRANSIT", "tok-b"]);
});

check("P37 真页面（第 3 轮审查 Codex 5）：手机上点进 A 的详情撤销 → 照常弹框、撤 A", async () => {
  const t = openPage({ phone: true });
  await t.start([SA, SB]);
  t.clickCard("CLA001"); await t.h.settle();
  assert.equal(t.phoneView(), "detail");
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "手机上正常撤销不弹框了");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a"]);
});

check("P38 真页面：等预览时这个柜的详情重拉没拉下来（页面上只剩「加载失败」）→ 不拿点撤销那一刻的旧详情弹框", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  const modeSel = t.h.nodes().find((n: any) => {
    if (n.type !== "select") return false;
    const vals = t.h.all(n).filter((o: any) => o.type === "option").map((o: any) => o.props.value);
    return vals.includes("sea") && vals.includes("land") && !vals.includes("none");
  });
  assert.ok(modeSel && !modeSel.props.disabled, "找不到能用的改运输方式下拉");
  void modeSel.props.onChange({ target: { value: "land" } }); await t.h.settle();
  t.api.next("mode").resolve({}); await t.h.settle();
  t.api.next("detail").reject(new Error("详情网断了")); await t.h.settle(); // 改完重拉详情（非静默）没拉下来
  while (t.api.pending("list") > 0) { t.api.next("list").resolve([SA, SB]); await t.h.settle(); }
  assert.equal(t.openNo(), null, "详情没拉下来，页面上不该还挂着旧详情");
  assert.ok(t.text().includes("详情网断了"));
  const n = t.confirms.length;
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, n, "页面上只剩「加载失败」，还拿旧详情弹了撤销确认框");
  assert.equal(t.api.count("undo"), 0);
});

// ---------------- 第 6 轮（第 5 轮审查 Codex 1、4、7 / dsh 1、2、4） ----------------
/** 详情里改运输方式的下拉 */
const modeSelect = (t: ReturnType<typeof openPage>) => t.h.nodes().find((n: any) => {
  if (n.type !== "select") return false;
  const vals = t.h.all(n).filter((o: any) => o.type === "option").map((o: any) => o.props.value);
  return vals.includes("sea") && vals.includes("land") && !vals.includes("none");
});

check("P38b 真页面（第 5 轮审查 Codex 1 / dsh 2）：等预览时改了运输方式、详情正在重拉（右边只剩「加载中」）→ 预览回来不弹、不撤；详情回来再点撤销照常", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  const sel = modeSelect(t);
  assert.ok(sel && !sel.props.disabled, "找不到能用的改运输方式下拉");
  void sel.props.onChange({ target: { value: "land" } }); await t.h.settle();
  t.api.next("mode").resolve({}); await t.h.settle(); // 改完重拉详情（非静默），详情还没回来
  assert.equal(t.api.pending("detail"), 1, "改完运输方式该重拉详情");
  assert.ok(t.text().includes(LOADING_ZH.clLoading) && t.openNo() === null, "重拉时右边该只剩「加载中」");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "右边只剩「加载中」，还弹了 A 的撤销确认框");
  assert.equal(t.api.count("undo"), 0);
  await t.resolveDetail(SA, { transportMode: "land" });
  while (t.api.pending("list") > 0) { t.api.next("list").resolve([SA, SB]); await t.h.settle(); }
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a2")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "详情回来再点撤销该照常弹");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a2"]);
});

check("P38c 真页面（第 5 轮审查 Codex 1）：等预览时详情重拉没拉下来（加载失败），随后悄悄重拉拉到了 → 失败提示清掉、详情回来；那次撤销预览不弹；再点撤销照常", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  void modeSelect(t).props.onChange({ target: { value: "land" } }); await t.h.settle();
  t.api.next("mode").resolve({}); await t.h.settle();
  t.api.next("detail").reject(new Error("详情网断了")); await t.h.settle();
  while (t.api.pending("list") > 0) { t.api.next("list").resolve([SA, SB]); await t.h.settle(); }
  assert.ok(t.text().includes("详情网断了"));
  t.live(); await t.h.settle();
  t.api.next("list").resolve([SA, SB]); await t.h.settle();
  await t.resolveDetail(SA, { transportMode: "land" }); // 悄悄重拉拉到了
  assert.equal(t.openNo(), "CLA001", "悄悄重拉拉到了，详情该回来");
  assert.ok(!t.text().includes("详情网断了"), "详情回来了，「加载失败」还挂着");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "详情中间看不见过，那次撤销该作废");
  assert.equal(t.api.count("undo"), 0);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").resolve(TOK("tok-a2")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "详情回来再点撤销该照常弹");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a2"]);
});

check("P39 真页面（第 5 轮审查 Codex 7）：转成手机竖屏那一下页面已经画成列表、作废撤销的 effect 还没跑，预览正好回来 → 也不弹（靠渲染时同步的「看不看得见」）", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.h.holdEffects(true);
  t.setPhone(true); // 画成列表，effect 先攒着不跑
  assert.equal(t.phoneView(), "list");
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.deepEqual(t.confirms, [], "effect 还没跑那一下就弹了框（渲染时同步的那份没起作用）");
  assert.equal(t.api.count("undo"), 0);
  t.h.holdEffects(false); t.h.runHeldEffects(); await t.h.settle();
  assert.deepEqual(t.confirms, []);
});

check("P31b 真页面（第 5 轮审查 Codex 4 / dsh 1）：等预览时打开了全站外壳的遮罩（手机左边菜单、底栏选一项的小面板、修改密码框）→ 都不弹撤销确认框、不撤", async () => {
  for (const sel of ['.sidebar-overlay.open[aria-hidden="true"]', '.phone-tab-sheet[role="dialog"]', "[data-blocking-dialog]"]) {
    const t = openPage();
    await t.start([SA, SB]);
    t.undo(); await t.h.settle();
    const pv = t.api.next("undoPreview");
    t.overlay(sel);
    pv.resolve(TOK("tok-a")); await t.h.settle();
    assert.deepEqual(t.confirms, [], `${sel} 盖着还弹了撤销确认框`);
    assert.equal(t.api.count("undo"), 0);
    assert.ok(t.text().includes(LOADING_ZH.clUndoDialogOpen), `${sel} 盖着时该说一声`);
  }
});

check("P18c 真页面（第 5 轮审查 Codex 7）：连点两次撤销，第二份先回来（弹框、发了撤销）、第一份后来失败 → 不把第一份的错报出来", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  t.undo(); await t.h.settle();
  const first = t.api.next("undoPreview");
  const second = t.api.next("undoPreview");
  second.resolve(TOK("tok-2")); await t.h.settle();
  assert.equal(t.confirms.length, 1);
  first.reject(new Error("第一次预览网断了")); await t.h.settle();
  assert.ok(!t.text().includes("第一次预览网断了"), "作废的第一次预览失败了，还把报错挂上来");
  assert.equal(t.confirms.length, 1);
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-2"]);
});

check("P34b 真页面（第 5 轮审查 Codex 7）：只有右边详情的状态变过又变回来（左边列表一直没动）→ 照样不弹、提示刚被改过", async () => {
  const ta = item("a", "CLA001", { status: "IN_TRANSIT" });
  const t = openPage();
  await t.start([ta, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([ta, SB]); await t.h.settle();
  await t.resolveDetail(ta, { status: "SEALED" });
  t.live(); await t.h.settle();
  t.api.next("list").resolve([ta, SB]); await t.h.settle();
  await t.resolveDetail(ta, { status: "IN_TRANSIT" });
  preview.resolve({ currentStatus: "IN_TRANSIT", prevStatus: "SEALED", revertCount: 0, keep: [], undoToken: "tok-old" }); await t.h.settle();
  assert.deepEqual(t.confirms, [], "详情的状态变过又变回来，还弹了框（状态记号得看右边详情，不是左边列表）");
  assert.equal(t.api.count("undo"), 0);
  assert.ok(t.text().includes(LOADING_ZH.clUndoChanged));
});

check("P34c 真页面（第 5 轮审查 Codex 7 不误挡）：只有左边列表里的状态变过（右边详情一直是已封柜）→ 照常弹框、照常撤", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  const preview = t.api.next("undoPreview");
  t.live(); await t.h.settle();
  t.api.next("list").resolve([{ ...SA, status: "IN_TRANSIT" }, SB]); await t.h.settle();
  await t.resolveDetail(SA);
  t.live(); await t.h.settle();
  t.api.next("list").resolve([SA, SB]); await t.h.settle();
  await t.resolveDetail(SA);
  preview.resolve(TOK("tok-a")); await t.h.settle();
  assert.equal(t.confirms.length, 1, "右边详情一直没变，只有左边列表变过，不该挡");
  assert.deepEqual(t.api.next("undo").args, ["a", "SEALED", "tok-a"]);
});

check("P38d 真页面（第 6 轮审查 Codex 7）：悄悄重拉拉到了详情，只清详情自己的「加载失败」，页面上别的报错（比如撤销预览失败）照样留着", async () => {
  const t = openPage();
  await t.start([SA, SB]);
  t.undo(); await t.h.settle();
  t.api.next("undoPreview").reject(new Error("预览网断了")); await t.h.settle();
  assert.ok(t.text().includes("预览网断了"));
  t.live(); await t.h.settle();
  t.api.next("list").resolve([SA, SB]); await t.h.settle();
  await t.resolveDetail(SA);
  assert.equal(t.openNo(), "CLA001");
  assert.ok(t.text().includes("预览网断了"), "悄悄重拉拉到详情，把别的报错也清掉了");
});

async function main() {
  for (const [name, fn] of cases) {
    try { await fn(); pass++; console.log(`✅ ${name}`); }
    catch (e) { failCount++; console.log(`❌ ${name}\n   ${e instanceof Error ? e.message.split("\n").slice(0, 6).join("\n   ") : String(e)}`); }
  }
  console.log(`\n共 ${pass + failCount} 项，通过 ${pass}，失败 ${failCount}`);
  process.exit(failCount > 0 ? 1 : 0);
}
void main();
