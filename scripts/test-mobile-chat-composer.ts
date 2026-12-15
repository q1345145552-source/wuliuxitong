/**
 * Double H App chat page layout and input bar (round 67, 2026-12-14). No browser, no server, no database:
 * the real composer.tsx runs on a small fake React, chat-viewport.ts on a fake window / visualViewport.
 * - Only /m/messages drops the shell's brand bar and language switch; it has a slim bar (round H logo + "Double H Support").
 * - Input: one line, rounded, placeholder instead of the label above (label kept for screen readers), grows to 5 lines then scrolls, 16px.
 * - Three icon buttons (link shipment / camera / gallery) with Thai and English labels; no "+" sheet any more.
 * - Send (paper plane, labelled "Send") only with text, a photo or a shipment; keeps the keyboard (mousedown prevented).
 * - Keyboard: only the chat page asks for interactive-widget=resizes-content; the visual-viewport fallback pins the
 *   box only when the visual viewport alone shrank (iPhone), never on pinch zoom; tabs hidden while typing with the keyboard up.
 * - Round 80 (keyboard without shaking): on iPhone a tap focuses the input with preventScroll (WebKit no longer scrolls
 *   the page), the box is always sized from the visual viewport and its height eases with the keyboard (data-glide),
 *   the keyboard state holds until the viewport really grows; focusing never jumps a scrolled-up list to the bottom.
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
const viewportModule = load(root + "messages/chat-viewport.ts", {
  "./chat-caret": { draftCaretAt: (el: Row, x: number, y: number) => {
    if (!el.value) return null;
    assert.deepEqual([x, y], x === 12 ? [12, 11] : [6, 6]);
    return x === 12 ? 3 : 2;
  } },
});
const composer = load(root + "messages/composer.tsx", {
  react,
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
  "../language-provider": { useLanguage: () => ({ language, t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) },
  "./attachments": { ShipmentCard: "ShipmentCard" },
  "./chat-viewport": viewportModule,
});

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
  assert.equal(textarea.props.onTouchStart, viewportModule.chatInputTouchStart, "round 80: iPhone tap handled without page scroll");
  assert.equal(textarea.props.onTouchEnd, viewportModule.chatInputTouchEnd);
  assert.equal(textarea.props.onTouchCancel, viewportModule.chatInputTouchCancel);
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
// Round 80b changed this check: it used to be props.size == 0. The only style written now is --chat-shrink (how far
// the page is shrunk, for the tabs' room in CSS); still no script position (--chat-vh / --chat-top).
typing = true; win.innerHeight = 500; visual.height = 500; win.fire("resize");
assert.ok(classes.has(KEYBOARD_CLASS)); assert.deepEqual([...props], [["--chat-shrink", "300px"]], "browser-handled resize needs no script position");
stop();
assert.equal(classes.size, 0, "leaving the chat page always restores the tabs"); assert.ok(!props.has("--chat-shrink"));
assert.equal(win.count() + visual.count() + doc.count(), 0, "all listeners removed");
// Without visualViewport (very old WebView) it still works from innerHeight alone.
win.innerHeight = 800; win.visualViewport = undefined; typing = true;
const stop2 = watchChatViewport(box, () => typing, () => undefined);
win.innerHeight = 450; win.fire("resize"); assert.ok(classes.has(KEYBOARD_CLASS)); assert.deepEqual([...props], [["--chat-shrink", "350px"]], "round 80b: was props.size == 0");
stop2();
assert.equal(props.size, 0, "stop() clears --chat-shrink");

// ---------- round 80: iPhone "glide" (one mover only) ----------
const { isAppleTouch, focusChatInput, chatInputTouchStart, chatInputTouchEnd, chatInputTouchCancel } = viewportModule;
assert.equal(isAppleTouch({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 DoubleHApp/1.1" }), true);
assert.equal(isAppleTouch({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 5 }), true, "iPadOS");
assert.equal(isAppleTouch({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", platform: "MacIntel", maxTouchPoints: 0 }), false, "desktop Safari");
assert.equal(isAppleTouch({ userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 6a; wv) AppleWebKit/537.36 Chrome/133 Mobile DoubleHApp/1.1" }), false);
assert.equal(isAppleTouch(undefined), false);
// Glide: always sized from the visual viewport (also at rest), so the height can ease both ways; pinch zoom still never.
assert.deepEqual(chatViewportState({ ...base, typing: false, glide: true, visual: { height: 800, offsetTop: 0, scale: 1 } }), { keyboard: false, pinned: { height: 800, top: 0 } });
assert.deepEqual(chatViewportState({ ...base, glide: true, visual: { height: 384, offsetTop: 0, scale: 1 } }), { keyboard: true, pinned: { height: 384, top: 0 } });
assert.deepEqual(chatViewportState({ ...base, glide: true, visual: { height: 400, offsetTop: 50, scale: 2 } }), { keyboard: false, pinned: null });
win.innerHeight = 800; win.visualViewport = visual; visual.height = 800; visual.offsetTop = 0; typing = false; props.clear(); classes.clear();
const glideBox = { ...box, dataset: {} as Row };
const stop3 = watchChatViewport(glideBox, () => typing, () => undefined, true);
assert.ok("glide" in glideBox.dataset && "pinned" in glideBox.dataset); assert.equal(props.get("--chat-vh"), "800px"); assert.equal(props.get("--chat-top"), "0px");
typing = true; doc.fire("focusin"); flush(); visual.height = 384; visual.fire("resize");
assert.ok(classes.has(KEYBOARD_CLASS)); assert.equal(props.get("--chat-vh"), "384px"); assert.equal(props.get("--chat-top"), "0px", "no page scroll to follow");
// The input blurs ~0.1s before the keyboard starts down: tabs stay hidden until the viewport grows (no rise-then-drop).
typing = false; doc.fire("focusout"); flush();
assert.ok(classes.has(KEYBOARD_CLASS), "keyboard state held while the keyboard is still up"); assert.equal(props.get("--chat-vh"), "384px");
visual.height = 800; visual.fire("resize");
assert.ok(!classes.has(KEYBOARD_CLASS)); assert.equal(props.get("--chat-vh"), "800px");
// Still follows if the page does get scrolled (dragging the page while the keyboard is up).
typing = true; doc.fire("focusin"); flush(); visual.height = 384; visual.offsetTop = 40; visual.fire("scroll");
assert.equal(props.get("--chat-top"), "40px");
stop3();
assert.ok(!("glide" in glideBox.dataset)); assert.equal(classes.size, 0);
visual.offsetTop = 0;
// The tap: focus with preventScroll only on iPhone, only for a short, still tap on the not-yet-focused input.
const focusCalls: Row[] = []; const selections: number[][] = [];
const input = { value: "draft", disabled: false, readOnly: false, focus: (options: Row) => focusCalls.push(options), setSelectionRange: (a: number, b: number) => selections.push([a, b]) } as Row;
const at = (x: number, y: number, ms: number) => ({ x, y, at: ms });
assert.equal(focusChatInput(input, at(10, 10, 0), at(12, 11, 120), true, null), true);
assert.deepEqual(focusCalls.splice(0), [{ preventScroll: true }]); assert.deepEqual(selections.splice(0), [[3, 3]], "place the caret at the measured touchend");
assert.equal(focusChatInput(input, at(10, 10, 0), at(12, 11, 120), false, null), false, "Android / desktop: system tap");
assert.equal(focusChatInput(input, at(10, 10, 0), at(12, 11, 120), true, input), false, "already focused: caret placement stays native");
assert.equal(focusChatInput(input, at(10, 10, 0), at(10, 40, 120), true, null), false, "a drag is not a tap");
assert.equal(focusChatInput(input, at(10, 10, 0), at(10, 10, 900), true, null), false, "long press left to iOS");
assert.equal(focusChatInput(input, null, at(10, 10, 100), true, null), false);
assert.equal(focusChatInput({ ...input, disabled: true }, at(10, 10, 0), at(10, 10, 100), true, null), false);
assert.equal(focusCalls.length, 0);
// React handlers: start point kept per element; touchend only cancels the native focus when it took over.
const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const docActive = Object.getOwnPropertyDescriptor(doc, "activeElement");
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "iPhone", maxTouchPoints: 5 }, configurable: true });
Object.assign(doc, { activeElement: null });
let prevented = 0;
const touch = (x: number, y: number, ms: number, fingers = 1) => ({ currentTarget: input, touches: Array.from({ length: fingers }, () => ({ clientX: x, clientY: y })), changedTouches: [{ clientX: x, clientY: y }], timeStamp: ms, preventDefault: () => { prevented++; } });
chatInputTouchStart(touch(5, 5, 0)); chatInputTouchEnd(touch(6, 6, 100));
assert.equal(prevented, 1, "cancel the native draft click"); assert.deepEqual(focusCalls.splice(0), [{ preventScroll: true }]);
assert.deepEqual(selections.splice(0), [[2, 2]]);
prevented = 0;
viewportModule.refocusChatInput(input);
assert.deepEqual(focusCalls.splice(0), [{ preventScroll: true }]);
assert.deepEqual(selections.splice(0), [[5, 5]], "programmatic iPhone focus goes to the end");
input.value = "";
chatInputTouchStart(touch(5, 5, 0)); chatInputTouchEnd(touch(6, 6, 100));
assert.equal(prevented, 1); assert.equal(focusCalls.splice(0).length, 1);
chatInputTouchEnd(touch(6, 6, 200)); assert.equal(prevented, 1, "no start point, no take-over");
chatInputTouchStart(touch(5, 5, 0, 2)); chatInputTouchEnd(touch(6, 6, 100)); assert.equal(prevented, 1, "two fingers left alone");
chatInputTouchStart(touch(5, 5, 0)); chatInputTouchCancel({ currentTarget: input }); chatInputTouchEnd(touch(6, 6, 100)); assert.equal(prevented, 1);
if (nav) Object.defineProperty(globalThis, "navigator", nav); else delete (globalThis as Row).navigator;
if (docActive) Object.defineProperty(doc, "activeElement", docActive); else delete (doc as Row).activeElement;
(globalThis as Row).setTimeout = realSetTimeout;

// ---------- round 80b: Android app 1.2 resizes the page frame by frame ----------
const { chatKeyboardRoom, followAfterScroll } = viewportModule;
const room = { innerHeight: 800, tallest: 800, typing: true, keyboard: false, held: false };
assert.deepEqual(chatKeyboardRoom(room), { hidden: false, shrink: 0 }, "nothing shrunk: tabs stay");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 760 }), { hidden: true, shrink: 40 }, "first shrunk frame while typing: tabs go, their room shrinks by 40");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 799 }), { hidden: false, shrink: 0 }, "1px rounding is not a keyboard");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 760, typing: false }), { hidden: false, shrink: 0 }, "shrunk without typing (split screen): tabs stay");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 760, typing: false, held: true }), { hidden: true, shrink: 40 }, "blurred, keyboard still going down: tabs wait");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 800, typing: false, held: true }), { hidden: false, shrink: 0 }, "grown back: tabs return");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 799, typing: false, held: true }), { hidden: true, shrink: 1 }, "last frame 1px short: tabs still wait");
assert.deepEqual(chatKeyboardRoom({ ...room, visual: { height: 700, scale: 1 } }), { hidden: true, shrink: 100 }, "visual viewport counts");
assert.deepEqual(chatKeyboardRoom({ ...room, visual: { height: 400, scale: 2 } }), { hidden: false, shrink: 0 }, "pinch zoom ignored");
assert.deepEqual(chatKeyboardRoom({ ...room, innerHeight: 400, keyboard: true }), { hidden: true, shrink: 400 });
assert.deepEqual(chatKeyboardRoom({ ...room, tallest: 815.43, innerHeight: 744.86 }), { hidden: true, shrink: 70.57 }, "fractional px kept, so the bar lands exactly");
// Watcher: frame by frame down, blur, frame by frame up; the tabs never come back before the page is full height.
{
  win.innerHeight = 800; win.visualViewport = undefined; typing = false; props.clear(); classes.clear();
  const realNow = Date.now; let clock = 1000; Date.now = () => clock;
  (globalThis as Row).setTimeout = (fn: () => void) => { pending.push(fn); return 0; };
  const stop4 = watchChatViewport(box, () => typing, () => undefined, false);
  typing = true; doc.fire("focusin"); flush();
  const seen: string[] = [];
  for (const h of [790, 740, 600, 450, 300]) { win.innerHeight = h; win.fire("resize"); seen.push(`${classes.has(KEYBOARD_CLASS)}:${props.get("--chat-shrink")}`); }
  assert.deepEqual(seen, ["true:10px", "true:60px", "true:200px", "true:350px", "true:500px"]);
  typing = false; doc.fire("focusout"); flush();
  assert.ok(classes.has(KEYBOARD_CLASS), "blur before the keyboard goes down: tabs still hidden");
  for (const h of [500, 700, 795]) { win.innerHeight = h; win.fire("resize"); assert.ok(classes.has(KEYBOARD_CLASS), `still hidden at ${h}`); }
  win.innerHeight = 800; win.fire("resize");
  assert.ok(!classes.has(KEYBOARD_CLASS)); assert.ok(!props.has("--chat-shrink"));
  // A page that never grows back (a few px lost for good): the hold ends after KEYBOARD_HOLD_MS anyway.
  typing = true; doc.fire("focusin"); flush(); win.innerHeight = 795; win.fire("resize"); assert.ok(classes.has(KEYBOARD_CLASS));
  typing = false; doc.fire("focusout"); flush(); assert.ok(classes.has(KEYBOARD_CLASS));
  clock += 1100; win.fire("resize"); assert.ok(!classes.has(KEYBOARD_CLASS), "hold expires");
  stop4(); Date.now = realNow; (globalThis as Row).setTimeout = realSetTimeout; pending.length = 0; win.visualViewport = visual;
}
// The list keeps following the newest message unless the person scrolls up (also slowly, 0.5px per event).
assert.deepEqual(followAfterScroll({ follow: true, top: 500, anchor: 480, distance: 10 }), { follow: true, anchor: 500 });
assert.deepEqual(followAfterScroll({ follow: true, top: 500, anchor: 500, distance: 120 }), { follow: true, anchor: 500 }, "page shrank under a list at the bottom: still following");
assert.deepEqual(followAfterScroll({ follow: true, top: 450, anchor: 500, distance: 170 }), { follow: false, anchor: 450 }, "scrolled up");
{
  let state = { follow: true, anchor: 500 };
  for (let top = 499.5; top >= 497; top -= 0.5) state = followAfterScroll({ follow: state.follow, top, anchor: state.anchor, distance: 30 + 500 - top });
  assert.equal(state.follow, false, "a slow drag up still stops following");
}
assert.deepEqual(followAfterScroll({ follow: false, top: 600, anchor: 450, distance: 200 }), { follow: false, anchor: 600 }, "scrolling down without reaching the bottom does not re-follow");
assert.deepEqual(followAfterScroll({ follow: false, top: 780, anchor: 600, distance: 5 }), { follow: true, anchor: 780 }, "back at the bottom: follows again");

// ---------- wiring (source) ----------
const shell = read("mobile-shell.tsx");
// Round 79: the brand + language bar is gone from every page; the shell's slim bar skips the chat page, which draws its own.
// Round 82 follow-up: on the chat page the shell keeps only an invisible placeholder of the bar's size (the chat covers it),
// so the page body behind the chat no longer jumps up when the Messages tab opens; the bar itself is still not drawn there.
assert.match(shell, /: isTab \? pathname !== "\/m\/messages" \? <header className=\{styles\.bar\}>/, "shell bar not drawn on the chat page");
assert.match(shell, /: <div className=\{styles\.bar\} aria-hidden="true" style=\{\{ visibility: "hidden" \}\} \/>/, "only an invisible placeholder of the bar's size there");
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
// Round 80: focusing keeps a scrolled-up list where it is (only a list already at the bottom stays at the bottom),
// and the page's own focus() calls never let WebKit scroll the page.
for (const file of ["messages/page.tsx", "clearance/inquiries/[id]/page.tsx"]) {
  const source = read(file);
  assert.match(source, /focused=\{\(\) => \{ if \(follow\.current && list\.current\) list\.current\.scrollTop = list\.current\.scrollHeight; \}\}/, `${file}: focus does not jump to the bottom`);
  assert.doesNotMatch(source, /textarea\.current\?\.focus\(\)/, `${file}: focus with preventScroll`);
  assert.match(source, /followAfterScroll\(\{ follow: follow\.current, top: node\.scrollTop, anchor: followAnchor\.current, distance: node\.scrollHeight - node\.scrollTop - node\.clientHeight \}\)/, `${file}: round 80b scroll-follow rule`);
  assert.doesNotMatch(source, /follow\.current = node\.scrollHeight - node\.scrollTop - node\.clientHeight < 30;/, `${file}: old distance-only rule gone`);
}
assert.equal(dictionary.th.chatTitle, "เจ้าหน้าที่ Double H"); assert.equal(dictionary.en.chatTitle, "Double H Support");
const css = read("messages/messages.module.css");
assert.match(css, /\.chat\[data-glide\] \{ transition: height \.25s [^;]*, padding-bottom \.25s [^;]*; \}/, "iPhone: height eases with the keyboard");
assert.match(css, /prefers-reduced-motion: reduce\) \{ \.chat\[data-glide\] \{ transition: none; \} \}/);
assert.doesNotMatch(css, /\.chat\[data-glide\][^{]*\{[^}]*\btop\b/, "top is never eased (must follow a page scroll at once)");
assert.match(css, /\.input \{[^}]*font-size: 16px;[^}]*line-height: 22px;/, "16px avoids iPhone zoom; 22px lines match COMPOSER_MAX_HEIGHT");
assert.match(css, /\.input \{[^}]*max-height: 128px;[^}]*border-radius: 20px;/);
assert.match(css, /\.chat \.tool, \.chat \.send \{[^}]*width: 40px; height: 40px;/, "40x40 tap targets");
assert.match(css, /\.chat \{ position: fixed; inset: 0;/);
// Round 80b changed this check: the tabs' room used to drop to 0 at once on dh-chat-keyboard; it now shrinks with the
// page (--chat-shrink) so the bar does not jump on Android app 1.2. The app shell's xt-keyboard-open still means 0.
assert.match(css, /:global\(\.xt-keyboard-open\) \.chat \{ padding-bottom: 0; \}/);
assert.match(css, /:global\(\.dh-chat-keyboard\) \.chat \{ padding-bottom: max\(0px, calc\(var\(--chat-nav, calc\(71px \+ env\(safe-area-inset-bottom, 0px\)\)\) - var\(--chat-shrink, 9999px\)\)\); \}/, "tabs' room shrinks with the page");
assert.match(read("page.module.css"), /:global\(\.xt-keyboard-open\) \.bottomNav \{ display: none; \}\n[^\n]*\n:global\(\.dh-chat-keyboard\) \.bottomNav \{ display: none; \}/);

console.log("PASS: chat-only slim bar and brand bar removal, one-line auto-growing input (5 lines max), placeholder + hidden label, three direct icon buttons (th/en labels), send only with content and keeps the keyboard, chat-only resizes-content, iPhone visual-viewport pinning, zoom ignored, tabs hidden while typing and restored on leave, frame-by-frame tab room and scroll-up-only unfollow (80b)");
