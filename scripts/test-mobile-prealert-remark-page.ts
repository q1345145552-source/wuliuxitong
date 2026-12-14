/** Drive the real form/review JSX handlers with project-style hook doubles; no DB/network. */
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import * as data from "../apps/web/src/app/m/prealert-data";
import { dictionary, type Language } from "../apps/web/src/app/m/i18n";
type Node = { type: any; props: any };
let language: Language = "th", hooks: any[] = [], index = 0, tree: Node, effects: Array<() => void> = [];
let draft = data.emptyPrealert(), attempt: data.PrealertAttempt | null = null;
let submissions: data.PrealertAttempt[] = [], offline = false, back = 0, pushed = "";
const setDraft = (v: any) => { draft = typeof v === "function" ? v(draft) : v; };
const state = () => ({ draft, setDraft, attempt, setAttempt: (v: any) => { attempt = v; }, setList() {} });
const react = {
  useState(initial: any) { const i = index++; if (!(i in hooks)) hooks[i] = initial; return [hooks[i], (v: any) => { hooks[i] = typeof v === "function" ? v(hooks[i]) : v; }]; },
  useRef(initial: any) { const i = index++; return hooks[i] ??= { current: initial }; },
  useEffect(fn: () => void, deps: any[]) {
    const i = index++, old = hooks[i];
    if (!old || deps.some((v, j) => !Object.is(v, old[j]))) { hooks[i] = deps; effects.push(fn); }
  },
};
const jsx = (type: any, props: any) => ({ type, props });
const AddressPicker = () => null;
function load(path: string) {
  const mod = { exports: {} as any };
  const code = ts.transpileModule(fs.readFileSync(path, "utf8"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  new Function("exports", "require", "module", code)(mod.exports, (name: string) => {
    if (name === "react") return react;
    if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "fragment" };
    if (name === "next/link") return { default: "a" };
    if (name === "next/navigation") return { useRouter: () => ({ push: (v: string) => { pushed = v; }, back: () => { back++; }, replace: (v: string) => { pushed = v; } }) };
    if (name.endsWith("/demo-state")) return { useDemoState: state };
    if (name.endsWith("/language-provider")) return { useLanguage: () => ({ t: (k: keyof typeof dictionary.th) => dictionary[language][k] }) };
    if (name.endsWith("/prealert-data")) return { ...data, submitPrealert: async (v: data.PrealertAttempt) => {
      submissions.push(structuredClone(v)); if (offline) throw new TypeError("offline");
      return { prealertId: "test", trackingNo: "DEMO123", createdAt: "today" };
    } };
    if (name === "./address-picker") return { AddressPicker };
    if (name.endsWith("/orders-state")) return { useOrdersState: () => ({ setCache() {} }), emptyOrdersCache: () => ({}) };
    if (name.endsWith("/orders-data")) return { mobileUnitKey: () => "boxes" };
    // Round 82 follow-up: in-code navigations go through the shell's slide animation; here it just navigates.
    if (name.endsWith("/mobile-shell")) return { navigateWithTransition: (_kind: string, go: () => void) => go() };
    if (name.endsWith(".css")) return new Proxy({}, { get: (_, k) => k });
    throw new Error(`Unexpected import ${name}`);
  }, mod);
  return mod.exports.default;
}
const Form = load("apps/web/src/app/m/prealert/page.tsx"), Review = load("apps/web/src/app/m/prealert/review/page.tsx");
function render(page: any) { index = 0; tree = page(); const pending = effects; effects = []; pending.forEach(fn => fn()); }
function find(type: any, node: any = tree): Node[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(n => find(type, n));
  return [...(node.type === type ? [node] : []), ...find(type, node.props?.children ?? null)];
}
function text(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(text).join("");
  return typeof node === "object" ? text(node.props?.children) : String(node);
}
function remark() { return find("textarea").find(n => n.props.name === "remark")!; }
function change(value: string) { remark().props.onChange({ target: { value } }); render(Form); }
function button(key: keyof typeof dictionary.th) { return find("button").find(n => text(n) === dictionary[language][key])!; }
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve(); render(Review); }
async function main() {
  assert.equal(dictionary.th.prealertRemarkLabel, "หมายเหตุ（ไม่บังคับ）");
  assert.equal(dictionary.en.prealertRemarkLabel, "Note (optional)");
  assert.equal(dictionary.th.prealertRemarkPlaceholder, "เช่น สินค้าแตกง่าย หรือจำนวนกล่องที่จะมาถึงทีหลัง");
  assert.equal(dictionary.en.prealertRemarkPlaceholder, "e.g. fragile goods, or boxes arriving later");
  for (const lang of ["th", "en"] as const) {
    language = lang; hooks = []; draft = data.emptyPrealert(); attempt = null;
    draft.warehouse = "wh_guangzhou_01"; draft.method = "sea";
    draft.receiver = { id: "a", contactName: "Recipient", contactPhone: "0812345678", addressDetail: "Bangkok", isDefault: true };
    draft.products[0].itemName = "Cargo"; draft.products[0].quantity = "3";
    render(Form); find(AddressPicker)[0].props.onReady(true); render(Form);
    assert.deepEqual(find("option", find("select")[0]).map(n => [n.props.value, text(n)]), [
      ["", dictionary[lang].prealertSelect], ["wh_yiwu_01", dictionary[lang].warehouseYiwu], ["wh_guangzhou_01", dictionary[lang].warehouseGuangzhou],
    ], "only the placeholder and the two shipping warehouses in each language");
    assert.equal(remark().props.required, undefined);
    assert.equal(remark().props.placeholder, dictionary[language].prealertRemarkPlaceholder);
    assert.equal(remark().props["aria-describedby"], "prealert-remark-count");
    assert.equal(text(find("small")[0]), "0/200");
    const children = find("form")[0].props.children;
    assert.equal(children[2].type, "fieldset"); assert.equal(children[3].type, "label", "note follows recipient and precedes submit");
    change("ท".repeat(200)); assert.equal(text(find("small")[0]), "200/200");
    change(draft.remark + "x"); assert.equal(draft.remark, "ท".repeat(200));
    change("x".repeat(500)); assert.equal(draft.remark, "x".repeat(200));
    change("😀".repeat(500)); assert.equal(draft.remark, "😀".repeat(200)); assert.equal(text(find("small")[0]), "200/200");
    const original = '  ระวังแตก 3 กล่อง\n柜号 MSKU1234567 <b> " \' 😀  ';
    change(original);
    language = language === "th" ? "en" : "th"; render(Form); assert.equal(remark().props.value, original);
    language = lang; render(Form); assert.equal(remark().props.value, original);
    find("form")[0].props.onSubmit({ preventDefault() {} }); assert.equal(pushed, "/m/prealert/review");
    const id = attempt!.requestId; assert.equal(attempt!.draft.remark, original);
    hooks = []; render(Review); assert.ok(find("p").some(n => n.props.children === original.trim()), "raw text child, not HTML");
    assert.equal(find("p").some(n => n.props.dangerouslySetInnerHTML), false);
    button("edit").props.onClick(); assert.ok(back); hooks = []; render(Form); assert.equal(remark().props.value, original);
    // Return to the same immutable attempt, lose a reply and retry.
    hooks = []; offline = true; render(Review); button("prealertConfirm").props.onClick(); await settle();
    assert.equal(attempt!.requestId, id); assert.equal(draft.remark, original);
    offline = false; button("prealertRetry").props.onClick(); await settle();
    assert.deepEqual(submissions.at(-1), submissions.at(-2));
    assert.equal(draft.remark, ""); assert.equal(attempt!.draft.remark, "");
    button("prealertAnother").props.onClick(); hooks = []; render(Form); assert.equal(remark().props.value, "");
    for (const blank of ["", " \n\t "]) {
      attempt = { draft: { ...draft, remark: blank, warehouse: "wh_guangzhou_01", method: "sea", receiver: { id: "a" } as data.Address, products: [{ id: 1, itemName: "Cargo", quantity: "1", cargo: "normal", domestic: "" }] }, requestId: "blank-remark-request-01" };
      hooks = []; render(Review); assert.ok(!text(tree).includes(dictionary[language].prealertRemarkLabel));
    }
    const valid = structuredClone(attempt!.draft);
    for (const warehouse of ["wh_dongguan_01", "wh_shenzhen_01"]) {
      const old = { ...structuredClone(valid), warehouse };
      const count = submissions.length;
      draft = structuredClone(old); attempt = null; hooks = []; pushed = "";
      render(Form);
      assert.equal(find("select")[0].props.value, "", "first render selects placeholder");
      assert.deepEqual(draft, { ...old, warehouse: "" }, "only warehouse is reset in memory");
      find(AddressPicker)[0].props.onReady(true); render(Form);
      find("form")[0].props.onSubmit({ preventDefault() {} }); render(Form);
      assert.equal(pushed, ""); assert.equal(attempt, null);
      assert.ok(text(tree).includes(dictionary[language].prealertWarehouseRequired));
      attempt = { draft: old, requestId: "legacy-warehouse-request-01" }; hooks = []; pushed = "";
      render(Review);
      assert.equal(button("prealertConfirm"), undefined, "no submit content for old review snapshot");
      assert.equal(pushed, "/m/prealert"); assert.equal(attempt, null);
      assert.deepEqual(draft, { ...old, warehouse: "" });
      assert.equal(submissions.length, count);
    }
    for (const warehouse of data.prealertWarehouses) {
      draft = { ...structuredClone(valid), warehouse }; attempt = null; hooks = [];
      render(Form); find(AddressPicker)[0].props.onReady(true); render(Form);
      language = lang === "th" ? "en" : "th"; render(Form);
      assert.equal(find("select")[0].props.value, warehouse);
      find("form")[0].props.onSubmit({ preventDefault() {} });
      hooks = []; render(Review); button("edit").props.onClick(); hooks = []; render(Form);
      assert.equal(find("select")[0].props.value, warehouse, "review/edit retains allowed warehouse");
      language = lang;
    }
    attempt = null; hooks = []; pushed = ""; render(Review);
    assert.equal(pushed, "/m/prealert", "direct URL without a snapshot returns to form");
  }
  const boundary = fs.readFileSync("apps/web/src/app/m/customer-memory-boundary.tsx", "utf8");
  assert.match(boundary, /MOBILE_CUSTOMER_CHANGED, changed/); assert.match(boundary, /HomeQueryProvider key=\{generation\}><DemoStateProvider>/);
  for (const path of ["orders/page.tsx", "orders/[id]/page.tsx", "notifications/page.tsx"]) {
    const source = fs.readFileSync(`apps/web/src/app/m/${path}`, "utf8");
    assert.doesNotMatch(source, /draft\.remark|prealertRemarkLabel/);
  }
  console.log("PASS real form/review events: bilingual labels, optional/location, 200/201/500/emoji counter, language/back draft, text-only review/blank hiding, retry snapshot, success clears; existing logout boundary retained (no browser layout assertion)");
}
main().catch(e => { console.error(e); process.exitCode = 1; });
