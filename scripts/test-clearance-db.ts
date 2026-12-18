/**
 * Double H App 尾货清仓第 70 轮（2026-12-14）—— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件 + 真落盘。
 * 不连库的那一半在 test-clearance.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉这次加的四张表 = 上线前的样子 → 放两家公司的账号 → 迁移连跑两遍），跑完整库删掉；
 * 图片落到临时目录，跑完删掉。只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。
 * 走真 HTTP（server.ts 的登录解析、封号检查、代理统一闸、全局出错处理、/images 读图都在路上）。
 *
 * 盯（编号对应任务文件 70_后台尾货商品接口.md 的验证条目）：
 *   M   迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、只多出四张表、每家公司 5 个默认分类且顺序和名字对
 *   P   权限（第 100 轮起所有员工都能发布和审核，照工厂货源第 93 轮）：从没勾过的员工两项都有；勾选数据照旧能读写但不再决定权限；
 *       员工 / 客户 / 代理 / 没登录调开关入口被拒；admin 塞别家公司的员工编号无效；客户、代理碰员工入口照旧 403
 *   C   新建：每个栏目的反面都 400 且表里不多一条；请求里带的公司、状态、建的人一概不认
 *   I   图片：JPG / PNG / WebP 成功；GIF、改了后缀的文本、类型对不上、超 2MB、第 10 张都拒，磁盘不多文件；删图、调顺序生效；
 *       还差 1 张时 5 个人同时传只进 1 张
 *   S   提交审核 / 审核：没图、库存 0 拒；通过后客户列表出现；退回不写意见拒，写了以后已下架、员工看得到意见；员工自己审自己拒，admin 可以审自己发的（第 100 轮）
 *   L   上架中改品名拒、改单价库存成功；库存改成 0 自动下架、原因卖完；上架中删最后一张图拒；下架
 *   V   所有员工都看得到本公司全部（第 100 轮）；谁发的只给 admin；别家公司的读不到改不了
 *   K   分类：admin 增改删调顺序生效；有商品在用的删不掉；员工调改动入口被拒
 *   U   客户：不登录列表五个字段不多不少；登录列表多起批量 / 可选数量 / 分类；详情没有内部备注等四项；
 *       下架 / 删除 / 别家公司的详情找不到；10 分钟内重复打开浏览次数只加 1；公司按规则定、请求里带的不认；不登录的列表限流
 *   A   每个改数据的操作在审计表里各一条、内容对；被拒的不写
 *
 * 用法：npm run test:clearance-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
process.env.APP_PUSH_SHIPMENT_STATUS = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_clr_co";
const OTHER_CO = "zz_clr_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261214_clearance_products/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
// 第 72 轮的两张询单表（外键指着商品表）也一起拆掉、迁移后接着跑第 72 轮那份（代码要用；那份迁移自己的测试在 test-clearance-inquiries-db.ts）
const MIGRATION_R72 = path.join(ROOT, "apps/api/prisma/migrations/20261215_clearance_inquiries/migration.sql");
// 第 73 轮的三张账单表（外键指着询单表、商品表）也一起拆掉、接着跑第 73 轮那份（那份迁移自己的测试在 test-clearance-bills-db.ts）
const MIGRATION_R73 = path.join(ROOT, "apps/api/prisma/migrations/20261216_clearance_bills/migration.sql");
// 第 99 轮给商品表加的 6 列（拆掉重建的商品表上没有，代码要用）也接着跑（那份迁移自己的测试在 test-clearance-seller-db.ts）
const MIGRATION_R99 = path.join(ROOT, "apps/api/prisma/migrations/20261223_clearance_seller_upload/migration.sql");
const NEW_TABLES = [
  "clearance_bill_items", "clearance_bills", "clearance_categories", "clearance_inquiries", "clearance_inquiry_messages", "clearance_payment_accounts",
  "clearance_product_images", "clearance_products", "staff_permissions",
];
const DEFAULT_CATEGORIES = ["เสื้อผ้า รองเท้า กระเป๋า", "ของใช้ในบ้าน", "อุปกรณ์เสริมอิเล็กทรอนิกส์", "ของเล่นและเครื่องเขียน", "อื่นๆ"];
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
/** 造一段「文件开头像这种图」的内容（每张都不一样） */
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

  const tmpName = `zz_tmp_clearance_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-clearance-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到上线前的样子：拆掉这份迁移自己加的四张表
    await raw.$executeRawUnsafe(`DROP TABLE "clearance_bill_items", "clearance_bills", "clearance_payment_accounts", "clearance_inquiry_messages", "clearance_inquiries", "clearance_product_images", "clearance_products", "clearance_categories", "staff_permissions"`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);

    /* ---------- 账号（迁移前就在：默认分类按 users 里出现过的公司放） ---------- */
    const hashes = new Map<string, string>();
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const AGENT_ID = "zz_clr_agent";
    await raw.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      await raw.user.create({ data: { id, companyId, role, name: `名字${id}`, phone: `0${id}`, status: "active", passwordHash: hashes.get(id)!, agentId } });
    };
    const ADMIN = "zz_clr_admin", STAFF_P = "zz_clr_staff_p", STAFF_R = "zz_clr_staff_r", STAFF_PR = "zz_clr_staff_pr", STAFF_N = "zz_clr_staff_n";
    const AGENT = "zz_clr_agentuser", C1 = "ZZCLRC1", C2 = "ZZCLRC2", AC = "ZZCLRAC", BANNED = "ZZCLRBAN";
    const ADMIN_X = "zz_clr_admin_x", STAFF_X = "zz_clr_staff_x", CX = "ZZCLRCX";
    await mkUser(ADMIN, "admin");
    for (const s of [STAFF_P, STAFF_R, STAFF_PR, STAFF_N]) await mkUser(s, "staff");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    await mkUser(C1, "client");
    await mkUser(C2, "client");
    await mkUser(AC, "client", CO, AGENT_ID);
    await mkUser(BANNED, "client");
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(STAFF_X, "staff", OTHER_CO);
    await mkUser(CX, "client", OTHER_CO);

    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));
    migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION_R72], tmpUrl));
    migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION_R73], tmpUrl));
    migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION_R99], tmpUrl));

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;
    process.env.CLEARANCE_PUBLIC_COMPANY_ID = CO;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerClearanceRoutes } = await import("../apps/api/src/modules/clearance/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const clientMod = await import("../apps/api/src/modules/clearance/client");
    const db = prisma as any;

    const PORT = await freePort();
    const app = createApp();
    registerClearanceRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Row }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...headers, ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: JSON.parse(text) as Row };
    }
    const must = async (method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p} 应该 200，实际 ${r.status}：${r.body?.message}`);
      assert.equal(r.body.code, "OK");
      return r.body.data;
    };
    const expectFail = async (method: "GET" | "POST", p: string, who: string | null, body: unknown, status: number, msg?: RegExp | string) => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, status, `${method} ${p}（${who ?? "没登录"}）应该 ${status}，实际 ${r.status}：${r.body?.message}`);
      if (msg !== undefined) {
        if (typeof msg === "string") assert.equal(r.body.message, msg);
        else assert.match(r.body.message, msg);
      }
      return r;
    };

    const P = {
      mine: "/staff/clearance-permissions/mine", adminList: "/admin/clearance-permissions/list", set: "/admin/clearance-permissions/set",
      catList: "/staff/clearance-categories/list", catCreate: "/admin/clearance-categories/create", catRename: "/admin/clearance-categories/rename",
      catReorder: "/admin/clearance-categories/reorder", catDelete: "/admin/clearance-categories/delete",
      list: "/staff/clearance-products/list", detail: "/staff/clearance-products/detail", create: "/staff/clearance-products/create",
      update: "/staff/clearance-products/update", upload: "/staff/clearance-products/images/upload", imgDelete: "/staff/clearance-products/images/delete",
      imgReorder: "/staff/clearance-products/images/reorder", submit: "/staff/clearance-products/submit", offline: "/staff/clearance-products/offline",
      pending: "/staff/clearance-review/pending", approve: "/staff/clearance-review/approve", reject: "/staff/clearance-review/reject",
      pub: "/client/clearance-products/public", cList: "/client/clearance-products/list", cDetail: "/client/clearance-products/detail",
      cCats: "/client/clearance-categories/list",
    };
    const files = () => readdirSync(imagesDir).sort();
    const productCount = () => db.clearanceProduct.count();
    const audits = (where: Row = {}) => db.auditLog.findMany({ where: { resourceType: { in: ["ClearanceProduct", "ClearanceCategory", "StaffPermission"] }, ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const auditCount = async () => (await audits()).length;

    const cats = await db.clearanceCategory.findMany({ where: { companyId: CO }, orderBy: { sortOrder: "asc" } });
    const otherCats = await db.clearanceCategory.findMany({ where: { companyId: OTHER_CO }, orderBy: { sortOrder: "asc" } });
    const CAT1 = cats[0]?.id, CAT2 = cats[1]?.id;
    const goodBody = (over: Row = {}) => ({
      name: "test r70 ทดสอบ เสื้อยืด", categoryId: CAT1, unitPriceSatang: 12550, unit: "piece", minOrderQty: 10, stock: 500,
      specText: "ไซส์ M-XL test r70", warehouse: "yiwu", internalNote: "โรงงาน 138-0000-0000（内部）", ...over,
    });
    const imageBody = (productId: string, kind: "jpeg" | "png" | "webp" = "jpeg", buf = fakeImage(kind)) => ({ productId, image: { mime: MIME[kind], base64: buf.toString("base64") } });

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 上线前的库上连跑两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；只多出四张表（连第 72 轮两张询单表、第 73 轮三张账单表一起）；迁移里只建表 / 加约束 / 放默认分类", async () => {
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), NEW_TABLES);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.ok(!/\bDROP\s|\bTRUNCATE\b|\bDELETE\s+FROM\b/i.test(sql), "迁移里有删东西的语句");
      assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b/i.test(sql), "迁移里改了已有数据");
      const checks = (await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conname IN ('clearance_products_values_check','staff_permissions_permission_check') ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(checks, ["clearance_products_values_check", "staff_permissions_permission_check"]);
    });

    await test("M 每家公司 5 个默认分类，顺序和名字对；连跑两遍不多放", async () => {
      for (const co of [CO, OTHER_CO]) {
        const rows = await db.clearanceCategory.findMany({ where: { companyId: co }, orderBy: { sortOrder: "asc" } });
        assert.deepEqual(rows.map((r: Row) => r.name), DEFAULT_CATEGORIES, `${co} 的默认分类不对`);
        assert.deepEqual(rows.map((r: Row) => r.sortOrder), [1, 2, 3, 4, 5]);
        assert.ok(rows.every((r: Row) => r.deletedAt === null));
      }
      assert.equal(await db.clearanceCategory.count(), 10);
      // 数据库这一层也挡：键不在清单里的写不进去
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO staff_permissions (id, company_id, user_id, permission, granted_by) VALUES ('x', '${CO}', '${STAFF_N}', 'super', '${ADMIN}')`));
    });

    /* ==================== P 权限 ==================== */
    console.log("\n【员工权限】");
    await test("P 从没勾过的员工（第 100 轮）：两项都有，能看列表、待审核、分类；admin 不勾两项全有；客户、代理 403", async () => {
      assert.deepEqual((await must("GET", P.mine, STAFF_N)).permissions, ["clearance_publish", "clearance_review"]);
      assert.deepEqual((await must("GET", P.mine, ADMIN)).permissions, ["clearance_publish", "clearance_review"]);
      await must("GET", P.pending, STAFF_N);
      await must("GET", P.list, STAFF_N);
      await must("GET", P.catList, STAFF_N);
      await expectFail("POST", P.approve, STAFF_N, { id: "whatever" }, 404);
      assert.equal(await db.staffPermission.count(), 0, "放开权限不靠往表里写勾");
      await expectFail("GET", P.mine, C1, undefined, 403);
      await expectFail("GET", P.mine, AGENT, undefined, 403);
      await expectFail("GET", P.mine, null, undefined, 401);
      assert.equal(await productCount(), 0);
    });

    await test("P 开关入口只给 admin：员工 / 客户 / 代理 403、没登录 401；admin 塞别家公司的员工、客户、管理员编号都是找不到；键不对 400", async () => {
      const body = { userId: STAFF_P, permission: "clearance_publish", enabled: true };
      for (const who of [STAFF_N, STAFF_PR, C1, AGENT]) {
        await expectFail("POST", P.set, who, body, 403);
        await expectFail("GET", P.adminList, who, undefined, 403);
      }
      await expectFail("POST", P.set, null, body, 401);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_X, permission: "clearance_publish", enabled: true }, 404, "找不到这个员工");
      await expectFail("POST", P.set, ADMIN, { userId: C1, permission: "clearance_publish", enabled: true }, 404);
      await expectFail("POST", P.set, ADMIN, { userId: ADMIN, permission: "clearance_publish", enabled: true }, 404);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_P, permission: "super", enabled: true }, 400);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_P, permission: "clearance_publish", enabled: "yes" }, 400);
      // 请求里带的公司不认：带上别家公司也只在自己公司里找
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_X, permission: "clearance_publish", enabled: true, companyId: OTHER_CO }, 404);
      assert.equal(await db.staffPermission.count(), 0);
      assert.equal(await auditCount(), 0, "被拒的写了审计");
    });

    await test("P admin 勾选：发布 → STAFF_P、审核 → STAFF_R、两项 → STAFF_PR；列表对；再勾一次不重复写；别家公司 admin 给自己员工勾", async () => {
      await must("POST", P.set, ADMIN, { userId: STAFF_P, permission: "clearance_publish", enabled: true });
      await must("POST", P.set, ADMIN, { userId: STAFF_R, permission: "clearance_review", enabled: true });
      await must("POST", P.set, ADMIN, { userId: STAFF_PR, permission: "clearance_publish", enabled: true });
      const item = (await must("POST", P.set, ADMIN, { userId: STAFF_PR, permission: "clearance_review", enabled: true })).item;
      assert.deepEqual(item, { userId: STAFF_PR, name: `名字${STAFF_PR}`, status: "active", permissions: { clearance_publish: true, clearance_review: true } });
      const before = await auditCount();
      await must("POST", P.set, ADMIN, { userId: STAFF_P, permission: "clearance_publish", enabled: true });
      assert.equal(await auditCount(), before, "值没变也写了审计");
      const list = (await must("GET", P.adminList, ADMIN)).items;
      assert.deepEqual(list.map((r: Row) => r.userId), [STAFF_N, STAFF_P, STAFF_PR, STAFF_R].sort(), "列表里混进了别的角色或别家公司");
      const by = Object.fromEntries(list.map((r: Row) => [r.userId, r.permissions]));
      assert.deepEqual(by[STAFF_P], { clearance_publish: true, clearance_review: false });
      assert.deepEqual(by[STAFF_R], { clearance_publish: false, clearance_review: true });
      assert.deepEqual(by[STAFF_N], { clearance_publish: false, clearance_review: false });
      await must("POST", P.set, ADMIN_X, { userId: STAFF_X, permission: "clearance_publish", enabled: true });
      // 第 100 轮：勾选数据照旧存着，但不再决定权限 —— 只勾了一项的也两项都有
      assert.deepEqual((await must("GET", P.mine, STAFF_P)).permissions, ["clearance_publish", "clearance_review"]);
      assert.deepEqual((await must("GET", P.mine, STAFF_R)).permissions, ["clearance_publish", "clearance_review"]);
    });

    await test("P 勾选不再决定权限（第 100 轮）：给 STAFF_N 开、关发布，关掉以后照样能看能审；审计里 GRANT / REVOKE 各一条、内容对", async () => {
      await must("POST", P.set, ADMIN, { userId: STAFF_N, permission: "clearance_publish", enabled: true });
      const made = (await must("POST", P.create, STAFF_N, goodBody({ name: "test r70 ทดสอบ เปิดปิดสิทธิ์" }))).item;
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: made.id } })).createdBy, STAFF_N);
      await must("POST", P.set, ADMIN, { userId: STAFF_N, permission: "clearance_publish", enabled: false });
      assert.equal((await must("GET", P.detail + `?id=${made.id}`, STAFF_N)).item.id, made.id);
      await must("GET", P.pending, STAFF_N);
      assert.deepEqual((await must("GET", P.mine, STAFF_N)).permissions, ["clearance_publish", "clearance_review"]);
      const rows = await audits({ resourceType: "StaffPermission", resourceId: STAFF_N });
      assert.deepEqual(rows.map((r: Row) => r.action), ["GRANT", "REVOKE"]);
      assert.equal(rows[0].actorId, ADMIN);
      assert.equal(rows[0].companyId, CO);
      assert.deepEqual(JSON.parse(rows[0].afterJson).permission, "clearance_publish");
      assert.equal(JSON.parse(rows[1].afterJson).enabled, false);
      assert.equal(await db.staffPermission.count({ where: { userId: STAFF_N } }), 0);
    });

    await test("P 只勾了发布的也能看待审核；只勾了审核的也能看商品列表；admin 不勾也能发布和审核（第 100 轮）", async () => {
      await must("GET", P.pending, STAFF_P);
      await expectFail("POST", P.reject, STAFF_P, { id: "x", comment: "x" }, 404);
      await must("GET", P.pending, STAFF_R);
      await must("GET", P.list, STAFF_R);
      assert.equal((await must("POST", P.create, ADMIN, goodBody({ name: "test r70 ทดสอบ แอดมิน" }))).item.createdBy, ADMIN);
      await must("GET", P.pending, ADMIN);
    });

    /* ==================== C 新建 ==================== */
    console.log("\n【新建商品】");
    await test("C 每个栏目的反面都 400、表里不多一条、不写审计", async () => {
      await must("POST", P.catCreate, ADMIN, { name: "test r70 ลบแล้ว" });
      const delCat = (await must("GET", P.catList, ADMIN)).items.find((c: Row) => c.name === "test r70 ลบแล้ว");
      await must("POST", P.catDelete, ADMIN, { id: delCat.id });
      const before = await productCount();
      const auditBefore = await auditCount();
      const cases: Array<[string, Row]> = [
        ["单位列表外", { unit: "bag" }], ["单位空", { unit: "" }], ["仓库列表外", { warehouse: "shenzhen" }], ["仓库空", { warehouse: undefined }],
        ["起批量 0", { minOrderQty: 0 }], ["起批量负数", { minOrderQty: -5 }], ["起批量小数", { minOrderQty: 1.5 }], ["起批量字符串", { minOrderQty: "10" }],
        ["单价 0", { unitPriceSatang: 0 }], ["单价负数", { unitPriceSatang: -100 }], ["单价超上限", { unitPriceSatang: 1_000_000_001 }], ["单价小数", { unitPriceSatang: 125.5 }],
        ["库存负数", { stock: -1 }], ["库存小数", { stock: 2.5 }],
        ["品名空", { name: "" }], ["品名全空格", { name: "   " }], ["品名超长", { name: "ก".repeat(121) }], ["品名换行", { name: "test r70\nทดสอบ" }],
        ["分类不存在", { categoryId: "no_such_cat" }], ["分类已删除", { categoryId: delCat.id }], ["别家公司的分类", { categoryId: otherCats[0].id }], ["没选分类", { categoryId: undefined }],
        ["规格超长", { specText: "ข".repeat(1001) }], ["内部备注超长", { internalNote: "ค".repeat(1001) }],
      ];
      for (const [label, over] of cases) {
        const r = await http("POST", P.create, STAFF_P, goodBody(over));
        assert.equal(r.status, 400, `${label} 应该 400，实际 ${r.status}：${r.body.message}`);
      }
      assert.equal(await productCount(), before, "被拒的进了表");
      assert.equal(await auditCount(), auditBefore + 0, "被拒的写了审计");
    });

    let pA = "";      // STAFF_P 的主测商品
    await test("C 正好在边界上的收（品名 120 字、单价 1000 万泰铢）；请求里带的公司、状态、建的人、浏览次数一概不认；存成草稿、审计一条", async () => {
      const edge = (await must("POST", P.create, STAFF_P, goodBody({ name: "ก".repeat(120), unitPriceSatang: 1_000_000_000 }))).item;
      assert.equal(edge.name.length, 120);
      const item = (await must("POST", P.create, STAFF_P, goodBody({ companyId: OTHER_CO, status: "listed", createdBy: ADMIN, viewCount: 99, reviewedBy: STAFF_R }))).item;
      pA = item.id;
      const row = await db.clearanceProduct.findUnique({ where: { id: pA } });
      assert.equal(row.companyId, CO);
      assert.equal(row.status, "draft");
      assert.equal(row.createdBy, STAFF_P);
      assert.equal(row.viewCount, 0);
      assert.equal(row.reviewedBy, null);
      assert.equal(row.unitPriceSatang, 12550);
      assert.equal(item.categoryName, DEFAULT_CATEGORIES[0]);
      assert.equal(item.internalNote, "โรงงาน 138-0000-0000（内部）");
      assert.deepEqual(item.images, []);
      const a = await audits({ resourceId: pA });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE"]);
      assert.equal(a[0].actorId, STAFF_P);
      assert.equal(JSON.parse(a[0].afterJson).name, "test r70 ทดสอบ เสื้อยืด");
    });

    /* ==================== I 图片 ==================== */
    console.log("\n【商品图片】");
    const imgIds: string[] = [];
    await test("I JPG、PNG、WebP 都成功，排在最后；第一张是主图；图片地址读得出原图", async () => {
      const bufs: Buffer[] = [];
      for (const kind of ["jpeg", "png", "webp"] as const) {
        const buf = fakeImage(kind, 3000);
        bufs.push(buf);
        const item = (await must("POST", P.upload, STAFF_P, imageBody(pA, kind, buf))).item;
        imgIds.push(item.images.at(-1).id);
      }
      const d = (await must("GET", `${P.detail}?id=${pA}`, STAFF_P)).item;
      assert.deepEqual(d.images.map((i: Row) => i.id), imgIds);
      assert.deepEqual(d.images.map((i: Row) => i.sortOrder), [1, 2, 3]);
      assert.equal(d.mainImageUrl, d.images[0].imageUrl);
      assert.equal(d.imageCount, 3);
      for (const [i, img] of d.images.entries()) {
        assert.match(img.imageUrl, /^\/images\/clearance_[0-9a-f]{12}\.(jpg|png|webp)$/);
        const r = await fetch(`${API}${img.imageUrl}`);
        assert.equal(r.status, 200);
        assert.ok(Buffer.from(await r.arrayBuffer()).equals(bufs[i]), "读回来的不是原图");
      }
      assert.equal(files().length, 3);
    });

    await test("I GIF、改了后缀的文本、类型对不上、超过 2MB、空内容都 400；表里、磁盘上都不多；别人的商品传不了", async () => {
      const rows = await db.clearanceProductImage.count();
      const before = files();
      const auditBefore = await auditCount();
      const cases: Array<[string, Row, RegExp]> = [
        ["GIF", { productId: pA, image: { mime: "image/gif", base64: fakeImage("gif").toString("base64") } }, /只收 JPG、PNG、WebP/],
        ["GIF 声明成 PNG", { productId: pA, image: { mime: "image/png", base64: fakeImage("gif").toString("base64") } }, /对不上/],
        ["改了后缀的文本", { productId: pA, image: { mime: "image/jpeg", base64: fakeImage("text").toString("base64") } }, /对不上/],
        ["声明 PNG 实际 JPG", { productId: pA, image: { mime: "image/png", base64: fakeImage("jpeg").toString("base64") } }, /对不上/],
        ["超过 2MB", imageBody(pA, "jpeg", fakeImage("jpeg", MB2 + 1)), /2MB/],
        ["空内容", { productId: pA, image: { mime: "image/jpeg", base64: "" } }, /请选择/],
      ];
      for (const [label, body, msg] of cases) {
        const r = await http("POST", P.upload, STAFF_P, body);
        assert.equal(r.status, 400, label);
        assert.match(r.body.message, msg, label);
      }
      await expectFail("POST", P.upload, STAFF_PR, imageBody(pA), 403, "只能改自己发布的商品");
      await expectFail("POST", P.upload, STAFF_X, imageBody(pA), 404);
      assert.equal(await db.clearanceProductImage.count(), rows);
      assert.deepEqual(files(), before);
      assert.equal(await auditCount(), auditBefore);
    });

    await test("I 正好 2MB 收；满 9 张第 10 张拒（表、磁盘都不多）", async () => {
      imgIds.push((await must("POST", P.upload, STAFF_P, imageBody(pA, "png", fakeImage("png", MB2)))).item.images.at(-1).id);
      while (imgIds.length < 9) imgIds.push((await must("POST", P.upload, STAFF_P, imageBody(pA, "webp"))).item.images.at(-1).id);
      const before = files();
      await expectFail("POST", P.upload, STAFF_P, imageBody(pA), 400, "每件商品最多 9 张图片");
      assert.deepEqual(files(), before);
      assert.equal(await db.clearanceProductImage.count({ where: { productId: pA } }), 9);
    });

    await test("I 删图：行没了、剩下的从 1 重排、文件保留；调顺序：生效、主图跟着变；少带 / 重复 / 别的商品的图都拒", async () => {
      const filesBefore = files().length;
      const victim = imgIds.splice(1, 1)[0];
      let d = (await must("POST", P.imgDelete, STAFF_P, { productId: pA, imageId: victim })).item;
      assert.deepEqual(d.images.map((i: Row) => i.id), imgIds);
      assert.deepEqual(d.images.map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.equal(files().length, filesBefore, "删图把文件也删了");
      await expectFail("POST", P.imgDelete, STAFF_P, { productId: pA, imageId: victim }, 404);
      const newOrder = [...imgIds].reverse();
      d = (await must("POST", P.imgReorder, STAFF_P, { productId: pA, ids: newOrder })).item;
      assert.deepEqual(d.images.map((i: Row) => i.id), newOrder);
      assert.equal(d.mainImageUrl, d.images[0].imageUrl);
      imgIds.splice(0, imgIds.length, ...newOrder);
      await expectFail("POST", P.imgReorder, STAFF_P, { productId: pA, ids: newOrder.slice(1) }, 400);
      await expectFail("POST", P.imgReorder, STAFF_P, { productId: pA, ids: [newOrder[0], ...newOrder.slice(0, -1)] }, 400);
      const a = await audits({ resourceId: pA, action: { in: ["IMAGE_ADD", "IMAGE_DELETE", "IMAGE_REORDER"] } });
      assert.deepEqual(a.map((r: Row) => r.action), [...Array(9).fill("IMAGE_ADD"), "IMAGE_DELETE", "IMAGE_REORDER"]);
      assert.equal(JSON.parse(a[9].beforeJson).imageId, victim);
    });

    await test("I 并发：还差 1 张时 5 个请求同时传（锁先握住），只进 1 张、其余回满 9 张；没进的文件都删掉", async () => {
      // pA 现在 8 张
      const filesBefore = files().length;
      let settled = 0;
      let pending: Promise<Array<{ status: number; body: Row }>> = Promise.resolve([]);
      await raw.$transaction(async (t) => {
        await t.$executeRaw`SELECT pg_advisory_xact_lock(83111, hashtext(${pA}))`;
        pending = Promise.all(Array.from({ length: 5 }, () => http("POST", P.upload, STAFF_P, imageBody(pA, "png")).finally(() => { settled++; })));
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(settled, 0, "锁握着的时候就有上传做完了 —— 上传没排这把锁");
      }, { timeout: 10_000 });
      const results = await pending;
      assert.equal(results.filter((r) => r.status === 200).length, 1);
      for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.body.message, "每件商品最多 9 张图片");
      assert.equal(files().length, filesBefore + 1, "没进去的图片文件留在了磁盘上");
      const d = (await must("GET", `${P.detail}?id=${pA}`, STAFF_P)).item;
      assert.equal(d.images.length, 9);
      assert.deepEqual(d.images.map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    /* ==================== S 提交审核 / 审核 ==================== */
    console.log("\n【提交审核和审核】");
    let pNoImg = "", pNoStock = "", pB = "", pSelfPR = "", pSelfAdmin = "";
    await test("S 没图的、库存 0 的提交审核被拒；状态不变", async () => {
      pNoImg = (await must("POST", P.create, STAFF_P, goodBody({ name: "test r70 ทดสอบ ไม่มีรูป" }))).item.id;
      await expectFail("POST", P.submit, STAFF_P, { id: pNoImg }, 400, "至少要有 1 张图片才能提交审核");
      pNoStock = (await must("POST", P.create, STAFF_P, goodBody({ name: "test r70 ทดสอบ สต็อก 0", stock: 0 }))).item.id;
      await must("POST", P.upload, STAFF_P, imageBody(pNoStock));
      await expectFail("POST", P.submit, STAFF_P, { id: pNoStock }, 400, "库存要大于 0 才能提交审核");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pNoImg } })).status, "draft");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pNoStock } })).status, "draft");
      await expectFail("POST", P.submit, STAFF_PR, { id: pA }, 403, "只能改自己发布的商品");
    });

    await test("S 提交 → 待审核；待审核的不能改、不能动图；再提交一次拒", async () => {
      const d = (await must("POST", P.submit, STAFF_P, { id: pA })).item;
      assert.equal(d.status, "pending");
      await expectFail("POST", P.update, STAFF_P, { id: pA, stock: 400 }, 400, "待审核的商品不能修改，可以先下架再改");
      await expectFail("POST", P.upload, STAFF_P, imageBody(pA), 400);
      await expectFail("POST", P.submit, STAFF_P, { id: pA }, 400, "只有草稿或已下架的商品能提交审核");
      const pend = await must("GET", P.pending, STAFF_R);
      assert.deepEqual(pend.items.map((i: Row) => i.id), [pA]);
      assert.equal(pend.total, 1);
      // 谁发的只给 admin：有审核权限的员工逐个断言拿不到；admin 拿得到
      for (const k of ["createdBy", "createdByName", "reviewedBy", "reviewedByName"]) assert.ok(!(k in pend.items[0]), `审核员工的待审核列表里有 ${k}`);
      assert.equal(pend.items[0].isMine, false);
      const adminPend = await must("GET", P.pending, ADMIN);
      assert.equal(adminPend.items[0].createdBy, STAFF_P);
      assert.equal(adminPend.items[0].createdByName, `名字${STAFF_P}`);
      assert.equal(pend.items[0].internalNote, "โรงงาน 138-0000-0000（内部）");
    });

    await test("S 员工自己发的自己审被拒；admin 可以审自己发的（第 100 轮）", async () => {
      pSelfPR = (await must("POST", P.create, STAFF_PR, goodBody({ name: "test r70 ทดสอบ ของ PR" }))).item.id;
      await must("POST", P.upload, STAFF_PR, imageBody(pSelfPR));
      await must("POST", P.submit, STAFF_PR, { id: pSelfPR });
      await expectFail("POST", P.approve, STAFF_PR, { id: pSelfPR }, 403, "不能审核自己发布的商品");
      await expectFail("POST", P.reject, STAFF_PR, { id: pSelfPR, comment: "x" }, 403, "不能审核自己发布的商品");
      pSelfAdmin = (await must("POST", P.create, ADMIN, goodBody({ name: "test r70 ทดสอบ ของแอดมิน" }))).item.id;
      await must("POST", P.upload, ADMIN, imageBody(pSelfAdmin));
      await must("POST", P.submit, ADMIN, { id: pSelfAdmin });
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pSelfPR } })).status, "pending");
      // admin 审自己发的：通过
      assert.equal((await must("POST", P.approve, ADMIN, { id: pSelfAdmin })).item.status, "listed");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pSelfAdmin } })).reviewedBy, ADMIN);
      // 员工的换人审
      await must("POST", P.approve, ADMIN, { id: pSelfPR });
    });

    await test("S 审核通过 → 上架中，记谁审的（只有 admin 看得到）、审核时间、上架时间；客户列表里出现；别家公司 admin 审不了", async () => {
      await expectFail("POST", P.approve, ADMIN_X, { id: pA }, 404);
      const t0 = Date.now();
      const d = (await must("POST", P.approve, STAFF_R, { id: pA })).item;
      assert.equal(d.status, "listed");
      // 「是谁操作的」只给 admin（core/operator-visibility.ts）：员工拿到的没有审核人；库里记着、admin 看得到
      assert.ok(!("reviewedBy" in d) && !("reviewedByName" in d), "员工拿到了审核人");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pA } })).reviewedBy, STAFF_R);
      const adminView = (await must("GET", `${P.detail}?id=${pA}`, ADMIN)).item;
      assert.equal(adminView.reviewedBy, STAFF_R);
      assert.equal(adminView.reviewedByName, `名字${STAFF_R}`);
      assert.ok(Date.parse(d.listedAt) >= t0 - 1000 && Date.parse(d.reviewedAt) >= t0 - 1000);
      await expectFail("POST", P.approve, STAFF_R, { id: pA }, 400, "只有待审核的商品能审核");
      const pub = await must("GET", P.pub, null);
      assert.ok(pub.items.some((i: Row) => i.id === pA), "通过后客户列表里没有");
      assert.ok((await must("GET", P.cList, C1)).items.some((i: Row) => i.id === pA));
    });

    await test("S 退回：不写意见 400；写了 → 已下架、原因审核退回，发布的员工看得到意见；改完重新提交意见清掉", async () => {
      pB = (await must("POST", P.create, STAFF_P, goodBody({ name: "test r70 ทดสอบ ถูกตีกลับ", categoryId: CAT2 }))).item.id;
      await must("POST", P.upload, STAFF_P, imageBody(pB));
      await must("POST", P.submit, STAFF_P, { id: pB });
      await expectFail("POST", P.reject, STAFF_R, { id: pB }, 400, "请填写退回意见");
      await expectFail("POST", P.reject, STAFF_R, { id: pB, comment: "   " }, 400, "请填写退回意见");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pB } })).status, "pending");
      await must("POST", P.reject, STAFF_R, { id: pB, comment: "รูปไม่ชัด test r70" });
      const d = (await must("GET", `${P.detail}?id=${pB}`, STAFF_P)).item;
      assert.equal(d.status, "offline");
      assert.equal(d.offlineReason, "review_rejected");
      assert.equal(d.rejectComment, "รูปไม่ชัด test r70");
      const off = await must("GET", `${P.list}?status=offline`, STAFF_P);
      assert.ok(off.items.some((i: Row) => i.id === pB && i.rejectComment === "รูปไม่ชัด test r70"));
      assert.ok(!(await must("GET", P.pub, null)).items.some((i: Row) => i.id === pB));
      // 被退回的随便改（改品名、分类），再交
      await must("POST", P.update, STAFF_P, { id: pB, name: "test r70 ทดสอบ แก้แล้ว", categoryId: CAT1 });
      const again = (await must("POST", P.submit, STAFF_P, { id: pB })).item;
      assert.equal(again.status, "pending");
      assert.equal(again.rejectComment, null);
      assert.equal(again.offlineReason, null);
    });

    /* ==================== L 上架中改 ==================== */
    console.log("\n【上架中的商品】");
    await test("L 上架中改品名、分类、单位、起批量、仓库都拒；整张表单带上来但只改了单价和库存的成功", async () => {
      const locked: Row[] = [{ name: "test r70 ใหม่" }, { categoryId: CAT2 }, { unit: "box" }, { minOrderQty: 20 }, { warehouse: "guangzhou" }];
      for (const over of locked) await expectFail("POST", P.update, STAFF_P, { id: pA, ...over }, 400, "上架中的商品要先下架，才能改品名、分类、单位、起批量、仓库");
      const row = await db.clearanceProduct.findUnique({ where: { id: pA } });
      const d = (await must("POST", P.update, STAFF_P, { id: pA, ...goodBody(), unitPriceSatang: 9900, stock: 321, specText: "ใหม่ test r70", internalNote: "โน้ตใหม่" })).item;
      assert.equal(d.status, "listed");
      assert.equal(d.unitPriceSatang, 9900);
      assert.equal(d.stock, 321);
      assert.equal(d.frozenQty, 0);
      assert.equal(d.availableQty, 321);
      assert.equal(d.name, row.name);
      const a = (await audits({ resourceId: pA, action: "UPDATE" })).at(-1);
      assert.equal(JSON.parse(a.beforeJson).unitPriceSatang, 12550);
      assert.equal(JSON.parse(a.afterJson).unitPriceSatang, 9900);
      assert.match(a.remark, /unitPriceSatang、stock、specText、internalNote/);
      // 什么都没变：不写审计
      const n = await auditCount();
      await must("POST", P.update, STAFF_P, { id: pA, stock: 321 });
      assert.equal(await auditCount(), n);
    });

    await test("L 上架中删最后一张图拒；库存改成 0 → 自动已下架、原因卖完，审计 UPDATE + SOLD_OUT；客户列表里没了", async () => {
      const lone = (await db.clearanceProductImage.findMany({ where: { productId: pSelfPR } }));
      assert.equal(lone.length, 1);
      await expectFail("POST", P.imgDelete, STAFF_PR, { productId: pSelfPR, imageId: lone[0].id }, 400, "上架中的商品至少要留 1 张图片");
      const d = (await must("POST", P.update, STAFF_PR, { id: pSelfPR, stock: 0 })).item;
      assert.equal(d.status, "offline");
      assert.equal(d.offlineReason, "sold_out");
      assert.equal(d.stock, 0);
      const a = await audits({ resourceId: pSelfPR });
      assert.deepEqual(a.slice(-2).map((r: Row) => r.action), ["UPDATE", "SOLD_OUT"]);
      assert.equal(JSON.parse(a.at(-1).afterJson).offlineReason, "sold_out");
      assert.ok(!(await must("GET", P.pub, null)).items.some((i: Row) => i.id === pSelfPR));
    });

    await test("L 下架：自己发的能下（原因手动）；员工能下别人的（第 100 轮起都有审核权限）；草稿不能下；已下架的再下不报错", async () => {
      // pSelfAdmin（admin 发的、admin 自己审过）→ 只勾过发布的 STAFF_P 现在也能下
      const d = (await must("POST", P.offline, STAFF_P, { id: pSelfAdmin })).item;
      assert.equal(d.status, "offline");
      assert.equal(d.offlineReason, "manual");
      const n = await auditCount();
      await must("POST", P.offline, STAFF_R, { id: pSelfAdmin });
      assert.equal(await auditCount(), n, "已下架的再下写了审计");
      await expectFail("POST", P.offline, STAFF_P, { id: pNoImg }, 400, "只有上架中或待审核的商品能下架");
      // 待审核的自己撤回来
      const w = (await must("POST", P.offline, STAFF_P, { id: pB })).item;
      assert.equal(w.status, "offline");
      assert.equal(w.offlineReason, "manual");
    });

    await test("L admin 能改别的员工发的、员工只能改自己发的（第 100 轮）", async () => {
      await expectFail("POST", P.update, STAFF_R, { id: pNoImg, specText: "test r100 员工改别人的" }, 403, "只能改自己发布的商品");
      const d = (await must("POST", P.update, ADMIN, { id: pNoImg, specText: "test r100 admin 改的" })).item;
      assert.equal(d.specText, "test r100 admin 改的");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pNoImg } })).createdBy, STAFF_P, "admin 改了以后发布人不变");
      const a = (await audits({ resourceId: pNoImg, action: "UPDATE" })).at(-1);
      assert.equal(a.actorId, ADMIN);
    });

    /* ==================== V 谁看得到 ==================== */
    console.log("\n【谁看得到】");
    await test("V 所有员工都看得到本公司全部（第 100 轮）；isMine 只标自己发的；谁发的只有 admin 看得到；各状态件数对", async () => {
      const mine = await must("GET", `${P.list}?pageSize=100`, STAFF_P);
      const all = await db.clearanceProduct.count({ where: { companyId: CO, deletedAt: null } });
      assert.ok(all <= 100, "测试数据超过一页了");
      assert.equal(mine.total, all);
      assert.ok(mine.items.every((i: Row) => !("createdBy" in i) && !("createdByName" in i)));
      assert.equal(mine.items.filter((i: Row) => i.isMine).length, await db.clearanceProduct.count({ where: { companyId: CO, createdBy: STAFF_P, deletedAt: null } }));
      assert.equal((await must("GET", `${P.list}?pageSize=100`, STAFF_R)).total, all);
      assert.equal((await must("GET", `${P.list}?pageSize=100`, ADMIN)).total, all);
      const c = mine.counts;
      assert.deepEqual(Object.keys(c).sort(), ["draft", "listed", "offline", "pending"]);
      assert.equal(c.draft + c.pending + c.listed + c.offline, mine.total);
      assert.equal((await must("GET", `${P.detail}?id=${pSelfAdmin}`, STAFF_P)).item.isMine, false);
      // 有审核权限的员工读列表、详情：逐个断言没有 createdBy、createdByName（谁审的也没有）；只有 isMine
      const rList = (await must("GET", `${P.list}?pageSize=100`, STAFF_R)).items;
      assert.ok(rList.length > 0);
      for (const i of rList) for (const k of ["createdBy", "createdByName", "reviewedBy", "reviewedByName"]) assert.ok(!(k in i), `审核员工的列表里有 ${k}`);
      const rDetail = (await must("GET", `${P.detail}?id=${pSelfAdmin}`, STAFF_R)).item;
      for (const k of ["createdBy", "createdByName", "reviewedBy", "reviewedByName"]) assert.ok(!(k in rDetail), `审核员工的详情里有 ${k}`);
      assert.equal(rDetail.isMine, false);
      assert.ok(!JSON.stringify(rDetail).includes(ADMIN), "详情里漏了发布人账号");
      const aDetail = (await must("GET", `${P.detail}?id=${pSelfAdmin}`, ADMIN)).item;
      assert.equal(aDetail.createdBy, ADMIN);
      assert.equal(aDetail.createdByName, `名字${ADMIN}`);
      // 搜品名
      const s = await must("GET", `${P.list}?q=${encodeURIComponent("ไม่มีรูป")}`, STAFF_P);
      assert.deepEqual(s.items.map((i: Row) => i.id), [pNoImg]);
      await expectFail("GET", `${P.list}?status=bogus`, STAFF_P, undefined, 400);
    });

    await test("V 别家公司的员工、管理员读不到、改不了；客户、代理碰员工入口 403、没登录 401", async () => {
      await expectFail("GET", `${P.detail}?id=${pA}`, STAFF_X, undefined, 404);
      await expectFail("POST", P.update, STAFF_X, { id: pA, stock: 1 }, 404);
      await expectFail("POST", P.offline, ADMIN_X, { id: pA }, 404);
      await expectFail("GET", `${P.detail}?id=${pA}`, ADMIN_X, undefined, 404);
      assert.ok(!(await must("GET", P.list, ADMIN_X)).items.some((i: Row) => i.id === pA));
      for (const who of [C1, AGENT]) {
        await expectFail("GET", P.list, who, undefined, 403);
        await expectFail("POST", P.create, who, goodBody(), 403);
      }
      await expectFail("GET", P.list, null, undefined, 401);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: pA } })).status, "listed");
    });

    /* ==================== K 分类 ==================== */
    console.log("\n【分类】");
    await test("K admin 增、改名、调顺序、删生效；同名拒；员工 / 客户 / 代理调改动入口被拒；有发布权限的能读列表（带件数）", async () => {
      for (const who of [STAFF_PR, STAFF_P, C1, AGENT]) await expectFail("POST", P.catCreate, who, { name: "test r70 x" }, 403);
      await expectFail("POST", P.catCreate, null, { name: "test r70 x" }, 401);
      const created = (await must("POST", P.catCreate, ADMIN, { name: "test r70 ใหม่" })).item;
      assert.equal(created.productCount, 0);
      await expectFail("POST", P.catCreate, ADMIN, { name: "test r70 ใหม่" }, 400, "已经有同名的分类");
      await expectFail("POST", P.catCreate, ADMIN, { name: "" }, 400);
      await expectFail("POST", P.catCreate, ADMIN, { name: "ก".repeat(61) }, 400);
      await must("POST", P.catRename, ADMIN, { id: created.id, name: "test r70 เปลี่ยนชื่อ" });
      await expectFail("POST", P.catRename, ADMIN, { id: created.id, name: DEFAULT_CATEGORIES[1] }, 400, "已经有同名的分类");
      await expectFail("POST", P.catRename, ADMIN, { id: otherCats[0].id, name: "x" }, 404);
      await expectFail("POST", P.catRename, STAFF_PR, { id: created.id, name: "x" }, 403);
      let list = (await must("GET", P.catList, STAFF_P)).items;
      const ids = list.map((c: Row) => c.id);
      assert.equal(list.at(-1).name, "test r70 เปลี่ยนชื่อ");
      assert.equal(list.find((c: Row) => c.id === CAT1).productCount, await db.clearanceProduct.count({ where: { categoryId: CAT1, deletedAt: null } }));
      const reordered = [ids.at(-1), ...ids.slice(0, -1)];
      list = (await must("POST", P.catReorder, ADMIN, { ids: reordered })).items;
      assert.deepEqual(list.map((c: Row) => c.id), reordered);
      assert.deepEqual(list.map((c: Row) => c.sortOrder), reordered.map((_: unknown, i: number) => i + 1));
      await expectFail("POST", P.catReorder, ADMIN, { ids: reordered.slice(1) }, 400);
      await expectFail("POST", P.catReorder, ADMIN, { ids: [...reordered.slice(0, -1), otherCats[0].id] }, 400);
      await expectFail("POST", P.catReorder, STAFF_R, { ids: reordered }, 403);
      await must("POST", P.catDelete, ADMIN, { id: created.id });
      assert.ok(!(await must("GET", P.catList, ADMIN)).items.some((c: Row) => c.id === created.id));
      assert.ok((await db.clearanceCategory.findUnique({ where: { id: created.id } })).deletedAt, "删除不是标记删除");
      await must("POST", P.catDelete, ADMIN, { id: created.id });
      await expectFail("POST", P.catDelete, ADMIN, { id: otherCats[0].id }, 404);
      const kinds = (await audits({ resourceType: "ClearanceCategory", resourceId: created.id })).map((r: Row) => r.action);
      assert.deepEqual(kinds, ["CREATE", "RENAME", "DELETE"]);
      assert.equal((await audits({ resourceType: "ClearanceCategory", action: "REORDER" })).length, 1);
    });

    await test("K 有商品在用的分类删不掉（回「还有 N 件商品在这个分类」，N 对）；员工删被拒", async () => {
      const n = await db.clearanceProduct.count({ where: { companyId: CO, categoryId: CAT1, deletedAt: null } });
      assert.ok(n > 0);
      await expectFail("POST", P.catDelete, ADMIN, { id: CAT1 }, 400, `还有 ${n} 件商品在这个分类`);
      await expectFail("POST", P.catDelete, STAFF_PR, { id: CAT1 }, 403);
      assert.equal((await db.clearanceCategory.findUnique({ where: { id: CAT1 } })).deletedAt, null);
    });

    /* ==================== U 客户 ==================== */
    console.log("\n【客户】");
    // 多放几件上架的：不同分类、不同上架时间
    const listedIds: string[] = [pA];
    for (const [i, cat] of [CAT2, CAT1, CAT2].entries()) {
      const id = (await must("POST", P.create, STAFF_P, goodBody({ name: `test r70 ทดสอบ ชิ้นที่ ${i}`, categoryId: cat, minOrderQty: 5 + i, stock: 100 + i }))).item.id;
      await must("POST", P.upload, STAFF_P, imageBody(id, "webp"));
      await must("POST", P.submit, STAFF_P, { id });
      await new Promise((r) => setTimeout(r, 15));
      await must("POST", P.approve, STAFF_R, { id });
      listedIds.unshift(id);
    }
    // 别家公司也上架一件
    const xId = (await must("POST", P.create, STAFF_X, goodBody({ categoryId: otherCats[0].id, name: "test r70 ทดสอบ บริษัทอื่น" }))).item.id;
    await must("POST", P.upload, STAFF_X, imageBody(xId));
    await must("POST", P.submit, STAFF_X, { id: xId });
    await must("POST", P.approve, ADMIN_X, { id: xId });

    await test("U 不登录的列表：只有本公司上架的、最新上架在前；每件五个字段不多不少（逐个断言）；带公司参数不认；可按分类筛", async () => {
      const pub = await must("GET", `${P.pub}?pageSize=30&companyId=${OTHER_CO}`, null);
      assert.deepEqual(pub.items.map((i: Row) => i.id), listedIds);
      assert.equal(pub.total, listedIds.length);
      for (const item of pub.items) {
        assert.deepEqual(Object.keys(item).sort(), ["id", "mainImageUrl", "name", "unit", "unitPriceSatang"]);
        assert.equal(typeof item.id, "string");
        assert.match(item.mainImageUrl, /^\/images\/clearance_/);
        assert.equal(typeof item.name, "string");
        assert.equal(typeof item.unitPriceSatang, "number");
        assert.ok(["piece", "box", "kg"].includes(item.unit));
        for (const k of ["internalNote", "createdBy", "reviewedBy", "viewCount", "stock", "availableQty", "minOrderQty", "categoryId", "specText", "warehouse"]) assert.ok(!(k in item), `不登录列表里有 ${k}`);
      }
      const json = JSON.stringify(pub);
      assert.ok(!json.includes("โรงงาน") && !json.includes(STAFF_P) && !json.includes(STAFF_R), "不登录列表里漏了内部备注或员工编号");
      // 带客户令牌 / 别家公司客户令牌也只看规则定的公司
      assert.deepEqual((await must("GET", P.pub, CX)).items.map((i: Row) => i.id), listedIds);
      const byCat = await must("GET", `${P.pub}?categoryId=${CAT2}`, null);
      assert.ok(byCat.items.length > 0 && byCat.items.every((i: Row) => listedIds.includes(i.id)));
      assert.equal(byCat.total, await db.clearanceProduct.count({ where: { companyId: CO, status: "listed", deletedAt: null, categoryId: CAT2 } }));
      assert.equal((await must("GET", `${P.pub}?categoryId=${otherCats[0].id}`, null)).total, 0);
      // 分页：每页最多 30 件
      const page = await must("GET", `${P.pub}?pageSize=500&page=1`, null);
      assert.equal(page.pageSize, 30);
      const p2 = await must("GET", `${P.pub}?pageSize=2&page=2`, null);
      assert.deepEqual(p2.items.map((i: Row) => i.id), listedIds.slice(2, 4));
    });

    await test("U 不登录列表认公司的规则：配了 CLEARANCE_PUBLIC_COMPANY_ID 用它；没配时有正常管理员的公司正好一家才用；两家都有就空列表", async () => {
      assert.equal(await clientMod.resolvePublicClearanceCompanyId({ CLEARANCE_PUBLIC_COMPANY_ID: OTHER_CO } as any), OTHER_CO);
      assert.equal(await clientMod.resolvePublicClearanceCompanyId({ CLEARANCE_PUBLIC_COMPANY_ID: "bad co!" } as any), null);
      assert.equal(await clientMod.resolvePublicClearanceCompanyId({} as any), null, "两家公司都有管理员时不该猜");
      await db.user.update({ where: { id: ADMIN_X }, data: { status: "disabled" } });
      try {
        assert.equal(await clientMod.resolvePublicClearanceCompanyId({} as any), CO);
      } finally {
        await db.user.update({ where: { id: ADMIN_X }, data: { status: "active" } });
      }
      const empty = await clientMod.listPublicClearance(null, { categoryId: null, page: 1, pageSize: 20 });
      assert.deepEqual(empty, { items: [], page: 1, pageSize: 20, total: 0 });
    });

    await test("U 登录客户的列表：多出起批量、可选数量、分类（九个字段不多不少）；只给 client；封号的当没登录", async () => {
      const r = await must("GET", `${P.cList}?pageSize=30`, C1);
      assert.deepEqual(r.items.map((i: Row) => i.id), listedIds);
      for (const item of r.items) {
        assert.deepEqual(Object.keys(item).sort(), ["availableQty", "categoryId", "categoryName", "id", "mainImageUrl", "minOrderQty", "name", "unit", "unitPriceSatang"]);
        const row = await db.clearanceProduct.findUnique({ where: { id: item.id }, include: { category: true } });
        assert.equal(item.minOrderQty, row.minOrderQty);
        assert.equal(item.availableQty, row.stock);
        assert.equal(item.categoryId, row.categoryId);
        assert.equal(item.categoryName, row.category.name);
      }
      assert.equal((await must("GET", P.cList, AC)).total, listedIds.length, "代理名下的客户也是 client");
      for (const who of [STAFF_P, ADMIN]) await expectFail("GET", P.cList, who, undefined, 403);
      await expectFail("GET", P.cList, AGENT, undefined, 403);
      await expectFail("GET", P.cList, null, undefined, 401);
      await db.user.update({ where: { id: BANNED }, data: { status: "banned" } });
      await expectFail("GET", P.cList, BANNED, undefined, 401);
      await expectFail("GET", `${P.cDetail}?id=${pA}`, BANNED, undefined, 401);
      // 别家公司的客户只看到别家公司的
      assert.deepEqual((await must("GET", P.cList, CX)).items.map((i: Row) => i.id), [xId]);
      const cc = (await must("GET", P.cCats, C1)).items;
      assert.deepEqual(cc.map((c: Row) => c.name), DEFAULT_CATEGORIES, "客户读到的分类不对（删掉的不该出现）");
      for (const c of cc) assert.deepEqual(Object.keys(c).sort(), ["id", "name"]);
      await expectFail("GET", P.cCats, STAFF_P, undefined, 403);
    });

    await test("U 登录客户的详情：全部图片、品名、单价、单位、起批量、可选数量、规格、仓库、分类；内部备注、建的人、审的人、浏览次数逐个断言不存在", async () => {
      const d = (await must("GET", `${P.cDetail}?id=${pA}`, C1)).item;
      // 第 99 轮多了 locationProvince（货在泰国哪个府；员工发的是 null）
      assert.deepEqual(Object.keys(d).sort(), ["availableQty", "categoryId", "categoryName", "id", "images", "locationProvince", "minOrderQty", "name", "specText", "unit", "unitPriceSatang", "warehouse"]);
      assert.equal(d.locationProvince, null);
      for (const k of ["internalNote", "createdBy", "reviewedBy", "viewCount"]) assert.ok(!(k in d), `详情里有 ${k}`);
      for (const k of ["createdByName", "reviewedByName", "stock", "frozenQty", "rejectComment", "companyId"]) assert.ok(!(k in d), `详情里有 ${k}`);
      const json = JSON.stringify(d);
      assert.ok(!json.includes("โน้ตใหม่") && !json.includes(STAFF_P) && !json.includes(STAFF_R));
      const staffView = (await must("GET", `${P.detail}?id=${pA}`, STAFF_P)).item;
      assert.deepEqual(d.images, staffView.images.map((i: Row) => i.imageUrl));
      assert.equal(d.images.length, 9);
      assert.equal(d.warehouse, "yiwu");
      assert.equal(d.availableQty, 321);
      assert.equal(d.categoryName, DEFAULT_CATEGORIES[0]);
    });

    await test("U 下架的、删除的、别家公司的、不存在的详情都找不到（404）", async () => {
      await expectFail("GET", `${P.cDetail}?id=${pSelfAdmin}`, C1, undefined, 404, "找不到这件商品");
      await expectFail("GET", `${P.cDetail}?id=${pNoImg}`, C1, undefined, 404);
      await expectFail("GET", `${P.cDetail}?id=${xId}`, C1, undefined, 404);
      await expectFail("GET", `${P.cDetail}?id=nope`, C1, undefined, 404);
      await expectFail("GET", `${P.cDetail}`, C1, undefined, 404);
      const victim = listedIds[0];
      await raw.$executeRawUnsafe(`UPDATE clearance_products SET deleted_at = now() WHERE id = '${victim}'`);
      try {
        await expectFail("GET", `${P.cDetail}?id=${victim}`, C1, undefined, 404);
        assert.ok(!(await must("GET", P.pub, null)).items.some((i: Row) => i.id === victim));
        await expectFail("GET", `${P.detail}?id=${victim}`, STAFF_P, undefined, 404);
      } finally {
        await raw.$executeRawUnsafe(`UPDATE clearance_products SET deleted_at = NULL WHERE id = '${victim}'`);
      }
    });

    await test("U 浏览次数：同一个客户 10 分钟内重复打开只加 1；换个客户再加 1；过了 10 分钟再加 1；不改 updated_at", async () => {
      clientMod.__resetClearanceViewDedupeForTest();
      const id = listedIds[1];
      const row0 = await db.clearanceProduct.findUnique({ where: { id } });
      for (let i = 0; i < 3; i++) await must("GET", `${P.cDetail}?id=${id}`, C1);
      let row = await db.clearanceProduct.findUnique({ where: { id } });
      assert.equal(row.viewCount, row0.viewCount + 1);
      assert.equal(row.updatedAt.getTime(), row0.updatedAt.getTime(), "加浏览次数改了 updated_at");
      await must("GET", `${P.cDetail}?id=${id}`, C2);
      await must("GET", `${P.cDetail}?id=${id}`, C2);
      row = await db.clearanceProduct.findUnique({ where: { id } });
      assert.equal(row.viewCount, row0.viewCount + 2);
      await clientMod.getClientClearanceDetail(CO, C1, id, Date.now() + 9 * 60_000);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id } })).viewCount, row0.viewCount + 2, "10 分钟内又加了");
      await clientMod.getClientClearanceDetail(CO, C1, id, Date.now() + 10 * 60_000 + 1000);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id } })).viewCount, row0.viewCount + 3);
      // 员工那边看得到浏览次数
      assert.equal((await must("GET", `${P.detail}?id=${id}`, STAFF_P)).item.viewCount, row0.viewCount + 3);
    });

    /* ==================== A 审计 ==================== */
    console.log("\n【审计】");
    await test("A 主测商品的审计从头到尾一条不少、顺序对、谁做的对；每条都是本公司、资源类型对", async () => {
      const a = await audits({ resourceId: pA });
      const actions = a.map((r: Row) => r.action);
      assert.deepEqual(actions, ["CREATE", ...Array(9).fill("IMAGE_ADD"), "IMAGE_DELETE", "IMAGE_REORDER", "IMAGE_ADD", "SUBMIT", "APPROVE", "UPDATE"]);
      const who = Object.fromEntries(a.map((r: Row) => [r.action, r.actorId]));
      assert.equal(who.APPROVE, STAFF_R);
      assert.equal(who.SUBMIT, STAFF_P);
      assert.ok(a.every((r: Row) => r.companyId === CO && r.resourceType === "ClearanceProduct"));
      const approve = a.find((r: Row) => r.action === "APPROVE");
      assert.equal(JSON.parse(approve.beforeJson).status, "pending");
      assert.equal(JSON.parse(approve.afterJson).status, "listed");
      const b = (await audits({ resourceId: pB })).map((r: Row) => r.action);
      assert.deepEqual(b, ["CREATE", "IMAGE_ADD", "SUBMIT", "REJECT", "UPDATE", "SUBMIT", "OFFLINE"]);
      const rej = (await audits({ resourceId: pB, action: "REJECT" }))[0];
      assert.equal(JSON.parse(rej.afterJson).rejectComment, "รูปไม่ชัด test r70");
      assert.equal(rej.actorId, STAFF_R);
      const offl = (await audits({ resourceId: pSelfAdmin, action: "OFFLINE" }));
      assert.equal(offl.length, 1);
      assert.equal(offl[0].actorId, STAFF_P, "第 100 轮起只勾过发布的员工也能下架别人的");
      // 别家公司的操作记在别家公司
      assert.ok((await audits({ resourceId: xId })).every((r: Row) => r.companyId === OTHER_CO));
    });

    await test("U 不登录的分类列表：本公司没删的、按顺序，每个只有 id、name 两个字段；已删除的不出现；带公司参数 / 别家令牌不认；认不出公司回空", async () => {
      const r = await must("GET", `/client/clearance-categories/public?companyId=${OTHER_CO}`, null);
      const alive = await db.clearanceCategory.findMany({ where: { companyId: CO, deletedAt: null }, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }] });
      assert.deepEqual(r.items.map((c: Row) => c.id), alive.map((c: Row) => c.id));
      assert.deepEqual(r.items.map((c: Row) => c.name), DEFAULT_CATEGORIES);
      for (const c of r.items) {
        assert.deepEqual(Object.keys(c).sort(), ["id", "name"]);
        assert.equal(typeof c.id, "string");
        assert.equal(typeof c.name, "string");
      }
      const deleted = await db.clearanceCategory.findMany({ where: { companyId: CO, NOT: { deletedAt: null } } });
      assert.ok(deleted.length >= 2, "前面删过的分类应该还在表里");
      for (const d of deleted) assert.ok(!r.items.some((c: Row) => c.id === d.id), `已删除的分类出现了：${d.name}`);
      assert.deepEqual((await must("GET", "/client/clearance-categories/public", CX)).items.map((c: Row) => c.id), alive.map((c: Row) => c.id));
      const { listPublicCategories } = await import("../apps/api/src/modules/clearance/categories");
      assert.deepEqual(await listPublicCategories(null), []);
    });

    await test("U 不登录的分类列表也按 IP 限流：同一个 IP 一分钟超过 120 次回 429，别的 IP 照常", async () => {
      const hdr = { "x-real-ip": "203.0.113.87" };
      let last = 0;
      for (let i = 0; i < 121; i++) last = (await http("GET", "/client/clearance-categories/public", null, undefined, hdr)).status;
      assert.equal(last, 429);
      assert.equal((await http("GET", "/client/clearance-categories/public", null, undefined, { "x-real-ip": "203.0.113.88" })).status, 200);
    });

    await test("U 不登录的列表按 IP 限流：同一个 IP 一分钟超过 120 次回 429，别的 IP 照常", async () => {
      const hdr = { "x-real-ip": "203.0.113.77" };
      let last = 0;
      for (let i = 0; i < 121; i++) last = (await http("GET", P.pub, null, undefined, hdr)).status;
      assert.equal(last, 429);
      assert.equal((await http("GET", P.pub, null, undefined, { "x-real-ip": "203.0.113.78" })).status, 200);
    });

    await test("服务器没出过 500（日志里没有 unhandled error）", async () => {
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
