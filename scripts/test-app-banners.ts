/**
 * Double H App 首页轮播图（2026-12-13，首页轮播图第 63 轮）—— 不连库的那一半。
 * 连库的（真迁移、真 HTTP、真落盘、并发、审计）在 test-app-banners-db.ts。
 *
 *   B1 跳转清单：正好八个键、顺序固定；清单外的、网址、大小写不对、带空格的都不认
 *   B2 上传图片怎么收：JPG / PNG / WebP 按文件开头认、必须和声明的一样；GIF、文字、声明对不上、空的、超过 2MB 一律拒绝；正好 2MB 收
 *   B3 改一张怎么收：只认 published（真假值）和 linkTarget（清单里的键），只带上来的那一项；别的字段不看；一项没带拒绝
 *   B4 排序怎么收：要非空数组、不许重复、编号要是文字；删除要带编号
 *   （2026-12-22 第 104 轮加了投放位置和 /client/web-banners，这份跟着改了几处口径；网站横幅自己的检查在 test-web-banners.ts）
 *   B5 六个入口都注册了、只有这六个（第 104 轮起七个，多一个 /client/web-banners）；不登录 401；管理员入口员工 / 客户 / 代理 403，客户入口员工 / 管理员 / 代理 403，都还没碰库就挡回去；
 *      代理过不了统一闸，代理名下的客户能取图
 *   B6 接线：main.ts 注册了；四个改数据的入口归到「config」（不是「不推」）；谁传的那一列列进了「记账号的列」；
 *      体检清单 / 迁移 / 设计图三处逐列一致；迁移只建不删；排队锁登记进了加锁顺序检查
 *   B7 客户入口只给 imageUrl、linkTarget；管理员列表给齐上下架和跳转键；文件不写日志、删除不删文件
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";

// 这一项不许碰库：连接地址指到一个连不上的地方，谁去查库谁就报错
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
/** 去掉注释以后的代码 */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

let passed = 0, failed = 0;
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try { await fn(); passed++; console.log(`✅ ${name}`); }
  catch (e) { failed++; console.log(`❌ ${name}\n   ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 6).join("\n   ")}`); }
}

const MB2 = 2 * 1024 * 1024;
/** 造一段「文件开头像这种图」的内容，总长 size 个字节 */
function fakeImage(kind: "jpeg" | "png" | "webp" | "gif" | "text", size = 300): Buffer {
  const head: Record<typeof kind, Buffer> = {
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
    webp: Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]),
    gif: Buffer.from("GIF89a"),
    text: Buffer.from("hello, this is not an image at all\n"),
  };
  const out = Buffer.alloc(size, 0x41);
  head[kind].copy(out, 0);
  return out;
}
const b64 = (buf: Buffer) => buf.toString("base64");

async function main(): Promise<void> {
  const links = await import("../packages/shared-types/app-banner-links");
  const svc = await import("../apps/api/src/modules/app-banners/service");
  const { registerAppBannerRoutes } = await import("../apps/api/src/modules/app-banners/routes");
  const { topicForWrite } = await import("../apps/api/src/modules/realtime/topics");
  const { agentGateRejection } = await import("../apps/api/src/modules/core/agent-scope");
  const refs = await import("../apps/api/src/modules/admin/user-references");

  await check("B1 跳转清单正好九个键（不跳转、运单查询、中国仓库地址、收件地址、预报、客服消息、通知、账户，第 75 轮加尾货清仓）；清单外的一律不认", () => {
    assert.deepEqual([...links.APP_BANNER_LINK_TARGETS], ["none", "orders", "chinaWarehouse", "addresses", "prealert", "chat", "notifications", "account", "clearance", "sourcing"]);
    assert.equal(links.APP_BANNER_DEFAULT_LINK, "none");
    for (const k of links.APP_BANNER_LINK_TARGETS) assert.ok(links.isAppBannerLinkTarget(k));
    for (const bad of ["", "None", "ORDERS", " orders", "orders ", "bills", "recharge", "/m/orders", "https://evil.com", "http://a.b", "javascript:alert(1)", "//evil.com", 1, null, undefined, true, ["orders"], {}]) {
      assert.equal(links.isAppBannerLinkTarget(bad), false, `${JSON.stringify(bad)} 不该认`);
    }
  });

  await check("B2 上传：JPG / PNG / WebP 收；GIF、文字、声明对不上、空的、超过 2MB、读不出来的、类型不在名单里的一律拒绝；正好 2MB 收", () => {
    for (const [kind, mime] of [["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]] as const) {
      const r = svc.parseBannerImage({ image: { mime, base64: b64(fakeImage(kind)) } });
      assert.ok(!("error" in r) && r.mime === mime, `${kind} 应该收`);
    }
    const exact = svc.parseBannerImage({ image: { mime: "image/png", base64: b64(fakeImage("png", MB2)) } });
    assert.ok(!("error" in exact), "正好 2MB 应该收");
    const reject = (body: unknown, want: RegExp, label: string) => {
      const r = svc.parseBannerImage(body);
      assert.ok("error" in r, `${label} 没被拒绝`);
      assert.match((r as { error: string }).error, want, label);
    };
    reject({ image: { mime: "image/gif", base64: b64(fakeImage("gif")) } }, /只收 JPG、PNG、WebP/, "GIF");
    reject({ image: { mime: "image/png", base64: b64(fakeImage("gif")) } }, /对不上/, "GIF 说自己是 PNG");
    reject({ image: { mime: "image/png", base64: b64(fakeImage("text")) } }, /对不上/, "改了后缀的文本文件");
    reject({ image: { mime: "image/png", base64: b64(fakeImage("jpeg")) } }, /对不上/, "声明 PNG 实际 JPG");
    reject({ image: { mime: "image/webp", base64: b64(fakeImage("png")) } }, /对不上/, "声明 WebP 实际 PNG");
    reject({ image: { mime: "image/jpeg", base64: b64(fakeImage("jpeg", MB2 + 1)) } }, /2MB/, "超过 2MB 一个字节");
    reject({ image: { mime: "image/jpeg", base64: "" } }, /请选择/, "空内容");
    reject({ image: { mime: "image/jpeg" } }, /请选择/, "没内容");
    reject({}, /请选择/, "没 image");
    reject(null, /请选择/, "空请求");
    reject({ image: "abc" }, /请选择/, "image 不是对象");
    reject({ image: { mime: "image/jpeg", base64: `data:image/jpeg;base64,${b64(fakeImage("jpeg"))}` } }, /读不出来/, "带 data: 前缀");
    reject({ image: { mime: "image/jpeg", base64: "!!!!" } }, /读不出来/, "不是 base64");
    reject({ image: { mime: "image/jpeg", base64: b64(fakeImage("jpeg")).slice(0, -1) } }, /读不出来/, "长度不是 4 的倍数");
    for (const mime of ["image/jpg", "IMAGE/PNG", "image/bmp", "image/svg+xml", "text/plain", "", 1, null]) {
      reject({ image: { mime, base64: b64(fakeImage("jpeg")) } }, /只收 JPG、PNG、WebP/, `类型 ${JSON.stringify(mime)}`);
    }
    // 太短的「图」（只有几个字节）文件头认不全，也算对不上
    reject({ image: { mime: "image/jpeg", base64: b64(Buffer.from([0xff, 0xd8, 0xff, 0xe0])) } }, /对不上/, "四个字节的 JPG 头");
  });

  await check("B3 改一张：只认 published（真假值）和 linkTarget（清单里的键）；只带上来的那一项；别的字段不看；一项没带、编号没带拒绝", () => {
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", published: true }), { id: "b1", published: true });
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", published: false }), { id: "b1", published: false });
    assert.deepEqual(svc.parseBannerPatch({ id: "b1", linkTarget: "chat" }), { id: "b1", linkTarget: "chat" });
    assert.deepEqual(svc.parseBannerPatch({ id: " b1 ", published: true, linkTarget: "none" }), { id: "b1", published: true, linkTarget: "none" });
    // 塞进来的公司、图片地址、排序、删除时间一概不看
    assert.deepEqual(
      svc.parseBannerPatch({ id: "b1", published: true, companyId: "other", imagePath: "/images/x.png", sortOrder: 9, deletedAt: null, createdBy: "x" }),
      { id: "b1", published: true },
    );
    for (const bad of [
      { id: "b1" }, { id: "b1", companyId: "x" }, { published: true }, { id: "", published: true }, { id: "x".repeat(65), published: true }, { id: 1, published: true },
      { id: "b1", published: "true" }, { id: "b1", published: 1 }, { id: "b1", published: null },
      { id: "b1", linkTarget: "https://evil.com" }, { id: "b1", linkTarget: "/m/orders" }, { id: "b1", linkTarget: "bills" }, { id: "b1", linkTarget: "" }, { id: "b1", linkTarget: null },
      { id: "b1", published: true, linkTarget: "https://evil.com" }, null, undefined, "x", [],
    ]) assert.ok("error" in svc.parseBannerPatch(bad), `${JSON.stringify(bad)} 没被拒绝`);
    const url = svc.parseBannerPatch({ id: "b1", linkTarget: "https://evil.com" });
    assert.match((url as { error: string }).error, /不能填网址/);
  });

  await check("B4 排序：要非空数组、编号是文字、不许重复（重复的点名说）；删除要带编号", () => {
    assert.deepEqual(svc.parseBannerOrder({ ids: ["a", "b", "c"] }), { ids: ["a", "b", "c"], placement: "app" }, "没带投放位置 = App（第 104 轮）");
    assert.deepEqual(svc.parseBannerOrder({ ids: [" a ", "b"] }), { ids: ["a", "b"], placement: "app" });
    for (const bad of [{ ids: [] }, { ids: "a,b" }, { ids: ["a", 1] }, { ids: ["a", ""] }, { ids: [null] }, {}, null, { ids: Array.from({ length: 51 }, (_, i) => `x${i}`) }]) {
      assert.ok("error" in svc.parseBannerOrder(bad), `${JSON.stringify(bad)?.slice(0, 60)} 没被拒绝`);
    }
    const dup = svc.parseBannerOrder({ ids: ["a", "b", "a"] });
    assert.match((dup as { error: string }).error, /重复/);
    assert.match((svc.parseBannerOrder({ ids: ["a", " a"] }) as { error: string }).error, /重复/, "去掉空格后重复也算");
    assert.deepEqual(svc.parseBannerIdOnly({ id: "b1" }), { id: "b1" });
    for (const bad of [{}, { id: "" }, { id: 1 }, null]) assert.ok("error" in svc.parseBannerIdOnly(bad));
  });

  const routes = new Map<string, (req: HttpRequest, res: HttpResponse) => Promise<void> | void>();
  const fake = {
    get: (p: string, h: any) => routes.set(`GET ${p}`, h),
    post: (p: string, h: any) => routes.set(`POST ${p}`, h),
    delete: (p: string, h: any) => routes.set(`DELETE ${p}`, h),
  } as unknown as MinimalHttpApp;
  registerAppBannerRoutes(fake);
  const ADMIN_KEYS = ["GET /admin/app-banners/list", "POST /admin/app-banners/delete", "POST /admin/app-banners/reorder", "POST /admin/app-banners/update", "POST /admin/app-banners/upload"];
  const CLIENT_KEY = "GET /client/app-banners";
  const WEB_CLIENT_KEY = "GET /client/web-banners";
  async function call(key: string, auth: unknown, body: unknown): Promise<{ status: number; out: any }> {
    let status = 0; let out: any;
    const res: any = { status(s: number) { status = s; return res; }, json(p: unknown) { out = p; } };
    const [method, p] = key.split(" ");
    await routes.get(key)!({ method, path: p, query: {}, headers: {}, body, auth } as unknown as HttpRequest, res);
    return { status, out };
  }

  await check("B5 七个入口（第 104 轮加 /client/web-banners）、只有这七个；不登录 401；管理员入口员工 / 客户 / 代理 403、客户入口员工 / 管理员 / 代理 403，都没碰库；请求不合格 400 也没碰库", async () => {
    assert.deepEqual([...routes.keys()].sort(), [...ADMIN_KEYS, CLIENT_KEY, WEB_CLIENT_KEY].sort());
    const bodies: Record<string, unknown> = {
      "POST /admin/app-banners/upload": { image: { mime: "image/png", base64: b64(fakeImage("png")) } },
      "POST /admin/app-banners/update": { id: "b1", published: true },
      "POST /admin/app-banners/reorder": { ids: ["b1"] },
      "POST /admin/app-banners/delete": { id: "b1" },
    };
    const who = (role: string) => ({ userId: "u1", companyId: "c1", role, userName: "x", agentId: role === "agent" ? "ag" : null });
    for (const key of [...ADMIN_KEYS, CLIENT_KEY]) {
      const anon = await call(key, undefined, bodies[key]);
      assert.deepEqual([anon.status, anon.out.code], [401, "UNAUTHORIZED"], key);
      const denied = key === CLIENT_KEY ? ["staff", "admin", "agent"] : ["staff", "client", "agent"];
      for (const role of denied) {
        const r = await call(key, who(role), bodies[key]);
        assert.deepEqual([r.status, r.out.code], [403, "FORBIDDEN"], `${role} ${key}`);
        assert.equal(r.out.data, undefined);
      }
      const p = key.split(" ")[1];
      assert.ok(agentGateRejection({ role: "agent", agentId: "ag" }, p), `代理本人能碰 ${p}`);
    }
    assert.equal(agentGateRejection({ role: "client", agentId: "ag" }, "/client/app-banners"), null, "代理名下的客户被统一闸挡在取图外面");
    const admin = who("admin");
    for (const [key, body] of [
      ["POST /admin/app-banners/upload", { image: { mime: "image/gif", base64: b64(fakeImage("gif")) } }],
      ["POST /admin/app-banners/update", { id: "b1", linkTarget: "https://evil.com" }],
      ["POST /admin/app-banners/reorder", { ids: ["a", "a"] }],
      ["POST /admin/app-banners/delete", {}],
    ] as const) {
      const r = await call(key, admin, body);
      assert.deepEqual([r.status, r.out.code], [400, "VALIDATION_ERROR"], key);
    }
  });

  await check("B6 接线：main.ts 注册了；四个改数据的入口归「config」（别人看得到变化，不进「不推」）；谁传的列进了清单；体检清单 / 迁移 / 设计图逐列一致；迁移只建不删；排队锁登记了", () => {
    const main = code("apps/api/src/main.ts");
    assert.match(main, /import \{ registerAppBannerRoutes \} from "\.\/modules\/app-banners\/routes";/);
    assert.equal((main.match(/registerAppBannerRoutes\(app\);/g) ?? []).length, 1);
    for (const key of ADMIN_KEYS.filter((k) => k.startsWith("POST "))) assert.equal(topicForWrite(key.split(" ")[1]), "config", key);
    assert.ok(refs.USER_REFERENCE_COLUMNS.some(([t, c]) => t === "app_banners" && c === "created_by"));

    const sql = read("apps/api/prisma/migrations/20261213_app_banners/migration.sql");
    const tables = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "(\w+)" \(([\s\S]*?)\n\);/g)];
    assert.deepEqual(tables.map((t) => t[1]), ["app_banners"]);
    const cols = [...tables[0][2].matchAll(/^\s+"(\w+)" [A-Z]/gm)].map((m) => m[1]);
    assert.deepEqual(cols, ["id", "company_id", "image_path", "sort_order", "published", "link_target", "created_by", "created_at", "updated_at", "deleted_at"]);
    const drift = read("scripts/check-schema-drift.sql");
    // 第 104 轮 20261228_app_banner_placement 在末尾加了 placement 一列
    assert.deepEqual([...drift.matchAll(/\('app_banners','(\w+)'\)/g)].map((m) => m[1]), [...cols, "placement"], "体检清单跟迁移对不上");
    assert.match(drift, /共 77 张表 \/ 918 个字段/);
    const schema = read("apps/api/prisma/schema.prisma");
    const body = schema.match(/^model AppBanner \{([\s\S]*?)^\}/m)?.[1] ?? "";
    assert.match(body, /@@map\("app_banners"\)/);
    const want = body.split("\n").map((l) => l.match(/^\s+(\w+)\s+(String|Boolean|DateTime|Int)\??\s*(.*)$/)).filter(Boolean)
      .map((m) => m![3].match(/@map\("(\w+)"\)/)?.[1] ?? m![1]);
    assert.deepEqual(want, [...cols, "placement"], "设计图的列跟迁移对不上");
    assert.match(body, /published\s+Boolean\s+@default\(false\)/);
    assert.match(body, /linkTarget\s+String\s+@default\("none"\)/);
    assert.match(sql, /"published" BOOLEAN NOT NULL DEFAULT false/);
    assert.match(sql, /"link_target" TEXT NOT NULL DEFAULT 'none'/);
    assert.match(sql, /^CREATE INDEX IF NOT EXISTS "app_banners_company_id_sort_order_idx" ON "app_banners"\("company_id", "sort_order"\);$/m);
    const bare = sql.replace(/--.*$/gm, "");
    assert.ok(!/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER|INSERT|REFERENCES)\b/i.test(bare), "迁移里有建表建索引以外的语句");
    assert.equal((bare.match(/CREATE TABLE/g) ?? []).length, 1);
    // 迁移目录排在手机推送那份后面
    const dirs = fs.readdirSync(path.join(ROOT, "apps/api/prisma/migrations")).filter((d) => /^\d/.test(d)).sort();
    assert.ok(dirs.indexOf("20261213_app_banners") > dirs.indexOf("20261212_push_devices"));
    // 排队锁：登记进加锁顺序检查；函数体里真有那把锁、编号全仓只这一处
    assert.match(read("scripts/test-lock-order.ts"), /^\s+lockAppBanners: \["advisory_app_banners"\],$/m);
    const service = code("apps/api/src/modules/app-banners/service.ts");
    assert.match(service, /pg_advisory_xact_lock\(83100, hashtext\(\$\{companyId\}\)\)/);
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".ts") ? [path.join(d, e.name)] : []);
    const users = walk(path.join(ROOT, "apps/api/src")).filter((f) => /\b83100\b/.test(fs.readFileSync(f, "utf8")));
    assert.deepEqual(users.map((f) => path.relative(ROOT, f)), ["apps/api/src/modules/app-banners/service.ts"]);
    // 四个改数据的事务第一句都是这把锁
    const txs = service.split("$transaction(").slice(1);
    assert.equal(txs.length, 4);
    for (const t of txs) assert.match(t.trimStart(), /^async \(tx: Tx\) => \{\s+await lockAppBanners\(tx, actor\.companyId\);/);
  });

  await check("B7 客户入口只给 imageUrl、linkTarget；管理员列表带上下架和跳转键；公司只从登录信息取；不写日志；删除不删文件；不用 /admin/app-banners 本身当接口", () => {
    const service = code("apps/api/src/modules/app-banners/service.ts");
    const routesSrc = code("apps/api/src/modules/app-banners/routes.ts");
    const client = service.slice(service.indexOf("export async function listClientBanners"));
    assert.match(client, /select: \{ imagePath: true, linkTarget: true \}/);
    assert.match(client, /where: \{ companyId, deletedAt: null, published: true, placement: "app" \}/, "App 取图只出 App 图（第 104 轮）");
    assert.match(client, /out\.push\(\{ imageUrl, linkTarget: safeLink\(r\.linkTarget\) \}\)/);
    assert.match(service, /export interface ClientAppBanner \{\s+imageUrl: string;\s+linkTarget: AppBannerLinkTarget;\s+\}/);
    for (const k of ["published", "linkTarget", "sortOrder", "imageUrl", "id"]) assert.match(service.slice(service.indexOf("export interface AdminAppBanner"), service.indexOf("export interface ClientAppBanner")), new RegExp(`\\b${k}:`));
    // 公司只从登录信息里取
    assert.ok(!/req\.(body|query)[^\n]*companyId/.test(routesSrc), "入口读了请求里的公司");
    assert.equal((routesSrc.match(/auth\.companyId/g) ?? []).length, 7);
    // 不写日志；删除不删文件（deleteImageFile 只在「上传失败把刚落盘的删掉」那一处）
    for (const src of [service, routesSrc]) assert.ok(!/\b(logger|console)\./.test(src));
    assert.equal((service.match(/deleteImageFile\(/g) ?? []).length, 1);
    const del = service.slice(service.indexOf("export async function deleteBanner"), service.indexOf("export async function listClientBanners"));
    assert.ok(del.length > 100, "没切到删除那段");
    assert.ok(!/deleteImageFile|\.delete\(|deleteMany/.test(del), "删除去删了行或文件");
    assert.match(del, /data: \{ deletedAt: new Date\(\) \}/);
    for (const key of ADMIN_KEYS) assert.notEqual(key.split(" ")[1], "/admin/app-banners");
  });

  console.log(`\n通过 ${passed}，失败 ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
