/**
 * Double H App 首页轮播图（2026-12-13，首页轮播图第 63 轮）—— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件 + 真落盘。
 * 不连库的那一半在 test-app-banners.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的表 = 上线前的样子 → 迁移连跑两遍），跑完整库删掉；图片落到临时目录，跑完删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。走真 HTTP（server.ts 的登录解析、封号检查、代理统一闸、全局出错处理、/images 读图都在路上）。
 *
 * 盯（编号对应任务文件里的验证条目）：
 *   M  迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、索引对、只多出这一张表
 *   V1 传 JPG / PNG / WebP 都成功，按上传顺序排最后、默认下架、不跳转；图片地址读得出原图
 *   V2 GIF、改了后缀的文本、声明 PNG 实际 JPG、超过 2MB、空内容都拒，表里不多行、磁盘上不多文件；满 5 张第 6 张拒（「最多 5 张」），删一张能再传；
 *      还差 1 张时 6 个人同时传只进一张、没进的文件都删掉
 *   V3 只改上下架时跳转不变、只改跳转时上下架不变；清单外的、网址被拒
 *   V4 正确的新顺序生效；少一张、多一张、重复、混进别家公司的、混进删掉的都拒，顺序不变
 *   V5 删后管理员列表和客户取图都没有，记录和文件都在；再删不报错；删别家公司的回找不到
 *   V6 没登录、员工、客户、代理调管理员入口都拒；管理员塞别家公司编号无效；没登录、员工、管理员、代理调客户入口拒；封号客户当没登录
 *   V7 客户只拿到本公司上架没删的、顺序对、每张只有 imageUrl 和 linkTarget；一张都没有回空列表；别家公司的拿不到
 *   V8 每个真改了数据的操作在审计表里各一条、内容对；被拒的、没改动的不写
 *
 * 用法：npm run test:app-banners-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_banner_co";
const OTHER_CO = "zz_banner_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261213_app_banners/migration.sql");
/** 第 104 轮给 app_banners 加 placement 的那份（建完表接着跑，库才跟 schema.prisma 对得上；它自己的检查在 test-web-banners-db.ts） */
const MIGRATION_R104 = path.join(ROOT, "apps/api/prisma/migrations/20261227_app_banner_placement/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const MB2 = 2 * 1024 * 1024;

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
/** 造一段「文件开头像这种图」的内容（每张都不一样，好核对读回来的是不是原图） */
function fakeImage(kind: "jpeg" | "png" | "webp" | "gif" | "text", size = 400): Buffer {
  const head: Record<typeof kind, Buffer> = {
    jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]),
    png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
    webp: Buffer.concat([Buffer.from("RIFF"), Buffer.from([0x24, 0, 0, 0]), Buffer.from("WEBPVP8 ")]),
    gif: Buffer.from("GIF89a"),
    text: Buffer.from("hello, this is not an image at all\n"),
  };
  const out = Buffer.alloc(size, 0x41 + (seq++ % 26));
  head[kind].copy(out, 0);
  out.writeUInt32BE(seq, size - 4);
  return out;
}
const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" } as const;
const imageBody = (kind: "jpeg" | "png" | "webp", buf = fakeImage(kind)) => ({ image: { mime: MIME[kind], base64: buf.toString("base64") } });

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

  const tmpName = `zz_tmp_banner_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-banner-images-"));

  // 后台日志接下来（logger 走 console），最后查有没有服务器错误
  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的那张表
    await raw.$executeRawUnsafe(`DROP TABLE "app_banners"`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION_R104], tmpUrl));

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

    /* ---------- 基础数据 ---------- */
    const hashes = new Map<string, string>();
    const AGENT_ID = "zz_banner_agent";
    await db.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      await db.user.create({ data: { id, companyId, role, name: `名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id), agentId } });
    };
    const ADMIN = "zz_banner_admin", ADMIN2 = "zz_banner_admin2", STAFF = "zz_banner_staff", AGENT = "zz_banner_agentuser";
    const C1 = "ZZBANNERC1", AC = "ZZBANNERAC", BANNED = "ZZBANNERBAN", ADMIN_X = "zz_banner_admin_x", CX = "ZZBANNERCX";
    await mkUser(ADMIN, "admin");
    await mkUser(ADMIN2, "admin");
    await mkUser(STAFF, "staff");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    await mkUser(C1, "client");
    await mkUser(AC, "client", CO, AGENT_ID);
    await mkUser(BANNED, "client");
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(CX, "client", OTHER_CO);
    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: JSON.parse(text) as Row };
    }
    const must = async (method: "GET" | "POST", p: string, who: string, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p} 应该 200，实际 ${r.status}：${r.body?.message}`);
      assert.equal(r.body.code, "OK");
      return r.body.data;
    };
    const LIST = "/admin/app-banners/list", UPLOAD = "/admin/app-banners/upload", UPDATE = "/admin/app-banners/update";
    const REORDER = "/admin/app-banners/reorder", DELETE = "/admin/app-banners/delete", CLIENT = "/client/app-banners";
    const files = () => readdirSync(imagesDir).sort();
    const rowCount = () => db.appBanner.count();
    const audits = (where: Row = {}) => db.auditLog.findMany({ where: { resourceType: "AppBanner", ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const listIds = async (who = ADMIN) => (await must("GET", LIST, who)).items.map((i: Row) => i.id);

    /* ==================== 迁移 ==================== */
    console.log("\n【迁移文件】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；索引对；只多出 app_banners 一张表；迁移里只建不删", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const idx = await raw.$queryRawUnsafe<Row[]>(`SELECT indexname::text AS n FROM pg_indexes WHERE tablename = 'app_banners' ORDER BY 1`);
      assert.deepEqual(idx.map((i) => i.n), ["app_banners_company_id_sort_order_idx", "app_banners_pkey"]);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), ["app_banners"]);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\b(DROP|TRUNCATE|DELETE|UPDATE|ALTER|INSERT)\b/i.test(sql), "迁移里有建表建索引以外的语句");
    });

    /* ==================== V1 上传 ==================== */
    console.log("\n【上传】");
    const originals = new Map<string, Buffer>();
    const ids: string[] = [];
    await test("V1 传 JPG、PNG、WebP 都成功；按上传顺序排最后；默认下架、不跳转；图片地址读得出原图、类型对", async () => {
      for (const kind of ["jpeg", "png", "webp"] as const) {
        const buf = fakeImage(kind, 5000);
        const item = (await must("POST", UPLOAD, ADMIN, imageBody(kind, buf))).item;
        assert.equal(item.published, false);
        assert.equal(item.linkTarget, "none");
        assert.equal(item.createdBy, ADMIN);
        assert.match(item.imageUrl, /^\/images\/app_banner_[0-9a-f]{12}\.(jpg|png|webp)$/);
        originals.set(item.id, buf);
        ids.push(item.id);
        const list = (await must("GET", LIST, ADMIN)).items;
        assert.equal(list[list.length - 1].id, item.id, "新图没排在最后");
      }
      const list = (await must("GET", LIST, ADMIN)).items;
      assert.deepEqual(list.map((i: Row) => i.id), ids);
      assert.deepEqual(list.map((i: Row) => i.sortOrder), [1, 2, 3]);
      assert.deepEqual(Object.keys(list[0]).sort(), ["createdAt", "createdBy", "id", "imageUrl", "linkTarget", "placement", "published", "sortOrder", "updatedAt"]);
      assert.ok(list.every((i: Row) => i.placement === "app"), "没带投放位置传的都是 App 图（第 104 轮）");
      const exts = { jpeg: ".jpg", png: ".png", webp: ".webp" };
      for (const [i, kind] of (["jpeg", "png", "webp"] as const).entries()) {
        assert.ok(list[i].imageUrl.endsWith(exts[kind]));
        const r = await fetch(`${API}${list[i].imageUrl}`);
        assert.equal(r.status, 200);
        assert.equal(r.headers.get("content-type"), MIME[kind]);
        assert.ok(Buffer.from(await r.arrayBuffer()).equals(originals.get(list[i].id)!), `${kind} 读回来的不是原图`);
      }
      assert.equal(files().length, 3);
    });

    await test("V2 GIF、改了后缀的文本文件、声明 PNG 实际 JPG、超过 2MB、空内容：都 400，表里不多一条、磁盘上不多文件", async () => {
      const rowsBefore = await rowCount();
      const filesBefore = files();
      const auditBefore = (await audits()).length;
      const cases: Array<[string, unknown, RegExp]> = [
        ["GIF", { image: { mime: "image/gif", base64: fakeImage("gif").toString("base64") } }, /只收 JPG、PNG、WebP/],
        ["GIF 声明成 PNG", { image: { mime: "image/png", base64: fakeImage("gif").toString("base64") } }, /对不上/],
        ["改了后缀的文本文件", { image: { mime: "image/png", base64: fakeImage("text").toString("base64") } }, /对不上/],
        ["声明 PNG 实际 JPG", { image: { mime: "image/png", base64: fakeImage("jpeg").toString("base64") } }, /对不上/],
        ["超过 2MB", imageBody("jpeg", fakeImage("jpeg", MB2 + 1)), /2MB/],
        ["空内容", { image: { mime: "image/jpeg", base64: "" } }, /请选择/],
        ["没带图", {}, /请选择/],
      ];
      for (const [label, body, msg] of cases) {
        const r = await http("POST", UPLOAD, ADMIN, body);
        assert.equal(r.status, 400, label);
        assert.match(r.body.message, msg, label);
      }
      assert.equal(await rowCount(), rowsBefore);
      assert.deepEqual(files(), filesBefore);
      assert.equal((await audits()).length, auditBefore, "被拒的写了审计");
    });

    await test("V2 正好 2MB 收；满 5 张时第 6 张回「最多 5 张」且表、磁盘都不多；删掉一张后能再传", async () => {
      const exact = (await must("POST", UPLOAD, ADMIN, imageBody("png", fakeImage("png", MB2)))).item;
      ids.push(exact.id);
      const fifth = (await must("POST", UPLOAD, ADMIN, imageBody("jpeg"))).item;
      ids.push(fifth.id);
      assert.deepEqual(await listIds(), ids);
      const rowsBefore = await rowCount();
      const filesBefore = files();
      const r = await http("POST", UPLOAD, ADMIN, imageBody("jpeg"));
      assert.equal(r.status, 400);
      assert.equal(r.body.message, "最多 5 张");
      // 另一位管理员也一样
      assert.equal((await http("POST", UPLOAD, ADMIN2, imageBody("webp"))).body.message, "最多 5 张");
      assert.equal(await rowCount(), rowsBefore);
      assert.deepEqual(files(), filesBefore);
      await must("POST", DELETE, ADMIN, { id: fifth.id });
      ids.pop();
      const again = (await must("POST", UPLOAD, ADMIN, imageBody("webp"))).item;
      ids.push(again.id);
      assert.deepEqual(await listIds(), ids);
      assert.equal((await must("GET", LIST, ADMIN)).items.at(-1).sortOrder, 5);
    });

    await test("V2 并发：还差 1 张时 6 个请求同时传，只进 1 张、其余回「最多 5 张」；没进的图片文件都删掉了（文件数 = 行数）", async () => {
      // 先删一张腾出位置：现在没删的 4 张
      const victim = ids.pop()!;
      await must("POST", DELETE, ADMIN, { id: victim });
      const filesBefore = files().length;
      // 另开一个事务先把这家公司的排队锁握住：6 个请求都得在锁外等着（证明它们真的排这把锁），放开后一个一个进
      let settled = 0;
      let pending: Promise<Array<{ status: number; body: Row }>> = Promise.resolve([]);
      await raw.$transaction(async (t) => {
        await t.$executeRaw`SELECT pg_advisory_xact_lock(83100, hashtext(${CO}))`;
        pending = Promise.all(Array.from({ length: 6 }, (_, i) => http("POST", UPLOAD, i % 2 ? ADMIN2 : ADMIN, imageBody("png")).finally(() => { settled++; })));
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(settled, 0, "锁握着的时候就有上传做完了 —— 上传没排这把锁");
      }, { timeout: 10_000 });
      const results = await pending;
      const okOnes = results.filter((r) => r.status === 200);
      assert.equal(okOnes.length, 1, `进了 ${okOnes.length} 张`);
      for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.body.message, "最多 5 张");
      ids.push(okOnes[0].body.data.item.id);
      assert.equal(await db.appBanner.count({ where: { companyId: CO, deletedAt: null } }), 5);
      assert.equal(files().length, filesBefore + 1, "没进去的图片文件留在了磁盘上");
      assert.equal(files().length, await db.appBanner.count({ where: { companyId: CO } }), "文件数和行数（含已删除）对不上");
      assert.deepEqual((await must("GET", LIST, ADMIN)).items.map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5]);
    });

    /* ==================== V3 改一张 ==================== */
    console.log("\n【改一张】");
    await test("V3 只改上下架时跳转不变；只改跳转时上下架不变；清单外的、网址、空的都 400、库不变", async () => {
      const id = ids[0];
      const get = () => db.appBanner.findUnique({ where: { id } });
      await must("POST", UPDATE, ADMIN, { id, linkTarget: "chat" });
      let row = await get();
      assert.deepEqual([row.published, row.linkTarget], [false, "chat"]);
      const item = (await must("POST", UPDATE, ADMIN, { id, published: true })).item;
      assert.deepEqual([item.published, item.linkTarget], [true, "chat"]);
      row = await get();
      assert.deepEqual([row.published, row.linkTarget], [true, "chat"], "只改上下架，跳转变了");
      await must("POST", UPDATE, ADMIN, { id, linkTarget: "orders" });
      row = await get();
      assert.deepEqual([row.published, row.linkTarget], [true, "orders"], "只改跳转，上下架变了");
      const snap = JSON.stringify(await get());
      for (const body of [
        { id, linkTarget: "https://evil.com" }, { id, linkTarget: "http://example.com/x" }, { id, linkTarget: "/m/orders" },
        { id, linkTarget: "bills" }, { id, linkTarget: "" }, { id, published: "false" }, { id },
      ]) {
        const r = await http("POST", UPDATE, ADMIN, body);
        assert.equal(r.status, 400, JSON.stringify(body));
      }
      assert.equal(JSON.stringify(await get()), snap, "被拒的请求改了库");
      // 每个跳转键都存得进去
      for (const k of ["none", "orders", "chinaWarehouse", "addresses", "prealert", "chat", "notifications", "account"]) {
        assert.equal((await must("POST", UPDATE, ADMIN, { id: ids[1], linkTarget: k })).item.linkTarget, k);
      }
    });

    /* ==================== V4 排序 ==================== */
    console.log("\n【排序】");
    let otherId = "";
    await test("V4 正确的新顺序生效；少一张、多一张、重复、混进别家公司的、混进删掉的、不存在的都 400 且顺序不变", async () => {
      otherId = (await must("POST", UPLOAD, ADMIN_X, imageBody("jpeg"))).item.id;
      const newOrder = [ids[4], ids[2], ids[0], ids[3], ids[1]];
      const items = (await must("POST", REORDER, ADMIN, { ids: newOrder })).items;
      assert.deepEqual(items.map((i: Row) => i.id), newOrder);
      assert.deepEqual(items.map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5]);
      assert.deepEqual(await listIds(), newOrder);
      ids.splice(0, ids.length, ...newOrder);
      const deletedOne = (await db.appBanner.findFirst({ where: { companyId: CO, deletedAt: { not: null } } })).id;
      const snapshot = JSON.stringify(await db.appBanner.findMany({ orderBy: { id: "asc" } }));
      const auditBefore = (await audits()).length;
      const bad: Array<[string, string[]]> = [
        ["少一张", ids.slice(0, 4)],
        ["多一张（不存在的）", [...ids, "zz_not_exist"]],
        ["重复", [ids[0], ids[0], ids[1], ids[2], ids[3]]],
        ["重复（凑够张数）", [...ids.slice(0, 4), ids[0]]],
        ["混进别家公司的（替换一张）", [...ids.slice(0, 4), otherId]],
        ["混进别家公司的（多一张）", [...ids, otherId]],
        ["混进删掉的", [...ids.slice(0, 4), deletedOne]],
      ];
      for (const [label, list] of bad) {
        const r = await http("POST", REORDER, ADMIN, { ids: list });
        assert.equal(r.status, 400, label);
      }
      assert.equal(JSON.stringify(await db.appBanner.findMany({ orderBy: { id: "asc" } })), snapshot, "被拒的排序改了表");
      assert.equal((await audits()).length, auditBefore);
      // 顺序没变再提交一次：成功，不写
      await must("POST", REORDER, ADMIN, { ids });
      assert.equal((await audits()).length, auditBefore, "顺序没变也写了审计");
    });

    /* ==================== V5 删除 ==================== */
    console.log("\n【删除】");
    await test("V5 删后管理员列表和客户取图里都没有；记录和图片文件都还在；再删不报错；删别家公司的回找不到、人家的不动", async () => {
      await must("POST", UPDATE, ADMIN, { id: ids[1], published: true });
      const target = ids[1];
      assert.ok((await must("GET", CLIENT, C1)).items.length >= 1);
      const before = await db.appBanner.findUnique({ where: { id: target } });
      const imageUrlBefore = (await must("GET", CLIENT, C1)).items.map((i: Row) => i.imageUrl);
      assert.ok(imageUrlBefore.includes(before.imagePath));
      await must("POST", DELETE, ADMIN, { id: target });
      assert.ok(!(await listIds()).includes(target));
      assert.ok(!(await must("GET", CLIENT, C1)).items.some((i: Row) => i.imageUrl === before.imagePath));
      const after = await db.appBanner.findUnique({ where: { id: target } });
      assert.ok(after, "记录被删了");
      assert.ok(after.deletedAt instanceof Date);
      assert.equal(after.imagePath, before.imagePath);
      assert.ok(files().includes(path.basename(before.imagePath)), "图片文件被删了");
      assert.equal((await fetch(`${API}${before.imagePath}`)).status, 200);
      const auditBefore = (await audits()).length;
      const again = await http("POST", DELETE, ADMIN, { id: target });
      assert.equal(again.status, 200);
      assert.equal((await audits()).length, auditBefore, "重复删除写了审计");
      const otherBefore = JSON.stringify(await db.appBanner.findUnique({ where: { id: otherId } }));
      const cross = await http("POST", DELETE, ADMIN, { id: otherId });
      assert.equal(cross.status, 404);
      assert.equal(cross.body.message, "找不到这张图");
      assert.equal(JSON.stringify(await db.appBanner.findUnique({ where: { id: otherId } })), otherBefore);
      assert.equal((await http("POST", DELETE, ADMIN, { id: "zz_not_exist" })).status, 404);
      ids.splice(1, 1);
    });

    /* ==================== V6 权限 ==================== */
    console.log("\n【权限】");
    await test("V6 管理员入口：没登录 401；员工、客户、代理、代理名下客户 403；都不改库", async () => {
      const snap = JSON.stringify(await db.appBanner.findMany({ orderBy: { id: "asc" } }));
      const filesBefore = files();
      const calls: Array<["GET" | "POST", string, unknown]> = [
        ["GET", LIST, undefined],
        ["POST", UPLOAD, imageBody("png")],
        ["POST", UPDATE, { id: ids[0], published: false }],
        ["POST", REORDER, { ids: [...ids].reverse() }],
        ["POST", DELETE, { id: ids[0] }],
      ];
      for (const [m, p, body] of calls) {
        assert.equal((await http(m, p, null, body)).status, 401, `没登录 ${p}`);
        for (const who of [STAFF, C1, AGENT, AC]) {
          const r = await http(m, p, who, body);
          assert.equal(r.status, 403, `${who} ${p}`);
          assert.equal(r.body.data, undefined);
        }
      }
      assert.equal(JSON.stringify(await db.appBanner.findMany({ orderBy: { id: "asc" } })), snap);
      assert.deepEqual(files(), filesBefore);
    });

    await test("V6 管理员在请求里塞别家公司编号无效：列表、上传、改、排序、删都只动自己公司", async () => {
      const mine = await listIds();
      assert.deepEqual((await must("GET", `${LIST}?companyId=${OTHER_CO}`, ADMIN)).items.map((i: Row) => i.id), mine);
      // 自己公司现在 4 张：传一张带别家公司编号的，落在自己公司
      const created = (await must("POST", UPLOAD, ADMIN, { ...imageBody("png"), companyId: OTHER_CO })).item;
      assert.equal((await db.appBanner.findUnique({ where: { id: created.id } })).companyId, CO);
      ids.push(created.id);
      const otherSnap = JSON.stringify(await db.appBanner.findUnique({ where: { id: otherId } }));
      assert.equal((await http("POST", UPDATE, ADMIN, { id: otherId, published: true, companyId: OTHER_CO })).status, 404);
      assert.equal((await http("POST", REORDER, ADMIN, { ids: [otherId], companyId: OTHER_CO })).status, 400);
      assert.equal((await http("POST", DELETE, ADMIN, { id: otherId, companyId: OTHER_CO })).status, 404);
      assert.equal(JSON.stringify(await db.appBanner.findUnique({ where: { id: otherId } })), otherSnap, "别家公司的图被动了");
      // 别家公司的管理员看不到、动不了这边的
      assert.deepEqual(await listIds(ADMIN_X), [otherId]);
      assert.equal((await http("POST", UPDATE, ADMIN_X, { id: ids[0], published: false })).status, 404);
    });

    await test("V6 客户入口：没登录 401；员工、管理员、代理 403；被封的客户当没登录 401；代理名下的客户照常", async () => {
      assert.equal((await http("GET", CLIENT, null)).status, 401);
      for (const who of [STAFF, ADMIN, AGENT, ADMIN_X]) assert.equal((await http("GET", CLIENT, who)).status, 403, who);
      await db.user.update({ where: { id: BANNED }, data: { status: "inactive" } });
      assert.equal((await http("GET", CLIENT, BANNED)).status, 401);
      await db.user.update({ where: { id: BANNED }, data: { status: "active" } });
      assert.equal((await http("GET", CLIENT, BANNED)).status, 200);
      assert.deepEqual((await must("GET", CLIENT, AC)), await must("GET", CLIENT, C1));
    });

    /* ==================== V7 客户取图 ==================== */
    console.log("\n【客户取图】");
    await test("V7 只拿到本公司上架、没删的，顺序对，每张只有 imageUrl 和 linkTarget；别家公司上架的拿不到；一张都没有是空列表", async () => {
      // 本公司：ids[0] 上架、ids[1] 上架（跳转 account）、ids[2] 下架、ids[3] 上架、ids[4] 下架；再把顺序倒过来
      await must("POST", UPDATE, ADMIN, { id: ids[0], published: true });
      await must("POST", UPDATE, ADMIN, { id: ids[1], published: true, linkTarget: "account" });
      await must("POST", UPDATE, ADMIN, { id: ids[2], published: false });
      await must("POST", UPDATE, ADMIN, { id: ids[3], published: true, linkTarget: "prealert" });
      await must("POST", UPDATE, ADMIN, { id: ids[4], published: false });
      const reversed = [...ids].reverse();
      await must("POST", REORDER, ADMIN, { ids: reversed });
      // 别家公司那张上架
      await must("POST", UPDATE, ADMIN_X, { id: otherId, published: true, linkTarget: "chat" });
      const rows = await db.appBanner.findMany({ where: { id: { in: ids } } });
      const byId = new Map<string, Row>(rows.map((r: Row) => [r.id, r]));
      const expected = reversed.filter((id) => byId.get(id)!.published).map((id) => ({ imageUrl: byId.get(id)!.imagePath, linkTarget: byId.get(id)!.linkTarget }));
      assert.equal(expected.length, 3);
      const got = (await must("GET", CLIENT, C1)).items;
      assert.deepEqual(got, expected);
      for (const it of got) assert.deepEqual(Object.keys(it).sort(), ["imageUrl", "linkTarget"]);
      const otherPath = (await db.appBanner.findUnique({ where: { id: otherId } })).imagePath;
      assert.ok(!got.some((i: Row) => i.imageUrl === otherPath), "拿到了别家公司的图");
      // 别家公司的客户只拿到自己公司那一张
      assert.deepEqual((await must("GET", CLIENT, CX)).items, [{ imageUrl: otherPath, linkTarget: "chat" }]);
      // 一张上架的都没有：空列表
      await must("POST", UPDATE, ADMIN_X, { id: otherId, published: false });
      assert.deepEqual(await must("GET", CLIENT, CX), { items: [] });
      // 原始返回里也不带别的字段名
      const r = await fetch(`${API}${CLIENT}`, { headers: { authorization: `Bearer ${tokenOf(C1)}` } });
      const text = await r.text();
      for (const k of ["sortOrder", "published", "createdBy", "companyId", "deletedAt", "\"id\"", "imagePath", ADMIN]) assert.ok(!text.includes(k), `客户返回里有 ${k}`);
    });

    /* ==================== V8 审计 ==================== */
    console.log("\n【审计】");
    await test("V8 每个真改了数据的操作各一条审计：谁、什么角色、做了什么、哪张图、改前改后对得上；公司各记各的", async () => {
      const all = await audits({ companyId: CO });
      for (const a of all) {
        assert.ok([ADMIN, ADMIN2].includes(a.actorId));
        assert.equal(a.actorRole, "admin");
        assert.equal(a.resourceType, "AppBanner");
      }
      const creates = all.filter((a: Row) => a.action === "CREATE");
      const bannersInCo = await db.appBanner.findMany({ where: { companyId: CO }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
      assert.equal(creates.length, bannersInCo.length, "上传的条数和审计对不上");
      assert.deepEqual(creates.map((a: Row) => a.resourceId).sort(), bannersInCo.map((b: Row) => b.id).sort());
      for (const a of creates) {
        const b = bannersInCo.find((x: Row) => x.id === a.resourceId);
        const after = JSON.parse(a.afterJson);
        assert.equal(a.beforeJson, null);
        assert.equal(after.imagePath, b.imagePath);
        assert.equal(after.published, false);
        assert.equal(after.linkTarget, "none");
        assert.equal(a.actorId, b.createdBy);
      }
      const deletes = all.filter((a: Row) => a.action === "DELETE");
      const deletedInCo = bannersInCo.filter((b: Row) => b.deletedAt);
      assert.equal(deletes.length, deletedInCo.length, "删除的条数和审计对不上（重复删除不该写）");
      for (const a of deletes) {
        assert.equal(JSON.parse(a.beforeJson).deletedAt, null);
        assert.ok(JSON.parse(a.afterJson).deletedAt);
      }
      const reorders = all.filter((a: Row) => a.action === "REORDER");
      assert.equal(reorders.length, 2, "排序生效了两次（V4、V7）");
      assert.deepEqual(JSON.parse(reorders[1].afterJson).ids, ids.slice().reverse());
      assert.equal(reorders[1].resourceId, ids.slice().reverse().join(","));
      const updates = all.filter((a: Row) => a.action === "UPDATE");
      for (const a of updates) {
        const before = JSON.parse(a.beforeJson), after = JSON.parse(a.afterJson);
        assert.ok(before.published !== after.published || before.linkTarget !== after.linkTarget, "没改动也写了审计");
        assert.equal(before.imagePath, after.imagePath);
        assert.equal(before.sortOrder, after.sortOrder);
      }
      // V3：先改跳转 chat，再上架，再改跳转 orders —— 三条按顺序在
      const first = updates.filter((a: Row) => a.resourceId === all.find((x: Row) => x.action === "CREATE")!.resourceId).slice(0, 3);
      assert.deepEqual(first.map((a: Row) => [JSON.parse(a.afterJson).published, JSON.parse(a.afterJson).linkTarget]), [[false, "chat"], [true, "chat"], [true, "orders"]]);
      assert.match(first[1].remark, /上架/);
      assert.equal(all.filter((a: Row) => !["CREATE", "UPDATE", "REORDER", "DELETE"].includes(a.action)).length, 0);
      // 别家公司的审计只记在别家公司下面
      const other = await audits({ companyId: OTHER_CO });
      assert.ok(other.length >= 3 && other.every((a: Row) => a.actorId === ADMIN_X));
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
