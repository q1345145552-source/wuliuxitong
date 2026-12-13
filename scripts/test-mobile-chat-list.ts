/**
 * Double H App chat message list (round 68, 2026-12-14). No browser, no server, no database.
 * - Bangkok days: "Today" / "Yesterday" / a Gregorian date (year only when it differs), midnight by Bangkok time.
 * - Each message shows only HH:mm; support's consecutive messages share one avatar + name; tighter gaps inside a run.
 * - Sending shows a spinner ("Sending"), failure a red round "!" button that resends ("Not sent. Tap to resend.").
 * - Long press (0.5 s, cancelled by moving the finger), right click or Enter / menu key opens an in-page menu:
 *   Copy for text only, Recall only for own messages inside the existing 2-minute rule. No per-message recall button.
 * - "New messages ↓" when support writes while the customer reads older messages; at the bottom it just sticks.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { chatDayLabel, chatMenuActions, chatTimeline, previousDayKey } from "../apps/web/src/app/m/messages/chat-list";
import { createLongPress, LONG_PRESS_MS, swallowNextClick } from "../apps/web/src/app/m/messages/long-press";
import { canRecall, type ChatMessage } from "../apps/web/src/app/m/chat";
import { notificationClock } from "../apps/web/src/app/m/notifications-data";
import { dictionary } from "../apps/web/src/app/m/i18n";

type Row = Record<string, any>;
const root = "apps/web/src/app/m/";
const read = (file: string) => readFileSync(root + file, "utf8");

// ---------- days and runs ----------
const msg = (id: string, mine: boolean, createdAt: string): ChatMessage => ({ id, side: mine ? "client" : "cs", mine, content: `test r68 ${id}`, createdAt, recalled: false });
// Bangkok is UTC+7: 16:59Z is 23:59 that day, 17:00Z is 00:00 the next day.
const items = [
  msg("old", false, "2026-12-11T03:00:00.000Z"),
  msg("y1", false, "2026-12-13T16:59:00.000Z"),
  msg("t1", false, "2026-12-13T17:00:00.000Z"), msg("t2", false, "2026-12-14T01:00:00.000Z"), msg("t3", false, "2026-12-14T01:00:30.000Z"),
  msg("m1", true, "2026-12-14T01:01:00.000Z"), msg("m2", true, "2026-12-14T01:01:10.000Z"),
  msg("t4", false, "2026-12-14T01:02:00.000Z"),
];
const rows = chatTimeline(items, "2026-12-14");
const shape = rows.map(row => row.type === "day" ? `[${row.kind}:${row.key}]` : `${(row.item as ChatMessage).id}${row.first ? "*" : ""}${row.tight ? "~" : ""}`);
assert.deepEqual(shape, ["[date:2026-12-11]", "old*", "[yesterday:2026-12-13]", "y1*", "[today:2026-12-14]", "t1*", "t2~", "t3~", "m1*", "m2~", "t4*"],
  `three days split at Bangkok midnight; first of a run marked, rest tight: ${shape.join(" ")}`);
assert.equal(previousDayKey("2026-01-01"), "2025-12-31");
assert.deepEqual(chatTimeline([msg("a", true, "2026-01-01T00:00:00.000Z")], "2026-01-01").map(row => row.type), ["day", "item"]);
assert.equal(chatTimeline([], "2026-12-14").length, 0, "empty chat has no day labels");
// Labels: Gregorian like the other /m pages, year only for another year.
assert.equal(chatDayLabel("2026-12-12", "2026-12-14", "en"), "12 Dec");
assert.equal(chatDayLabel("2026-12-12", "2026-12-14", "th"), "12 ธ.ค.");
assert.equal(chatDayLabel("2025-12-31", "2026-01-01", "en"), "31 Dec 2025");
assert.equal(chatDayLabel("2025-12-31", "2026-01-01", "th"), "31 ธ.ค. 2025");
assert.equal(dictionary.en.notificationsToday, "Today"); assert.equal(dictionary.th.notificationsToday, "วันนี้");
assert.equal(dictionary.en.notificationsYesterday, "Yesterday"); assert.equal(dictionary.th.notificationsYesterday, "เมื่อวาน");
// Time only, 24 h, Bangkok.
assert.equal(notificationClock("2026-12-13T16:59:00.000Z"), "23:59");
assert.equal(notificationClock("2026-12-13T17:00:00.000Z"), "00:00");
assert.equal(notificationClock("2026-12-14T06:05:00.000Z"), "13:05");

// ---------- menu actions ----------
const at = Date.parse("2026-12-14T01:01:00.000Z");
const own = msg("own", true, "2026-12-14T01:01:00.000Z");
assert.deepEqual(chatMenuActions(own, canRecall(own, at + 119_000)), { copy: true, recall: true });
assert.deepEqual(chatMenuActions(own, canRecall(own, at + 120_000)), { copy: true, recall: false }, "no recall after 2 minutes");
const support = msg("cs", false, "2026-12-14T01:01:00.000Z");
assert.deepEqual(chatMenuActions(support, canRecall(support, at)), { copy: true, recall: false }, "support's message: copy only");
const photo = { ...own, content: null, imageUrl: "/images/a.jpg" };
assert.deepEqual(chatMenuActions(photo, canRecall(photo, at)), { copy: false, recall: true }, "photo without text: no copy");
assert.deepEqual(chatMenuActions({ ...own, content: "  " }, false), { copy: false, recall: false });
const recalled = { ...own, recalled: true, content: null };
assert.deepEqual(chatMenuActions(recalled, canRecall(recalled, at)), { copy: false, recall: false }, "recalled: no menu");

// ---------- long press ----------
const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
const realSetTimeout = globalThis.setTimeout; const realClearTimeout = globalThis.clearTimeout;
(globalThis as Row).setTimeout = (fn: () => void, ms: number) => { const timer = { fn, ms, live: true }; timers.push(timer); return timer; };
(globalThis as Row).clearTimeout = (timer?: { live: boolean }) => { if (timer) timer.live = false; };
const runTimers = (ms: number) => timers.filter(timer => timer.live && timer.ms <= ms).forEach(timer => { timer.live = false; timer.fn(); });
const touch = (x: number, y: number) => ({ pointerType: "touch", clientX: x, clientY: y, isPrimary: true });
assert.equal(LONG_PRESS_MS, 500);
const press = createLongPress();
let opened = 0;
press.start(touch(100, 100), () => opened++); press.move(touch(104, 106)); runTimers(500);
assert.equal(opened, 1, "held still (a few px of jitter) for 0.5 s opens the menu");
press.start(touch(100, 100), () => opened++); press.move(touch(100, 115)); runTimers(500);
assert.equal(opened, 1, "moving the finger (scrolling) cancels");
press.start(touch(100, 100), () => opened++); assert.equal(press.cancel(), true, "lifting early cancels"); runTimers(500);
assert.equal(opened, 1);
press.start({ ...touch(1, 1), pointerType: "mouse" }, () => opened++); runTimers(500);
assert.equal(opened, 1, "mouse uses right click, not long press");
press.start({ ...touch(1, 1), isPrimary: false }, () => opened++); runTimers(500);
assert.equal(opened, 1, "second finger (pinch) ignored");
assert.equal(press.cancel(), false);
// The click after lifting the finger is swallowed once (no photo / link / menu item), then clicks work again.
class Host { map = new Map<string, Set<(event: any) => void>>(); addEventListener(type: string, fn: (event: any) => void) { (this.map.get(type) ?? this.map.set(type, new Set()).get(type)!).add(fn); } removeEventListener(type: string, fn: (event: any) => void) { this.map.get(type)?.delete(fn); } fire(type: string) { const event = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; } }; [...(this.map.get(type) ?? [])].forEach(fn => fn(event)); return event; } size() { return [...this.map.values()].reduce((sum, set) => sum + set.size, 0); } }
const host = new Host();
swallowNextClick(host);
host.fire("pointerup");
const first = host.fire("click"); assert.ok(first.prevented && first.stopped);
assert.equal(host.size(), 0, "listeners removed after one click");
assert.equal(host.fire("click").prevented, false);
swallowNextClick(host); host.fire("pointerup"); runTimers(500);
assert.equal(host.size(), 0, "no click came (Android): gives up shortly after the finger lifts");
swallowNextClick(host); swallowNextClick(host); assert.equal(host.size(), 3, "never stacks");
host.fire("click"); assert.equal(host.size(), 0);
(globalThis as Row).setTimeout = realSetTimeout; (globalThis as Row).clearTimeout = realClearTimeout;

// ---------- menu component (real message-menu.tsx on a tiny fake React) ----------
function load(file: string, imports: Row): Row {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const mod = { exports: {} as Row };
  new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
    if (name in imports) return imports[name];
    if (name.endsWith(".css")) return { __esModule: true, default: new Proxy({}, { get: (_target, key) => key }) };
    throw new Error(`Unexpected import ${name}`);
  }, mod);
  return mod.exports;
}
type Node = { type: any; props: Row };
let effects: Array<() => void | (() => void)> = [];
let language: "th" | "en" = "en";
const menuModule = load(root + "messages/message-menu.tsx", {
  react: { useEffect: (fn: () => void) => effects.push(fn), useRef: (value: unknown) => ({ current: value }) },
  "react/jsx-runtime": { jsx: (type: unknown, props: Row) => ({ type, props }), jsxs: (type: unknown, props: Row) => ({ type, props }) },
  "../language-provider": { useLanguage: () => ({ language, t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) },
});
const find = (test: (node: Node) => boolean, node: any): Node[] => node == null || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(child => find(test, child)) : [...(test(node) ? [node] : []), ...find(test, node.props?.children ?? null)];
const docListeners = new Map<string, (event: any) => void>();
Object.assign(globalThis, { window: { innerWidth: 400, innerHeight: 800 }, document: { addEventListener: (type: string, fn: (event: any) => void) => docListeners.set(type, fn), removeEventListener: (type: string) => docListeners.delete(type) } });
for (const lang of ["en", "th"] as const) {
  language = lang; effects = [];
  const log: string[] = [];
  const tree = menuModule.MessageMenu({ anchor: { top: 300, bottom: 340, left: 50, right: 300 }, mine: true, copy: true, recall: true, onCopy: () => log.push("copy"), onRecall: () => log.push("recall"), close: () => log.push("close") });
  const dialog = find(node => node.props?.role === "dialog", tree)[0];
  assert.equal(dialog.props["aria-label"], dictionary[lang].chatMore, "marked as a dialog so the app's back button closes it");
  assert.deepEqual(dialog.props.style, { bottom: 506, right: 100 }, "above the bubble, on its side");
  const options = find(node => node.props?.role === "menuitem", tree);
  assert.deepEqual(options.map(node => node.props.children), [dictionary[lang].chatCopy, dictionary[lang].chatRecall]);
  options.forEach(node => node.props.onClick());
  const layer = tree;
  layer.props.onClick({ target: layer, currentTarget: layer }); // tap outside
  layer.props.onClick({ target: dialog, currentTarget: layer }); // tap on the menu itself
  let prevented = false; layer.props.onContextMenu({ target: layer, currentTarget: layer, preventDefault: () => { prevented = true; } });
  assert.ok(prevented, "right click outside closes without the browser menu");
  const cleanups = effects.map(fn => fn());
  docListeners.get("keydown")!({ key: "Enter" }); docListeners.get("keydown")!({ key: "Escape" });
  assert.deepEqual(log, ["copy", "recall", "close", "close", "close"], "items act; outside tap, right click and Escape close");
  cleanups.forEach(fn => typeof fn === "function" && fn());
  assert.equal(docListeners.size, 0);
  const copyOnly = menuModule.MessageMenu({ anchor: { top: 10, bottom: 60, left: 20, right: 200 }, mine: false, copy: true, recall: false, onCopy() {}, onRecall() {}, close() {} });
  assert.deepEqual(find(node => node.props?.role === "menuitem", copyOnly).map(node => node.props.children), [dictionary[lang].chatCopy], "support's message: no recall");
  assert.deepEqual(find(node => node.props?.role === "dialog", copyOnly)[0].props.style, { top: 66, left: 20 }, "below when no room above");
}
assert.deepEqual(menuModule.menuPosition({ top: 20, bottom: 780, left: 0, right: 390 }, true, 400, 800), { top: 28, right: 10 }, "very tall bubble: over its top edge, on screen");

// ---------- words ----------
for (const lang of ["en", "th"] as const) for (const key of ["chatCopy", "chatCopied", "chatCopyFailed", "chatNewMessages", "chatFailedResend", "chatSending", "chatMore", "chatRecall"] as const) assert.ok(dictionary[lang][key], `${lang}.${key}`);
assert.equal(dictionary.th.chatCopied, "คัดลอกแล้ว"); assert.equal(dictionary.en.chatCopied, "Copied");
assert.equal(dictionary.th.chatNewMessages, "ข้อความใหม่"); assert.equal(dictionary.en.chatNewMessages, "New messages");
assert.ok(!("chatUnsent" in dictionary.en) && !("chatResend" in dictionary.en), "old status words removed");

// ---------- wiring (source) ----------
const page = read("messages/page.tsx");
assert.doesNotMatch(page, /•••|chatUnsent|chatResend"|toLocaleString|th-TH-u-ca-gregory/, "per-message recall button, status words and full date gone");
assert.doesNotMatch(page, /window\.(alert|confirm|prompt)|\balert\(|\bconfirm\(/, "no browser dialogs");
assert.match(page, /chatTimeline\(entries, today\)/);
assert.match(page, /const today = bangkokDayKey\(now\);/, "today from the server-corrected clock");
assert.match(page, /createdAt: new Date\(Date\.now\(\) \+ serverOffset\.current\)\.toISOString\(\)/, "unsent items dated by the server clock too");
assert.match(page, /<span className=\{`\$\{s\.logo\} \$\{s\.avatar\}`\} aria-hidden="true">H<\/span>/, "same round H logo as the slim bar");
assert.match(page, /role="img" aria-label=\{t\("chatSending"\)\}/);
assert.match(page, /className=\{s\.retry\} aria-label=\{t\("chatFailedResend"\)\} onClick=\{\(\) => void send\(item\)\}/, "red ! resends via the existing send");
assert.match(page, /\{item\.error && <p role="alert" className=\{s\.error\}>\{t\(item\.error\)\}<\/p>\}/, "error reason kept");
assert.match(page, /onRecall=\{\(\) => \{ closeMenu\(\); setRecall\(menuMessage\); \}\}/, "recall goes through the existing confirm dialog");
assert.match(page, /event\.key === "Enter" \|\| event\.key === "ContextMenu" \|\| \(event\.key === "F10" && event\.shiftKey\)/, "keyboard opens the menu");
assert.match(page, /tabIndex=\{hasMenu \? 0 : undefined\}/, "messages with a menu are focusable");
assert.match(page, /tabIndex=\{-1\} className=\{s\.visuallyHidden\}/, "screen readers get a hidden Message options button");
assert.match(page, /if \(cursor\.current && !follow\.current && data\.messages\.some\(message => !message\.mine && !message\.recalled && !known\.has\(message\.id\)\)\) setNewBelow\(true\);/);
assert.match(page, /if \(follow\.current\) setNewBelow\(false\);/, "reaching the bottom hides the button");
assert.match(page, /onClick=\{toBottom\}>\{t\("chatNewMessages"\)\}/);
const css = read("messages/messages.module.css");
assert.match(css, /\.bubble \{ -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; \}/, "no text selection or magnifier on long press");
assert.match(css, /\.mine \.line \{ flex-direction: row-reverse; \}/, "own time on the left of the bubble, support's on the right");
assert.match(css, /\.row\.tight \{ margin-top: 3px; \}/);

console.log("PASS: Bangkok day labels (today/yesterday/date, year only across years, midnight split), HH:mm only, support avatar on the first of a run, tight runs, spinner + red ! resend, long press / right click / keyboard menu with copy (text only) and recall (own, 2 min), click after long press swallowed, back/Escape/outside close, new-messages button wiring, th/en words");
