/**
 * 系统后台「App 首页轮播图」管理页（/admin/app-banners，首页轮播图第 64 轮）的行为测试。不连库、不起服务。
 *
 * 做法照 test-mobile-address-edit-page：把仓库里的真页面转译出来，用极简「假 React」跑，直接调元素上的 onClick / onChange；
 * 只换掉接口（services/app-banners-admin-api，改成手动放行 / 可以让它失败的假请求）和共用的表格小部件（换成普通标签，方便找）。
 * 规则文件（modules/app-banners/admin-banner-rules.ts）和跳转键清单（packages/shared-types/app-banner-links.ts）都是真代码。
 *
 * 钉住的：
 *   B1 一进来拉列表：说明原文、状态句、上传按钮、每行缩略图 / 第几张 / 上下架 / 中文跳转名都在
 *   B2 选 GIF、超过 2MB 的：页面里就拦下、一个请求都不发；合格的上传，传的时候按钮灰、连点只发一次，成功接在最后、默认下架
 *   B3 已有 5 张：上传按钮灰、写明原因；上传失败显示后端给的原因
 *   B4 上下架、改跳转：连点只发一次；失败整张列表回到原来的样子并提示；状态句跟着上下架变
 *   B5 上移下移：第一张不能上移、最后一张不能下移；发全部编号的新顺序；失败回原顺序
 *   B6 删除：先出页面里的确认框，取消什么都不发；确认后这一行没了；失败这行还在并提示；删到一半连点只发一次
 *   B7 源码：页面里没有浏览器自带的弹窗；菜单只在管理员那组、员工那组没有；/admin 外壳只许 admin；顶栏标题登记了
 *   B8 规则：类型 / 大小检查、状态句、移动、跳转中文名覆盖清单全部键
 *   B9 第 104 轮「网站客户后台」页签：说明写 1200×240、下拉只出网站清单、上传带 web_client、两个页签各自排序互不影响、
 *      切页签清掉提示；App 页签看不到网站图
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import * as linkModule from "../packages/shared-types/app-banner-links";
import * as webLinkModule from "../packages/shared-types/web-banner-links";
import * as rules from "../apps/web/src/modules/app-banners/admin-banner-rules";
import { roleFunctionGroups } from "../apps/web/src/modules/layout/menu-config";

const ROOT = path.join(__dirname, "..");
const PAGE_FILE = path.join(ROOT, "apps/web/src/app/admin/app-banners/page.tsx");

// ---------- 极简假 React ----------
type Node = { type: any; props: any; key?: string };
let hooks: any[] = [];
let index = 0;
let effects: Array<() => void> = [];
let tree: any = null;
const react = {
  useState(initial: any) {
    const i = index++;
    if (!(i in hooks)) hooks[i] = { value: typeof initial === "function" ? initial() : initial };
    return [hooks[i].value, (v: any) => { hooks[i].value = typeof v === "function" ? v(hooks[i].value) : v; }];
  },
  useRef(initial: any) { const i = index++; return (hooks[i] ??= { current: initial }); },
  useCallback(fn: any, deps: unknown[]) {
    const i = index++;
    if (!hooks[i] || deps.some((v, j) => !Object.is(v, hooks[i].deps[j]))) hooks[i] = { fn, deps };
    return hooks[i].fn;
  },
  useEffect(fn: () => any, deps: unknown[]) {
    const i = index++;
    const previous = hooks[i];
    if (!previous || deps.some((v, j) => !Object.is(v, previous.deps[j]))) {
      hooks[i] = { deps, cleanup: undefined };
      effects.push(() => { previous?.cleanup?.(); hooks[i].cleanup = fn(); });
    }
  },
};
const jsx = (type: any, props: any, key?: string) => ({ type, props, key });

// ---------- 假接口 ----------
type Banner = { id: string; imageUrl: string | null; sortOrder: number; published: boolean; linkTarget: string; placement: string; createdBy: string; createdAt: string; updatedAt: string };
const mk = (id: string, sortOrder: number, published = false, linkTarget = "none", placement = "app"): Banner => ({
  id, imageUrl: `/images/${id}.png`, sortOrder, published, linkTarget, placement, createdBy: "u_admin_001", createdAt: "2026-12-13T00:00:00.000Z", updatedAt: "2026-12-13T00:00:00.000Z",
});
const mkWeb = (id: string, sortOrder: number, published = false, linkTarget = "web_none") => mk(id, sortOrder, published, linkTarget, "web_client");
let server: Banner[] = [];
let uploadPlacements: string[] = [];
let reorderPlacements: string[] = [];
let calls: Array<{ op: string; body: any }> = [];
let failNext: string | null = null;
let gate: Promise<void> | null = null;
let release: (() => void) | null = null;
function holdRequests() { gate = new Promise<void>((r) => { release = () => { gate = null; release = null; r(); }; }); }
async function handle<T>(op: string, body: any, work: () => T): Promise<T> {
  calls.push({ op, body });
  if (gate) await gate;
  if (failNext) { const m = failNext; failNext = null; throw new Error(m); }
  return work();
}
const api = {
  fetchAdminAppBanners: () => handle("list", null, () => structuredClone(server)),
  uploadAdminAppBanner: (image: { mime: string; base64: string }, placement = "app") => handle("upload", image, () => {
    uploadPlacements.push(placement);
    if (server.filter((x) => x.placement === placement).length >= 5) throw new Error("最多 5 张");
    const b = placement === "web_client" ? mkWeb(`new${server.length + 1}`, server.length) : mk(`new${server.length + 1}`, server.length);
    server.push(b);
    return structuredClone(b);
  }),
  updateAdminAppBanner: (patch: any) => handle("update", patch, () => {
    const b = server.find((x) => x.id === patch.id)!;
    if (patch.published !== undefined) b.published = patch.published;
    if (patch.linkTarget !== undefined) b.linkTarget = patch.linkTarget;
    return structuredClone(b);
  }),
  reorderAdminAppBanners: (ids: string[], placement = "app") => handle("reorder", ids, () => {
    reorderPlacements.push(placement);
    // 跟后端一样：只排这个位置的图，另一个位置的原样留着
    server = [...server.filter((x) => x.placement !== placement), ...ids.map((id, i) => ({ ...server.find((x) => x.id === id)!, sortOrder: i }))];
    return structuredClone(server);
  }),
  deleteAdminAppBanner: (id: string) => handle("delete", id, () => {
    server = server.filter((x) => x.id !== id);
    return { id, deleted: true };
  }),
};

// ---------- 把真页面跑起来 ----------
const source = fs.readFileSync(PAGE_FILE, "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const mod = { exports: {} as any };
new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
  if (name === "react") return react;
  if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
  if (name.endsWith("packages/shared-types/app-banner-links")) return linkModule;
  if (name.endsWith("packages/shared-types/web-banner-links")) return webLinkModule;
  if (name.endsWith("modules/app-banners/admin-banner-rules")) return rules;
  if (name.endsWith("services/app-banners-admin-api")) return api;
  if (name.endsWith("components/admin/agents/agent-ui")) {
    return { ErrorBar: "ErrorBar", Modal: "Modal", StatusTag: "StatusTag", btnCancel: {}, btnConfirm: {}, btnSmall: {}, btnSmallDanger: {}, tdS: {}, thS: {} };
  }
  throw new Error(`没想到的引用：${name}`);
}, mod);

function render() { index = 0; tree = mod.exports.default(); const pending = effects; effects = []; pending.forEach((fn) => fn()); }
async function settle() { for (let i = 0; i < 10; i++) { await new Promise((r) => setImmediate(r)); render(); } }
function find(pred: (n: Node) => boolean, root: any = tree): Node[] {
  if (!root || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap((n) => find(pred, n));
  return [...(pred(root) ? [root] : []), ...find(pred, root.props?.children ?? null)];
}
function text(root: any): string {
  if (root == null || typeof root === "boolean") return "";
  if (typeof root !== "object") return String(root);
  if (Array.isArray(root)) return root.map(text).join("");
  if (root.type === "ErrorBar") return root.props.message ?? "";
  return text(root.props?.children);
}
const rows = () => find((n) => n.type === "tr" && n.props["data-banner-id"]);
const rowIds = () => rows().map((r) => r.props["data-banner-id"]);
const rowOf = (id: string) => rows().find((r) => r.props["data-banner-id"] === id)!;
const btn = (label: string | RegExp, root: any = tree) => find((n) => n.type === "button" && (typeof label === "string" ? text(n) === label : label.test(text(n))), root)[0];
const select = (id: string) => find((n) => n.type === "select", rowOf(id))[0];
const fileInput = () => find((n) => n.type === "input" && n.props.type === "file")[0];
const uploadBtn = () => btn(/上传/);
const statusLine = () => text(find((n) => n.props?.["data-banner-status"])[0]);
const modal = () => find((n) => n.type === "Modal")[0];
const errors = () => find((n) => n.type === "ErrorBar").map((n) => n.props.message).filter(Boolean).join("\n");
const toastText = () => text(find((n) => n.props?.role === "status")[0]);
function click(node: Node | undefined, label = "按钮") { assert.ok(node, `${label}不存在`); assert.ok(!node.props.disabled, `${label}是灰的`); node.props.onClick(); }
function pick(file: { type: string; size: number; bytes?: Uint8Array }) {
  const bytes = file.bytes ?? new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const target = { files: [{ type: file.type, size: file.size, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }], value: "C:\\fakepath\\x" };
  fileInput().props.onChange({ currentTarget: target, target });
  return target;
}
async function fresh(initial: Banner[]) {
  hooks.forEach((h) => h?.cleanup?.());
  hooks = []; effects = []; calls = []; failNext = null; gate = null; release = null; uploadPlacements = []; reorderPlacements = [];
  server = structuredClone(initial);
  render(); await settle();
}

let failures = 0;
async function check(name: string, fn: () => Promise<void> | void) {
  try { await fn(); console.log(`  ✅ ${name}`); }
  catch (e) { failures++; console.log(`  ❌ ${name}\n     ${e instanceof Error ? e.message.split("\n").slice(0, 8).join("\n     ") : String(e)}`); }
}

const DESCRIPTION = "这里的图片会显示在 Double H App 首页中间，最多 5 张，按顺序轮播。建议尺寸 1200×600（宽是高的 2 倍），JPG、PNG 或 WebP，每张不超过 2MB。比例不对会居中裁剪。一张都没上架时，App 显示原来的默认横幅。";

async function main() {
  console.log("App 首页轮播图管理页");

  await check("B1 一进来：说明、状态句、上传按钮、每行缩略图 / 第几张 / 上下架 / 中文跳转", async () => {
    await fresh([mk("a", 0, true, "orders"), mk("b", 1, false, "chinaWarehouse")]);
    assert.deepEqual(calls.map((c) => c.op), ["list"]);
    assert.ok(text(tree).includes(DESCRIPTION), "说明原文不对");
    assert.equal(statusLine(), "App 现在显示 1 张轮播图");
    assert.ok(uploadBtn() && !uploadBtn().props.disabled, "上传按钮该能点");
    assert.equal(fileInput().props.accept, "image/jpeg,image/png,image/webp");
    assert.deepEqual(rowIds(), ["a", "b"]);
    const imgA = find((n) => n.type === "img", rowOf("a"))[0];
    assert.equal(imgA.props.src, "/images/a.png");
    assert.equal(imgA.props.style.objectFit, "cover");
    const frame = find((n) => n.type === "div" && n.props.style?.aspectRatio, rowOf("a"))[0];
    assert.equal(frame.props.style.aspectRatio, "2 / 1", "缩略图要按 2:1");
    assert.match(text(rowOf("a")), /第 1 张/);
    assert.match(text(rowOf("b")), /第 2 张/);
    assert.match(text(rowOf("a")), /上架中/);
    assert.match(text(rowOf("b")), /已下架/);
    assert.equal(select("a").props.value, "orders");
    const options = find((n) => n.type === "option", select("b"));
    assert.deepEqual(options.map((o) => text(o)), ["不跳转", "运单查询", "中国仓库地址", "收件地址", "预报", "客服消息", "通知", "账户", "尾货清仓", "工厂货源"]);
    assert.deepEqual(options.map((o) => o.props.value), [...linkModule.APP_BANNER_LINK_TARGETS]);
  });

  await check("B2 GIF、超过 2MB、空文件在页面里就拦下，不发请求", async () => {
    await fresh([mk("a", 0)]);
    calls = [];
    const t = pick({ type: "image/gif", size: 1000 }); render(); await settle();
    assert.equal(t.value, "", "选完要清掉，同一个文件能再选");
    assert.match(errors(), /只收 JPG、PNG、WebP/);
    pick({ type: "image/png", size: 2 * 1024 * 1024 + 1 }); render(); await settle();
    assert.match(errors(), /太大/);
    pick({ type: "", size: 100 }); render(); await settle();
    assert.match(errors(), /类型不对/);
    assert.deepEqual(calls, [], "被拦下的文件不该发请求");
    assert.deepEqual(rowIds(), ["a"]);
  });

  await check("B2 合格的上传：传的时候按钮灰、连点只发一次，成功接在最后、默认下架", async () => {
    await fresh([mk("a", 0, true)]);
    calls = [];
    holdRequests();
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    pick({ type: "image/png", size: 2 * 1024 * 1024, bytes });
    await settle();
    pick({ type: "image/png", size: 1000, bytes }); // 传的时候再选一次
    assert.equal(btn("下架", rowOf("a")).props.disabled, true, "传的时候别的按钮也要灰");
    btn("下架", rowOf("a")).props.onClick(); // 就算点到了也不该发
    await settle();
    assert.equal(calls.filter((c) => c.op !== "list").length, 1, `传的时候只该有一个请求：${JSON.stringify(calls.map((c) => c.op))}`);
    assert.equal(uploadBtn().props.disabled, true, "传的时候上传按钮要灰");
    assert.match(text(uploadBtn()), /上传中/);
    release!(); await settle();
    assert.equal(calls[0].op, "upload");
    assert.deepEqual(calls[0].body, { mime: "image/png", base64: Buffer.from(bytes).toString("base64") }, "base64 不带 data: 前缀");
    assert.deepEqual(rowIds(), ["a", "new2"]);
    assert.match(text(rowOf("new2")), /已下架/);
    assert.match(text(rowOf("new2")), /第 2 张/);
    assert.equal(statusLine(), "App 现在显示 1 张轮播图");
    assert.equal(uploadBtn().props.disabled, false);
  });

  await check("B3 已有 5 张：上传按钮灰并写明原因；上传失败显示后端的原因", async () => {
    await fresh([mk("a", 0), mk("b", 1), mk("c", 2), mk("d", 3), mk("e", 4)]);
    assert.equal(uploadBtn().props.disabled, true);
    assert.match(text(tree), /已经有 5 张了（最多 5 张），要传新的请先删掉一张/);
    calls = [];
    pick({ type: "image/png", size: 1000 }); await settle();
    assert.deepEqual(calls, [], "满 5 张不该再发上传");
    await fresh([mk("a", 0)]);
    failNext = "图片内容和类型对不上，只收 JPG、PNG、WebP 图片";
    pick({ type: "image/png", size: 1000 }); await settle();
    assert.match(errors(), /上传没有成功：图片内容和类型对不上/);
    assert.deepEqual(rowIds(), ["a"]);
    assert.equal(uploadBtn().props.disabled, false);
  });

  await check("B4 上下架：连点只发一次；状态句跟着变；失败回原样并提示", async () => {
    await fresh([mk("a", 0), mk("b", 1)]);
    assert.equal(statusLine(), "App 现在显示默认横幅（没有上架的图）");
    calls = [];
    holdRequests();
    const up = btn("上架", rowOf("a"));
    up.props.onClick(); up.props.onClick(); up.props.onClick();
    render();
    assert.equal(calls.length, 1, "连点只该发一次");
    assert.deepEqual(calls[0].body, { id: "a", published: true });
    assert.ok(find((n) => n.type === "button", rowOf("b")).every((n) => n.props.disabled), "做的时候别的按钮也要灰");
    release!(); await settle();
    assert.equal(statusLine(), "App 现在显示 1 张轮播图");
    assert.match(text(rowOf("a")), /上架中/);
    click(btn("上架", rowOf("b"))); await settle();
    assert.equal(statusLine(), "App 现在显示 2 张轮播图");
    failNext = "服务器繁忙，请稍后重试";
    click(btn("下架", rowOf("a"))); await settle();
    assert.match(text(rowOf("a")), /上架中/, "失败要回到上架");
    assert.equal(statusLine(), "App 现在显示 2 张轮播图");
    assert.match(errors(), /下架没有成功：服务器繁忙/);
    click(btn("下架", rowOf("a"))); await settle();
    click(btn("下架", rowOf("b"))); await settle();
    assert.equal(statusLine(), "App 现在显示默认横幅（没有上架的图）");
    assert.equal(errors(), "", "成功后旧的错误提示要清掉");
  });

  await check("B4 改跳转：连点只发一次；失败回原值并提示；刷新后保持", async () => {
    await fresh([mk("a", 0)]);
    calls = [];
    holdRequests();
    select("a").props.onChange({ target: { value: "chat" } });
    select("a").props.onChange({ target: { value: "account" } });
    render();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, { id: "a", linkTarget: "chat" });
    assert.equal(select("a").props.disabled, true);
    release!(); await settle();
    assert.equal(select("a").props.value, "chat");
    select("a").props.onChange({ target: { value: "https://evil.example" } }); await settle();
    assert.equal(calls.length, 1, "清单外的值不该发");
    failNext = "找不到这张图";
    select("a").props.onChange({ target: { value: "notifications" } }); render();
    assert.equal(select("a").props.value, "notifications");
    await settle();
    assert.equal(select("a").props.value, "chat", "失败回原值");
    assert.match(errors(), /改点击跳转没有成功：找不到这张图/);
    // 刷新（重新进页面）后保持
    hooks.forEach((h) => h?.cleanup?.()); hooks = []; render(); await settle();
    assert.equal(select("a").props.value, "chat");
  });

  await check("B5 上移下移：头尾按钮灰；发全部编号新顺序；失败回原顺序；刷新后保持", async () => {
    await fresh([mk("a", 0), mk("b", 1), mk("c", 2)]);
    assert.equal(btn("上移", rowOf("a")).props.disabled, true, "第一张不能上移");
    assert.equal(btn("下移", rowOf("c")).props.disabled, true, "最后一张不能下移");
    assert.equal(btn("下移", rowOf("a")).props.disabled, false);
    calls = [];
    holdRequests();
    const down = btn("下移", rowOf("a"));
    down.props.onClick(); down.props.onClick(); render();
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].body, ["b", "a", "c"]);
    release!(); await settle();
    assert.deepEqual(rowIds(), ["b", "a", "c"]);
    assert.match(text(rowOf("a")), /第 2 张/);
    failNext = "顺序要带上全部图片、每张一次（可能有人刚传了或删了图），请刷新后重排";
    click(btn("上移", rowOf("c"))); await settle();
    assert.deepEqual(rowIds(), ["b", "a", "c"], "失败回原顺序");
    assert.match(errors(), /调整顺序没有成功：顺序要带上全部图片/);
    hooks.forEach((h) => h?.cleanup?.()); hooks = []; render(); await settle();
    assert.deepEqual(rowIds(), ["b", "a", "c"]);
  });

  await check("B6 删除：页面里确认；取消不发；确认后行消失；失败行还在；连点只发一次", async () => {
    await fresh([mk("a", 0, true), mk("b", 1)]);
    calls = [];
    click(btn("删除", rowOf("a"))); render();
    assert.ok(modal(), "要先出页面里的确认框");
    assert.match(text(modal()), /删除后 App 里不再显示这张图，确定删除吗？/);
    click(btn("取消", modal())); render();
    assert.equal(modal(), undefined);
    assert.deepEqual(calls, [], "取消什么都不发");
    assert.deepEqual(rowIds(), ["a", "b"]);
    // 失败
    click(btn("删除", rowOf("b"))); render();
    failNext = "服务器出错了，请稍后再试（反复出现请联系技术）";
    click(btn("确定删除", modal())); await settle();
    assert.deepEqual(rowIds(), ["a", "b"], "失败这行还在");
    assert.match(errors(), /删除没有成功：服务器出错了/);
    // 成功 + 连点
    calls = [];
    click(btn("删除", rowOf("a"))); render();
    holdRequests();
    const yes = btn("确定删除", modal());
    yes.props.onClick(); yes.props.onClick(); render();
    modal().props.onClose(); render(); // 删到一半点背景不关
    assert.ok(modal(), "删到一半不能关确认框");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body, "a");
    release!(); await settle();
    assert.equal(modal(), undefined);
    assert.deepEqual(rowIds(), ["b"]);
    assert.match(text(rowOf("b")), /第 1 张/);
    assert.equal(statusLine(), "App 现在显示默认横幅（没有上架的图）");
    assert.match(toastText(), /已删除/);
  });

  await check("B6 列表加载失败：提示原因、上传灰着，点刷新能再拉", async () => {
    hooks = []; effects = []; calls = []; server = [mk("a", 0)];
    failNext = "服务器繁忙，请稍后重试";
    render(); await settle();
    assert.match(errors(), /轮播图列表加载失败：服务器繁忙/);
    assert.equal(uploadBtn().props.disabled, true);
    assert.equal(statusLine(), "");
    click(btn("刷新")); await settle();
    assert.deepEqual(rowIds(), ["a"]);
    assert.equal(errors(), "");
  });

  await check("B7 源码：没有浏览器自带弹窗；菜单只在管理员；/admin 只许 admin；顶栏标题", () => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /\b(window\.)?(alert|confirm|prompt)\s*\(/, "页面里不许用浏览器自带的弹窗");
    const adminItems = roleFunctionGroups.admin.flatMap((g) => g.items);
    const entry = adminItems.find((i) => i.href === "/admin/app-banners");
    assert.ok(entry, "管理员菜单里要有入口");
    assert.equal(entry!.label, "轮播图 / 横幅", "第 104 轮菜单改名");
    for (const role of ["staff", "client", "agent"] as const) {
      assert.ok(!roleFunctionGroups[role].flatMap((g) => g.items).some((i) => /app-banners/.test(i.href)), `${role} 菜单里不该有`);
    }
    // 外壳文件带页面组件，不直接引（引了会把 RoleShell、next 一起拉进来），读源码看那两张表
    const frame = fs.readFileSync(path.join(ROOT, "apps/web/src/modules/layout/WorkbenchFrame.tsx"), "utf8");
    assert.match(frame, /\n\s*admin: \["admin"\],/, "/admin 开头的页面只许 admin 进（员工直接开网址进不去）");
    assert.match(frame, /"\/admin\/app-banners": "轮播图 \/ 横幅",/, "顶栏标题要登记");
  });

  await check("B8 规则：类型 / 大小、状态句、移动、跳转中文名", () => {
    assert.equal(rules.checkBannerFile({ type: "image/jpeg", size: 2 * 1024 * 1024 }), null);
    assert.equal(rules.checkBannerFile({ type: "image/webp", size: 1 }), null);
    assert.ok(rules.checkBannerFile({ type: "image/gif", size: 10 }));
    assert.ok(rules.checkBannerFile({ type: "image/svg+xml", size: 10 }));
    assert.ok(rules.checkBannerFile({ type: "image/png", size: 2 * 1024 * 1024 + 1 }));
    assert.ok(rules.checkBannerFile({ type: "image/png", size: 0 }));
    assert.equal(rules.bannerStatusSentence([]), "App 现在显示默认横幅（没有上架的图）");
    assert.equal(rules.bannerStatusSentence([{ id: "x", imageUrl: null, published: true }]), "App 现在显示默认横幅（没有上架的图）", "图片地址异常的不算");
    assert.equal(rules.bannerStatusSentence([{ id: "x", imageUrl: "/images/x", published: true }, { id: "y", imageUrl: "/images/y", published: false }]), "App 现在显示 1 张轮播图");
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    assert.equal(rules.movedBannerIds(list, "a", "up"), null);
    assert.equal(rules.movedBannerIds(list, "c", "down"), null);
    assert.equal(rules.movedBannerIds(list, "zz", "up"), null);
    assert.deepEqual(rules.movedBannerIds(list, "b", "up"), ["b", "a", "c"]);
    assert.deepEqual(rules.movedBannerIds(list, "b", "down"), ["a", "c", "b"]);
    assert.equal(rules.uploadBlockedReason(4), null);
    assert.ok(rules.uploadBlockedReason(5));
    assert.deepEqual(Object.keys(rules.APP_BANNER_LINK_LABELS).sort(), [...linkModule.APP_BANNER_LINK_TARGETS].sort());
  });

  await check("B9 网站客户后台页签：说明、下拉只出网站清单、上传带 web_client、两边排序互不影响、App 页签看不到网站图", async () => {
    await fresh([mk("a", 0, true, "orders"), mk("b", 1), mkWeb("w1", 1, true, "web_my_clearance"), mkWeb("w2", 2)]);
    const tabs = find((n) => n.type === "button" && n.props.role === "tab");
    assert.deepEqual(tabs.map((t) => text(t)), ["App 首页", "网站客户后台"]);
    assert.equal(tabs[0].props["aria-selected"], true);
    assert.deepEqual(rowIds(), ["a", "b"], "App 页签只看到 App 图");
    assert.equal(statusLine(), "App 现在显示 1 张轮播图");
    find((n) => n.props?.["data-banner-tab"] === "web_client")[0].props.onClick(); render();
    assert.deepEqual(rowIds(), ["w1", "w2"]);
    assert.match(text(find((n) => n.props?.["data-banner-description"] !== undefined)[0]), /网站客户后台首页顶部.*1200×240（宽是高的 5 倍）.*文字直接画在图里/);
    assert.equal(statusLine(), "网站客户后台现在显示 1 张横幅");
    assert.equal(select("w1").props.value, "web_my_clearance");
    const options = find((n) => n.type === "option", select("w2"));
    assert.deepEqual(options.map((o) => text(o)), ["不跳转", "我的尾货", "我的账单", "运单查询", "地址库", "余额", "在线客服"]);
    assert.deepEqual(options.map((o) => o.props.value), [...webLinkModule.WEB_BANNER_LINK_TARGETS]);
    const frame = find((n) => n.type === "div" && n.props.style?.aspectRatio, rowOf("w1"))[0];
    assert.equal(frame.props.style.aspectRatio, "5 / 1");
    // App 的键选不进网站图
    calls = [];
    select("w2").props.onChange({ target: { value: "orders" } }); await settle();
    assert.equal(calls.length, 0, "网站图选 App 键不该发");
    select("w2").props.onChange({ target: { value: "web_bills" } }); await settle();
    assert.deepEqual(calls.map((c) => c.body), [{ id: "w2", linkTarget: "web_bills" }]);
    assert.match(toastText(), /我的账单/);
    // 上传按当前页签定位置
    pick({ type: "image/png", size: 1000 }); await settle();
    assert.deepEqual(uploadPlacements, ["web_client"]);
    assert.deepEqual(rowIds(), ["w1", "w2", "new5"]);
    // 排序：只发网站这几张、带 web_client；App 那边顺序不变
    calls = [];
    click(btn("上移", rowOf("w2"))); await settle();
    assert.deepEqual(calls.map((c) => c.body), [["w2", "w1", "new5"]]);
    assert.deepEqual(reorderPlacements, ["web_client"]);
    assert.deepEqual(rowIds(), ["w2", "w1", "new5"]);
    find((n) => n.props?.["data-banner-tab"] === "app")[0].props.onClick(); render();
    assert.deepEqual(rowIds(), ["a", "b"], "App 的顺序没被动");
    assert.equal(toastText(), "", "切页签清掉提示");
    // 网站满 5 张不影响 App 上传
    await fresh([mk("a", 0), ...["w1", "w2", "w3", "w4", "w5"].map((id, i) => mkWeb(id, i))]);
    assert.equal(uploadBtn().props.disabled, false, "App 只有 1 张，能传");
    find((n) => n.props?.["data-banner-tab"] === "web_client")[0].props.onClick(); render();
    assert.equal(uploadBtn().props.disabled, true, "网站满 5 张");
    assert.match(text(tree), /已经有 5 张了/);
  });

  hooks.forEach((h) => h?.cleanup?.());
  if (failures > 0) { console.log(`\n❌ ${failures} 项没过`); process.exitCode = 1; }
  else console.log("\n✅ 全部通过");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
