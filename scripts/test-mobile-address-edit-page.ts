/** 照项目组件行为测试做法：转译真实页面，以极简 React 和请求替身驱动事件，不连库。 */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { dictionary } from "../apps/web/src/app/m/i18n";
type Node = { type: any; props: any; key?: string };
let hooks: any[] = [], index = 0, effects: Array<() => void> = [];
let tree: Node, language: "th" | "en" = "en";
const react = {
  useState(initial: any) {
    const i = index++;
    if (!(i in hooks)) hooks[i] = { value: initial };
    return [hooks[i].value, (v: any) => { hooks[i].value = typeof v === "function" ? v(hooks[i].value) : v; }];
  },
  useRef(initial: any) { const i = index++; return hooks[i] ??= { current: initial }; },
  useEffect(fn: () => any, deps: any[]) {
    const i = index++, previous = hooks[i];
    if (!previous || deps.some((v, j) => !Object.is(v, previous.deps[j]))) {
      hooks[i] = { deps, cleanup: undefined };
      effects.push(() => { previous?.cleanup?.(); hooks[i].cleanup = fn(); });
    }
  },
};
const jsx = (type: any, props: any, key?: string) => ({ type, props, key });
let calls: Array<{ path: string; body: any }> = [];
let fail = false, hold: (() => void) | undefined;
const original = [
  { id: "default", contactName: "Default", contactPhone: "0899999999", addressDetail: "Bangkok 2", label: "Work", isDefault: true },
  { id: "one", contactName: "Recipient", contactPhone: "0812345678", addressDetail: "Bangkok 1", label: "Home", isDefault: false },
];
let records = structuredClone(original);
async function request(path: string, init: RequestInit = {}) {
  if (!init.method) return { items: structuredClone(records) };
  const body = JSON.parse(String(init.body ?? "{}")); calls.push({ path, body });
  if (hold) await new Promise<void>(resolve => { hold = resolve; });
  if (fail) throw new TypeError("offline");
  if (path === "/client/addresses/update") {
    assert.deepEqual(Object.keys(body).sort(), ["addressDetail", "contactName", "contactPhone", "id", "label"]);
    const updated = Object.fromEntries(Object.entries(body).map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]));
    records = records.map(row => row.id === body.id ? { ...row, ...updated } : row);
    return updated;
  }
  if (path === "/client/addresses") return { ...body, id: "new" };
  return {};
}
const source = fs.readFileSync("apps/web/src/app/m/addresses/page.tsx", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const mod = { exports: {} as any };
new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
  if (name === "react") return react;
  if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
  if (name === "../language-provider") return { useLanguage: () => ({ t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) };
  if (name === "../mobile-api") return { requestMobileApi: request };
  if (name === "../customer-session") return { MOBILE_CUSTOMER_CHANGED: "changed" };
  if (name.endsWith(".css")) return new Proxy({}, { get: (_, key) => key });
  throw new Error(`Unexpected import: ${name}`);
}, mod);
const events = new EventTarget();
globalThis.window = { addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) } as any;
function render() { index = 0; tree = mod.exports.default(); const pending = effects; effects = []; pending.forEach(fn => fn()); }
async function settle() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render(); } }
function find(type: string, root: any = tree): Node[] {
  if (!root || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap(node => find(type, node));
  return [...(root.type === type ? [root] : []), ...find(type, root.props?.children ?? null)];
}
function text(root: any): string {
  if (root == null || typeof root === "boolean") return "";
  if (typeof root !== "object") return String(root);
  if (Array.isArray(root)) return root.map(text).join("");
  return text(root.props?.children);
}
const t = (key: keyof typeof dictionary.en) => dictionary[language][key];
const button = (key: keyof typeof dictionary.en, root: any = tree) => find("button", root).find(n => text(n) === t(key))!;
const articles = () => find("article");
const form = () => find("form")[0];
const inputs = () => [...find("input", form()), ...find("textarea", form())];
const field = (key: string) => inputs().find(n => n.props.autoComplete === key)!;
function change(node: Node, value: string) { node.props.onChange({ target: { value } }); render(); }
function click(node: Node) { assert.ok(node, "button exists"); assert.ok(!node.props.disabled, "button enabled"); node.props.onClick(); render(); }
function submit() { form().props.onSubmit({ preventDefault() {} }); render(); }
const values = () => inputs().map(n => n.props.value);
async function main() {
  assert.equal(dictionary.th.addressEdit, "แก้ไข"); assert.equal(dictionary.en.addressEdit, "Edit");
  for (const lang of ["th", "en"] as const) {
    language = lang; hooks = []; effects = []; records = structuredClone(original); calls = []; fail = false;
    render(); await settle();
    click(button("addressEdit", articles()[1]));
    assert.deepEqual(values(), ["Recipient", "0812345678", "Home", "Bangkok 1"]);
    assert.equal(find("form").length, 1); assert.equal(button("newAddress"), undefined);
    assert.ok(find("button").filter(n => text(n) === t("addressEdit")).every(n => n.props.disabled));
    assert.equal(inputs().some(n => n.props.type === "checkbox"), false);
    change(field("tel"), "0833333333");
    hold = () => {}; const onSubmit = form().props.onSubmit;
    for (let i = 0; i < 5; i++) onSubmit({ preventDefault() {} });
    render(); assert.equal(calls.length, 1); assert.ok(find("button", form()).every(n => n.props.disabled));
    const release = hold!; hold = undefined; release(); await settle();
    assert.equal(form(), undefined); assert.match(text(articles()[1]), /0833333333/);
    assert.deepEqual(records[0], original[0]); assert.equal(records.length, 2);
    assert.deepEqual(articles().map(n => n.key), ["default", "one"]);
    assert.ok(text(articles()[0]).includes(t("addressDefault"))); assert.equal(find("span", articles()[1]).length, 0);
    // 取消的草稿永远不能影响下一次编辑。
    click(button("addressEdit", articles()[1])); change(field("tel"), "0844444444");
    click(button("cancel", form())); assert.match(text(articles()[1]), /0833333333/);
    click(button("addressEdit", articles()[1])); assert.equal(field("tel").props.value, "0833333333");
    const valid = values();
    for (const [complete, key] of [["name", "addressNameRequired"], ["tel", "addressPhoneRequired"], ["street-address", "addressDetailRequired"]] as const) {
      const old = field(complete).props.value;
      for (const blank of ["", "   "]) {
        const before: number = calls.length; change(field(complete), blank); submit(); await settle();
        assert.equal(calls.length, before); assert.ok(form());
        assert.ok(text(tree).includes(t(key))); assert.equal(field(complete).props.value, blank);
      }
      change(field(complete), old); assert.deepEqual(values(), valid);
    }
    change(field("tel"), "invalid"); const beforeInvalid = calls.length; submit(); await settle();
    assert.equal(calls.length, beforeInvalid); assert.ok(text(tree).includes(t("addressPhoneInvalid")));
    change(field("tel"), "0855555555"); change(field("name"), "X".repeat(500));
    fail = true; submit(); await settle();
    assert.ok(form()); assert.equal(field("tel").props.value, "0855555555"); assert.equal(field("name").props.value.length, 500);
    assert.ok(text(tree).includes(t("addressSaveFailed")));
    fail = false; submit(); await settle(); assert.equal(form(), undefined); assert.match(text(articles()[1]), /0855555555/);
    // 编辑默认地址仍不暴露默认开关，保存不改变默认状态。
    click(button("addressEdit", articles()[0])); change(field("tel"), "0866666666"); submit(); await settle();
    assert.ok(text(articles()[0]).includes(t("addressDefault"))); assert.equal(records[0].isDefault, true);
    click(button("newAddress")); assert.ok(button("addressEdit", articles()[0]).props.disabled); assert.equal(find("form").length, 1);
    assert.equal(inputs().filter(n => n.props.type === "checkbox").length, 1);
    assert.equal(field("name").props.value, ""); click(button("cancel", form()));
    // 新增原有的取消后保留草稿行为照旧，编辑草稿与它分开。
    click(button("newAddress")); change(field("name"), "Unsaved new address"); click(button("cancel", form()));
    click(button("addressEdit", articles()[1])); assert.notEqual(field("name").props.value, "Unsaved new address"); click(button("cancel", form()));
    click(button("newAddress")); assert.equal(field("name").props.value, "Unsaved new address"); click(button("cancel", form()));
    // 模拟刷新重新读取，已保存值保留。
    hooks.forEach(h => h?.cleanup?.()); hooks = []; render(); await settle();
    assert.match(text(articles()[1]), /0855555555/);
    click(button("addressEdit", articles()[1])); change(field("tel"), "0877777777");
    hold = () => {}; submit();
    events.dispatchEvent(new Event("changed")); render();
    const done = hold!; hold = undefined; done(); await settle();
    assert.equal(form(), undefined); assert.doesNotMatch(text(tree), /0877777777/);
    assert.doesNotMatch(text(tree), /[\u4e00-\u9fff]/);
    hooks.forEach(h => h?.cleanup?.());
  }
  console.log("PASS real address page (Thai + English): prefill/four fields, save/order/default/other rows, 5 submits = 1 request, exclusive form, cancel/reopen, required/whitespace/invalid phone, 500 chars, offline draft/retry, reload, account-change late response, bilingual text");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
