/** 真跑 NoticeEditor（假 React 调真实控件），不连库；浏览器走查不能由这份代替。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import { readNoticeFields } from "../apps/api/src/modules/arrival-notices/routes";
import { draftToBody } from "../apps/web/src/services/arrival-notice-api";

let hooks: any[] = [], index = 0, effects: Array<() => void> = [], dirty = false, tree: any;
let props: any, saved = false, submitted: any;
const fakeReact = {
  useState(init: any) {
    const i = index++;
    if (!(i in hooks)) hooks[i] = typeof init === "function" ? init() : init;
    return [hooks[i], (v: any) => { const n = typeof v === "function" ? v(hooks[i]) : v; if (!Object.is(n, hooks[i])) { hooks[i] = n; dirty = true; } }];
  },
  useRef(init: any) { const i = index++; return hooks[i] ?? (hooks[i] = { current: init }); },
  useMemo(fn: any, deps: unknown[]) {
    const i = index++, old = hooks[i];
    if (!old || deps.some((d, j) => !Object.is(d, old.deps[j]))) hooks[i] = { deps, value: fn() };
    return hooks[i].value;
  },
  useEffect(fn: any, deps: unknown[]) {
    const i = index++, old = hooks[i];
    if (!old || deps.some((d, j) => !Object.is(d, old[j]))) { hooks[i] = deps; effects.push(fn); }
  },
};
const runtime = { jsx: (type: any, props: any, key: any) => ({ type, props, key }), jsxs: (type: any, props: any, key: any) => ({ type, props, key }) };
const file = path.resolve("apps/web/src/modules/arrival-notice/ArrivalNoticesView.tsx");
const realRequire = createRequire(file);
const out = ts.transpileModule(fs.readFileSync(file, "utf8") + "\nexport { NoticeEditor };", {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true }, fileName: file,
}).outputText;
const mod = { exports: {} as any };
new Function("exports", "require", "module", out)(mod.exports, (id: string) => {
  if (id === "react") return fakeReact;
  if (id === "react/jsx-runtime") return runtime;
  const real = realRequire(id);
  if (id === "../../services/arrival-notice-api") return { ...real, saveArrivalNotice: async (_id: unknown, draft: any) => {
    submitted = draftToBody(draft);
    const parsed = readNoticeFields(submitted);
    if ("error" in parsed) throw new Error(parsed.error);
    return { item: { ...parsed.fields, id: "zz-editor", images: [], notifiedAt: null, prealertMatches: [] } };
  } };
  return real;
}, mod);
function flush() {
  for (let n = 0; n < 30; n++) {
    index = 0; dirty = false; tree = mod.exports.NoticeEditor(props);
    const queue = effects; effects = []; queue.forEach((fn) => fn());
    if (!dirty) return;
  }
  throw new Error("无限重画");
}
function nodes(test: (n: any) => boolean, root = tree): any[] {
  if (!root || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap((n) => nodes(test, n));
  return [...(test(root) ? [root] : []), ...nodes(test, root.props?.children ?? null)];
}
function text(n: any): string {
  if (n == null || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text(n.props?.children) : String(n);
}
function input(label: string, root = tree): any {
  const l = nodes((n) => n.type === "label" && text(n).startsWith(label), root)[0];
  assert.ok(l, `找不到 ${label}`);
  return nodes((n) => n.type === "input" || n.type === "textarea", l)[0];
}
function change(label: string, value: string, root = tree) { input(label, root).props.onChange({ target: { value } }); flush(); }
function mount(products?: any[], volumeM3 = 0.065) {
  hooks = []; effects = []; saved = false; submitted = null;
  props = {
    editor: products ? { mode: "edit", item: { id: "zz-editor", clientId: null, trackingNo: null, products, weightKg: 300, volumeM3, images: [], notifiedAt: null } } : { mode: "create" },
    clients: [], bannedClients: new Set(), clientsFailed: false, onClose() {}, onChanged() {}, onSaved() { saved = true; },
  };
  flush();
}
const product = (overrides: any = {}) => ({ itemName: "灯具", packageCount: 1, lengthCm: 51, widthCm: 41, heightCm: 31, weightKg: null, productQuantity: null, cargoType: "normal", domesticTrackingNo: null, ...overrides });
async function settleSave() { await new Promise<void>((resolve) => setImmediate(resolve)); flush(); }
async function main() {
  // 编辑已存为三位的通知，只改备注也必须能存；保存过程中真实表单全部锁住。
  mount([product()]);
  assert.equal(input("总体积").props.value, "0.065");
  assert.equal(input("总体积").props.readOnly, true);
  change("备注", "只改备注");
  const saveButton = nodes((n) => n.type === "button" && text(n) === "保存")[0];
  assert.ok(saveButton, "找不到保存按钮");
  const pending = saveButton.props.onClick(); flush();
  const form = nodes((n) => n.props?.className === "an-form")[0];
  assert.ok(nodes((n) => ["input", "select", "textarea", "button"].includes(n.type), form).every((n) => n.props.disabled));
  await pending; await settleSave();
  assert.equal(saved, true, text(tree));
  assert.equal(submitted.volumeM3, "0.065");
  assert.equal(submitted.remark, "只改备注");
  console.log("✅ E1 修改旧通知：自动三位体积、只读、保存成功、保存中锁表单");

  mount();
  change("品名", "小样"); change("件数", "1");
  change("长", "5"); change("宽", "5"); change("高", "5");
  assert.equal(input("总体积").props.value, "0.000");
  await nodes((n) => n.type === "button" && text(n) === "保存")[0].props.onClick(); await settleSave();
  assert.equal(saved, true, text(tree));
  console.log("✅ E2 新登记小样：自动体积舍成 0.000 仍能保存");

  mount([product({ packageCount: 12, weightKg: 5 }), product({ itemName: "鞋", packageCount: 5, lengthCm: null, widthCm: null, heightCm: null })]);
  assert.equal(input("总重量").props.value, "60.00");
  assert.match(text(tree), /第 2 款没填单箱重，总重量只算了其余几款/);
  assert.match(text(tree), /第 2 款没填齐长宽高，总体积只算了其余几款/);
  const first = nodes((n) => n.props?.className === "an-prod")[0];
  change("单箱重", "", first);
  assert.equal(input("总重量").props.value, "");
  assert.equal(input("总重量").props.readOnly, false);
  change("总重量", "300");
  assert.equal(input("总重量").props.value, "300");
  assert.ok(!text(tree).includes("总重量只算了其余几款"));
  console.log("✅ E3 部分款未计入的提示真出现，清空单箱重解锁手填");

  /* E4 封禁的唛头（2026-10-17，modules/shared/client-ban.ts）：下拉里没有它（父页面已经剔掉），但不能说「系统里没有这个唛头」；
     换成它 → 提示存不上；原来就是它、还没转 → 提示转不了；原来就是它、已经转了 → 不提示（已有的单照常） */
  const mountBan = (item: any) => {
    hooks = []; effects = []; saved = false; submitted = null;
    props = {
      editor: item ? { mode: "edit", item: { id: "zz-ban", trackingNo: null, products: [product()], weightKg: null, volumeM3: null, images: [], notifiedAt: null, convertedTo: null, ...item } } : { mode: "create" },
      clients: [{ id: "ZZOK1" }], bannedClients: new Set(["ZZBAN1"]), clientsFailed: false, onClose() {}, onChanged() {}, onSaved() {},
    };
    flush();
  };
  const pickMark = (v: string) => { nodes((n) => n.props?.placeholder === "输入唛头搜索" && typeof n.props?.onChange === "function")[0].props.onChange(v); flush(); };
  const warns = () => nodes((n) => n.props?.className === "an-warn").map(text);
  mountBan(null);
  pickMark("ZZBAN1");
  assert.deepEqual(warns(), ["账号已封禁"]);
  pickMark("ZZNOPE");
  assert.deepEqual(warns(), ["系统里没有这个唛头，要选下拉里已有的"], "真没有的照旧说没有");
  pickMark("ZZOK1");
  assert.deepEqual(warns(), []);
  mountBan({ clientId: "ZZBAN1" });
  assert.deepEqual(warns(), ["账号已封禁，这条转不了运单"]);
  mountBan({ clientId: "ZZBAN1", convertedTo: "inbound" });
  assert.deepEqual(warns(), [], "已经转了待入库：已有的单照常，不提示");
  mountBan({ clientId: "ZZOK1", convertedTo: "inbound" });
  pickMark("ZZBAN1");
  assert.deepEqual(warns(), ["账号已封禁"], "换成封禁的：转没转都提示存不上");
  // 带首尾空格打的：到货通知保存时唛头原样发、后端原样查（查不到回「唛头不存在」），页面也按一字不差认 —— 说「系统里没有这个唛头」，跟后端一致（Codex / dsh 第 8 轮）
  mountBan(null);
  pickMark(" ZZBAN1 ");
  assert.deepEqual(warns(), ["系统里没有这个唛头，要选下拉里已有的"]);
  // 普通到货通知保存时唛头原样发（不去空格）—— 页面「一字不差认」跟这个对得上（dsh 第 9 轮：别只测提示）
  mountBan(null);
  pickMark(" ZZOK1 ");
  change("品名", "小样"); change("件数", "1");
  await nodes((n) => n.type === "button" && text(n) === "保存")[0].props.onClick(); await settleSave();
  assert.equal(submitted.clientId, " ZZOK1 ", "到货通知保存时唛头原样发");
  // 原来就挂在封禁唛头名下的那条：那个唛头留在下拉里（不然一点开就是「匹配 0 个」，dsh 审查）
  mountBan({ clientId: "ZZBAN1" });
  const pickerOpts = nodes((n) => n.props?.placeholder === "输入唛头搜索" && typeof n.props?.onChange === "function")[0].props.options;
  assert.deepEqual(pickerOpts, [{ id: "ZZBAN1" }, { id: "ZZOK1" }]);
  // 新登记：下拉里没有封禁的
  mountBan(null);
  assert.deepEqual(nodes((n) => n.props?.placeholder === "输入唛头搜索" && typeof n.props?.onChange === "function")[0].props.options, [{ id: "ZZOK1" }]);
  // 客户全被封了（下拉空的，但名单是拿到了的）：打个不存在的照样说「没有」（Codex 审查）
  hooks = []; effects = [];
  props = { ...props, editor: { mode: "create" }, clients: [], bannedClients: new Set(["ZZBAN1"]) };
  flush();
  pickMark("ZZNOPE");
  assert.deepEqual(warns(), ["系统里没有这个唛头，要选下拉里已有的"]);
  console.log("✅ E4 封禁的唛头：换成它提示存不上、原来就是它没转提示转不了、已经转了不提示；带空格的按「没有这个唛头」（跟后端一致）；原来那个留在下拉里；真没有的照旧说没有（客户全被封了也一样）");

  // E5（2026-12-28）：国内快递单号框的灰字提示「货拉拉」只给「已转正式运单」那种修改（那种保存时空号写「货拉拉」，见 test-arrival-notice-converted-edit B15），只是提示、不往草稿里写值。
  // 没转的修改、新登记、转待入库不提示：到货通知自己存的那份填什么是什么，空着就是空着（空着时卡片和给客户的文案不写这一行），填了「货拉拉」照原样存
  mount([product(), product({ itemName: "鞋", domesticTrackingNo: "货拉拉" })]);
  const domesticInputs = () => nodes((n) => n.type === "label" && text(n).startsWith("国内快递单号")).map((l) => nodes((n) => n.type === "input", l)[0]);
  assert.deepEqual(domesticInputs().map((i) => i.props.value), ["", "货拉拉"], "没转的：空着的不补，填了「货拉拉」的照写");
  assert.ok(domesticInputs().every((i) => i.props.placeholder === undefined), "没转的不灰字提示「货拉拉」");
  domesticInputs()[0].props.onChange({ target: { value: "货拉拉" } }); flush();
  await nodes((n) => n.type === "button" && text(n) === "保存")[0].props.onClick(); await settleSave();
  assert.equal(saved, true, text(tree));
  assert.deepEqual(submitted.products.map((p: any) => p.domesticTrackingNo), ["货拉拉", "货拉拉"], "到货通知自己的保存：填「货拉拉」就存「货拉拉」");
  // 新登记用页面真用的 mode: "new"（Codex 第 2 轮：上面老的 mount() 传的是不存在的 "create"，靠组件兜底才算新登记）
  hooks = []; effects = []; saved = false; submitted = null;
  props = { ...props, editor: { mode: "new", seq: 1 } };
  flush();
  assert.equal(nodes((n) => n.props?.title === "登记到货").length, 1, "是新登记的弹窗（标题在弹窗外壳的 title 上）");
  assert.equal(input("国内快递单号").props.value, "");
  assert.equal(input("国内快递单号").props.placeholder, undefined, "新登记也不灰字提示");
  // 转待入库的（dsh 第 1 轮建议）：草稿是到货通知自己那份，跟没转的一样
  hooks = []; effects = []; saved = false; submitted = null;
  props = { ...props, editor: { mode: "edit", item: { id: "zz-inbound", clientId: null, trackingNo: "YW1", products: [product()], weightKg: 300, volumeM3: 0.065, images: [], notifiedAt: null, convertedTo: "inbound" } } };
  flush();
  assert.match(text(tree), /已经转成「待入库」运单/);
  assert.equal(input("国内快递单号").props.value, "", "转待入库的：空着就是空着");
  assert.equal(input("国内快递单号").props.placeholder, undefined, "转待入库的也不灰字提示");
  console.log("✅ E5 没转的修改、新登记、转待入库：国内快递单号空着就是空着（不补「货拉拉」、不灰字提示），填了「货拉拉」照原样存");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
