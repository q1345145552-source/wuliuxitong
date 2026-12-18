// 第 84 轮，独立临时库和图片目录。只在显式启用的本机 / CI 运行。
// 在空库建立本轮之前的结构和两家公司的测试资料，再单独执行货源迁移两次。
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
const MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261218_sourcing_products/migration.sql");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const INQUIRY_MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261219_sourcing_inquiries/migration.sql");
const PUSH_MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261221_sourcing_arrivals/migration.sql");
const QUOTE_MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261220_sourcing_quotes/migration.sql");
const FREIGHT_MIGRATION = path.join(ROOT, "apps/api/prisma/migrations/20261222_sourcing_freight/migration.sql");
const NEW_TABLES = ["sourcing_categories", "sourcing_factories", "sourcing_inquiries", "sourcing_inquiry_messages", "sourcing_product_images", "sourcing_products"];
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

  const tmpName = `zz_tmp_sourcing_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-sourcing-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const baseline = path.join(imagesDir, "before.prisma");
    const schema = readFileSync(SCHEMA, "utf8").replace(/^model Sourcing(?:ArrivalBatch|Category|Product|ProductImage|Factory|FreightRate|FreightTransit|Inquiry|InquiryMessage|Quote|QuoteLine) \{[\s\S]*?^\}/gm, "");
    writeFileSync(baseline, schema);
    const ddl = runPrisma(["migrate", "diff", "--from-empty", "--to-schema-datamodel", baseline, "--script"], tmpUrl);
    assert.equal(ddl.code, 0, ddl.out.slice(-400));
    const setup = path.join(imagesDir, "before.sql");
    writeFileSync(setup, ddl.out + `
      ALTER TABLE staff_permissions ADD CONSTRAINT staff_permissions_permission_check
      CHECK (permission IN ('clearance_publish','clearance_review'));`);
    const built = runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", setup], tmpUrl);
    assert.equal(built.code, 0, built.out.slice(-400));
    const initialFiles = readdirSync(imagesDir);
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

    const prior = await raw.staffPermission.create({ data: { companyId: CO, userId: STAFF_N, permission: "clearance_publish", grantedBy: ADMIN } });
    const priorCat = await raw.clearanceCategory.create({ data: { companyId: CO, name: "旧分类", sortOrder: 1 } });
    const migrationRuns: Array<{ code: number; out: string }> = [];
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", MIGRATION], tmpUrl));

    const beforeInquiry = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map(r => r.t);
    assert.deepEqual(beforeInquiry.filter(t => !tablesBefore.includes(t)), NEW_TABLES.filter(t => !t.startsWith("sourcing_inquir")));
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", INQUIRY_MIGRATION], tmpUrl));

    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", QUOTE_MIGRATION], tmpUrl));
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", PUSH_MIGRATION], tmpUrl));
    for (let n = 0; n < 2; n++) migrationRuns.push(runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", FREIGHT_MIGRATION], tmpUrl));
    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;
    process.env.CLEARANCE_PUBLIC_COMPANY_ID = CO;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerSourcingRoutes } = await import("../apps/api/src/modules/sourcing/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const oldRoutes = await import("../apps/api/src/modules/clearance/routes");
    const db = prisma;

    const PORT = await freePort();
    const app = createApp();
    registerSourcingRoutes(app);
    oldRoutes.registerClearanceRoutes(app);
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
      mine: "/staff/sourcing-permissions/mine", adminList: "/admin/sourcing-permissions/list", set: "/admin/sourcing-permissions/set",
      catList: "/staff/sourcing-categories/list", catCreate: "/admin/sourcing-categories/create", catRename: "/admin/sourcing-categories/rename",
      catReorder: "/admin/sourcing-categories/reorder", catDelete: "/admin/sourcing-categories/delete",
      list: "/staff/sourcing-products/list", detail: "/staff/sourcing-products/detail", create: "/staff/sourcing-products/create",
      update: "/staff/sourcing-products/update", upload: "/staff/sourcing-products/images/upload", imgDelete: "/staff/sourcing-products/images/delete",
      imgReorder: "/staff/sourcing-products/images/reorder", submit: "/staff/sourcing-products/submit", offline: "/staff/sourcing-products/offline",
      pending: "/staff/sourcing-review/pending", approve: "/staff/sourcing-review/approve", reject: "/staff/sourcing-review/reject",
      pub: "/client/sourcing-products/public", cList: "/client/sourcing-products/list", cDetail: "/client/sourcing-products/detail",
      cCats: "/client/sourcing-categories/list",
    };
    const files = () => readdirSync(imagesDir).filter(f => !initialFiles.includes(f)).sort();
    const productCount = () => db.sourcingProduct.count();
    const audits = (where: Row = {}) => db.auditLog.findMany({ where: { resourceType: { in: ["SourcingProduct", "SourcingCategory", "StaffPermission"] }, ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
    const auditCount = async () => (await audits()).length;

    const cats = await db.sourcingCategory.findMany({ where: { companyId: CO }, orderBy: { sortOrder: "asc" } });
    const otherCats = await db.sourcingCategory.findMany({ where: { companyId: OTHER_CO }, orderBy: { sortOrder: "asc" } });
    const CAT1 = cats[0]?.id, CAT2 = cats[1]?.id;
    const F = "/staff/sourcing-factories/";
    const factory = { factoryName: "内部工厂", city: "เซี่ยงไฮ้", foundedYear: 1990, phone: "13800138000",
      contactName: "内部联系人", wechat: "wechatSecret", address: "内部地址", internalNote: "工厂备注" };
    let factoryId = "", deletedFactory = "", otherFactory = "";
    const goodBody = (over: Row = {}) => ({
      nameTh: "test r84 ทดสอบ เสื้อยืด", categoryId: CAT1, unitPriceFen: 850, unit: "piece", minOrderQty: 10, factoryId,
      specText: "ไซส์ M-XL test r84", nameZh: "中文产品", internalNote: "โรงงาน 138-0000-0000（内部）",
      cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 35.5, unitsPerCarton: 100, cargoType: "normal", shipWarehouseId: "wh_yiwu_01", ...over,
    });
    const imageBody = (productId: string, kind: "jpeg" | "png" | "webp" = "jpeg", buf = fakeImage(kind)) => ({ productId, image: { mime: MIME[kind], base64: buf.toString("base64") } });

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 迁移两遍、设计图和结构体检、原权限和原分类不变", async () => {
      assert.deepEqual(await raw.staffPermission.findMany(), [prior]);
      assert.deepEqual(await raw.clearanceCategory.findMany(), [priorCat]);
      migrationRuns.forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 遍失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      assert.deepEqual(tablesAfter.filter((t) => !tablesBefore.includes(t)), ["sourcing_arrival_batches", "sourcing_categories", "sourcing_factories",
        "sourcing_freight_rates", "sourcing_freight_transit", ...NEW_TABLES.slice(2), "sourcing_quote_lines", "sourcing_quotes"]);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      for (const file of [MIGRATION, FREIGHT_MIGRATION]) {
        const sql = readFileSync(file, "utf8").replace(/--.*$/gm, "");
        assert.doesNotMatch(sql, /DROP (TABLE|COLUMN)|TRUNCATE|DELETE FROM/i);
        assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b/i.test(sql), "迁移里改了已有数据");
      }
      const checks = (await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conname IN ('sourcing_products_values_check','staff_permissions_permission_check',
        'sourcing_products_carton_check','sourcing_freight_rates_values_check','sourcing_freight_transit_values_check') ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(checks, ["sourcing_freight_rates_values_check", "sourcing_freight_transit_values_check", "sourcing_products_carton_check",
        "sourcing_products_values_check", "staff_permissions_permission_check"]);
    });

    if (process.argv.includes("--freight")) {
      const { testSourcingFreight } = await import("./test-sourcing-freight-db");
      await testSourcingFreight({ db, raw, test, must, expectFail, files, http, factory, CO, OTHER_CO, ADMIN, ADMIN_X, CX,
        C1, C2, STAFF_N, STAFF_R, STAFF_X, AGENT, BANNED, CAT1, otherCategory: otherCats[0].id });
      await prisma.$disconnect();
      return;
    }
    if (process.argv.includes("--push") || process.argv.includes("--inquiries") || process.argv.includes("--quotes")) {
      const run = process.argv.includes("--push") ? (await import("./test-sourcing-push-db")).testSourcingPush
        : process.argv.includes("--quotes") ? (await import("./test-sourcing-quotes-db")).testSourcingQuotes
        : (await import("./test-sourcing-inquiries-db")).testSourcingInquiries;
      await run({ db, test, must, expectFail, files, http, factory, CO, OTHER_CO, ADMIN,
        C1, C2, STAFF_N, STAFF_R, STAFF_X, AGENT, BANNED, CAT1, otherCategory: otherCats[0].id });
      await prisma.$disconnect();
      return;
    }

    await test("M 每家公司 5 个默认分类，顺序和名字对；连跑两遍不多放", async () => {
      for (const co of [CO, OTHER_CO]) {
        const rows = await db.sourcingCategory.findMany({ where: { companyId: co }, orderBy: { sortOrder: "asc" } });
        assert.deepEqual(rows.map((r: Row) => r.categoryName), DEFAULT_CATEGORIES, `${co} 的默认分类不对`);
        assert.deepEqual(rows.map((r: Row) => r.sortOrder), [1, 2, 3, 4, 5]);
        assert.ok(rows.every((r: Row) => r.deletedAt === null));
      }
      assert.equal(await db.sourcingCategory.count(), 10);
      // 数据库这一层也挡：键不在清单里的写不进去
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO staff_permissions (id, company_id, user_id, permission, granted_by) VALUES ('x', '${CO}', '${STAFF_N}', 'super', '${ADMIN}')`));
    });

    /* ==================== P 权限 ==================== */
    console.log("\n【员工权限】");
    await test("P 未勾选员工和管理员都有两项权限，客户和代理拒绝", async () => {
      for (const user of [STAFF_N, ADMIN]) {
        assert.deepEqual((await must("GET", P.mine, user)).permissions, ["sourcing_publish", "sourcing_review"]);
        for (const path of [P.pending, P.list, P.catList]) await must("GET", path, user);
      }
      await expectFail("GET", P.mine, C1, undefined, 403);
      await expectFail("GET", P.mine, AGENT, undefined, 403);
      await expectFail("GET", P.mine, null, undefined, 401);
      assert.equal(await productCount(), 0);
    });

    await test("P 开关入口只给 admin：员工 / 客户 / 代理 403、没登录 401；admin 塞别家公司的员工、客户、管理员编号都是找不到；键不对 400", async () => {
      const body = { userId: STAFF_P, permission: "sourcing_publish", enabled: true };
      for (const who of [STAFF_N, STAFF_PR, C1, AGENT]) {
        await expectFail("POST", P.set, who, body, 403);
        await expectFail("GET", P.adminList, who, undefined, 403);
      }
      await expectFail("POST", P.set, null, body, 401);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_X, permission: "sourcing_publish", enabled: true }, 404, "找不到这个员工");
      await expectFail("POST", P.set, ADMIN, { userId: C1, permission: "sourcing_publish", enabled: true }, 404);
      await expectFail("POST", P.set, ADMIN, { userId: ADMIN, permission: "sourcing_publish", enabled: true }, 404);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_P, permission: "super", enabled: true }, 400);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_P, permission: "sourcing_publish", enabled: "yes" }, 400);
      // 请求里带的公司不认：带上别家公司也只在自己公司里找
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_X, permission: "sourcing_publish", enabled: true, companyId: OTHER_CO }, 404);
      assert.equal(await db.staffPermission.count(), 1);
      assert.equal(await auditCount(), 0, "被拒的写了审计");
    });

    await test("P admin 勾选：发布 → STAFF_P、审核 → STAFF_R、两项 → STAFF_PR；列表对；再勾一次不重复写；别家公司 admin 给自己员工勾", async () => {
      await must("POST", P.set, ADMIN, { userId: STAFF_P, permission: "sourcing_publish", enabled: true });
      await must("POST", P.set, ADMIN, { userId: STAFF_R, permission: "sourcing_review", enabled: true });
      await must("POST", P.set, ADMIN, { userId: STAFF_PR, permission: "sourcing_publish", enabled: true });
      const item = (await must("POST", P.set, ADMIN, { userId: STAFF_PR, permission: "sourcing_review", enabled: true })).item;
      assert.deepEqual(item, { userId: STAFF_PR, status: "active", permissions: { sourcing_publish: true, sourcing_review: true } });
      const before = await auditCount();
      await must("POST", P.set, ADMIN, { userId: STAFF_P, permission: "sourcing_publish", enabled: true });
      assert.equal(await auditCount(), before, "值没变也写了审计");
      const list = (await must("GET", P.adminList, ADMIN)).items;
      assert.deepEqual(list.map((r: Row) => r.userId), [STAFF_N, STAFF_P, STAFF_PR, STAFF_R].sort(), "列表里混进了别的角色或别家公司");
      const by = Object.fromEntries(list.map((r: Row) => [r.userId, r.permissions]));
      assert.deepEqual(by[STAFF_P], { sourcing_publish: true, sourcing_review: false });
      assert.deepEqual(by[STAFF_R], { sourcing_publish: false, sourcing_review: true });
      assert.deepEqual(by[STAFF_N], { sourcing_publish: false, sourcing_review: false });
      await must("POST", P.set, ADMIN_X, { userId: STAFF_X, permission: "sourcing_publish", enabled: true });
      assert.deepEqual((await must("GET", P.mine, STAFF_P)).permissions, ["sourcing_publish", "sourcing_review"]);
      assert.deepEqual((await must("GET", P.mine, STAFF_R)).permissions, ["sourcing_publish", "sourcing_review"]);
    });

    await test("P 两边权限键不能互用（第 100 轮起尾货也对所有员工放开：员工进得了尾货发布入口，空内容按校验拒）", async () => {
      await expectFail("POST", "/staff/clearance-products/create", STAFF_P, {}, 400);
      await expectFail("POST", P.set, ADMIN, { userId: STAFF_P, permission: "clearance_publish", enabled: true }, 400);
      await expectFail("POST", "/admin/clearance-permissions/set", ADMIN, { userId: STAFF_P, permission: "sourcing_review", enabled: true }, 400);
    });

    await test("F 工厂校验、共享、跨公司隔离、搜索和软删除", async () => {
      for (const bad of [{ city: "" }, { city: "ก".repeat(41) }, { foundedYear: 1899 }, { foundedYear: new Date().getFullYear()+1 }, { foundedYear: 2000.3 }]) {
        await expectFail("POST", F+"create", STAFF_P, { ...factory, ...bad }, 400);
      }
      factoryId = (await must("POST", F+"create", STAFF_N, { ...factory, companyId: OTHER_CO })).item.id;
      assert.equal((await must("GET", F+"detail?id="+factoryId, STAFF_R)).item.phone, factory.phone);
      for (const q of [factory.city, factory.factoryName]) assert.equal((await must("GET", F+"list?q="+encodeURIComponent(q), STAFF_PR)).total, 1);
      await must("POST", F+"update", STAFF_PR, { id: factoryId, wechat: "newSecret" });
      await expectFail("GET", F+"detail?id="+factoryId, ADMIN_X, undefined, 404);
      await expectFail("POST", F+"update", STAFF_X, { id: factoryId, city: "x" }, 404);
      await expectFail("POST", F+"delete", STAFF_X, { id: factoryId }, 404);
      otherFactory = (await must("POST", F+"create", STAFF_X, factory)).item.id;
      deletedFactory = (await must("POST", F+"create", ADMIN, factory)).item.id;
      await must("POST", F+"delete", STAFF_P, { id: deletedFactory });
      await expectFail("GET", F+"detail?id="+deletedFactory, ADMIN, undefined, 404);
      assert.ok((await raw.sourcingFactory.findUniqueOrThrow({ where: { id: deletedFactory } })).deletedAt);
      for (const [resourceId, action] of [[factoryId,"CREATE"],[factoryId,"UPDATE"],[deletedFactory,"DELETE"]]) {
        assert.equal((await audits({ resourceType: "SourcingFactory", resourceId, action })).length, 1);
      }
    });
    await test("P 只勾一项也可发布和审核", async () => {
      await must("GET", P.pending, STAFF_P);
      await must("POST", P.create, STAFF_R, goodBody());
      assert.equal((await must("POST", P.create, ADMIN, goodBody({ nameTh: "test r84 ทดสอบ แอดมิน" }))).item.createdBy, ADMIN);
      await must("GET", P.pending, ADMIN);
    });

    /* ==================== C 新建 ==================== */
    console.log("\n【新建产品】");
    await test("C 每个栏目的反面都 400、表里不多一条、不写审计", async () => {
      await must("POST", P.catCreate, ADMIN, { categoryName: "test r84 ลบแล้ว" });
      const delCat = (await must("GET", P.catList, ADMIN)).items.find((c: Row) => c.categoryName === "test r84 ลบแล้ว");
      await must("POST", P.catDelete, ADMIN, { id: delCat.id });
      const before = await productCount();
      const auditBefore = await auditCount();
      const cases: Array<[string, Row]> = [
        ["单位列表外", { unit: "bag" }], ["未选工厂", { factoryId: undefined }], ["工厂不存在", { factoryId: "missing" }],
        ["已删工厂", { factoryId: deletedFactory }], ["外公司工厂", { factoryId: otherFactory }],
        ["起订量 0", { minOrderQty: 0 }], ["起订量负数", { minOrderQty: -5 }], ["起订量小数", { minOrderQty: 1.5 }], ["起订量字符串", { minOrderQty: "10" }],
        ["单价 0", { unitPriceFen: 0 }], ["单价负数", { unitPriceFen: -100 }], ["单价超上限", { unitPriceFen: 100_000_001 }], ["单价小数", { unitPriceFen: 125.5 }],
        ["品名空", { nameTh: "" }], ["品名全空格", { nameTh: "   " }], ["品名超长", { nameTh: "ก".repeat(121) }], ["品名换行", { nameTh: "test r84\nทดสอบ" }],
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

    let pA = "";      // STAFF_P 的主测产品
    await test("C 正好在边界上的收（品名 120 字、单价 100 万元）；请求里带的公司、状态、建的人、浏览次数一概不认；存成草稿、审计一条", async () => {
      const edge = (await must("POST", P.create, STAFF_P, goodBody({ nameTh: "ก".repeat(120), unitPriceFen: 100_000_000 }))).item;
      assert.equal(edge.nameTh.length, 120);
      const item = (await must("POST", P.create, STAFF_P, goodBody({ companyId: OTHER_CO, status: "listed", createdBy: ADMIN, viewCount: 99, reviewedBy: STAFF_R }))).item;
      pA = item.id;
      const row = await db.sourcingProduct.findUniqueOrThrow({ where: { id: pA } });
      assert.equal(row.companyId, CO);
      assert.equal(row.status, "draft");
      assert.equal(row.createdBy, STAFF_P);
      assert.equal(row.viewCount, 0);
      assert.equal(row.reviewedBy, null);
      assert.equal(row.unitPriceFen, 850);
      assert.equal(item.categoryName, DEFAULT_CATEGORIES[0]);
      assert.equal(item.internalNote, "โรงงาน 138-0000-0000（内部）");
      assert.deepEqual(item.images, []);
      const a = await audits({ resourceId: pA });
      assert.deepEqual(a.map((r: Row) => r.action), ["CREATE"]);
      assert.equal(a[0].actorId, STAFF_P);
      assert.equal(JSON.parse(a[0].afterJson!).nameTh, "test r84 ทดสอบ เสื้อยืด");
    });

    /* ==================== I 图片 ==================== */
    console.log("\n【产品图片】");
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
        assert.match(img.imageUrl, /^\/images\/sourcing_[0-9a-f]{12}\.(jpg|png|webp)$/);
        const r = await fetch(`${API}${img.imageUrl}`);
        assert.equal(r.status, 200);
        assert.ok(Buffer.from(await r.arrayBuffer()).equals(bufs[i]), "读回来的不是原图");
      }
      assert.equal(files().length, 3);
    });

    await test("I GIF、改了后缀的文本、类型对不上、超过 2MB、空内容都 400；表里、磁盘上都不多；别人的产品传不了", async () => {
      const rows = await db.sourcingProductImage.count();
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
      await expectFail("POST", P.upload, STAFF_PR, imageBody(pA), 403, "只能改自己发布的产品");
      await expectFail("POST", P.upload, STAFF_X, imageBody(pA), 404);
      assert.equal(await db.sourcingProductImage.count(), rows);
      assert.deepEqual(files(), before);
      assert.equal(await auditCount(), auditBefore);
    });

    await test("I 正好 2MB 收；满 9 张第 10 张拒（表、磁盘都不多）", async () => {
      imgIds.push((await must("POST", P.upload, STAFF_P, imageBody(pA, "png", fakeImage("png", MB2)))).item.images.at(-1).id);
      while (imgIds.length < 9) imgIds.push((await must("POST", P.upload, STAFF_P, imageBody(pA, "webp"))).item.images.at(-1).id);
      const before = files();
      await expectFail("POST", P.upload, STAFF_P, imageBody(pA), 400, "每件产品最多 9 张图片");
      assert.deepEqual(files(), before);
      assert.equal(await db.sourcingProductImage.count({ where: { productId: pA } }), 9);
    });

    await test("I 删图：行没了、剩下的从 1 重排、文件保留；调顺序：生效、主图跟着变；少带 / 重复 / 别的产品的图都拒", async () => {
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
      assert.equal(JSON.parse(a[9].beforeJson!).imageId, victim);
    });

    await test("I 并发：还差 1 张时 5 个请求同时传（锁先握住），只进 1 张、其余回满 9 张；没进的文件都删掉", async () => {
      // pA 现在 8 张
      const filesBefore = files().length;
      let settled = 0;
      let pending: Promise<Array<{ status: number; body: Row }>> = Promise.resolve([]);
      await raw.$transaction(async (t) => {
        await t.$executeRaw`SELECT pg_advisory_xact_lock(83121, hashtext(${pA}))`;
        pending = Promise.all(Array.from({ length: 5 }, () => http("POST", P.upload, STAFF_P, imageBody(pA, "png")).finally(() => { settled++; })));
        await new Promise((r) => setTimeout(r, 800));
        assert.equal(settled, 0, "锁握着的时候就有上传做完了 —— 上传没排这把锁");
      }, { timeout: 10_000 });
      const results = await pending;
      assert.equal(results.filter((r) => r.status === 200).length, 1);
      for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.body.message, "每件产品最多 9 张图片");
      assert.equal(files().length, filesBefore + 1, "没进去的图片文件留在了磁盘上");
      const d = (await must("GET", `${P.detail}?id=${pA}`, STAFF_P)).item;
      assert.equal(d.images.length, 9);
      assert.deepEqual(d.images.map((i: Row) => i.sortOrder), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    });

    /* ==================== S 提交审核 / 审核 ==================== */
    console.log("\n【提交审核和审核】");
    let pNoImg = "", pB = "", pSelfStaff = "", pSelfAdmin = "";
    await test("S 没图的提交审核被拒；状态不变", async () => {
      pNoImg = (await must("POST", P.create, STAFF_P, goodBody({ nameTh: "test r84 ทดสอบ ไม่มีรูป" }))).item.id;
      await expectFail("POST", P.submit, STAFF_P, { id: pNoImg }, 400, "至少要有 1 张图片才能提交审核");
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: pNoImg } })).status, "draft");
      await expectFail("POST", P.submit, STAFF_PR, { id: pA }, 403, "只能改自己发布的产品");
    });

    await test("S 提交 → 待审核；待审核的不能改、不能动图；再提交一次拒", async () => {
      const d = (await must("POST", P.submit, STAFF_P, { id: pA })).item;
      assert.equal(d.status, "pending");
      await expectFail("POST", P.update, STAFF_P, { id: pA, minOrderQty: 400 }, 400, "待审核的产品不能修改，可以先下架再改");
      await expectFail("POST", P.upload, STAFF_P, imageBody(pA), 400);
      await expectFail("POST", P.submit, STAFF_P, { id: pA }, 400, "只有草稿或已下架的产品能提交审核");
      const pend = await must("GET", P.pending, STAFF_R);
      assert.deepEqual(pend.items.map((i: Row) => i.id), [pA]);
      assert.equal(pend.total, 1);
      // 谁发的只给 admin：有审核权限的员工逐个断言拿不到；admin 拿得到
      for (const k of ["createdBy", "createdByName", "reviewedBy", "reviewedByName"]) assert.ok(!(k in pend.items[0]), `审核员工的待审核列表里有 ${k}`);
      assert.equal(pend.items[0].isMine, false);
      const adminPend = await must("GET", P.pending, ADMIN);
      assert.equal(adminPend.items[0].createdBy, STAFF_P);

      assert.equal(pend.items[0].internalNote, "โรงงาน 138-0000-0000（内部）");
    });

    await test("S 员工禁止自审，管理员可退回、通过自己发布的产品", async () => {
      assert.equal((await audits({ resourceType: "StaffPermission", resourceId: STAFF_N })).length, 0);
      pSelfStaff = (await must("POST", P.create, STAFF_N, goodBody({ nameTh: "test r93 ทดสอบ ยังไม่เคยให้สิทธิ์" }))).item.id;
      await must("POST", P.upload, STAFF_N, imageBody(pSelfStaff));
      await must("POST", P.submit, STAFF_N, { id: pSelfStaff });
      await expectFail("POST", P.approve, STAFF_N, { id: pSelfStaff }, 403, "不能审核自己发布的产品");
      await expectFail("POST", P.reject, STAFF_N, { id: pSelfStaff, comment: "x" }, 403, "不能审核自己发布的产品");
      pSelfAdmin = (await must("POST", P.create, ADMIN, goodBody({ nameTh: "test r84 ทดสอบ ของแอดมิน" }))).item.id;
      await must("POST", P.upload, ADMIN, imageBody(pSelfAdmin));
      await must("POST", P.submit, ADMIN, { id: pSelfAdmin });
      await must("POST", P.reject, ADMIN, { id: pSelfAdmin, comment: "x" });
      await must("POST", P.submit, ADMIN, { id: pSelfAdmin });
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: pSelfStaff } })).status, "pending");
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: pSelfAdmin } })).status, "pending");
      await must("POST", P.approve, ADMIN, { id: pSelfStaff });
      await must("POST", P.approve, ADMIN, { id: pSelfAdmin });
    });

    await test("S 审核通过 → 上架中，记谁审的（只有 admin 看得到）、审核时间、上架时间；客户列表里出现；别家公司 admin 审不了", async () => {
      await expectFail("POST", P.approve, ADMIN_X, { id: pA }, 404);
      const t0 = Date.now();
      const d = (await must("POST", P.approve, STAFF_R, { id: pA })).item;
      assert.equal(d.status, "listed");
      // 「是谁操作的」只给 admin（core/operator-visibility.ts）：员工拿到的没有审核人；库里记着、admin 看得到
      assert.ok(!("reviewedBy" in d) && !("reviewedByName" in d), "员工拿到了审核人");
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: pA } })).reviewedBy, STAFF_R);
      const adminView = (await must("GET", `${P.detail}?id=${pA}`, ADMIN)).item;
      assert.equal(adminView.reviewedBy, STAFF_R);

      assert.ok(Date.parse(d.listedAt) >= t0 - 1000 && Date.parse(d.reviewedAt) >= t0 - 1000);
      await expectFail("POST", P.approve, STAFF_R, { id: pA }, 400, "只有待审核的产品能审核");
      const pub = await must("GET", P.pub, null);
      assert.ok(pub.items.some((i: Row) => i.id === pA), "通过后客户列表里没有");
      assert.ok((await must("GET", P.cList, C1)).items.some((i: Row) => i.id === pA));
    });

    await test("S 退回：不写意见 400；写了 → 已下架、原因审核退回，发布的员工看得到意见；改完重新提交意见清掉", async () => {
      pB = (await must("POST", P.create, STAFF_P, goodBody({ nameTh: "test r84 ทดสอบ ถูกตีกลับ", categoryId: CAT2 }))).item.id;
      await must("POST", P.upload, STAFF_P, imageBody(pB));
      await must("POST", P.submit, STAFF_P, { id: pB });
      await expectFail("POST", P.reject, STAFF_R, { id: pB }, 400, "请填写退回意见");
      await expectFail("POST", P.reject, STAFF_R, { id: pB, comment: "   " }, 400, "请填写退回意见");
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: pB } })).status, "pending");
      await must("POST", P.reject, STAFF_R, { id: pB, comment: "รูปไม่ชัด test r84" });
      const d = (await must("GET", `${P.detail}?id=${pB}`, STAFF_P)).item;
      assert.equal(d.status, "offline");
      assert.equal(d.offlineReason, "review_rejected");
      assert.equal(d.rejectComment, "รูปไม่ชัด test r84");
      const off = await must("GET", `${P.list}?status=offline`, STAFF_P);
      assert.ok(off.items.some((i: Row) => i.id === pB && i.rejectComment === "รูปไม่ชัด test r84"));
      assert.ok(!(await must("GET", P.pub, null)).items.some((i: Row) => i.id === pB));
      // 被退回的随便改（改品名、分类），再交
      await must("POST", P.update, STAFF_P, { id: pB, nameTh: "test r84 ทดสอบ แก้แล้ว", categoryId: CAT1 });
      const again = (await must("POST", P.submit, STAFF_P, { id: pB })).item;
      assert.equal(again.status, "pending");
      assert.equal(again.rejectComment, null);
      assert.equal(again.offlineReason, null);
    });

    /* ==================== K 分类 ==================== */
    await test("K admin 增、改名、调顺序、删生效；同名拒；员工 / 客户 / 代理调改动入口被拒；有发布权限的能读列表（带件数）", async () => {
      for (const who of [STAFF_PR, STAFF_P, C1, AGENT]) await expectFail("POST", P.catCreate, who, { categoryName: "test r84 x" }, 403);
      await expectFail("POST", P.catCreate, null, { categoryName: "test r84 x" }, 401);
      const created = (await must("POST", P.catCreate, ADMIN, { categoryName: "test r84 ใหม่" })).item;
      assert.equal(created.productCount, 0);
      await expectFail("POST", P.catCreate, ADMIN, { categoryName: "test r84 ใหม่" }, 400, "已经有同名的分类");
      await expectFail("POST", P.catCreate, ADMIN, { categoryName: "" }, 400);
      await expectFail("POST", P.catCreate, ADMIN, { categoryName: "ก".repeat(61) }, 400);
      await must("POST", P.catRename, ADMIN, { id: created.id, categoryName: "test r84 เปลี่ยนชื่อ" });
      await expectFail("POST", P.catRename, ADMIN, { id: created.id, categoryName: DEFAULT_CATEGORIES[1] }, 400, "已经有同名的分类");
      await expectFail("POST", P.catRename, ADMIN, { id: otherCats[0].id, categoryName: "x" }, 404);
      await expectFail("POST", P.catRename, STAFF_PR, { id: created.id, categoryName: "x" }, 403);
      let list = (await must("GET", P.catList, STAFF_P)).items;
      const ids = list.map((c: Row) => c.id);
      assert.equal(list.at(-1).categoryName, "test r84 เปลี่ยนชื่อ");
      assert.equal(list.find((c: Row) => c.id === CAT1).productCount, await db.sourcingProduct.count({ where: { categoryId: CAT1, deletedAt: null } }));
      const reordered = [ids.at(-1), ...ids.slice(0, -1)];
      list = (await must("POST", P.catReorder, ADMIN, { ids: reordered })).items;
      assert.deepEqual(list.map((c: Row) => c.id), reordered);
      assert.deepEqual(list.map((c: Row) => c.sortOrder), reordered.map((_: unknown, i: number) => i + 1));
      await expectFail("POST", P.catReorder, ADMIN, { ids: reordered.slice(1) }, 400);
      await expectFail("POST", P.catReorder, ADMIN, { ids: [...reordered.slice(0, -1), otherCats[0].id] }, 400);
      await expectFail("POST", P.catReorder, STAFF_R, { ids: reordered }, 403);
      await must("POST", P.catDelete, ADMIN, { id: created.id });
      assert.ok(!(await must("GET", P.catList, ADMIN)).items.some((c: Row) => c.id === created.id));
      assert.ok((await db.sourcingCategory.findUniqueOrThrow({ where: { id: created.id } })).deletedAt, "删除不是标记删除");
      await must("POST", P.catDelete, ADMIN, { id: created.id });
      await expectFail("POST", P.catDelete, ADMIN, { id: otherCats[0].id }, 404);
      const kinds = (await audits({ resourceType: "SourcingCategory", resourceId: created.id })).map((r: Row) => r.action);
      assert.deepEqual(kinds, ["CREATE", "RENAME", "DELETE"]);
      assert.equal((await audits({ resourceType: "SourcingCategory", action: "REORDER" })).length, 1);
    });

    await test("K 有产品在用的分类删不掉（回「还有 N 件产品在这个分类」，N 对）；员工删被拒", async () => {
      const n = await db.sourcingProduct.count({ where: { companyId: CO, categoryId: CAT1, deletedAt: null } });
      assert.ok(n > 0);
      await expectFail("POST", P.catDelete, ADMIN, { id: CAT1 }, 400, `还有 ${n} 件产品在这个分类`);
      await expectFail("POST", P.catDelete, STAFF_PR, { id: CAT1 }, 403);
      assert.equal((await db.sourcingCategory.findUniqueOrThrow({ where: { id: CAT1 } })).deletedAt, null);
    });

    await test("L 价格超 90 天标记、上架编辑、权限和工厂删除限制", async () => {
      const count = await raw.sourcingProduct.count({ where: { manufacturerId: factoryId, deletedAt: null } });
      const factories = await must("GET", F+"list", STAFF_P);
      assert.equal(factories.items.find((i: Row) => i.id === factoryId).productCount, count);
      assert.equal(count, (await must("GET", P.list, STAFF_P)).total);
      for (const q of ["中文产", "เสื้อ"]) {
        const hits = await must("GET", P.list+"?q="+encodeURIComponent(q), STAFF_P);
        assert.ok(hits.items.some((i: Row) => i.id === pA));
        assert.ok(hits.items.every((i: Row) => i.nameTh.includes(q) || i.nameZh?.includes(q)));
      }
      assert.equal((await must("GET", P.list+"?q=no-match-r85", STAFF_P)).total, 0);
      await expectFail("POST", F+"delete", ADMIN, { id: factoryId }, 400, `还有 ${count} 件产品属于这个工厂`);
      assert.equal((await must("GET", P.detail+"?id="+pSelfStaff, STAFF_P)).item.isMine, false);
      await expectFail("GET", P.detail+"?id="+pA, STAFF_X, undefined, 404);
      await expectFail("POST", P.update, STAFF_PR, { id: pA, unitPriceFen: 50 }, 403);
      await expectFail("POST", P.offline, STAFF_R, { id: pA }, 403);
      await expectFail("POST", P.offline, STAFF_PR, { id: pA }, 403);
      const own = await must("GET", P.list, STAFF_P);
      assert.ok(own.items.some((i: Row) => !i.isMine));
      assert.equal((await must("GET", P.list, STAFF_R)).total, await raw.sourcingProduct.count({ where: { companyId: CO } }));
      const single = (await must("GET", P.detail+"?id="+pSelfStaff, STAFF_N)).item;
      await expectFail("POST", P.imgDelete, STAFF_N, { productId: pSelfStaff, imageId: single.images[0].id }, 400);
      for (const change of [{ nameTh: "ใหม่" }, { categoryId: CAT2 }, { unit: "kg" }, { minOrderQty: 20 }, { factoryId: otherFactory }]) {
        await expectFail("POST", P.update, STAFF_P, { id: pA, ...change }, 400);
      }
      const old = new Date(Date.now() - 91 * 86400000);
      await raw.sourcingProduct.update({ where: { id: pA }, data: { priceUpdatedAt: old } });
      assert.equal((await must("GET", P.list, STAFF_P)).items.find((i: Row) => i.id === pA).priceStale, true);
      const edited = (await must("POST", P.update, STAFF_P, { id: pA, ...goodBody(), nameZh: "内部中文", internalNote: "产品备注", specText: "ใหม่" })).item;
      assert.equal(edited.priceUpdatedAt, old.toISOString());
      const changed = (await must("POST", P.update, STAFF_P, { id: pA, unitPriceFen: 900 })).item;
      assert.equal(changed.priceStale, false);
      assert.ok(Date.parse(changed.priceUpdatedAt) > old.getTime());
      assert.equal(changed.unitPriceFen, 900);
    });

    await test("U 公开六字段、登录多分类、详情只露城市和年份、浏览去重", async () => {
      const pub = await must("GET", P.pub+"?pageSize=100&companyId="+OTHER_CO+"&categoryId="+CAT1, null);
      assert.equal(pub.pageSize, 30);
      assert.equal(pub.items[0].id, pA);
      for (const item of pub.items) assert.deepEqual(Object.keys(item).sort(), ["id","mainImageUrl","minOrderQty","name","unit","unitPriceFen"]);
      assert.equal((await must("GET", P.pub+"?categoryId="+CAT2, null)).total, 0);
      const categories = await must("GET", "/client/sourcing-categories/public", null);
      assert.deepEqual(categories.items.map((c: Row) => c.categoryName), DEFAULT_CATEGORIES);
      assert.deepEqual(await must("GET", P.cCats, C1), categories);
      const list = await must("GET", P.cList, AC);
      assert.deepEqual(list.items[0], { ...pub.items[0], categoryId: CAT1, categoryName: DEFAULT_CATEGORIES[0] });
      for (const who of [STAFF_R, ADMIN, AGENT]) await expectFail("GET", P.cList, who, undefined, 403);
      await raw.user.update({ where: { id: BANNED }, data: { status: "banned" } });
      const detail = P.cDetail+"?id="+pA;
      for (const who of [BANNED, null]) await expectFail("GET", detail, who, undefined, 401);
      await expectFail("GET", detail, CX, undefined, 404);
      const response = await http("GET", detail, C1);
      assert.equal(response.status, 200);
      const item = response.body.data.item;
      assert.deepEqual(Object.keys(item).sort(), ["categoryName","factory","freight","id","images","minOrderQty","name","priceUpdatedAt","specText","unit","unitPriceFen"]);
      // 第 95 轮：规格齐、运价表还没设 → 两种方式都是 null
      assert.deepEqual(item.freight, { cartonLengthCm: 60, cartonWidthCm: 40, cartonHeightCm: 35.5, unitsPerCarton: 100, cargoType: "normal",
        warehouseId: "wh_yiwu_01", sea: null, land: null });
      assert.deepEqual(item.factory, { city: factory.city, foundedYear: factory.foundedYear });
      assert.equal(item.images.length, 9);
      for (const k of ["factoryName","contactName","phone","wechat","address","internalNote","nameZh","createdBy","reviewedBy","viewCount"]) {
        assert.ok(!(k in item) && !(k in item.factory), k);
      }
      for (const value of [factory.factoryName, factory.contactName, factory.phone, factory.address, "newSecret", "内部中文", "工厂备注", "产品备注", STAFF_P, STAFF_R]) {
        assert.ok(!JSON.stringify(response.body).includes(value), value);
      }
      await must("GET", detail, C1);
      await must("GET", detail, C2);
      assert.equal((await raw.sourcingProduct.findUniqueOrThrow({ where: { id: pA } })).viewCount, 2);
      await raw.sourcingProduct.update({ where: { id: pSelfAdmin }, data: { deletedAt: new Date() } });
      await expectFail("GET", P.cDetail+"?id="+pSelfAdmin, C1, undefined, 404);
      await must("POST", P.offline, STAFF_P, { id: pA });
      await expectFail("GET", detail, C1, undefined, 404);
      assert.equal((await must("GET", P.pub, null)).total, 1);
    });

    await test("A 主测产品每次变更各一条审计，退回也有记录", async () => {
      assert.deepEqual((await audits({ resourceId: pA })).map((a: Row) => a.action), [
        "CREATE", ...Array(9).fill("IMAGE_ADD"), "IMAGE_DELETE", "IMAGE_REORDER", "IMAGE_ADD",
        "SUBMIT", "APPROVE", "UPDATE", "UPDATE", "VIEW", "VIEW", "OFFLINE",
      ]);
      assert.equal((await audits({ resourceId: pB, action: "REJECT" })).length, 1);
    });

    await test("A 全流程记录、管理员跨发布人操作、公司与角色隔离", async () => {
      const history = "/staff/sourcing-products/history?id=" + pB;
      await must("POST", P.approve, STAFF_N, { id: pB });
      await must("POST", P.update, ADMIN, { id: pB, unitPriceFen: 780 });
      await expectFail("POST", P.offline, ADMIN, { id: pB, reason: "长".repeat(501) }, 400);
      await must("POST", P.offline, ADMIN, { id: pB, reason: "  暂停供货 " });
      await must("POST", P.submit, STAFF_P, { id: pB });
      await must("POST", P.approve, STAFF_N, { id: pB });
      const rows = (await must("GET", history, STAFF_P)).items;
      assert.deepEqual(rows.map((r: Row) => r.action), [
        "APPROVE", "SUBMIT", "OFFLINE", "UPDATE", "APPROVE", "SUBMIT", "UPDATE", "REJECT", "SUBMIT", "IMAGE_ADD", "CREATE",
      ]);
      assert.ok(rows[0].relisted && !rows[4].relisted);
      assert.equal(rows[2].reason, "暂停供货");
      assert.equal(rows[7].reason, "รูปไม่ชัด test r84");
      assert.ok(!rows[0].isMine && rows[1].isMine);
      for (const [i, row] of rows.entries()) {
        assert.deepEqual(Object.keys(row).sort(), ["action", "createdAt", "isMine", "reason", "relisted"]);
        if (i) assert.ok(row.createdAt <= rows[i-1].createdAt);
      }
      const named = (await must("GET", history, ADMIN)).items;
      assert.equal(named[0].actorName, "名字" + STAFF_N);
      assert.equal(named[2].actorName, "名字" + ADMIN);
      assert.ok(named.every((r: Row) => !("afterJson" in r || "beforeJson" in r || "remark" in r)));
      assert.ok(!(await must("GET", "/staff/sourcing-products/history?id="+pA, ADMIN)).items.some((r: Row) => r.action === "VIEW"));
      const deleted = F+"history?id="+deletedFactory;
      assert.deepEqual((await must("GET", deleted, STAFF_N)).items.map((r: Row) => r.action), ["DELETE", "CREATE"]);
      assert.deepEqual((await must("GET", F+"history?id="+factoryId, ADMIN)).items.map((r: Row) => r.action), ["UPDATE", "CREATE"]);
      const archived = (await must("GET", F+"list?deleted=1", STAFF_N)).items[0];
      assert.equal(archived.id, deletedFactory);
      for (const key of ["phone", "contactName", "wechat", "address", "internalNote"]) assert.equal(archived[key], null);
      assert.equal((await must("GET", F+"list", STAFF_N)).items[0].phone, factory.phone);
      for (const path of [history, deleted]) {
        for (const who of [ADMIN_X, STAFF_X]) await expectFail("GET", path, who, undefined, 404);
        for (const who of [C1, AGENT]) await expectFail("GET", path, who, undefined, 403);
      }
    });

    await test("P 旧开关仍记录 GRANT / REVOKE，不影响员工权限", async () => {
      await must("POST", P.set, ADMIN, { userId: STAFF_N, permission: "sourcing_publish", enabled: true });
      const made = (await must("POST", P.create, STAFF_N, goodBody({ nameTh: "test r84 ทดสอบ เปิดปิดสิทธิ์" }))).item;
      assert.equal((await db.sourcingProduct.findUniqueOrThrow({ where: { id: made.id } })).createdBy, STAFF_N);
      await must("POST", P.set, ADMIN, { userId: STAFF_N, permission: "sourcing_publish", enabled: false });
      await must("GET", P.detail + `?id=${made.id}`, STAFF_N);
      assert.deepEqual((await must("GET", P.mine, STAFF_N)).permissions, ["sourcing_publish", "sourcing_review"]);
      const rows = await audits({ resourceType: "StaffPermission", resourceId: STAFF_N });
      assert.deepEqual(rows.map((r: Row) => r.action), ["GRANT", "REVOKE"]);
      assert.equal(rows[0].actorId, ADMIN);
      assert.equal(rows[0].companyId, CO);
      assert.deepEqual(JSON.parse(rows[0].afterJson!).permission, "sourcing_publish");
      assert.equal(JSON.parse(rows[1].afterJson!).enabled, false);
      assert.equal(await db.staffPermission.count({ where: { userId: STAFF_N } }), 1);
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
}

main().then(() => {
  console.log(`\n通过 ${passes}，失败 ${failures}`);
  process.exit(failures > 0 ? 1 : 0);
}).catch((e) => { console.error(e); process.exit(1); });
