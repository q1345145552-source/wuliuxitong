/**
 * 网站客户后台首页横幅（2026-12-22，第 104 轮）—— 不连库的那一半。连库的（真迁移、真 HTTP、投放位置互不串）在 test-web-banners-db.ts。
 * App 轮播图原来的检查在 test-app-banners.ts / test-admin-app-banners-page.ts，这里只管第 104 轮加的东西。
 *
 *   W1 网站跳转清单：键固定、都以 web_ 开头、跟 App 清单不重名；每个键跳的页面都在客户后台菜单里真有；只有「不跳转」不跳
 *   W2 投放位置校验：App 图只认 App 清单、网站图只认网站清单；默认跳转；键属于哪个位置
 *   W3 请求怎么收：上传 / 排序没带位置 = App、乱填拒绝；改一张能带 placement、能带网站键；清单外的照旧拒绝
 *   W4 /client/web-banners：没登录 401；员工、管理员、代理 403；代理名下的客户回空列表 —— 都不碰库
 *   W5 迁移 / 设计图 / 体检清单：placement 非空默认 app、CHECK 只认两个值、只加不删；目录排在之前的迁移后面
 *   W6 网站横幅数据：图片地址只认 /images/、键不认识或是 App 键都不跳；翻页首尾相接
 *   W7 页面组件（假 React 跑真组件）：没开（非直属客户）不发请求不占位；没图不占位；一张不出按钮；多张出左右和小圆点；
 *      不跳转的那张不是链接、鼠标不变手形；减少动态效果时不自动轮播
 *   W8 接线：客户首页按「品牌 === null」开横幅；App 取图只出 App 图、网站取图只出网站图；菜单名 / 顶栏标题改成「轮播图 / 横幅」
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";

// 这一项不许碰库：连接地址指到一个连不上的地方，谁去查库谁就报错
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
const MIGRATION_DIR = "20261228_app_banner_placement";

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x41, 0x41, 0x41, 0x41]).toString("base64");

async function main(): Promise<void> {
  const appLinks = await import("../packages/shared-types/app-banner-links");
  const web = await import("../packages/shared-types/web-banner-links");
  const svc = await import("../apps/api/src/modules/app-banners/service");
  const { registerAppBannerRoutes } = await import("../apps/api/src/modules/app-banners/routes");
  const { agentGateRejection } = await import("../apps/api/src/modules/core/agent-scope");
  const { roleFunctionGroups } = await import("../apps/web/src/modules/layout/menu-config");
  const data = await import("../apps/web/src/modules/client-banner/web-banner-data");
  const rules = await import("../apps/web/src/modules/app-banners/admin-banner-rules");

  await check("W1 网站清单：七个键、web_ 开头、跟 App 清单不重名；跳的页面都在客户后台菜单里；只有不跳转是 null", () => {
    assert.deepEqual([...web.WEB_BANNER_LINK_TARGETS], ["web_none", "web_my_clearance", "web_bills", "web_orders", "web_address_book", "web_wallet", "web_chat"]);
    assert.equal(web.WEB_BANNER_DEFAULT_LINK, "web_none");
    for (const k of web.WEB_BANNER_LINK_TARGETS) {
      assert.ok(k.startsWith("web_"), k);
      assert.ok(!(appLinks.APP_BANNER_LINK_TARGETS as readonly string[]).includes(k), `${k} 跟 App 清单重名`);
    }
    for (const k of appLinks.APP_BANNER_LINK_TARGETS) assert.ok(!k.startsWith("web_"), `App 键 ${k} 不该用 web_ 开头`);
    const clientHrefs = new Set(roleFunctionGroups.client.flatMap((g) => g.items).map((i) => i.href));
    assert.deepEqual(Object.keys(web.WEB_BANNER_LINK_HREFS).sort(), [...web.WEB_BANNER_LINK_TARGETS].sort());
    assert.deepEqual(Object.keys(web.WEB_BANNER_LINK_LABELS).sort(), [...web.WEB_BANNER_LINK_TARGETS].sort());
    for (const k of web.WEB_BANNER_LINK_TARGETS) {
      const href = web.WEB_BANNER_LINK_HREFS[k];
      if (k === "web_none") { assert.equal(href, null); continue; }
      assert.ok(href && href.startsWith("/client"), `${k} 不是客户后台的页面`);
      assert.ok(clientHrefs.has(href), `${k} → ${href} 不在客户后台菜单里`);
    }
    assert.equal(web.WEB_BANNER_LINK_HREFS.web_my_clearance, "/client/my-clearance");
    assert.equal(web.WEB_BANNER_LINK_HREFS.web_bills, "/client/bills");
    // 原样比：大小写、空格、网址都不认
    for (const bad of ["", "WEB_BILLS", " web_bills", "web_bills ", "bills", "/client/bills", "https://evil.com", "javascript:alert(1)", "none", "toString", null, 1, {}]) {
      assert.equal(web.isWebBannerLinkTarget(bad), false, `${JSON.stringify(bad)} 不该认`);
    }
  });

  await check("W2 投放位置校验：App 图只认 App 键、网站图只认网站键；默认跳转；键属于哪个位置", () => {
    assert.deepEqual([...web.BANNER_PLACEMENTS], ["app", "web_client"]);
    assert.equal(web.DEFAULT_BANNER_PLACEMENT, "app");
    for (const bad of ["", "App", "web", "web-client", "WEB_CLIENT", null, undefined, 1]) assert.equal(web.isBannerPlacement(bad), false, String(bad));
    for (const k of appLinks.APP_BANNER_LINK_TARGETS) {
      assert.equal(web.isLinkTargetForPlacement("app", k), true, k);
      assert.equal(web.isLinkTargetForPlacement("web_client", k), false, k);
      assert.equal(web.placementOfLinkTarget(k), "app");
    }
    for (const k of web.WEB_BANNER_LINK_TARGETS) {
      assert.equal(web.isLinkTargetForPlacement("web_client", k), true, k);
      assert.equal(web.isLinkTargetForPlacement("app", k), false, k);
      assert.equal(web.placementOfLinkTarget(k), "web_client");
    }
    assert.equal(web.placementOfLinkTarget("https://evil.com"), null);
    assert.equal(web.defaultLinkForPlacement("app"), "none");
    assert.equal(web.defaultLinkForPlacement("web_client"), "web_none");
    assert.equal(appLinks.isAppBannerLinkTarget("web_bills"), false, "App 清单的判断不能被网站键混进去");
  });

  await check("W3 请求：上传 / 排序没带位置 = App、乱填拒绝；改一张能带 placement、网站键；清单外的照旧拒绝", () => {
    assert.deepEqual(svc.parseBannerPlacement({ image: {} }), { placement: "app" });
    assert.deepEqual(svc.parseBannerPlacement({ placement: "web_client" }), { placement: "web_client" });
    assert.deepEqual(svc.parseBannerPlacement(null), { placement: "app" });
    for (const bad of ["", "web", "APP", 1, null, ["app"]]) {
      const r = svc.parseBannerPlacement({ placement: bad });
      assert.ok("error" in r, JSON.stringify(bad));
      assert.equal((r as { error: string }).error, "投放位置只能是 App 首页或网站客户后台");
    }
    assert.deepEqual(svc.parseBannerOrder({ ids: ["a", "b"], placement: "web_client" }), { ids: ["a", "b"], placement: "web_client" });
    assert.ok("error" in svc.parseBannerOrder({ ids: ["a"], placement: "x" }));
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", placement: "web_client" }), { id: "b1", placement: "web_client" });
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", linkTarget: "web_my_clearance", placement: "web_client" }), { id: "b1", linkTarget: "web_my_clearance", placement: "web_client" });
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", linkTarget: "web_bills" }), { id: "b1", linkTarget: "web_bills" }, "键和位置对不对得上要看库里那张图，在锁里核");
    for (const bad of [{ id: "b1", placement: "web" }, { id: "b1", placement: null }, { id: "b1", linkTarget: "/client/bills" }, { id: "b1", linkTarget: "bills" }]) {
      assert.ok("error" in svc.parseBannerPatch(bad), JSON.stringify(bad));
    }
    assert.match(svc.BANNER_LINK_PLACEMENT_MISMATCH_MESSAGE, /跳转和投放位置对不上/);
  });

  const routes = new Map<string, (req: HttpRequest, res: HttpResponse) => Promise<void> | void>();
  registerAppBannerRoutes({
    get: (p: string, h: any) => routes.set(`GET ${p}`, h),
    post: (p: string, h: any) => routes.set(`POST ${p}`, h),
    delete: (p: string, h: any) => routes.set(`DELETE ${p}`, h),
  } as unknown as MinimalHttpApp);
  async function call(key: string, auth: unknown, body?: unknown): Promise<{ status: number; out: any }> {
    let status = 0; let out: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: unknown) { out = p; } };
    const [method, p] = key.split(" ");
    await routes.get(key)!({ method, path: p, query: {}, headers: {}, body, auth } as unknown as HttpRequest, res);
    return { status, out };
  }
  const who = (role: string, agentId: string | null = null) => ({ userId: "u1", companyId: "c1", role, userName: "x", agentId });

  await check("W4 /client/web-banners：没登录 401；员工、管理员、代理 403；代理名下的客户 200 空列表 —— 都没碰库", async () => {
    const KEY = "GET /client/web-banners";
    assert.ok(routes.has(KEY));
    const anon = await call(KEY, undefined);
    assert.deepEqual([anon.status, anon.out.code], [401, "UNAUTHORIZED"]);
    for (const role of ["staff", "admin", "agent"]) {
      const r = await call(KEY, who(role, role === "agent" ? "ag" : null));
      assert.deepEqual([r.status, r.out.code], [403, "FORBIDDEN"], role);
      assert.equal(r.out.data, undefined);
    }
    const ac = await call(KEY, who("client", "ag1"));
    assert.equal(ac.status, 200);
    assert.deepEqual(ac.out.data, { items: [] }, "代理名下的客户一律空列表");
    assert.ok(agentGateRejection({ role: "agent", agentId: "ag" }, "/client/web-banners"), "代理本人过不了统一闸");
    assert.equal(agentGateRejection({ role: "client", agentId: "ag" }, "/client/web-banners"), null, "代理名下的客户不报错（接口里回空）");
    // 上传、排序带乱填的位置：400 也没碰库
    const admin = who("admin");
    const up = await call("POST /admin/app-banners/upload", admin, { image: { mime: "image/png", base64: PNG }, placement: "web" });
    assert.deepEqual([up.status, up.out.code], [400, "VALIDATION_ERROR"]);
    const re = await call("POST /admin/app-banners/reorder", admin, { ids: ["a"], placement: "nope" });
    assert.deepEqual([re.status, re.out.code], [400, "VALIDATION_ERROR"]);
    const upd = await call("POST /admin/app-banners/update", admin, { id: "a", placement: "x" });
    assert.deepEqual([upd.status, upd.out.message], [400, "投放位置只能是 App 首页或网站客户后台"]);
  });

  await check("W5 迁移 / 设计图 / 体检清单：placement 非空默认 app、CHECK 只认两个值、只加不删、目录排在之前的迁移后面", () => {
    const sql = read(`apps/api/prisma/migrations/${MIGRATION_DIR}/migration.sql`);
    const plain = sql.replace(/--.*$/gm, "");
    assert.match(plain, /ALTER TABLE "app_banners" ADD COLUMN IF NOT EXISTS "placement" TEXT NOT NULL DEFAULT 'app';/);
    assert.match(plain, /IF NOT EXISTS \(SELECT 1 FROM pg_constraint WHERE conname = 'app_banners_placement_check'\)/);
    assert.match(plain, /ADD CONSTRAINT "app_banners_placement_check" CHECK \("placement" IN \('app', 'web_client'\)\);/);
    assert.doesNotMatch(plain, /DROP|TRUNCATE|DELETE FROM|ALTER COLUMN|RENAME|INSERT/i);
    assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b/i.test(plain), "迁移里改了已有数据");
    assert.equal((plain.match(/ADD COLUMN/g) ?? []).length, 1);
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).filter((d) => /^\d/.test(d)).sort();
    assert.ok(dirs.indexOf(MIGRATION_DIR) > dirs.indexOf("20261227_data_sanity_confirmations"));
    assert.ok(dirs.indexOf(MIGRATION_DIR) > dirs.indexOf("20261213_app_banners"));
    const body = read("apps/api/prisma/schema.prisma").match(/^model AppBanner \{([\s\S]*?)^\}/m)?.[1] ?? "";
    assert.match(body, /^\s+placement\s+String\s+@default\("app"\)\s*$/m);
    const drift = read("scripts/check-schema-drift.sql");
    assert.ok(drift.includes("('app_banners','placement')"));
    assert.match(drift, /共 109 张表 \/ 1310 个字段（第 104 轮/);
    // 网站的键跟 App 的不重名，库里不用再给 link_target 加 CHECK；App 那份迁移原样不动
    assert.doesNotMatch(read("apps/api/prisma/migrations/20261213_app_banners/migration.sql"), /placement/);
  });

  await check("W6 网站横幅数据：图片只认 /images/、不认识的键 / App 的键 / 网址都不跳；翻页首尾相接", () => {
    assert.deepEqual(data.parseWebBanners({ items: [
      { imageUrl: "/images/a.png", linkTarget: "web_my_clearance" },
      { imageUrl: "/images/b.png", linkTarget: "web_none" },
      { imageUrl: "/images/c.png", linkTarget: "clearance" },
      { imageUrl: "/images/d.png", linkTarget: "https://evil.com" },
      { imageUrl: "/images/e.png", linkTarget: "toString" },
      { imageUrl: "https://evil.com/x.png", linkTarget: "web_bills" },
      { imageUrl: "/images/../etc/passwd", linkTarget: "web_bills" },
      { imageUrl: "/images/f.png", linkTarget: "web_orders" },
      null, "x",
    ] }), [
      { imageUrl: "/images/a.png", href: "/client/my-clearance" },
      { imageUrl: "/images/b.png", href: null },
      { imageUrl: "/images/c.png", href: null },
      { imageUrl: "/images/d.png", href: null },
      { imageUrl: "/images/e.png", href: null },
      { imageUrl: "/images/f.png", href: "/client#client-query" },
    ]);
    assert.equal(data.parseWebBanners(null), null);
    assert.equal(data.parseWebBanners({ items: "x" }), null);
    assert.deepEqual(data.parseWebBanners({ items: [] }), []);
    assert.equal(data.stepBannerIndex(0, 3, 1), 1);
    assert.equal(data.stepBannerIndex(2, 3, 1), 0);
    assert.equal(data.stepBannerIndex(0, 3, -1), 2);
    assert.equal(data.stepBannerIndex(0, 0, 1), 0);
    assert.equal(data.WEB_BANNER_INTERVAL_MS, 5000);
  });

  await check("W7 组件：非直属客户不发请求不占位；没图 / 失败不占位；一张不出按钮；多张出左右和圆点；不跳转的不是链接；减少动态效果不自动轮播", async () => {
    // ---------- 极简假 React ----------
    let hooks: any[] = []; let index = 0; let effects: Array<() => void> = []; let tree: any = null;
    const react = {
      useState(initial: any) {
        const i = index++;
        if (!(i in hooks)) hooks[i] = { value: typeof initial === "function" ? initial() : initial };
        return [hooks[i].value, (v: any) => { hooks[i].value = typeof v === "function" ? v(hooks[i].value) : v; }];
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
    let fetchCalls = 0;
    let fetchResult: () => Promise<any[]> = async () => [];
    const timers: Array<{ fn: () => void; ms: number }> = [];
    let reduce = false;
    (globalThis as any).window = {
      setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length; },
      clearTimeout: (id: number) => { if (timers[id - 1]) timers[id - 1].fn = () => {}; },
      matchMedia: () => ({ matches: reduce, addEventListener() {}, removeEventListener() {} }),
    };
    const src = read("apps/web/src/modules/client-banner/ClientWebBanner.tsx");
    const compiled = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
    const mod = { exports: {} as any };
    new Function("exports", "require", "module", compiled)(mod.exports, (name: string) => {
      if (name === "react") return react;
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (name === "next/link") return { __esModule: true, default: "Link" };
      if (name.endsWith("layout/navigate-to-hash")) return { isSamePageHashLink: () => false, navigateToHash: () => {} };
      if (name === "./web-banner-data") return { ...data, fetchWebBanners: () => { fetchCalls++; return fetchResult(); } };
      throw new Error(`没想到的引用：${name}`);
    }, mod);
    const Banner = mod.exports.default;
    let props = { enabled: false };
    const render = () => { index = 0; tree = Banner(props); const p = effects; effects = []; p.forEach((f) => f()); };
    const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise((r) => setImmediate(r)); render(); } };
    const fresh = async (enabled: boolean, result: () => Promise<any[]>) => {
      hooks.forEach((h) => h?.cleanup?.()); hooks = []; effects = []; fetchCalls = 0; timers.length = 0; fetchResult = result; props = { enabled };
      render(); await settle();
    };
    const find = (pred: (n: any) => boolean, root: any = tree): any[] => {
      if (!root || typeof root !== "object") return [];
      if (Array.isArray(root)) return root.flatMap((n) => find(pred, n));
      return [...(pred(root) ? [root] : []), ...find(pred, root.props?.children ?? null)];
    };
    const two = async () => [{ imageUrl: "/images/a.png", href: "/client/my-clearance" }, { imageUrl: "/images/b.png", href: null }];

    await fresh(false, two);
    assert.equal(tree, null, "非直属客户（品牌不是 null）整块没有");
    assert.equal(fetchCalls, 0, "非直属客户不发请求");
    await fresh(true, async () => []);
    assert.equal(tree, null, "没图不占位");
    assert.equal(fetchCalls, 1);
    await fresh(true, async () => { throw new Error("boom"); });
    assert.equal(tree, null, "失败安静隐藏");
    await fresh(true, async () => [{ imageUrl: "/images/a.png", href: null }]);
    assert.ok(tree, "一张要显示");
    assert.equal(find((n) => n.type === "button").length, 0, "一张不出左右、圆点");
    assert.equal(timers.length, 0, "一张不轮播");
    await fresh(true, two);
    const slides = find((n) => n.props?.["data-web-banner-slide"] !== undefined);
    assert.deepEqual(slides.map((s) => s.type), ["Link", "div"]);
    assert.equal(slides[0].props.href, "/client/my-clearance");
    assert.equal(slides[0].props.target, undefined, "站内跳转，不开新窗口");
    assert.equal(slides[1].props.style.cursor, "default", "不跳转的那张鼠标不变手形");
    assert.equal(slides[1].props.href, undefined);
    const frame = find((n) => n.props?.style?.aspectRatio)[0];
    assert.equal(frame.props.style.aspectRatio, "5 / 1");
    assert.ok(find((n) => n.type === "img").every((n) => n.props.style.objectFit === "cover"));
    assert.deepEqual(find((n) => n.type === "button").map((n) => n.props["aria-label"]), ["上一张", "下一张", "第 1 张", "第 2 张"]);
    assert.ok(timers.some((t) => t.ms === 5000), "多张 5 秒自动换");
    // 坏图拿掉
    find((n) => n.type === "img")[1].props.onError(); render();
    assert.equal(find((n) => n.props?.["data-web-banner-slide"] !== undefined).length, 1);
    // 减少动态效果：不自动轮播
    reduce = true;
    await fresh(true, two);
    assert.equal(timers.filter((t) => t.ms === 5000).length, 0, "减少动态效果时不自动轮播");
    // 关掉（品牌变成代理的）就整块没有
    props = { enabled: false }; render(); await settle();
    assert.equal(tree, null);
    delete (globalThis as any).window;
  });

  await check("W8 接线：客户首页按品牌 === null 开横幅；App 取图只出 App 图、网站取图只出网站图；管理页两个页签；菜单 / 顶栏改名", () => {
    const page = code("apps/web/src/app/client/page.tsx");
    assert.match(page, /import ClientWebBanner from "\.\.\/\.\.\/modules\/client-banner\/ClientWebBanner";/);
    assert.equal((page.match(/<ClientWebBanner enabled=\{sessionBrand === null\} \/>/g) ?? []).length, 1);
    const service = code("apps/api/src/modules/app-banners/service.ts");
    const appClient = service.slice(service.indexOf("export async function listClientBanners"), service.indexOf("export async function listWebClientBanners"));
    assert.match(appClient, /placement: "app"/);
    assert.doesNotMatch(appClient, /web_client/);
    const webClient = service.slice(service.indexOf("export async function listWebClientBanners"));
    assert.match(webClient, /where: \{ companyId, deletedAt: null, published: true, placement: "web_client" \}/);
    assert.match(webClient, /select: \{ imagePath: true, linkTarget: true \}/);
    const routesSrc = code("apps/api/src/modules/app-banners/routes.ts");
    assert.match(routesSrc, /if \(auth\.agentId\) \{ ok\(res, \{ items: \[\] \}\); return; \}/);
    // 张数、排序按投放位置各算各的
    assert.match(service, /count\(\{ where: \{ companyId: actor\.companyId, deletedAt: null, placement \} \}\)/);
    assert.equal(rules.BANNER_TABS.map((t) => t.placement).join(), "app,web_client");
    assert.deepEqual(rules.bannerTab("web_client").links.map((l) => l.key), [...web.WEB_BANNER_LINK_TARGETS]);
    assert.deepEqual(rules.bannerTab("app").links.map((l) => l.key), [...appLinks.APP_BANNER_LINK_TARGETS]);
    assert.match(rules.bannerTab("web_client").description, /1200×240（宽是高的 5 倍）/);
    assert.match(rules.bannerTab("web_client").description, /文字直接画在图里/);
    assert.equal(rules.bannerStatusSentence([], "web_client"), "网站客户后台现在不显示横幅（没有上架的图）");
    assert.equal(rules.bannerStatusSentence([{ id: "x", imageUrl: "/images/x", published: true }], "web_client"), "网站客户后台现在显示 1 张横幅");
    const entry = roleFunctionGroups.admin.flatMap((g) => g.items).find((i) => i.href === "/admin/app-banners");
    assert.equal(entry?.label, "轮播图 / 横幅");
    assert.match(read("apps/web/src/modules/layout/WorkbenchFrame.tsx"), /"\/admin\/app-banners": "轮播图 \/ 横幅",/);
    // App 那边（/m）取图的代码没动：还是只调 /client/app-banners
    assert.match(read("apps/web/src/app/m/home-banner-data.ts"), /requestMobileApi<unknown>\("\/client\/app-banners"/);
    assert.doesNotMatch(read("apps/web/src/app/m/home-banner-data.ts"), /web-banners/);
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
