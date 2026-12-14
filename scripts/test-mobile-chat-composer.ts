/**
 * Double H App chat page layout and input bar (round 67, 2026-12-14). No browser, no server, no database:
 * the real composer.tsx runs on a small fake React, chat-viewport.ts on a fake window / visualViewport.
 * - Only /m/messages drops the shell's brand bar and language switch; it has a slim bar (round H logo + "Double H Support").
 * - Input: one line, rounded, placeholder instead of the label above (label kept for screen readers), grows to 5 lines then scrolls, 16px.
 * - Three icon buttons (link shipment / camera / gallery) with Thai and English labels; no "+" sheet any more.
 * - Send (paper plane, labelled "Send") only with text, a photo or a shipment; keeps the keyboard (mousedown prevented).
 * - Keyboard: only the chat page asks for interactive-widget=resizes-content; the visual-viewport fallback pins the
 *   box only when the visual viewport alone shrank (iPhone), never on pinch zoom; tabs hidden while typing with the keyboard up.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { dictionary } from "../apps/web/src/app/m/i18n";

type Row = Record<string, any>;
type Node = { type: any; props: Row; key?: unknown };
const root = "apps/web/src/app/m/";
const read = (file: string) => readFileSync(root + file, "utf8");

function load(file: string, imports: Row): Row {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} as Row };
  new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
    if (name in imports) return imports[name];
    if (name.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => key }) };
    throw new Error(`Unexpected import ${name}`);
  }, mod);
  return mod.exports;
}

// ---------- fake React (only what composer.tsx uses) ----------
let layoutEffects: Array<() => void> = [];
let lastDeps: unknown[] | undefined;
const react = {
  useLayoutEffect(fn: () => void, deps: unknown[]) {
    if (lastDeps && deps.every((value, i) => Object.is(value, lastDeps![i]))) return;
    lastDeps = deps; layoutEffects.push(fn);
  },
};
const jsx = (type: unknown, props: Row, key?: unknown): Node => ({ type, props, key });
let language: "th" | "en" = "en";
const composer = load(root + "messages/composer.tsx", {
  react,
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
  "../language-provider": { useLanguage: () => ({ language, t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) },
  "./attachments": { ShipmentCard: "ShipmentCard" },
});
const viewportModule = load(root + "messages/chat-viewport.ts", {});

function find(test: (node: Node) => boolean, node: any): Node[] {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(child => find(test, child));
  // Expand function components defined in composer.tsx (icons) so their SVG is inspected too.
  const own = typeof node.type === "function" ? [node, ...find(test, node.type(node.props))] : [node];
  return [...(test(node) ? [node] : []), ...own.slice(1), ...find(test, node.props?.children ?? null)];
}

const calls: string[] = [];
const minHeights: string[] = [];
const formNode = { offsetHeight: 52, style: { set minHeight(value: string) { minHeights.push(value); } } };
const textareaNode = { scrollHeight: 38, style: {} as Row, form: formNode };
function render(overrides: Row = {}) {
  layoutEffects = [];
  const tree = composer.ChatComposer({
    textarea: { current: textareaNode }, input: "", setInput: (value: string) => calls.push(`input:${value}`), gif: false, preparing: false,
    submit: () => calls.push("submit"), linkShipment: () => calls.push("link"), openCamera: () => calls.push("camera"), openGallery: () => calls.push("gallery"),
    removeImage: () => calls.push("removeImage"), removeShipment: () => calls.push("removeShipment"), focused: () => calls.push("focused"),
    ...overrides,
  });
  layoutEffects.forEach(fn => fn());
  return tree;
}
const buttons = (tree: Node) => find(node => node.type === "button", tree);
const sendButton = (tree: Node) => buttons(tree).find(node => node.props.type === "submit");

// ---------- input bar ----------
const image = { fileName: "a.jpg", mime: "image/jpeg", base64: "AAAA" };
const shipment = { type: "shipment", id: "s1", no: "DHQAC10001", title: "Test", status: "inWarehouseCN" };
for (const lang of ["en", "th"] as const) {
  language = lang;
  const words = dictionary[lang];
  const tree = render();
  const textarea = find(node => node.type === "textarea", tree)[0];
  assert.equal(textarea.props.rows, 1, "one line by default");
  assert.equal(textarea.props.placeholder, words.chatPlaceholder, "hint text inside the box");
  const label = find(node => node.type === "label", tree)[0];
  assert.equal(label.props.htmlFor, textarea.props.id); assert.equal(label.props.children, words.chatPlaceholder);
  assert.equal(label.props.className, "visuallyHidden", "label kept for screen readers only");
  const tools = buttons(tree).filter(node => node.props.type === "button");
  assert.deepEqual(tools.map(node => node.props["aria-label"]), [words.linkShipment, words.chatCamera, words.chatGallery]);
  for (const tool of tools) {
    assert.equal(tool.props.className, "tool");
    const svg = find(node => node.type === "svg", tool);
    assert.equal(svg.length, 1, "each tool draws its own SVG icon"); assert.equal(svg[0].props["aria-hidden"], true);
    assert.ok(!/[＋+📷🖼]/u.test(JSON.stringify(find(node => typeof node.props?.children === "string", tool).map(node => node.props.children))), "no emoji or text glyphs");
  }
  tools[0].props.onClick(); tools[1].props.onClick(); tools[2].props.onClick();
  assert.deepEqual(calls.splice(0), ["link", "camera", "gallery"], "one tap opens the picker, camera or gallery directly");
  assert.equal(sendButton(tree), undefined, "no send button without content");
  for (const [name, props] of [["text", { input: "a" }], ["photo", { image }], ["shipment", { shipment }]] as const) {
    const send = sendButton(render(props)) ?? assert.fail(`send button with ${name}`);
    assert.equal(send.props["aria-label"], words.chatSend);
    assert.equal(find(node => node.type === "svg", send).length, 1, "paper plane icon");
    let prevented = false; send.props.onMouseDown({ preventDefault: () => { prevented = true; } });
    assert.ok(prevented, "tapping send keeps the input focused and the keyboard up");
  }
  assert.equal(sendButton(render({ input: "  \n " })), undefined, "blank text alone is not content");
  assert.equal(sendButton(render({ input: "" })), undefined, "deleted text hides it again");
  assert.equal(sendButton(render({ input: "a", preparing: true }))?.props.disabled, true);
  // Draft attachments stay removable; the GIF note only shows for a GIF.
  const draft = render({ image, shipment, gif: true });
  const remove = buttons(draft).filter(node => [words.chatRemoveImage, words.chatRemoveRef].includes(node.props.children));
  remove.forEach(node => node.props.onClick());
  assert.deepEqual(calls.splice(0), ["removeImage", "removeShipment"]);
  assert.ok(JSON.stringify(draft).includes(words.chatGifStill));
  assert.ok(!JSON.stringify(render({ image })).includes(words.chatGifStill));
}

// Auto height: 1 line = 40px, grows per line, 5 lines max (128px) then scrolls inside, shrinks back.
assert.equal(composer.COMPOSER_MAX_HEIGHT, 128);
minHeights.length = 0;
for (const [scroll, height, overflow] of [[38, "40px", "hidden"], [60, "62px", "hidden"], [126, "128px", "hidden"], [148, "128px", "auto"], [500, "128px", "auto"], [38, "40px", "hidden"]] as const) {
  textareaNode.scrollHeight = scroll; lastDeps = undefined; render({ input: `x${scroll}` });
  assert.equal(textareaNode.style.height, height); assert.equal(textareaNode.style.overflowY, overflow);
  assert.deepEqual(minHeights.splice(0), ["52px", ""], "bar height held while measuring, so the list never jumps");
}

// ---------- keyboard / viewport ----------
const { chatViewportState, watchChatViewport, KEYBOARD_CLASS } = viewportModule;
const base = { innerHeight: 800, tallest: 800, typing: true };
// Android app / Chrome with resizes-content: the page itself shrinks; nothing to pin, tabs hidden.
assert.deepEqual(chatViewportState({ ...base, innerHeight: 480, visual: { height: 480, offsetTop: 0, scale: 1 } }), { keyboard: true, pinned: null });
// iPhone: only the visual viewport shrinks (and may be scrolled); pin to it.
assert.deepEqual(chatViewportState({ ...base, visual: { height: 460, offsetTop: 120, scale: 1 } }), { keyboard: true, pinned: { height: 460, top: 120 } });
// Same shrink without typing (split screen, another field): no keyboard state.
assert.equal(chatViewportState({ ...base, innerHeight: 480, typing: false }).keyboard, false);
// Pinch zoom: never pinned, never "keyboard".
assert.deepEqual(chatViewportState({ ...base, visual: { height: 400, offsetTop: 50, scale: 2 } }), { keyboard: false, pinned: null });
// Desktop / no keyboard: nothing.
assert.deepEqual(chatViewportState({ ...base, visual: { height: 800, offsetTop: 0, scale: 1 } }), { keyboard: false, pinned: null });
assert.deepEqual(chatViewportState({ ...base, innerHeight: 760 }), { keyboard: false, pinned: null }, "small changes (URL bar) are not a keyboard");

class Target { listeners = new Map<string, Set<() => void>>(); addEventListener(type: string, fn: () => void) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)!).add(fn); } removeEventListener(type: string, fn: () => void) { this.listeners.get(type)?.delete(fn); } fire(type: string) { [...(this.listeners.get(type) ?? [])].forEach(fn => fn()); } count() { return [...this.listeners.values()].reduce((sum, set) => sum + set.size, 0); } }
const visual = Object.assign(new Target(), { height: 800, offsetTop: 0, scale: 1 });
const win = Object.assign(new Target(), { innerHeight: 800, visualViewport: visual as typeof visual | undefined });
const classes = new Set<string>();
const doc = Object.assign(new Target(), { documentElement: { classList: { toggle: (name: string, on: boolean) => { if (on) classes.add(name); else classes.delete(name); }, remove: (name: string) => classes.delete(name) } } });
const pending: Array<() => void> = [];
Object.assign(globalThis, { window: win, document: doc, requestAnimationFrame: (fn: () => void) => { pending.push(fn); return pending.length; }, cancelAnimationFrame: () => undefined });
const realSetTimeout = globalThis.setTimeout;
(globalThis as Row).setTimeout = (fn: () => void) => { pending.push(fn); return 0; };
const flush = () => { while (pending.length) pending.shift()!(); };
const props = new Map<string, string>();
const box = { style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) }, dataset: {} as Row };
let typing = false; let changed = 0;
const stop = watchChatViewport(box, () => typing, () => changed++);
assert.equal(classes.size, 0); assert.equal(props.size, 0);
// iPhone keyboard up: visual viewport shrinks and scrolls; box follows in the same event, tabs hidden.
typing = true; doc.fire("focusin"); flush();
visual.height = 450; visual.offsetTop = 90; visual.fire("resize");
assert.ok(classes.has(KEYBOARD_CLASS)); assert.equal(props.get("--chat-vh"), "450px"); assert.equal(props.get("--chat-top"), "90px"); assert.ok("pinned" in box.dataset);
const before = changed; visual.offsetTop = 60; visual.fire("scroll"); assert.equal(props.get("--chat-top"), "60px"); assert.ok(changed > before, "list re-sticks to the bottom");
// Keyboard down.
typing = false; visual.height = 800; visual.offsetTop = 0; doc.fire("focusout"); flush(); visual.fire("resize");
assert.equal(classes.size, 0); assert.equal(props.size, 0); assert.ok(!("pinned" in box.dataset));
// Android: the page itself resizes (no pinning); tabs hidden while typing.
typing = true; win.innerHeight = 500; visual.height = 500; win.fire("resize");
assert.ok(classes.has(KEYBOARD_CLASS)); assert.equal(props.size, 0, "browser-handled resize needs no script position");
stop();
assert.equal(classes.size, 0, "leaving the chat page always restores the tabs");
assert.equal(win.count() + visual.count() + doc.count(), 0, "all listeners removed");
// Without visualViewport (very old WebView) it still works from innerHeight alone.
win.innerHeight = 800; win.visualViewport = undefined; typing = true;
const stop2 = watchChatViewport(box, () => typing, () => undefined);
win.innerHeight = 450; win.fire("resize"); assert.ok(classes.has(KEYBOARD_CLASS)); assert.equal(props.size, 0);
stop2();
(globalThis as Row).setTimeout = realSetTimeout;

// ---------- wiring (source) ----------
const shell = read("mobile-shell.tsx");
// Round 79: the brand + language bar is gone from every page; the shell's slim bar skips the chat page, which draws its own.
assert.match(shell, /: isTab \? pathname !== "\/m\/messages" && <header className=\{styles\.bar\}>/, "shell bar hidden on the chat page");
assert.doesNotMatch(shell, /styles\.header|brandDot|<LanguageSwitch \/>/);
assert.match(read("messages/layout.tsx"), /export const viewport: Viewport = \{ interactiveWidget: "resizes-content" \};/);
assert.doesNotMatch(read("layout.tsx"), /interactive|resizes/i, "other /m pages keep the default keyboard behaviour");
const page = read("messages/page.tsx");
assert.doesNotMatch(page, /chat-head|--chat-height|<h2>\{t\("support"\)\}<\/h2>|chatAdd|＋/, "old header measuring, title row and + sheet gone");
assert.match(page, /<header className=\{s\.top\}><span className=\{s\.logo\} aria-hidden="true">H<\/span><h1>\{t\("chatTitle"\)\}<\/h1><\/header>/);
assert.match(page, /openCamera=\{\(\) => camera\.current\?\.click\(\)\} openGallery=\{\(\) => gallery\.current\?\.click\(\)\}/);
assert.match(page, /linkShipment=\{\(\) => setPicking\(true\)\}/);
assert.match(page, /capture="environment"/, "camera input still opens the camera");
assert.match(page, /watchChatViewport\(box, \(\) => document\.activeElement === textarea\.current, stick\)/);
assert.equal(dictionary.th.chatTitle, "เจ้าหน้าที่ Double H"); assert.equal(dictionary.en.chatTitle, "Double H Support");
const css = read("messages/messages.module.css");
assert.match(css, /\.input \{[^}]*font-size: 16px;[^}]*line-height: 22px;/, "16px avoids iPhone zoom; 22px lines match COMPOSER_MAX_HEIGHT");
assert.match(css, /\.input \{[^}]*max-height: 128px;[^}]*border-radius: 20px;/);
assert.match(css, /\.chat \.tool, \.chat \.send \{[^}]*width: 40px; height: 40px;/, "40x40 tap targets");
assert.match(css, /\.chat \{ position: fixed; inset: 0;/);
assert.match(css, /:global\(\.xt-keyboard-open\) \.chat, :global\(\.dh-chat-keyboard\) \.chat \{ padding-bottom: 0; \}/);
assert.match(read("page.module.css"), /:global\(\.xt-keyboard-open\) \.bottomNav \{ display: none; \}\n[^\n]*\n:global\(\.dh-chat-keyboard\) \.bottomNav \{ display: none; \}/);

console.log("PASS: chat-only slim bar and brand bar removal, one-line auto-growing input (5 lines max), placeholder + hidden label, three direct icon buttons (th/en labels), send only with content and keeps the keyboard, chat-only resizes-content, iPhone visual-viewport pinning, zoom ignored, tabs hidden while typing and restored on leave");
