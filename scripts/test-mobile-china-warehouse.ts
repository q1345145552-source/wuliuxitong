import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { chinaWarehouses, warehouseAddress } from "../apps/web/src/app/m/china-warehouses";
import { copyWarehouseText } from "../apps/web/src/app/m/warehouse-clipboard";
import { dictionary } from "../apps/web/src/app/m/i18n";

// Independent literal expectations: do not derive the expected addresses from config.
for (const code of ["DH2088", "u_client_001", "u_client_002", "A&B<1>", "$&{transport}"]) {
  for (const mode of ["sea", "land"] as const) {
    const cn = mode === "sea" ? "海运" : "陆运";
    const yiwu = warehouseAddress(chinaWarehouses[0], code, mode);
    assert.deepEqual(yiwu, {
      recipient: `${code} ${cn}`, phone: "15727911179",
      address: `浙江省东阳市白云街道甘井西一路1栋2号6-8门（${code} ${cn}）`,
      amap: "全球邮政特快专递甘井路1幢",
      all: `${code} ${cn} 15727911179 浙江省东阳市白云街道甘井西一路1栋2号6-8门（${code} ${cn}）`,
    });
    assert.deepEqual(warehouseAddress(chinaWarehouses[1], code, mode), {
      recipient: `${code}（${cn}）`, phone: "13430227587",
      address: `广州市白云区江高镇长岗村长兴南路9号 ${code}`, amap: null,
      all: `${code}（${cn}） 13430227587 广州市白云区江高镇长岗村长兴南路9号 ${code}`,
    });
  }
}
assert.equal(chinaWarehouses.length, 2);

type Node = { type: any; props: any; key?: string };
let hooks: any[] = [], index = 0, effects: Array<() => void> = [];
let tree: Node, language: "th" | "en" = "th", userId = "u_client_001";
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
      hooks[i] = { deps };
      effects.push(() => { previous?.cleanup?.(); hooks[i].cleanup = fn(); });
    }
  },
};
const jsx = (type: any, props: any, key?: string) => ({ type, props, key });
const events = new EventTarget();
let clipboard = "original", legacyWorks = true, legacyCalls = 0, removed = 0;
let modern: undefined | ((value: string) => Promise<void>);
let selectedField: any;
const focus = { focus() {} };
Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: class {} });
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { get clipboard() { return modern ? { writeText: modern } : undefined; } } });
Object.defineProperty(globalThis, "window", { configurable: true, value: {
  addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
  getSelection: () => null,
} });
Object.defineProperty(globalThis, "document", { configurable: true, value: {
  activeElement: focus,
  createElement: () => ({ value: "", style: {}, focus() {}, select() {}, setSelectionRange() {}, remove() { removed++; } }),
  body: { appendChild(field: any) { selectedField = field; } },
  execCommand(command: string) { assert.equal(command, "copy"); legacyCalls++; if (legacyWorks) clipboard = selectedField.value; return legacyWorks; },
} });
const timers = new Map<number, () => void>(); let timerId = 0;
const source = fs.readFileSync("apps/web/src/app/m/china-warehouse/page.tsx", "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
const mod = { exports: {} as any };
new Function("exports", "require", "module", "setTimeout", "clearTimeout", compiled)(mod.exports, (name: string) => {
  if (name === "react") return react;
  if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
  if (name === "../language-provider") return { useLanguage: () => ({ language, t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) };
  if (name === "../customer-session") return { readCustomerSession: () => userId ? { userId } : null, MOBILE_CUSTOMER_CHANGED: "changed" };
  if (name === "../china-warehouses") return { chinaWarehouses, warehouseAddress };
  if (name === "../warehouse-clipboard") return { copyWarehouseText };
  if (name.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_, key) => key }) };
  throw new Error(`Unexpected dependency (no requests permitted): ${name}`);
}, mod, (fn: () => void, delay: number) => { assert.equal(delay, 2000); timers.set(++timerId, fn); return timerId; }, (id: number) => timers.delete(id));
function render() { index = 0; tree = mod.exports.default(); effects.splice(0).forEach(fn => fn()); index = 0; tree = mod.exports.default(); }
function nodes(node: any): Node[] {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(nodes);
  return [node, ...nodes(node.props?.children)];
}
function text(node: any): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  return text(node.props.children);
}
const find = (type: string) => nodes(tree).filter(n => n.type === type);
const buttons = () => find("button");
const values = () => find("dd").map(text);
const choose = (name: string, position: number) => { find("input").filter(n => n.props.name === name)[position].props.onChange(); render(); };
async function settle() { for (let i = 0; i < 6; i++) await Promise.resolve(); render(); }
async function click(position: number) { const b = buttons()[position]; if (!b.props.disabled) b.props.onClick(); await settle(); }
function expire() { [...timers.values()].forEach(fn => fn()); timers.clear(); render(); }

async function main() {
  // Exercise the real clipboard helper, including both fallback triggers and failure cleanup.
  modern = async value => { clipboard = value; };
  assert.equal(await copyWarehouseText("A&B<1>"), true); assert.equal(clipboard, "A&B<1>"); assert.equal(legacyCalls, 0);
  modern = async () => { throw new Error("denied"); };
  assert.equal(await copyWarehouseText("fallback"), true); assert.equal(clipboard, "fallback");
  modern = undefined;
  assert.equal(await copyWarehouseText("http"), true); assert.equal(clipboard, "http");
  legacyWorks = false; assert.equal(await copyWarehouseText("fail"), false); assert.equal(clipboard, "http");
  assert.equal(removed, 3); legacyWorks = true;

  for (language of ["th", "en"] as const) {
    render();
    assert.equal(find("input").length, 4);
    assert.equal(find("input").filter(n => n.props.name === "china-transport" && n.props.checked).length, 0);
    assert.ok(buttons().every(b => b.props.disabled));
    const before: string = clipboard; for (let i = 0; i < buttons().length; i++) await click(i);
    assert.equal(clipboard, before); assert.ok(text(tree).includes(dictionary[language].chinaChooseTransport));
    assert.doesNotMatch(text(tree), /东莞|深圳|Dongguan|Shenzhen/);
    // Four combinations: real page rows and every Copy/Copy all click, exact bytes.
    for (const wi of [0, 1]) for (const mi of [0, 1]) {
      choose("china-warehouse", wi); choose("china-transport", mi);
      const expected = warehouseAddress(chinaWarehouses[wi], userId, mi ? "land" : "sea");
      const rows = [expected.recipient, expected.phone, expected.address, ...(expected.amap ? [expected.amap] : [])];
      assert.deepEqual(values(), rows); assert.ok(buttons().every(b => !b.props.disabled));
      for (let i = 0; i <= rows.length; i++) {
        await click(i); assert.equal(clipboard, i === rows.length ? expected.all : rows[i]);
        assert.equal(text(buttons()[i]), dictionary[language].chinaCopied);
        expire(); assert.equal(text(buttons()[i]), dictionary[language][i === rows.length ? "chinaCopyAll" : "chinaCopy"]);
      }
      const other = language === "th" ? "en" : "th"; const original = language;
      language = other; render(); assert.deepEqual(values(), rows);
      assert.equal(find("input").filter(n => n.props.checked).length, 2);
      assert.ok(text(tree).includes(dictionary[other].chinaHours)); language = original; render();
    }
    for (let i = 0; i < 10; i++) buttons()[0].props.onClick();
    await settle(); assert.equal(timers.size, 1); assert.equal(text(buttons()[0]), dictionary[language].chinaCopied);
    expire(); assert.equal(text(buttons()[0]), dictionary[language].chinaCopy);
    modern = async () => { throw new Error("denied"); }; legacyWorks = false;
    await click(0); assert.ok(text(tree).includes(dictionary[language].chinaCopyFailed));
    assert.equal(text(buttons()[0]), dictionary[language].chinaCopy);
    modern = undefined; legacyWorks = true;
    // Separate sessions clear the selections, old copied state, and pending async results.
    let release!: () => void;
    modern = () => new Promise<void>(resolve => { release = resolve; });
    buttons()[0].props.onClick(); userId = "u_client_002";
    events.dispatchEvent(new Event("changed")); render(); release(); await settle();
    assert.ok(buttons().every(b => b.props.disabled)); assert.equal(timers.size, 0);
    choose("china-transport", 0); assert.match(values()[0], /u_client_002/); assert.doesNotMatch(text(tree), /u_client_001/);
    modern = undefined; await click(0); assert.equal(clipboard, values()[0]); expire();
    userId = "A&B<1>"; events.dispatchEvent(new Event("changed")); render(); choose("china-transport", 0);
    assert.equal(values()[0], "A&B<1> 海运"); await click(0); assert.equal(clipboard, "A&B<1> 海运"); expire();
    // All Chinese text belongs to dd rows. React receives literal text children, never HTML.
    const outside = nodes(tree).filter(n => typeof n.props?.children === "string" && n.type !== "dd").map(n => n.props.children).join("");
    assert.doesNotMatch(outside, /[\u4e00-\u9fff]/); assert.doesNotMatch(source, /dangerouslySetInnerHTML|fetch\(|requestMobileApi/);
    hooks.forEach(h => h?.cleanup?.()); hooks = []; userId = "u_client_001";
  }
  const shell = fs.readFileSync("apps/web/src/app/m/mobile-shell.tsx", "utf8");
  assert.match(shell, /pathname === "\/m\/china-warehouse" \? "chinaWarehouseTitle"/);
  assert.match(shell, /useCustomerAccess\(pathname\)/);
  console.log("PASS China warehouse: exact four combinations × five marks; Thai/English real-page events; each copy/all; disabled; 2s/10 rapid clicks; clipboard API/fallback/failure; account isolation/late completion; literal special characters; no requests/extra Chinese");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
