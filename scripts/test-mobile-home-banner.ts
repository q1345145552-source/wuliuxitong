/**
 * Double H App home carousel (round 65, 2026-12-13). The real home-banner.tsx and home-banner-data.ts run on a small
 * fake React (hooks, timers, images, pointer events); no browser, no server, no database.
 * - No images / failed or malformed request / still loading: the original banner, exactly as passed in.
 * - One image: no dots, never scrolls. Three: every 4 s, loops, swipe, dots, held / background / reduced motion stop it.
 * - Links only to nine fixed /m pages (round 75 added clearance); unknown keys and web addresses are not links; a swipe never opens a link.
 * - A broken image leaves the carousel; all broken = original banner. Thai and English screen-reader labels.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { dictionary } from "../apps/web/src/app/m/i18n";
import * as bannerLinks from "../packages/shared-types/app-banner-links";

type Row = Record<string, any>;
type Node = { type: any; props: Row; key?: unknown };

function load(file: string, imports: Row): Row {
  const compiled = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const mod = { exports: {} as Row };
  new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
    if (name in imports) return imports[name];
    if (name.endsWith(".css")) return new Proxy({}, { get: (_target, key) => key });
    throw new Error(`Unexpected import ${name}`);
  }, mod);
  return mod.exports;
}

// ---------- fake React ----------
let hooks: Row[] = [];
let index = 0;
let dirty = false;
let effects: Array<() => void> = [];
const react = {
  useState(initial: unknown) {
    const i = index++;
    if (!(i in hooks)) hooks[i] = { value: typeof initial === "function" ? (initial as () => unknown)() : initial };
    const hook = hooks[i];
    return [hook.value, (value: unknown) => {
      const next = typeof value === "function" ? (value as (old: unknown) => unknown)(hook.value) : value;
      if (!Object.is(next, hook.value)) { hook.value = next; dirty = true; }
    }];
  },
  useRef(initial: unknown) { const i = index++; return hooks[i] ??= { current: initial }; },
  useEffect(fn: () => unknown, deps?: unknown[]) {
    const i = index++;
    const old = hooks[i];
    if (old && deps && deps.every((value, j) => Object.is(value, old.deps[j]))) return;
    hooks[i] = { deps, cleanup: old?.cleanup };
    effects.push(() => {
      hooks[i].cleanup?.();
      const cleanup = fn();
      hooks[i].cleanup = typeof cleanup === "function" ? cleanup : undefined;
    });
  },
};
const jsx = (type: unknown, props: Row, key?: unknown): Node => ({ type, props, key });

// ---------- fake browser ----------
let timers = new Map<number, { fn: () => void; ms: number }>();
let timerId = 0;
let reduce = false;
let motionListeners: Array<() => void> = [];
let images: Row[] = [];
let foregroundCallback: ((active: boolean) => void) | undefined;
let foregroundWatchers = 0;
globalThis.window = {
  setTimeout: (fn: () => void, ms: number) => { timers.set(++timerId, { fn, ms }); return timerId; },
  clearTimeout: (id: number) => { timers.delete(id); },
  matchMedia: (query: string) => {
    assert.equal(query, "(prefers-reduced-motion: reduce)");
    return {
      get matches() { return reduce; },
      addEventListener: (_event: string, fn: () => void) => { motionListeners.push(fn); },
      removeEventListener: (_event: string, fn: () => void) => { motionListeners = motionListeners.filter(item => item !== fn); },
    };
  },
  Image: class { onload: (() => void) | null = null; onerror: (() => void) | null = null; src = ""; constructor() { images.push(this as unknown as Row); } },
} as any;

// ---------- modules under test ----------
let requests: Array<{ path: string; signal: AbortSignal }> = [];
let answer: () => Promise<unknown> = async () => ({ items: [] });
const data = load("apps/web/src/app/m/home-banner-data.ts", {
  "../../../../../packages/shared-types/app-banner-links": bannerLinks,
  "./mobile-api": { requestMobileApi: (path: string, init: { signal: AbortSignal }) => { requests.push({ path, signal: init.signal }); return answer(); } },
});
let language: "th" | "en" = "en";
const banner = load("apps/web/src/app/m/home-banner.tsx", {
  react,
  "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" },
  "next/link": { __esModule: true, default: "Link" },
  "./language-provider": { useLanguage: () => ({ language, t: (key: keyof typeof dictionary.en) => dictionary[language][key] }) },
  "./chat": { watchChatForeground: (callback: (active: boolean) => void) => {
    foregroundCallback = callback; foregroundWatchers++; callback(true);
    return () => { foregroundWatchers--; foregroundCallback = undefined; };
  } },
  "./home-banner-data": data,
  "./page.module.css": { __esModule: true, default: new Proxy({}, { get: (_target, key) => key }) },
});
const fallback: Node = { type: "section", props: { className: "campaign", children: "original banner" } };
let tree: any;

function render() {
  for (let round = 0; round < 30; round++) {
    index = 0; dirty = false;
    tree = banner.HomeBanner({ fallback });
    const todo = effects; effects = [];
    todo.forEach(fn => fn());
    if (!dirty) return;
  }
  throw new Error("render loop");
}
async function settle() { for (let i = 0; i < 20; i++) { await Promise.resolve(); render(); } }
function unmount() { hooks.forEach(hook => hook?.cleanup?.()); hooks = []; effects = []; }
function reset() {
  unmount(); timers = new Map(); images = []; requests = []; reduce = false; motionListeners = []; language = "en";
}
function find(test: (node: Node) => boolean, root: any = tree): Node[] {
  if (root == null || typeof root !== "object") return [];
  if (Array.isArray(root)) return root.flatMap(node => find(test, node));
  return [...(test(root) ? [root] : []), ...find(test, root.props?.children ?? null)];
}
const byClass = (name: string) => find(node => node.props?.className === name);
const dots = () => find(node => node.type === "button");
const slides = () => byClass("bannerSlide");
const frame = () => byClass("bannerFrame")[0] ?? assert.fail("no frame");
const transform = () => byClass("bannerTrack")[0].props.style.transform as string;
const currentDot = () => dots().findIndex(dot => dot.props["aria-current"] === "true");
const showing = () => tree !== fallback;
function runTimer(): number {
  assert.equal(timers.size, 1, "exactly one pending timer");
  const [[id, timer]] = [...timers];
  timers.delete(id);
  timer.fn();
  render();
  return timer.ms;
}
const pointer = (pointerId: number, clientX: number, clientY = 50, extra: Row = {}) =>
  ({ pointerId, clientX, clientY, pointerType: "touch", button: 0, currentTarget: { clientWidth: 300, setPointerCapture() {} }, ...extra });
function swipe(fromX: number, toX: number, end: "up" | "cancel" = "up", toY = 50) {
  frame().props.onPointerDown(pointer(1, fromX)); render();
  frame().props.onPointerMove(pointer(1, (fromX + toX) / 2, (50 + toY) / 2)); render();
  frame().props.onPointerMove(pointer(1, toX, toY)); render();
  frame().props[end === "up" ? "onPointerUp" : "onPointerCancel"](pointer(1, end === "up" ? toX : 0, toY)); render();
}
const items = (...rows: Array<[string, string]>) => ({ items: rows.map(([imageUrl, linkTarget]) => ({ imageUrl, linkTarget })) });
async function mount(response: unknown, loadAll = true) {
  reset();
  answer = async () => response;
  render();
  assert.equal(tree, fallback, "the original banner shows while the request is pending");
  await settle();
  if (loadAll) { images.forEach(image => image.onload?.()); render(); }
}

async function main() {
  // ---------- links: nine fixed pages (round 75 added clearance), nothing else ----------
  const expected: Record<string, string> = {
    orders: "/m/orders", chinaWarehouse: "/m/china-warehouse", addresses: "/m/addresses", prealert: "/m/prealert",
    chat: "/m/messages", notifications: "/m/notifications", account: "/m/account", clearance: "/m/clearance", sourcing: "/m/sourcing",
  };
  assert.deepEqual(bannerLinks.APP_BANNER_LINK_TARGETS.filter(key => key !== "none"), Object.keys(expected), "every key in the shared list has a page");
  for (const [key, path] of Object.entries(expected)) {
    assert.equal(data.bannerHref(key), path);
    assert.ok(existsSync(`apps/web/src/app${path}/page.tsx`), `${path} is a real page`);
  }
  for (const bad of ["none", "", " orders", "Orders", "https://example.com", "//example.com", "javascript:alert(1)", "/m/orders", "../orders",
    "__proto__", "constructor", "toString", "hasOwnProperty", null, undefined, 1, {}, ["orders"]]) assert.equal(data.bannerHref(bad), null, String(bad));
  for (const good of ["/images/a.jpg", "/images/banner_1-2.webp"]) assert.equal(data.bannerImageUrl(good), good);
  for (const bad of ["https://evil.example/images/a.jpg", "//images/a.jpg", "/images/../x", "/images/..", "/images/a b.jpg", "/images/", "/images/a/b.png",
    "/m/a.png", "javascript:alert(1)", "data:image/png;base64,AA", null, 3]) assert.equal(data.bannerImageUrl(bad), null, String(bad));
  for (const bad of [null, undefined, "x", [], {}, { items: "x" }, { items: null }]) assert.equal(data.parseHomeBanners(bad), null);
  assert.deepEqual(data.parseHomeBanners({ items: [
    { imageUrl: "/images/1.jpg", linkTarget: "orders" }, null, "x", { imageUrl: "https://evil.example/2.jpg", linkTarget: "orders" },
    { imageUrl: "/images/3.jpg", linkTarget: "https://evil.example" }, { imageUrl: "/images/4.jpg" },
  ] }), [{ imageUrl: "/images/1.jpg", href: "/m/orders" }, { imageUrl: "/images/3.jpg", href: null }, { imageUrl: "/images/4.jpg", href: null }]);

  // ---------- no images, failures, slow answers: the original banner ----------
  await mount({ items: [] });
  assert.equal(tree, fallback); assert.equal(requests.length, 1); assert.equal(requests[0].path, "/client/app-banners");
  assert.equal(timers.size, 0); assert.equal(images.length, 0);
  for (const response of [null, { items: "x" }, { list: [] }, items(["https://evil.example/a.jpg", "orders"])]) { await mount(response); assert.equal(tree, fallback); }
  reset(); answer = () => Promise.reject(new Error("offline")); render(); await settle(); assert.equal(tree, fallback, "failed request keeps the banner, no throw");
  reset(); answer = () => new Promise(() => undefined); render(); await settle(); assert.equal(tree, fallback, "slow request keeps the banner");
  const signal = requests[0].signal; unmount(); assert.ok(signal.aborted, "leaving the page drops the request");
  render(); await settle(); assert.equal(requests.length, 2, "one request each time the home page opens");

  // ---------- one image ----------
  await mount(items(["/images/one.jpg", "none"]), false);
assert.equal(images.length, 1); assert.equal(images[0].src, "/images/one.jpg");
  assert.equal(tree, fallback, "banner stays until the image is ready");
  images[0].onload(); render();
  assert.ok(showing());
  assert.equal(tree.props.role, "region"); assert.equal(tree.props["aria-label"], dictionary.en.bannerSmall);
  assert.equal(slides().length, 1); assert.equal(dots().length, 0, "one image: no dots");
  assert.equal(find(node => node.type === "Link").length, 0, "no link for none");
  const only = find(node => node.type === "img")[0];
  assert.equal(only.props.alt, "Slide 1 of 1"); assert.equal(only.props.draggable, false);
  assert.equal(timers.size, 0, "one image never scrolls");
  swipe(250, 50); assert.equal(transform(), "translate3d(0%, 0, 0)"); assert.equal(timers.size, 0);

  // ---------- three images: autoplay, loop, swipe, dots ----------
  await mount(items(["/images/a.jpg", "orders"], ["/images/b.png", "none"], ["/images/c.webp", "chat"]));
  assert.equal(slides().length, 3); assert.equal(dots().length, 3); assert.equal(currentDot(), 0);
  assert.equal(transform(), "translate3d(0%, 0, 0)");
  assert.equal(runTimer(), 4000); assert.equal(currentDot(), 1); assert.equal(transform(), "translate3d(-100%, 0, 0)");
  assert.equal(runTimer(), 4000); assert.equal(currentDot(), 2);
  assert.equal(runTimer(), 4000); assert.equal(currentDot(), 0, "after the last comes the first");
  // Holding stops the timer; release restarts a full 4 seconds.
  frame().props.onPointerDown(pointer(7, 100)); render(); assert.equal(timers.size, 0, "held: no autoplay");
  frame().props.onPointerUp(pointer(7, 100)); render(); assert.equal(currentDot(), 0); assert.equal(runTimer(), 4000); assert.equal(currentDot(), 1);
  // Swipes: left = next, right = previous, both wrap; while dragging the track follows the finger without animation.
  frame().props.onPointerDown(pointer(2, 200)); render();
  frame().props.onPointerMove(pointer(2, 150)); render();
  assert.equal(transform(), "translate3d(calc(-100% + -50px), 0, 0)"); assert.equal(byClass("bannerTrack")[0].props.style.transition, "none");
  assert.equal(timers.size, 0, "no autoplay while swiping");
  frame().props.onPointerUp(pointer(2, 120)); render(); assert.equal(currentDot(), 2, "swipe left: next");
  swipe(200, 280); assert.equal(currentDot(), 1, "swipe right: previous");
  swipe(200, 280); swipe(200, 280); assert.equal(currentDot(), 2, "swipe right on the first: last");
  swipe(250, 50); assert.equal(currentDot(), 0, "swipe left on the last: first");
  swipe(200, 180); assert.equal(currentDot(), 0, "a short drag snaps back"); assert.equal(transform(), "translate3d(0%, 0, 0)");
  swipe(200, 120, "cancel", 300); assert.equal(currentDot(), 0, "vertical scroll does not change the slide");
  assert.equal(timers.size, 1, "autoplay resumes after the finger lifts");
  // Dots switch directly.
  dots()[2].props.onClick(); render(); assert.equal(currentDot(), 2); assert.equal(runTimer(), 4000); assert.equal(currentDot(), 0);
  dots()[1].props.onClick(); render(); assert.equal(currentDot(), 1);

  // A swipe that ends on a linked image never opens it; a plain tap and the keyboard do.
  dots()[0].props.onClick(); render();
  const link = () => find(node => node.type === "Link")[0];
  const click = (detail: number) => { let prevented = false; link().props.onClick({ detail, preventDefault() { prevented = true; } }); return prevented; };
  frame().props.onPointerDown(pointer(3, 150)); render(); frame().props.onPointerUp(pointer(3, 152)); render();
  assert.equal(click(1), false, "tap opens the link");
  frame().props.onPointerDown(pointer(4, 150)); render(); frame().props.onPointerMove(pointer(4, 130)); render(); frame().props.onPointerUp(pointer(4, 130)); render();
  assert.equal(currentDot(), 0, "small swipe: same slide"); assert.equal(click(1), true, "but it is not a tap");
  assert.equal(click(0), false, "keyboard Enter after a swipe still opens");
  // Mouse released outside the frame ends the hold.
  frame().props.onPointerDown(pointer(5, 150, 50, { pointerType: "mouse" })); render(); assert.equal(timers.size, 0);
  frame().props.onPointerLeave(pointer(5, 400, 50, { pointerType: "mouse" })); render(); assert.equal(timers.size, 1);
  frame().props.onPointerDown(pointer(6, 150, 50, { pointerType: "mouse", button: 2 })); render(); assert.equal(timers.size, 1, "right button is not a hold");

  // Background and reduced motion.
  foregroundCallback!(false); render(); assert.equal(timers.size, 0, "background: stopped");
  foregroundCallback!(true); render(); assert.equal(runTimer(), 4000, "back: continues");
  reduce = true; motionListeners.forEach(fn => fn()); render();
  assert.equal(timers.size, 0, "reduced motion: no autoplay"); assert.equal(byClass("bannerTrack")[0].props.style.transition, "none");
  const before = currentDot(); swipe(250, 50); assert.equal(currentDot(), (before + 1) % 3, "reduced motion: swiping still works");
  reduce = false; motionListeners.forEach(fn => fn()); render(); assert.equal(timers.size, 1);
  reset(); reduce = true; answer = async () => items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"]); render(); await settle();
  images.forEach(image => image.onload()); render(); assert.ok(showing()); assert.equal(timers.size, 0, "reduced motion from the start");

  // ---------- links and labels ----------
  await mount(items(...Object.keys(expected).map((key, i) => [`/images/${i}.jpg`, key] as [string, string]),
    ["/images/x.jpg", "none"], ["/images/y.jpg", "https://evil.example"], ["/images/z.jpg", "__proto__"]));
  const links = find(node => node.type === "Link");
  assert.deepEqual(links.map(node => node.props.href), Object.values(expected));
  // One linked slide per key plus three without a link (none, a web address, an inherited object name).
  const linked = Object.keys(expected).length, all = linked + 3;
  assert.deepEqual(links.map(node => node.props["aria-label"]), Object.keys(expected).map((_k, i) => `Slide ${i + 1} of ${all}`));
  assert.deepEqual(find(node => node.type === "img").slice(linked).map(node => node.props.alt), [1, 2, 3].map(i => `Slide ${linked + i} of ${all}`));
  assert.ok(find(node => node.type === "img").slice(0, linked).every(node => node.props.alt === ""), "linked image is announced through its link");
  assert.deepEqual(slides().map(node => node.props["aria-hidden"]), [undefined, ...Array(all - 1).fill(true)], "only the current slide is read");
  assert.deepEqual(links.map(node => node.props.tabIndex), [undefined, ...Array(linked - 1).fill(-1)]);
  assert.deepEqual(dots().map(node => node.props["aria-label"]), Array.from({ length: all }, (_v, i) => `Slide ${i + 1} of ${all}`));
  assert.ok(dots().every(node => node.props.type === "button"));
  language = "th"; render();
  assert.equal(tree.props["aria-label"], dictionary.th.bannerSmall);
  assert.equal(dots()[2].props["aria-label"], `ภาพที่ 3 จาก ${all}`);
  assert.equal(dictionary.th.bannerSlide, "ภาพที่ {n} จาก {total}"); assert.equal(dictionary.en.bannerSlide, "Slide {n} of {total}");

  // ---------- broken images ----------
  await mount(items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"], ["/images/c.jpg", "none"]), false);
  images[1].onerror(); render(); assert.equal(tree, fallback, "the first is still loading");
  images[0].onload(); render(); assert.equal(slides().length, 2); assert.equal(dots()[1].props["aria-label"], "Slide 2 of 2");
  images[2].onload(); render();
  assert.deepEqual(find(node => node.type === "img").map(node => node.props.src), ["/images/a.jpg", "/images/c.jpg"]);
  find(node => node.type === "img")[1].props.onLoad(); render(); assert.equal(slides().length, 2, "a later load never brings a failed one back");
  find(node => node.type === "img")[1].props.onError(); render(); assert.equal(slides().length, 1); assert.equal(dots().length, 0); assert.equal(timers.size, 0);
  find(node => node.type === "img")[0].props.onError(); render(); assert.equal(tree, fallback, "all broken: original banner");
  await mount(items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"]), false);
  images[0].onerror(); render(); assert.equal(tree, fallback); images[1].onload(); render(); assert.equal(slides().length, 1, "first broken: the next ready one shows");
  await mount(items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"]), false);
  images.forEach(image => image.onerror()); render(); assert.equal(tree, fallback);
  // Current slide fails while showing: the carousel moves on instead of showing a hole.
  await mount(items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"], ["/images/c.jpg", "none"]));
  dots()[1].props.onClick(); render(); find(node => node.type === "img")[1].props.onError(); render();
  assert.equal(slides().length, 2); assert.ok(currentDot() >= 0);

  // ---------- cleanup ----------
  await mount(items(["/images/a.jpg", "none"], ["/images/b.jpg", "none"]));
  assert.equal(foregroundWatchers, 1); assert.equal(motionListeners.length, 1); assert.equal(timers.size, 1);
  unmount(); assert.equal(foregroundWatchers, 0); assert.equal(motionListeners.length, 0); assert.equal(timers.size, 0);

  // ---------- source rules ----------
  const home = readFileSync("apps/web/src/app/m/page.tsx", "utf8");
  assert.ok(home.includes(`<HomeBanner fallback={<section className={styles.campaign} aria-label={t("bannerSmall")}>
      <p className={styles.bannerSmall}>{t("bannerSmall")}</p>
      <h2>{t("bannerTitle").split("<br>").map((line) => <span key={line}>{line}</span>)}</h2>
      <p>{t("bannerBody")}</p>
      <div className={styles.freightArt}><FreightArt /></div>
    </section>} memory={banner} />`), "the original banner is unchanged and is the fallback");
  // Round 82 changed the line above: home also hands the carousel its session memory (memory={banner}), so coming back home
  // shows the pictures at once instead of the original banner first. The original banner and its role as fallback are unchanged.
  for (const file of ["home-banner.tsx", "home-banner-data.ts"]) {
    const source = readFileSync(`apps/web/src/app/m/${file}`, "utf8");
    assert.doesNotMatch(source, /\b(alert|confirm|prompt)\(|window\.open|location\.(href|assign|replace)|dangerouslySetInnerHTML/, `${file}: no dialogs, no outside navigation`);
    for (const line of source.split("\n").filter(text => text.startsWith("import "))) {
      assert.match(line, /from "(react|next\/link|\.\/[a-z-]+(\.module\.css)?|\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/packages\/shared-types\/app-banner-links)"/, `${file}: no carousel package (${line})`);
    }
  }
  const css = readFileSync("apps/web/src/app/m/page.module.css", "utf8");
  assert.match(css, /\.campaign \{[^}]*border-radius: 14px/);
  assert.match(css, /\.bannerFrame \{[^}]*padding-top: 50%;[^}]*overflow: hidden;[^}]*border-radius: 14px;[^}]*touch-action: pan-y/, "2:1, same corners, vertical scroll left to the page");
  assert.match(css, /\.bannerSlide img \{[^}]*object-fit: cover;[^}]*object-position: center/, "cropped from the centre, not stretched");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.bannerTrack/);
  assert.equal(banner.BANNER_INTERVAL_MS, 4000);

  console.log("mobile home banner: fallback (none / failed / slow / malformed / all broken), 1 image static, 3 images 4s loop + swipe + dots + hold/background/reduced motion, 9 fixed links only, swipe never opens, Thai/English labels");
}

main().catch(error => { console.error("Mobile home banner checks failed:", error); process.exitCode = 1; });
