// Round 82 (2026-12-15): App page changes without blank frames, flashes or jumps, plus a slide between pages.
// - The site-wide fade-in on <main> is switched off inside /m; the shell runs the browser's own view transitions:
//   forward (slide in from the right), back (slide out to the right), tab (short cross-fade); none without support,
//   with "reduce motion", or for history moves it did not start (the iPhone edge swipe animates by itself).
// - The route changes inside the transition, after the old screen is captured; a new page starts at the top; Back returns
//   to the remembered position; the browser's own scroll restoration is off while the App pages are open.
// - The "checking sign-in" text only on a slow first open; placeholders of the real size on the loading pages.
// - The home carousel keeps its pictures for the session; the clearance grid waits for the banner decision.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import messages from "../apps/web/src/app/m/messages.json";
import { mobileServices } from "../apps/web/src/app/m/services";

type Row = Record<string, any>;
const root = "apps/web/src/app/m/";
const read = (file: string) => readFileSync(root + file, "utf8");
const webRequire = createRequire(resolve("apps/web/package.json"));
const React = webRequire("react");
const { renderToStaticMarkup } = webRequire("react-dom/server");
const css = new Proxy({}, { get: (_target, key) => key });
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) { await fn(); passed++; console.log(`  ✓ ${name}`); }

function load(file: string, modules: Record<string, unknown>, globals: Row = {}) {
  const code = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: Row = {};
  runInNewContext(code, {
    exports, console, setTimeout, clearTimeout, Promise, AbortController, ...globals,
    require: (name: string) => name in modules ? modules[name] : name.endsWith(".css") ? { __esModule: true, default: css } : webRequire(name),
  });
  return exports;
}

// ---------- fake page for the shell's transition function ----------
type Fake = { dataset: Row; calls: string[]; timers: Array<() => void>; box?: { style: Row }; vt?: { update: () => Promise<void>; skipped: boolean; finish: () => void } };
function fakePage(opts: { supported: boolean; reduce?: boolean; scrollY?: number; hidden?: boolean }) {
  const f: Fake = { dataset: {}, calls: [], timers: [] };
  const listeners: Record<string, Array<() => void>> = {};
  const window: Row = {
    scrollY: opts.scrollY ?? 0,
    innerHeight: 800,
    location: { pathname: "/m/orders", search: "" },
    matchMedia: (q: string) => ({ matches: q.includes("reduce") && !!opts.reduce }),
    scrollTo: (_x: number, y: number) => { f.calls.push(`scrollTo ${y}`); window.scrollY = y; (listeners.scroll ?? []).slice().forEach(fn => fn()); },
    setTimeout: (fn: () => void) => { f.timers.push(fn); return f.timers.length; },
    addEventListener: (type: string, fn: () => void) => { (listeners[type] ??= []).push(fn); },
    removeEventListener: (type: string, fn: () => void) => { listeners[type] = (listeners[type] ?? []).filter(item => item !== fn); },
  };
  const box = { style: { position: "", top: "" } as Row };
  f.box = box;
  const document: Row = { documentElement: { dataset: f.dataset, scrollHeight: 5000 },  visibilityState: opts.hidden ? "hidden" : "visible", querySelector: (q: string) => q === "[data-dh-content]" ? box : null };
  if (opts.supported) document.startViewTransition = (update: () => Promise<void>) => {
    let finish = () => undefined as void;
    const finished = new Promise<void>(done => { finish = done; });
    f.vt = { update, skipped: false, finish };
    f.calls.push("startViewTransition");
    return { finished, skipTransition: () => { f.vt!.skipped = true; f.calls.push("skip"); } };
  };
  return { f, window, document };
}
const t = (key: keyof typeof messages.th) => messages.th[key];
function shellWith(page: ReturnType<typeof fakePage>, access = { state: "allowed", guest: false, retry() {} }, pathname = "/m/orders") {
  return load("mobile-shell.tsx", {
    "next/navigation": { usePathname: () => pathname, useParams: () => ({}), useRouter: () => ({ back() {}, replace() {}, push() {} }) },
    "./language-provider": { useLanguage: () => ({ language: "th", changeLanguage() {}, t }) },
    "./services": { mobileServices },
    "./use-customer-access": { useCustomerAccess: () => access },
    "./customer-session": { readCustomerSession: () => null },
    "./notification-provider": { NotificationProvider: ({ children }: Row) => children, useNotifications: () => ({ count: 0 }) },
    "./notification-store": { notificationBadge: String },
    "./use-chat-unread": { useChatUnread: () => 0 },
    "./push": { PUSH_OPENED: "push-opened", setPushContext() {}, startPush() {}, takePushOpened: () => null },
  }, { window: page.window, document: page.document });
}

async function main() {
  console.log("【切换动画：外框】");
  await check("不支持的浏览器 / 减少动态效果 / 后台：直接切换，不报错，不留标记", () => {
    for (const opts of [{ supported: false }, { supported: true, reduce: true }, { supported: true, hidden: true }]) {
      const page = fakePage(opts);
      const shell = shellWith(page);
      let navigated = 0;
      shell.navigateWithTransition("forward", () => { navigated++; });
      assert.equal(navigated, 1);
      assert.deepEqual(page.f.calls, []);
      assert.equal(page.f.dataset.dhNav, undefined);
    }
  });

  await check("进子页面：先截旧画面，再在过渡里换路由；新路由一到就开始动画；结束后去掉标记", async () => {
    const page = fakePage({ supported: true });
    const shell = shellWith(page);
    const order: string[] = [];
    shell.navigateWithTransition("forward", () => order.push("navigate"));
    assert.deepEqual(page.f.calls, ["startViewTransition"]);
    assert.equal(page.f.dataset.dhNav, "forward");
    assert.equal(order.length, 0, "the route waits until the old screen is captured");
    let settled = false;
    const update = page.f.vt!.update().then(() => { settled = true; });
    assert.deepEqual(order, ["navigate"]);
    await Promise.resolve();
    assert.equal(settled, false, "the transition waits for the new route");
    // The shell's layout effect calls the pending settle when the new pathname is committed: simulate it by the next navigation.
    shell.navigateWithTransition("back", () => order.push("navigate back"));
    await update;
    assert.equal(settled, true);
    assert.equal(page.f.dataset.dhNav, "back");
  });

  await check("新路由迟迟不来（比如没有可退的页）：0.7 秒后放弃动画（不滑同一页），路由照换", async () => {
    const page = fakePage({ supported: true });
    const shell = shellWith(page);
    assert.equal(shell.PAGE_TRANSITION_WAIT_MS, 700);
    let navigated = 0;
    shell.navigateWithTransition("back", () => { navigated++; });
    const update = page.f.vt!.update();
    page.f.timers.forEach(fn => fn());
    await update;
    assert.equal(navigated, 1);
    assert.equal(page.f.vt!.skipped, true);
  });

  await check("（追加）从列表中间进子页面：过渡期间文档不滚动（iPhone 过渡中滚动会露白），用页面主体上移代替；截图前一刻完成，换页时还原，新页从顶部开始", async () => {
    const page = fakePage({ supported: true, scrollY: 900 });
    const shell = shellWith(page);
    const order: string[] = [];
    shell.navigateWithTransition("forward", () => order.push(`navigate at ${page.window.scrollY}, body top "${page.f.box!.style.top}"`));
    assert.deepEqual(page.f.calls, ["scrollTo 0", "startViewTransition"], "moved before the old screen is captured");
    assert.equal(page.f.box!.style.top, "-900px", "the same picture: the body is shown 900px up");
    assert.equal(page.f.box!.style.position, "relative");
    void page.f.vt!.update();
    assert.deepEqual(order, ['navigate at 0, body top ""'], "the new page starts at the top, nothing scrolls during the slide");
    page.f.vt!.finish(); await new Promise(done => setTimeout(done, 0));
    assert.deepEqual(page.f.calls, ["scrollTo 0", "startViewTransition"]);
    assert.equal(page.f.dataset.dhNav, undefined);
    // A transition that ends while the offset is still in place puts the real scroll back in the same step.
    const back = fakePage({ supported: true, scrollY: 640 });
    const shell2 = shellWith(back);
    shell2.navigateWithTransition("back", () => undefined);
    back.f.vt!.finish(); await new Promise(done => setTimeout(done, 0));
    assert.deepEqual(back.f.calls, ["scrollTo 0", "startViewTransition", "scrollTo 640"]);
    assert.equal(back.f.box!.style.top, "");
    // Back: the list's place is shown by the same offset during the slide, the real scroll follows when it ends.
    assert.match(read("mobile-shell.tsx"), /if \(y !== undefined && !\(transitionRunning && y !== 0 && holdScroll\(y\)\) && y !== window\.scrollY\) window\.scrollTo\(0, y\);/);
    assert.match(read("mobile-shell.tsx"), /data-dh-content="">\{children\}<\/div>/);
    // The orders and clearance lists put themselves back the same way (they used to scroll during the slide: white on iPhone).
    assert.match(read("mobile-shell.tsx"), /export function restorePageScroll\(y: number\) \{\n  if \(transitionRunning && y !== 0 && holdScroll\(y\)\) return;\n  window\.scrollTo\(0, y\);/);
    assert.match(read("orders/page.tsx"), /requestAnimationFrame\(\(\) => restorePageScroll\(list\.scroll\)\)/);
    assert.match(read("clearance/page.tsx"), /requestAnimationFrame\(\(\) => restorePageScroll\(scroll\)\)/);
  });

  await check("外框：细顶栏带 data-dh-bar（动画时固定不动）；首页 / 子页面结构不变；检查登录的文字不会一上来就闪出来", () => {
    const page = fakePage({ supported: true });
    const html = renderToStaticMarkup(React.createElement(shellWith(page).MobileShell, null, "content")) as string;
    assert.match(html, /<div class="top" data-dh-bar="">/);
    const waiting = renderToStaticMarkup(React.createElement(shellWith(page, { state: "checking", guest: false, retry() {} }).MobileShell, null, "content")) as string;
    assert.ok(!waiting.includes(t("sessionChecking")), "no status text at first (it appears only if the check is slow)");
    assert.match(waiting, /<main class="sessionPending" aria-busy="true"><\/main>/);
    const shell = read("mobile-shell.tsx");
    assert.match(shell, /admitted \|\| !slowCheck \? <main className=\{styles\.sessionPending\}/, "after a page has been shown the text never comes back");
    assert.match(shell, /setTimeout\(\(\) => setSlowCheck\(true\), 350\)/);
    assert.match(shell, /window\.history\.scrollRestoration = "manual"/);
    assert.match(shell, /window\.addEventListener\("popstate", popped\)/);
    assert.match(shell, /document\.addEventListener\("click", click, true\)/);
    assert.match(shell, /link\.closest\(`\.\$\{styles\.bottomNav\}`\)/, "bottom tabs keep their own handler");
    assert.match(shell, /navigateWithTransition\(isTab \? "tab" : "back", \(\) => router\.back\(\)\)/, "phone back key: back slide, or a tab change on a bottom tab");
    assert.match(shell, /if \(href === "\/m"\) navigateWithTransition\("tab", \(\) => router\.back\(\)\);/);
  });

  await check("动画样式：只在 html[data-dh-nav] 时生效；进 / 退 / 标签三种；约 0.2 秒缓出；减少动态效果时不播；顶栏不动、旧顶栏隐藏（不出双顶栏）", () => {
    const motion = read("transitions.css");
    assert.match(read("layout.tsx"), /import "\.\/transitions\.css";/);
    for (const rule of [
      /html\[data-dh-nav="forward"\]::view-transition-new\(root\) \{ animation-name: dh-page-in-right; \}/,
      /html\[data-dh-nav="back"\]::view-transition-old\(root\) \{ animation-name: dh-page-out-right; z-index: 1; \}/,
      /html\[data-dh-nav="tab"\]::view-transition-old\(root\),\nhtml\[data-dh-nav="tab"\]::view-transition-new\(root\) \{ animation-duration: 120ms; \}/,
      /animation-duration: 200ms;\n  animation-timing-function: cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/,
      /\[data-dh-bar\] \{ view-transition-name: dh-top; \}/,
      /html\[data-dh-nav\]::view-transition-old\(dh-top\) \{ display: none; \}/,
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*animation: none !important;/,
      /html\[data-dh-nav\]::view-transition \{ pointer-events: none; \}/,
    ]) assert.match(motion, rule);
    for (const line of motion.split("\n").filter(text => text.includes("::view-transition"))) assert.match(line.trim(), /^html\[data-dh-nav/, `scoped: ${line}`);
    const pageCss = read("page.module.css");
    assert.match(pageCss, /\.page main \{ animation: none; \}/, "the site-wide pageFadeIn no longer fades App pages in from nothing");
    assert.doesNotMatch(pageCss, /view-transition-name/, "a CSS-module name would be renamed by the build");
  });

  console.log("\n【数据没到：同尺寸占位，原地替换】");
  await check("运单、轨迹、通知、尾货列表 / 详情、收件地址、首页最近运单、通知开关：占位块 + 读屏仍报“加载中”", () => {
    const pages: Array<[string, string]> = [
      ["orders/page.tsx", "ordersLoading"], ["orders/[id]/page.tsx", "trackingLoading"], ["notifications/page.tsx", "notificationsLoading"],
      ["clearance/page.tsx", "clearanceLoading"], ["clearance/products/[id]/page.tsx", "clearanceDetailLoading"], ["addresses/page.tsx", "addressLoading"],
      ["recent-orders.tsx", "ordersLoading"], ["push-ui.tsx", "pushSettingsLoading"],
    ];
    for (const [file, key] of pages) {
      const source = read(file);
      assert.match(source, /data-skeleton=""/, `${file}: placeholder`);
      assert.match(source, new RegExp(`t\\("${key}"\\)`), `${file}: still announced`);
    }
    // The placeholders reuse the real cards' classes, so they have the real size.
    assert.match(read("orders/page.tsx"), /<div key=\{n\} className=\{s\.order\}>/);
    assert.match(read("notifications/page.tsx"), /<span className=\{styles\.notification\}>/);
    assert.match(read("clearance/page.tsx"), /className=\{`\$\{s\.card\} \$\{s\.skeleton\}`\} data-skeleton="" aria-hidden="true">\n\s+<span className=\{s\.thumb\} \/>/);
    assert.match(read("clearance/products/[id]/page.tsx"), /<div className=\{s\.galleryEmpty\}>[\s\S]*<div className=\{s\.buyBar\}>/);
    // Round 82 follow-up: opened from the list, its picture, name and price are shown at once (cached data).
    assert.match(read("clearance/products/[id]/page.tsx"), /const item = current \? undefined : cache\.items\.find\(entry => entry\.id === id\);/);
    assert.match(read("clearance/products/[id]/page.tsx"), /<h2 className=\{s\.detailName\}>\{item \? item\.name : <i className=\{s\.bone\}/);
    assert.match(read("push-ui.tsx"), /<span className=\{s\.switchSkeleton\} data-skeleton="" \/>/);
  });

  await check("图片：尾货图片位置先占好，加载完淡入（已缓存的直接显示）；聊天图片固定 220 的正方形框", () => {
    const ui = read("clearance/clearance-ui.tsx");
    assert.match(ui, /export function showIfLoaded\(image: HTMLImageElement \| null\) \{\n\s+if \(image\?\.complete && image\.naturalWidth > 0\) image\.dataset\.loaded = "";/);
    assert.match(read("clearance/page.tsx"), /ref=\{showIfLoaded\} onLoad=\{showLoaded\}/);
    assert.match(read("clearance/products/[id]/page.tsx"), /ref=\{showIfLoaded\} onLoad=\{showLoaded\}/);
    const cl = read("clearance/clearance.module.css");
    assert.match(cl, /\.thumb img, \.slideButton img, \.smallThumb img \{ opacity: 0; transition: opacity \.2s ease-out; \}/);
    assert.match(cl, /\.thumb \{ display: block; position: relative; width: 100%; aspect-ratio: 1 \/ 1;/);
    assert.match(read("messages/messages.module.css"), /\.thumbnail \{ display: block; width: 220px; max-width: 100%; aspect-ratio: 1 \/ 1;/);
  });

  console.log("\n【首页轮播图：回首页直接显示，不先出原横幅】");
  // Small fake React (hooks only), same idea as test-mobile-home-banner.
  let hooks: Row[] = []; let index = 0; let dirty = false; let effects: Array<() => void> = [];
  const react = {
    useState(initial: unknown) { const i = index++; if (!(i in hooks)) hooks[i] = { value: typeof initial === "function" ? (initial as () => unknown)() : initial };
      const hook = hooks[i]; return [hook.value, (value: unknown) => { const next = typeof value === "function" ? (value as (old: unknown) => unknown)(hook.value) : value; if (!Object.is(next, hook.value)) { hook.value = next; dirty = true; } }]; },
    useRef(initial: unknown) { const i = index++; return hooks[i] ??= { current: initial }; },
    useEffect(fn: () => unknown, deps?: unknown[]) { const i = index++; const old = hooks[i]; if (old && deps && deps.every((v, j) => Object.is(v, old.deps[j]))) return;
      hooks[i] = { deps, cleanup: old?.cleanup }; effects.push(() => { hooks[i].cleanup?.(); const c = fn(); hooks[i].cleanup = typeof c === "function" ? c : undefined; }); },
  };
  const jsx = (type: unknown, props: Row, key?: unknown) => ({ type, props, key });
  let answer: () => Promise<unknown> = () => new Promise(() => undefined);
  const images: Row[] = [];
  const fakeWindow = { setTimeout: () => 0, clearTimeout() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    Image: class { onload: (() => void) | null = null; onerror: (() => void) | null = null; src = ""; constructor() { images.push(this as unknown as Row); } } };
  const banner = load("home-banner.tsx", {
    react, "react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "Fragment" }, "next/link": { __esModule: true, default: "Link" },
    "./language-provider": { useLanguage: () => ({ language: "en", t: (key: string) => key }) },
    "./chat": { watchChatForeground: (cb: (a: boolean) => void) => { cb(true); return () => undefined; } },
    "./home-banner-data": { fetchHomeBanners: () => answer() },
    "./page.module.css": { __esModule: true, default: css },
  }, { window: fakeWindow });
  const fallback = { type: "section", props: { className: "campaign" } };
  let tree: any;
  const render = (memory?: Row) => { for (let r = 0; r < 30; r++) { index = 0; dirty = false; tree = banner.HomeBanner({ fallback, memory }); const todo = effects; effects = []; todo.forEach(fn => fn()); if (!dirty) return; } throw new Error("loop"); };
  const unmount = () => { hooks.forEach(h => h?.cleanup?.()); hooks = []; effects = []; };
  const settle = async (memory?: Row) => { for (let i = 0; i < 10; i++) { await Promise.resolve(); render(memory); } };

  await check("同一次打开 App 里回首页：上次的图直接显示（没有原横幅 → 轮播图的跳动），后台照样再问一次", async () => {
    const remembered: number[] = [];
    const memory: Row = { slides: null, loads: {}, expected: 0, remember: (n: number) => remembered.push(n) };
    answer = async () => [{ imageUrl: "/images/a.jpg", href: null }, { imageUrl: "/images/b.jpg", href: null }];
    render(memory); assert.ok(tree === fallback, "first visit, nothing known: the original banner as before");
    await settle(memory); images.forEach(image => image.onload?.()); render(memory);
    assert.equal(tree.props.role, "region"); assert.deepEqual(remembered, [2]);
    assert.equal(memory.slides.length, 2); assert.equal(memory.loads[0], "loaded");
    unmount();
    answer = () => new Promise(() => undefined);
    render(memory);
    assert.equal(tree.props.role, "region", "back home: the carousel at once, while the list is asked again");
  });

  await check("新开 App、上次有图：在新列表回来前放同尺寸的空框（不是原横幅）；回来说没图了才换回原横幅", async () => {
    unmount();
    const memory: Row = { slides: null, loads: {}, expected: 3, remember() {} };
    let resolve!: (v: unknown) => void;
    answer = () => new Promise(r => { resolve = r; });
    render(memory);
    assert.equal(tree.props["aria-hidden"], "true");
    assert.equal(tree.props.className, "banner");
    const kids = [tree.props.children].flat(3).filter(Boolean);
    assert.equal(kids[0].props.className, "bannerFrame");
    assert.equal(kids[1].props.className, "bannerDots", "dots row reserved too (more than one picture)");
    resolve([]); await settle(memory);
    assert.ok(tree === fallback);
    unmount();
    // A failed request also ends the wait.
    answer = () => Promise.reject(new Error("offline"));
    render({ slides: null, loads: {}, expected: 2, remember() {} }); await settle({ slides: null, loads: {}, expected: 2, remember() {} });
    assert.ok(tree === fallback);
  });

  await check("首页把记忆交给轮播图；记忆放在 HomeQueryProvider（换账号会清掉），上次的图数记在这台手机", () => {
    assert.match(read("page.tsx"), /const \{ query, setQuery, banner \} = useHomeQuery\(\);/);
    assert.match(read("page.tsx"), /<\/section>\} memory=\{banner\} \/>/);
    const provider = read("home-query-provider.tsx");
    assert.match(provider, /export const HOME_BANNER_COUNT_KEY = "double-h\.home-banner-count";/);
    assert.match(provider, /const \[banner\] = useState<HomeBannerMemory>/);
    assert.match(read("customer-memory-boundary.tsx"), /<HomeQueryProvider key=\{generation\}>/);
  });

  await check("找不到页面回首页用后退，直接打开未知地址垫首页后前进，退出登录淡入", () => {
    const page = fakePage({ supported: true });
    const shell = shellWith(page);
    let destination = "";
    const missing = load("not-found.tsx", {
      "next/navigation": { useRouter: () => ({ replace: (url: string) => { destination = url; } }) },
      "./mobile-shell": shell,
      "./language-provider": { useLanguage: () => ({ t }) },
    });
    missing.default().props.children.props.children[1].props.onClick();
    assert.equal(page.f.dataset.dhNav, "back");
    assert.equal(destination, "");
    void page.f.vt!.update();
    assert.equal(destination, "/m");
    assert.match(read("mobile-shell.tsx"), /if \(enteringMissing\.current\) \{[^}]*navigateWithTransition\("forward", \(\) => router\.push\(target\)\)/);
    assert.ok(read("account/page.tsx").includes('logoutCustomer(clear => navigateWithTransition("tab", clear))'));
  });

  console.log("\n【尾货列表的引导条】");
  await check("首次进尾货等推送能力和偏好确定后一起显示商品与引导条，不先画会折叠的空条", () => {
    const source = read("clearance/new-arrivals-banner.tsx");
    assert.ok(source.includes('if (visible === null) return <span'));
    assert.ok(source.includes('className={s.bannerPending}'));
    assert.match(read("clearance/clearance.module.css"), /\.bannerPending ~ \* \{ visibility: hidden; \}/);
    assert.ok(source.includes("const on = memo().on;"));
  });

  await check("（追加）开着上新通知的人：上次的结果记在这台手机，重开 App 第一次进列表也不再先留位再收起", () => {
    const source = read("clearance/new-arrivals-banner.tsx");
    assert.match(source, /export const NEW_ARRIVALS_ON_KEY = "double-h\.clearance-new-arrivals-on";/);
    assert.match(source, /host\.__dhNewArrivalsBanner = \{ on: kept === "1" \? true : kept === "0" \? false : null \};/, "the session memory starts from what this phone kept");
    assert.match(source, /window\.localStorage\.setItem\(NEW_ARRIVALS_ON_KEY, on \? "1" : "0"\)/);
    assert.ok(source.includes("remember(value.newArrivals)"), "refresh the cache without replacing the current layout");
    assert.match(source, /fetchPushPreferences\(controller\.signal\)/, "the server is still asked every time");
  });

  console.log("\n【追加：聊天、询单、账单、商品图、代码里的跳转】");
  await check("消息页和询单对话第一次加载：灰色气泡占位（真气泡的行、头像位、行高），读屏仍报“加载中”；不再显示“กำลังโหลดข้อความ…”字样", () => {
    const skeleton = read("messages/chat-skeleton.tsx");
    assert.match(skeleton, /<p role="status" aria-busy="true" className=\{s\.visuallyHidden\}>\{t\("chatLoading"\)\}<\/p>/);
    assert.match(skeleton, /className=\{`\$\{s\.row\} \$\{row\.mine \? s\.mine : ""\} \$\{row\.tight \? s\.tight : ""\}`\}/);
    assert.match(skeleton, /className=\{`\$\{s\.bubble\} \$\{s\.boneBubble\}`\}/);
    assert.match(read("messages/messages.module.css"), /\.bone \{ display: block; height: 10px; margin: 7px 0;/, "one grey line per 24px text line");
    for (const file of ["messages/page.tsx", "clearance/inquiries/[id]/page.tsx"]) {
      const source = read(file);
      assert.match(source, /\{!loaded && <ChatSkeleton \/>\}/, file);
      assert.doesNotMatch(source, /\{!loaded && <p role="status">\{t\("chatLoading"\)\}<\/p>\}/, file);
    }
    const inquiry = read("clearance/inquiries/[id]/page.tsx");
    assert.match(inquiry, /\{!inquiry && !loaded && <div className=\{`\$\{c\.strip\} \$\{c\.stripSkeleton\}`\} data-skeleton="" aria-hidden="true">/, "the product strip's room is kept");
    assert.match(inquiry, /<span role="status" className=\{s\.visuallyHidden\}>\{t\("clearanceBillCardLoading"\)\}<\/span>/, "bill card: grey lines instead of text");
  });

  await check("消息页：外框在聊天下面留一个看不见的同高顶栏位置（页面主体不再上跳 84px）；键盘 / 贴底相关代码未改", () => {
    assert.match(read("mobile-shell.tsx"), /: <div className=\{styles\.bar\} aria-hidden="true" style=\{\{ visibility: "hidden" \}\} \/>/);
    const chat = read("messages/page.tsx");
    assert.match(chat, /const stop = watchChatViewport\(box, \(\) => document\.activeElement === textarea\.current, stick\);/);
    assert.match(chat, /const next = followAfterScroll\(/);
  });

  await check("我的询单 / 我的账单：同尺寸灰色行占位（68px 图、标题、数量或日期、状态标签、账单金额），账单分组数字留位", () => {
    const ui = read("clearance/clearance-ui.tsx");
    assert.match(ui, /export function ListSkeleton\(\{ label, amount = false \}/);
    assert.match(ui, /<span className=\{s\.smallThumb\} \/>/);
    assert.match(read("clearance/inquiries/page.tsx"), /<ListSkeleton label=\{t\("clearanceInquiriesLoading"\)\} \/>/);
    const bills = read("clearance/bills/page.tsx");
    assert.match(bills, /<ListSkeleton label=\{t\("clearanceBillsLoading"\)\} amount \/>/);
    assert.match(bills, /: <small className=\{s\.countSkeleton\} aria-hidden="true" \/>/);
  });

  await check("商品多图：“‹ 2 / 5 ›”放在图片上（底部居中），不在图片下面另占一行，名称价格不再被往下推；全屏看图不变", () => {
    const css = read("clearance/clearance.module.css");
    assert.match(css, /\.slides > \.slideNav \{ position: absolute; left: 50%; bottom: 10px;/);
    assert.doesNotMatch(css, /\.slidesFull > \.slideNav \{ position: absolute/);
  });

  await check("代码里的跳转也走同一套动画：首页查单、预报“下一步”、确认页“修改”、提交成功“再预报一单”、商品页“去询单对话”、运单的上级单号、账户页“联系客服”", () => {
    assert.match(read("page.tsx"), /navigateWithTransition\("forward", \(\) => router\.push\(`\/m\/orders\?q=\$\{encodeURIComponent\(number\)\}`\)\);/);
    assert.match(read("prealert/page.tsx"), /navigateWithTransition\("forward", \(\) => router\.push\("\/m\/prealert\/review"\)\);/);
    const review = read("prealert/review/page.tsx");
    assert.match(review, /navigateWithTransition\("back", \(\) => router\.back\(\)\)/);
    assert.match(review, /navigateWithTransition\("forward", \(\) => \{ setAttempt\(null\); router\.replace\("\/m\/prealert"\); \}\)/);
    assert.match(read("clearance/products/[id]/page.tsx"), /navigateWithTransition\("forward", \(\) => router\.push\(inquiryId/);
    assert.match(read("orders/[id]/page.tsx"), /navigateWithTransition\("back", \(\) => router\.back\(\)\)/);
    assert.match(read("account/page.tsx"), /navigateWithTransition\("tab", \(\) => router\.replace\("\/m\/messages"\)\)/);
    // Switching sections inside the clearance page is an in-page switch: no slide.
    assert.match(read("clearance/clearance-ui.tsx"), /\n\s+router\.replace\(href\);/);
  });

  console.log(`\n${passed} checks passed`);
}
main().catch(error => { console.error(error); process.exit(1); });
