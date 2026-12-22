/**
 * 网站客户后台首页横幅（2026-12-22，第 104 轮）—— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件 + 真落盘。
 * 不连库的那一半在 test-web-banners.ts；App 轮播图原来的连库检查在 test-app-banners-db.ts。
 *
 * 临时建一个空库（db push 刷结构 → 去掉 placement 列 = 上线前的样子、先放两张老图 → 新迁移连跑两遍），跑完整库删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。
 *
 *   M  迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报；老图全部变成 app；CHECK 挡住别的值
 *   P1 上传带 web_client：默认下架、跳转 web_none、排序从 1 起（不接在 App 图后面）；不带位置的照旧是 App 图
 *   P2 /client/app-banners 只出 App 图（字段只有 imageUrl、linkTarget）；/client/web-banners 只出网站图、顺序对；别家公司的拿不到
 *   P3 代理名下的客户：/client/web-banners 一律空列表（有上架的网站图也一样），/client/app-banners 照旧；
 *      员工、管理员、代理 403，没登录 401；客户被改归代理当场生效
 *   P4 跳转校验：网站图选 App 键、App 图选网站键都拒；换投放位置时原跳转不属于新位置拒绝、表不变（中文原因）；
 *      同时重选跳转就能换，排到新位置最后；审计记下投放位置变化
 *   P5 张数、排序按位置各算各的：App 5 张 + 网站 5 张都能传，第 6 张拒；网站满了不能把 App 图换过来；
 *      排网站的顺序不动 App 的；把 App 图混进网站顺序拒绝
 *
 * 用法：npm run test:web-banners-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_wbanner_co";
const OTHER_CO = "zz_wbanner_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261228_app_banner_placement/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const MISMATCH = "跳转和投放位置对不上：App 首页的图只能选 App 里的页面，网站客户后台的图只能选网站客户后台的页面。换投放位置时请同时重选跳转（选「不跳转」也行）";

let failures = 0;
let passes = 0;
async function test(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); passes++; console.log(`  ✅ ${label}`); }
  catch (e) { failures++; console.log(`  ❌ ${label}\n     ${(e instanceof Error ? e.stack ?? e.message : String(e)).split("\n").slice(0, 12).join("\n     ")}`); }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function runPrisma(args: string[], dbUrl: string): { code: number; out: string } {
  try {
    const out = execFileSync("npx", ["prisma", ...args], { cwd: ROOT, env: { ...process.env, DATABASE_URL: dbUrl }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { code: 0, out };
  } catch (e: any) {
    return { code: typeof e.status === "number" ? e.status : 1, out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

let seq = 0;
function png(): { image: { mime: string; base64: string } } {
  const out = Buffer.alloc(400, 0x41 + (seq++ % 26));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]).copy(out, 0);
  out.writeUInt32BE(seq, 396);
  return { image: { mime: "image/png", base64: out.toString("base64") } };
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!url) { console.log("⚠️ 跳过：没有 DATABASE_URL（CI 没有数据库）—— 这一项等于没测"); return; }
  if (process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1") {
    console.log("⚠️ 跳过：怕连到生产库不跑（确认是测试库再设 AGENT_PORTAL_TEST_ALLOW_DB=1）—— 这一项等于没测");
    return;
  }
  const base = new URL(url);
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(base.hostname)) {
    console.log("⚠️ 跳过：这一项要临时建库，只在本机 / CI 的一次性库上跑 —— 这一项等于没测");
    return;
  }

  const tmpName = `zz_tmp_wbanner_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-wbanner-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：去掉这份迁移加的列（约束 db push 本来就不建），放两张老图
    await raw.$executeRawUnsafe(`ALTER TABLE "app_banners" DROP COLUMN "placement"`);
    await raw.$executeRawUnsafe(`INSERT INTO "app_banners" ("id","company_id","image_path","sort_order","published","link_target","created_by","updated_at")
      VALUES ('zz_old1','${CO}','/images/old1.png',1,true,'chat','zz_wb_admin',NOW()), ('zz_old2','${CO}','/images/old2.png',2,false,'none','zz_wb_admin',NOW())`);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerAppBannerRoutes } = await import("../apps/api/src/modules/app-banners/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const db = prisma as any;

    const PORT = await freePort();
    const app = createApp();
    registerAppBannerRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    const hashes = new Map<string, string>();
    const AGENT_ID = "zz_wbanner_agent";
    await db.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      await db.user.create({ data: { id, companyId, role, name: `名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id), agentId } });
    };
    const ADMIN = "zz_wb_admin", STAFF = "zz_wb_staff", AGENT = "zz_wb_agentuser", C1 = "ZZWBC1", AC = "ZZWBAC", ADMIN_X = "zz_wb_admin_x", CX = "ZZWBCX";
    await mkUser(ADMIN, "admin");
    await mkUser(STAFF, "staff");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    await mkUser(C1, "client");
    await mkUser(AC, "client", CO, AGENT_ID);
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(CX, "client", OTHER_CO);
    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, body: JSON.parse(await r.text()) as Row };
    }
    const must = async (method: "GET" | "POST", p: string, who: string, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p} 应该 200，实际 ${r.status}：${r.body?.message}`);
      return r.body.data;
    };
    const LIST = "/admin/app-banners/list", UPLOAD = "/admin/app-banners/upload", UPDATE = "/admin/app-banners/update";
    const REORDER = "/admin/app-banners/reorder", APP = "/client/app-banners", WEB = "/client/web-banners";
    const list = async (placement?: string, who = ADMIN) => (await must("GET", LIST, who)).items.filter((i: Row) => !placement || i.placement === placement);
    const snapshot = async () => JSON.stringify(await db.appBanner.findMany({ orderBy: { id: "asc" } }));

    console.log("\n【迁移文件】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；体检不报；老图全是 app；CHECK 只认 app / web_client", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const old = await raw.$queryRawUnsafe<Row[]>(`SELECT id, placement, link_target, sort_order FROM app_banners ORDER BY id`);
      assert.deepEqual(old.map((r) => [r.id, r.placement, r.link_target, r.sort_order]), [["zz_old1", "app", "chat", 1], ["zz_old2", "app", "none", 2]], "老图要原样、投放位置是 app");
      const checks = await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conrelid = 'app_banners'::regclass AND contype = 'c'`);
      assert.deepEqual(checks.map((c) => c.n), ["app_banners_placement_check"]);
      await assert.rejects(raw.$executeRawUnsafe(`UPDATE app_banners SET placement = 'web' WHERE id = 'zz_old1'`), /app_banners_placement_check/);
      await assert.rejects(raw.$executeRawUnsafe(`UPDATE app_banners SET placement = NULL WHERE id = 'zz_old1'`), /null/i);
      const col = await raw.$queryRawUnsafe<Row[]>(`SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'app_banners' AND column_name = 'placement'`);
      assert.deepEqual([col[0].is_nullable, col[0].column_default], ["NO", "'app'::text"]);
    });

    console.log("\n【上传 / 取图】");
    const web: string[] = [];
    await test("P1 上传带 web_client：默认下架、跳转 web_none、排序从 1 起；不带位置的是 App 图、接在老图后面", async () => {
      for (let i = 0; i < 2; i++) {
        const item = (await must("POST", UPLOAD, ADMIN, { ...png(), placement: "web_client" })).item;
        assert.deepEqual([item.placement, item.published, item.linkTarget, item.sortOrder], ["web_client", false, "web_none", i + 1]);
        web.push(item.id);
      }
      const a = (await must("POST", UPLOAD, ADMIN, png())).item;
      assert.deepEqual([a.placement, a.linkTarget, a.sortOrder], ["app", "none", 3]);
      assert.deepEqual((await list("web_client")).map((i: Row) => i.id), web);
      assert.deepEqual((await list("app")).map((i: Row) => i.id), ["zz_old1", "zz_old2", a.id]);
      const bad = await http("POST", UPLOAD, ADMIN, { ...png(), placement: "web" });
      assert.deepEqual([bad.status, bad.body.message], [400, "投放位置只能是 App 首页或网站客户后台"]);
    });

    await test("P2 /client/app-banners 只出 App 图（只有 imageUrl、linkTarget）；/client/web-banners 只出网站上架图、顺序对；别家公司拿不到", async () => {
      await must("POST", UPDATE, ADMIN, { id: web[0], published: true, linkTarget: "web_my_clearance" });
      await must("POST", UPDATE, ADMIN, { id: web[1], published: true });
      const appItems = (await must("GET", APP, C1)).items;
      assert.deepEqual(appItems, [{ imageUrl: "/images/old1.png", linkTarget: "chat" }], "App 只看到上架的 App 图（网站图不出现）");
      const webItems = (await must("GET", WEB, C1)).items;
      assert.equal(webItems.length, 2);
      for (const it of webItems) assert.deepEqual(Object.keys(it).sort(), ["imageUrl", "linkTarget"]);
      assert.deepEqual(webItems.map((i: Row) => i.linkTarget), ["web_my_clearance", "web_none"]);
      assert.ok(!webItems.some((i: Row) => i.imageUrl === "/images/old1.png"), "网站不该出 App 图");
      assert.deepEqual((await must("GET", WEB, CX)).items, [], "别家公司拿不到");
      assert.deepEqual((await must("GET", APP, CX)).items, []);
    });

    await test("P3 代理名下的客户：网站横幅空列表、App 照旧；员工 / 管理员 / 代理 403，没登录 401；改归代理当场生效", async () => {
      assert.deepEqual((await must("GET", WEB, AC)).items, [], "代理名下的客户不能看到网站横幅");
      assert.deepEqual((await must("GET", APP, AC)).items, [{ imageUrl: "/images/old1.png", linkTarget: "chat" }], "App 取图对代理客户照旧");
      for (const who of [STAFF, ADMIN, AGENT]) {
        const r = await http("GET", WEB, who);
        assert.equal(r.status, 403, who);
        assert.equal(r.body.data, undefined);
      }
      assert.equal((await http("GET", WEB, null)).status, 401);
      // 客户被改归代理后当场生效（登录检查每次从库里现读 agentId）
      await db.user.update({ where: { id: C1 }, data: { agentId: AGENT_ID } });
      assert.deepEqual((await must("GET", WEB, C1)).items, []);
      await db.user.update({ where: { id: C1 }, data: { agentId: null } });
      assert.equal((await must("GET", WEB, C1)).items.length, 2);
    });

    console.log("\n【跳转和投放位置】");
    await test("P4 网站图选 App 键、App 图选网站键都拒；换位置原跳转不对拒绝且表不变；同时重选能换、排到最后；审计记下", async () => {
      const before = await snapshot();
      for (const [id, body] of [
        [web[0], { linkTarget: "clearance" }],
        ["zz_old1", { linkTarget: "web_bills" }],
        [web[0], { placement: "app" }],
        ["zz_old1", { placement: "web_client" }],
        [web[0], { placement: "app", linkTarget: "web_none" }],
        ["zz_old1", { placement: "web_client", linkTarget: "chat" }],
      ] as const) {
        const r = await http("POST", UPDATE, ADMIN, { id, ...body });
        assert.deepEqual([r.status, r.body.message], [400, MISMATCH], `${id} ${JSON.stringify(body)}`);
      }
      assert.equal(await snapshot(), before, "被拒的不许改库");
      // 网站第 2 张（web_none）同时重选 App 的 none 换到 App：排到 App 最后
      const moved = (await must("POST", UPDATE, ADMIN, { id: web[1], placement: "app", linkTarget: "none" })).item;
      assert.deepEqual([moved.placement, moved.linkTarget, moved.sortOrder, moved.published], ["app", "none", 4, true]);
      assert.equal((await must("GET", APP, C1)).items.length, 2, "换过来的上架图出现在 App 里");
      assert.equal((await must("GET", WEB, C1)).items.length, 1, "网站里不再有它");
      const audit = await db.auditLog.findFirst({ where: { resourceType: "AppBanner", resourceId: web[1], action: "UPDATE" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      assert.match(audit.remark, /^改网站客户后台横幅：.*投放位置从 web_client 改成 app/);
      assert.equal(JSON.parse(audit.beforeJson).placement, "web_client");
      assert.equal(JSON.parse(audit.afterJson).placement, "app");
      // 换回去：重选网站的键
      const back = (await must("POST", UPDATE, ADMIN, { id: web[1], placement: "web_client", linkTarget: "web_chat" })).item;
      assert.deepEqual([back.placement, back.linkTarget, back.sortOrder], ["web_client", "web_chat", 2]);
      const creates = await db.auditLog.findMany({ where: { resourceType: "AppBanner", action: "CREATE", resourceId: { in: web } } });
      assert.ok(creates.every((a: Row) => a.remark === "上传网站客户后台横幅" && JSON.parse(a.afterJson).placement === "web_client"));
    });

    console.log("\n【张数和顺序各算各的】");
    await test("P5 App 5 张 + 网站 5 张都能传；第 6 张拒；网站满了不能把 App 图换过来；排网站不动 App；混进 App 图拒绝", async () => {
      while ((await list("app")).length < 5) await must("POST", UPLOAD, ADMIN, png());
      while ((await list("web_client")).length < 5) await must("POST", UPLOAD, ADMIN, { ...png(), placement: "web_client" });
      const six = await http("POST", UPLOAD, ADMIN, { ...png(), placement: "web_client" });
      assert.deepEqual([six.status, six.body.message], [400, "最多 5 张"]);
      const sixApp = await http("POST", UPLOAD, ADMIN, png());
      assert.deepEqual([sixApp.status, sixApp.body.message], [400, "最多 5 张"]);
      const full = await http("POST", UPDATE, ADMIN, { id: "zz_old2", placement: "web_client", linkTarget: "web_none" });
      assert.equal(full.status, 400);
      assert.match(full.body.message, /「网站客户后台」已经有 5 张了/);
      const appOrder = (await list("app")).map((i: Row) => i.id);
      const webOrder = (await list("web_client")).map((i: Row) => i.id);
      const reversed = webOrder.slice().reverse();
      const after = (await must("POST", REORDER, ADMIN, { ids: reversed, placement: "web_client" })).items;
      assert.deepEqual(after.filter((i: Row) => i.placement === "web_client").map((i: Row) => i.id), reversed);
      assert.deepEqual(after.filter((i: Row) => i.placement === "app").map((i: Row) => i.id), appOrder, "App 顺序不该动");
      assert.deepEqual(after.filter((i: Row) => i.placement === "web_client").map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5]);
      for (const body of [
        { ids: reversed, placement: "app" },
        { ids: reversed },
        { ids: [...reversed.slice(1), appOrder[0]], placement: "web_client" },
        { ids: [...reversed, appOrder[0]], placement: "web_client" },
      ]) {
        const r = await http("POST", REORDER, ADMIN, body);
        assert.equal(r.status, 400, JSON.stringify(body).slice(0, 80));
      }
      const reorderAudit = await db.auditLog.findFirst({ where: { resourceType: "AppBanner", action: "REORDER" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
      assert.equal(reorderAudit.remark, "调整网站客户后台横幅顺序");
      assert.equal(JSON.parse(reorderAudit.afterJson).placement, "web_client");
      // 别家公司的管理员看不到、动不了
      assert.deepEqual(await list(undefined, ADMIN_X), []);
      const x = await http("POST", UPDATE, ADMIN_X, { id: web[0], published: false });
      assert.equal(x.status, 404);
      assert.ok(!logLines.some((l) => l.includes("unhandled error")), `出过服务器错误：${logLines.filter((l) => l.includes("unhandled error")).slice(0, 2).join(" | ").slice(0, 300)}`);
    });

    await prisma.$disconnect();
  } finally {
    Object.assign(console, origConsole);
    await raw.$disconnect();
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${tmpName}" WITH (FORCE)`);
    await admin.$disconnect();
    rmSync(imagesDir, { recursive: true, force: true });
  }

  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
