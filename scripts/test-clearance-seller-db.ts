/**
 * Double H App 尾货客户上传第 99 轮（2026-12-18）—— 真 PostgreSQL + 真 HTTP 服务 + 真迁移文件 + 真落盘。
 * 不连库的那一半在 test-clearance-seller.ts。
 *
 * 临时建一个空库（db push 刷结构 → 拆掉全部尾货商品 / 询单 / 账单表和第 99 轮三张新表 → 按上线顺序跑第 70、72、73 轮迁移 →
 * 放一件「上线前就有」的员工商品 → 第 99 轮迁移连跑两遍），跑完整库删掉；图片落到临时目录，跑完删掉。
 * 只许本机 / CI 的一次性库 + AGENT_PORTAL_TEST_ALLOW_DB=1。走真 HTTP（登录解析、封号检查、代理统一闸、全局出错处理都在路上）。
 *
 * 盯（编号对应任务文件 99_尾货客户上传后台接口.md 的验证条目）：
 *   M   迁移：两遍不报错、跟 schema.prisma 零差异、上线体检不报、只多出三张表、上线前的商品一个字没变；库这一层也挡乱填
 *   P   隐私：卖家接口里没有对外价、买家、账单号、账单单价；买家所有接口（public / list / detail / 询单 / 账单）里没有卖家、卖家价、取货信息、待审改动；
 *       审核通过前买家接口里根本没有；客户 A 看不到改不了 B 的、别家公司的也一样
 *   F   流程：建草稿 → 缺卖家价 / 府 / 取货提交被拒 → 齐了提交 → 不填对外价、对外价低于卖家价被拒 → 通过 → 买家看到对外价并询单 →
 *       客服出账单（改单价）→ 买家确认 → 按卖家价生成结算 → admin 标已转 → 作废被拒 → 撤销已转后作废 → 结算作废、库存退回
 *   R   改动重审：上架后改品名、卖家价、加图 → 买家看到的仍是旧的 → 通过并填新对外价 → 买家看到新的；退回时卖家看到意见、商品保持旧版
 *   S   改库存：低于冻结被拒；改 0 自动下架；卖家下架时有冻结被拒
 *   V   卖家给自己商品询单被拒；卖家账号停用后商品对买家消失、恢复后回来
 *   K   举报：重复 open 被拒；处理 offline 会下架；处理必须写备注（第 100 轮）；客户调员工接口 403
 *   A   审计、挂钩、员工端的来源 / 卖家 / 待审改动字段；员工不能改客户上传的内容
 *   N   第 100 轮权限放开：从没勾过的员工能发布、能审别人发的、不能审自己发的、能审客户上传的；admin 能审自己发的、能改能下架别的员工发的；
 *       待审改动、结算列表、举报所有员工都能看；「已转卖家 / 撤销」仍只给 admin
 *   G   第 102 轮给卖家的推送：五种事件都交给发送、收件人只有卖家、分类 chatReply、不带价格和退回意见；发送抛错不影响审核和确认账单
 *
 * 用法：npm run test:clearance-seller-db
 */
process.env.TZ = "UTC";
process.env.AUTH_SECRET ||= "test-only-fake-secret-not-a-real-key-do-not-use-in-production";
process.env.AGENT_REBATE_SCHEDULER = "off";
process.env.APP_PUSH_SHIPMENT_STATUS = "off";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";

type Row = Record<string, any>;

const CO = "zz_sel_co";
const OTHER_CO = "zz_sel_other";
const ROOT = path.join(__dirname, "..");
const SCHEMA = path.join(ROOT, "apps/api/prisma/schema.prisma");
const MIG = (d: string) => path.join(ROOT, `apps/api/prisma/migrations/${d}/migration.sql`);
const MIGRATION = MIG("20261223_clearance_seller_upload");
const DRIFT = path.join(ROOT, "scripts/check-schema-drift.sql");
const NEW_TABLES = ["clearance_product_revisions", "clearance_reports", "clearance_seller_settlements"];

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
function fakeJpeg(size = 400): string {
  const out = Buffer.alloc(size, 0x41 + (seq++ % 26));
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]).copy(out, 0);
  out.writeUInt32BE(seq, size - 4);
  return out.toString("base64");
}

/** 递归找键名（不管多深） */
function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) keysDeep(x, out);
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.add(k); keysDeep(x, out); }
  return out;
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

  const tmpName = `zz_tmp_clr_seller_${Date.now().toString(36)}`;
  const tmp = new URL(url);
  tmp.pathname = `/${tmpName}`;
  const tmpUrl = tmp.toString();
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRawUnsafe(`CREATE DATABASE "${tmpName}"`);
  const raw = new PrismaClient({ datasources: { db: { url: tmpUrl } } });
  const imagesDir = mkdtempSync(path.join(os.tmpdir(), "zz-clr-seller-images-"));

  const logLines: string[] = [];
  const origConsole = { debug: console.debug, info: console.info, warn: console.warn, error: console.error };
  for (const level of ["debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logLines.push(args.map(String).join(" ")); };
  }

  try {
    const push = runPrisma(["db", "push", `--schema=${SCHEMA}`, "--skip-generate"], tmpUrl);
    assert.equal(push.code, 0, `临时库建结构失败：${push.out.slice(-400)}`);
    // 回到第 99 轮上线前的样子：尾货的商品 / 询单 / 账单表按上线时的迁移重建（db push 建的没有 CHECK），第 99 轮三张新表拆掉
    await raw.$executeRawUnsafe(`DROP TABLE "clearance_bill_items", "clearance_bills", "clearance_payment_accounts", "clearance_inquiry_messages", "clearance_inquiries", "clearance_product_images", "clearance_products", "clearance_categories", "staff_permissions", ${NEW_TABLES.map((t) => `"${t}"`).join(", ")}`);
    const tablesBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);

    /* ---------- 账号 ---------- */
    const hashes = new Map<string, string>();
    const roles: Record<string, string> = {};
    const companies: Record<string, string> = {};
    const AGENT_ID = "zz_sel_agent";
    await raw.agent.create({ data: { id: AGENT_ID, companyId: CO, name: "测试代理", priceNormal: 100, priceInspection: 120, priceSensitive: 150 } });
    const mkUser = async (id: string, role: string, companyId = CO, agentId: string | null = null, phone = `0${id}`) => {
      hashes.set(id, `zz-hash-${id}-1`);
      roles[id] = role;
      companies[id] = companyId;
      await raw.user.create({ data: { id, companyId, role, name: `名字 ${id}`, phone, status: "active", passwordHash: hashes.get(id)!, agentId } });
    };
    const ADMIN = "zz_sel_admin", STAFF_P = "zz_sel_staff_p", STAFF_R = "zz_sel_staff_r", STAFF_N = "zz_sel_staff_n", AGENT = "zz_sel_agentuser";
    const A = "ZZSELA", B = "ZZSELB", C = "ZZSELC", ADMIN_X = "zz_sel_admin_x", X = "ZZSELX";
    const A_PHONE = "0812345678";
    await mkUser(ADMIN, "admin");
    for (const s of [STAFF_P, STAFF_R, STAFF_N]) await mkUser(s, "staff");
    await mkUser(AGENT, "agent", CO, AGENT_ID);
    await mkUser(A, "client", CO, null, A_PHONE);
    await mkUser(B, "client");
    await mkUser(C, "client");
    await mkUser(ADMIN_X, "admin", OTHER_CO);
    await mkUser(X, "client", OTHER_CO);

    const run = (file: string) => runPrisma(["db", "execute", `--schema=${SCHEMA}`, "--file", file], tmpUrl);
    const priorRuns = ["20261214_clearance_products", "20261215_clearance_inquiries", "20261216_clearance_bills"].map((d) => run(MIG(d)));
    // 上线前就有的员工商品（直接写库，带图）
    const catRow = (await raw.$queryRawUnsafe<Row[]>(`SELECT id FROM clearance_categories WHERE company_id = '${CO}' ORDER BY sort_order LIMIT 1`))[0];
    await raw.$executeRawUnsafe(`INSERT INTO clearance_products (id, company_id, name, category_id, unit_price_satang, unit, min_order_qty, stock, warehouse, status, created_by, listed_at, updated_at)
      VALUES ('zz_sel_legacy', '${CO}', 'test r99 เก่า', '${catRow.id}', 5000, 'piece', 1, 50, 'yiwu', 'listed', '${ADMIN}', now(), now())`);
    const legacyBefore = (await raw.$queryRawUnsafe<Row[]>(`SELECT * FROM clearance_products WHERE id = 'zz_sel_legacy'`))[0];
    const migrationRuns = [run(MIGRATION), run(MIGRATION)];

    process.env.DATABASE_URL = tmpUrl;
    process.env.NODE_ENV = "test";
    process.env.IMAGES_DIR = imagesDir;
    process.env.CLEARANCE_PUBLIC_COMPANY_ID = CO;

    const { prisma } = await import("../apps/api/src/db/prisma");
    const { createApp } = await import("../apps/api/src/server");
    const { registerClearanceRoutes } = await import("../apps/api/src/modules/clearance/routes");
    const { signAuthToken } = await import("../apps/api/src/modules/auth/token");
    const notify = await import("../apps/api/src/modules/clearance/seller-notify");
    const db = prisma as any;
    // 第 102 轮：给卖家的推送换成替身 —— 记下每一次，然后故意抛错（看审核、确认账单照样成功）
    const sellerPushes: Array<Record<string, any>> = [];
    notify.setSellerPushSenderForTest(((input: Record<string, any>) => { sellerPushes.push(input); throw new Error("替身：推送炸了"); }) as never);

    const PORT = await freePort();
    const app = createApp();
    registerClearanceRoutes(app);
    await new Promise<void>((resolve) => app.listen(PORT, resolve));
    const API = `http://127.0.0.1:${PORT}`;

    const tokenOf = (id: string) => signAuthToken({ userId: id, companyId: companies[id], role: roles[id] as any, userName: id, passwordHash: hashes.get(id) });
    async function http(method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<{ status: number; body: Row; text: string }> {
      const r = await fetch(`${API}${p}`, {
        method,
        headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${tokenOf(who)}` } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await r.text();
      return { status: r.status, body: JSON.parse(text) as Row, text };
    }
    const must = async (method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<any> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p}（${who}）应该 200，实际 ${r.status}：${r.body?.message}`);
      return r.body.data;
    };
    const mustRaw = async (method: "GET" | "POST", p: string, who: string | null, body?: unknown): Promise<string> => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, 200, `${method} ${p}（${who}）应该 200，实际 ${r.status}：${r.body?.message}`);
      return r.text;
    };
    const expectFail = async (method: "GET" | "POST", p: string, who: string | null, body: unknown, status: number, msg?: RegExp | string) => {
      const r = await http(method, p, who, body);
      assert.equal(r.status, status, `${method} ${p}（${who ?? "没登录"}）应该 ${status}，实际 ${r.status}：${r.body?.message}`);
      if (msg !== undefined) {
        if (typeof msg === "string") assert.equal(r.body.message, msg);
        else assert.match(r.body.message, msg);
      }
    };

    const P = {
      list: "/client/clearance-my-products/list", detail: "/client/clearance-my-products/detail", create: "/client/clearance-my-products/create",
      update: "/client/clearance-my-products/update", upload: "/client/clearance-my-products/images/upload", imgDelete: "/client/clearance-my-products/images/delete",
      imgReorder: "/client/clearance-my-products/images/reorder", submit: "/client/clearance-my-products/submit", stock: "/client/clearance-my-products/set-stock",
      offline: "/client/clearance-my-products/offline", settlements: "/client/clearance-my-products/settlements",
      report: "/client/clearance-reports/create",
      pub: "/client/clearance-products/public", cList: "/client/clearance-products/list", cDetail: "/client/clearance-products/detail",
      inqCreate: "/client/clearance-inquiries/create", inqList: "/client/clearance-inquiries/list",
      billList: "/client/clearance-bills/list", billDetail: "/client/clearance-bills/detail", confirm: "/client/clearance-bills/confirm",
      sList: "/staff/clearance-products/list", sDetail: "/staff/clearance-products/detail", sUpdate: "/staff/clearance-products/update",
      sUpload: "/staff/clearance-products/images/upload", sOffline: "/staff/clearance-products/offline",
      pending: "/staff/clearance-review/pending", approve: "/staff/clearance-review/approve", reject: "/staff/clearance-review/reject",
      revPending: "/staff/clearance-revisions/pending", revApprove: "/staff/clearance-revisions/approve", revReject: "/staff/clearance-revisions/reject",
      setList: "/staff/clearance-settlements/list", mark: "/staff/clearance-settlements/mark-transferred", unmark: "/staff/clearance-settlements/unmark-transferred",
      repList: "/staff/clearance-reports/list", resolve: "/staff/clearance-reports/resolve",
      billCreate: "/staff/clearance-bills/create", billVoid: "/staff/clearance-bills/void", sInqCancel: "/staff/clearance-inquiries/cancel",
      account: "/admin/clearance-payment-account/update", perm: "/admin/clearance-permissions/set",
    };

    const cats = await db.clearanceCategory.findMany({ where: { companyId: CO }, orderBy: { sortOrder: "asc" } });
    const CAT1 = cats[0].id, CAT2 = cats[1].id;
    await must("POST", P.perm, ADMIN, { userId: STAFF_P, permission: "clearance_publish", enabled: true });
    await must("POST", P.perm, ADMIN, { userId: STAFF_R, permission: "clearance_review", enabled: true });
    await must("POST", P.account, ADMIN, { bankName: "Kasikorn", accountName: "Double H", accountNo: "123-4-56789-0" });

    const PICKUP = { pickupAddress: "99/9 ถนนทดสอบ test r99 ที่อยู่ลับ", pickupContactName: "คุณเอ test r99 ลับ", pickupContactPhone: "081-999-0000" };
    const SELLER_FULL = { sellerPriceSatang: 10000, locationProvince: "chiang_mai", ...PICKUP };
    const draftBody = (name: string, extra: Row = {}) => ({ name, categoryId: CAT1, unit: "piece", minOrderQty: 2, stock: 100, specText: "ไซส์ M", ...extra });
    const img = (productId: string) => ({ productId, image: { mime: "image/jpeg", base64: fakeJpeg() } });
    /** 卖家上传一件、提交、员工按对外价审核通过 → 返回编号 */
    const listedSellerProduct = async (name: string, listPrice = 12000, who = A, extra: Row = {}) => {
      const d = (await must("POST", P.create, who, draftBody(name, { ...SELLER_FULL, ...extra }))).item;
      await must("POST", P.upload, who, img(d.id));
      await must("POST", P.submit, who, { id: d.id });
      await must("POST", P.approve, STAFF_R, { id: d.id, listPriceSatang: listPrice });
      return d.id as string;
    };
    /** 买家能拿到的所有东西拼成一段字（逐个接口） */
    const buyerDump = async (who: string, productId: string): Promise<string> => {
      const parts = [
        await mustRaw("GET", P.pub, null),
        await mustRaw("GET", P.cList, who),
        await mustRaw("GET", `${P.cDetail}?id=${productId}`, who),
        await mustRaw("GET", P.inqList, who),
        await mustRaw("GET", P.billList, who),
      ];
      const bills = JSON.parse(parts[4]).data.items as Row[];
      for (const b of bills) parts.push(await mustRaw("GET", `${P.billDetail}?id=${b.id}`, who));
      return parts.join("\n");
    };
    const SELLER_SECRET_KEYS = ["sellerId", "sellerPriceSatang", "pickupAddress", "pickupContactName", "pickupContactPhone", "seller", "revision", "pendingRevision", "listPriceSatang"];
    const assertBuyerClean = (dump: string) => {
      const keys = new Set<string>();
      for (const part of dump.split("\n")) keysDeep(JSON.parse(part), keys);
      for (const k of SELLER_SECRET_KEYS) assert.ok(!keys.has(k), `买家接口里出现了 ${k}`);
      for (const s of [A, A_PHONE, PICKUP.pickupAddress, PICKUP.pickupContactName, PICKUP.pickupContactPhone, `名字 ${A}`]) assert.ok(!dump.includes(s), `买家接口里出现了卖家的「${s}」`);
    };
    const assertSellerClean = (text: string, forbidden: string[]) => {
      const keys = keysDeep(JSON.parse(text));
      for (const k of ["unitPriceSatang", "listPriceSatang", "billNo", "billId", "billUnitPriceSatang", "buyerMark", "clientId", "clientMark", "inquiryId", "subtotalSatang", "totalSatang"]) {
        assert.ok(!keys.has(k), `卖家接口里出现了 ${k}`);
      }
      for (const s of forbidden) assert.ok(!text.includes(s), `卖家接口里出现了「${s}」`);
    };

    /* ==================== M 迁移 ==================== */
    console.log("\n【迁移】");
    await test("M 第 70/72/73 轮迁移之后跑第 99 轮两遍不报错；跟 schema.prisma 零差异；上线体检一行不报；只多出三张表；上线前的商品一个字没变", async () => {
      [...priorRuns, ...migrationRuns].forEach((r, i) => assert.equal(r.code, 0, `迁移第 ${i + 1} 份失败：${r.out.slice(-400)}`));
      const diff = runPrisma(["migrate", "diff", "--from-url", tmpUrl, "--to-schema-datamodel", SCHEMA, "--script", "--exit-code"], tmpUrl);
      assert.equal(diff.code, 0, `还差这些：\n${diff.out.split("\n").filter((l) => l.trim() && !l.startsWith("--")).slice(0, 12).join("\n")}`);
      const drift = await raw.$queryRawUnsafe<Row[]>(readFileSync(DRIFT, "utf8"));
      assert.equal(drift.length, 0, `上线体检报了：${JSON.stringify(drift).slice(0, 300)}`);
      const tablesAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT table_name::text AS t FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`)).map((r) => r.t);
      const added = tablesAfter.filter((t) => !tablesBefore.includes(t));
      assert.deepEqual(added.filter((t) => NEW_TABLES.includes(t)), NEW_TABLES);
      assert.deepEqual(tablesBefore.filter((t) => !tablesAfter.includes(t)), []);
      // 换一句 SQL 文本（同一句的预备语句缓存着加列前的结果类型）
      const legacyAfter = (await raw.$queryRawUnsafe<Row[]>(`SELECT p.* FROM clearance_products p WHERE p.id = 'zz_sel_legacy'`))[0];
      for (const k of Object.keys(legacyBefore)) assert.deepEqual(legacyAfter[k], legacyBefore[k], `上线前的商品 ${k} 变了`);
      for (const k of ["seller_id", "seller_price_satang", "location_province", "pickup_address", "pickup_contact_name", "pickup_contact_phone"]) assert.equal(legacyAfter[k], null, k);
      const sql = readFileSync(MIGRATION, "utf8").replace(/--.*$/gm, "");
      assert.doesNotMatch(sql, /DROP (TABLE|COLUMN)|TRUNCATE|DELETE FROM|ALTER COLUMN/i);
      assert.ok(!/\bUPDATE\s+"?\w+"?\s+SET\b/i.test(sql), "迁移里改了已有数据");
      const checks = (await raw.$queryRawUnsafe<Row[]>(`SELECT conname::text AS n FROM pg_constraint WHERE conname LIKE 'clearance_%check' ORDER BY 1`)).map((r) => r.n);
      for (const n of ["clearance_product_revisions_values_check", "clearance_products_seller_check", "clearance_products_values_check", "clearance_reports_values_check", "clearance_seller_settlements_values_check"]) assert.ok(checks.includes(n), n);
      const idx = (await raw.$queryRawUnsafe<Row[]>(`SELECT indexname::text AS n FROM pg_indexes WHERE indexname IN ('clearance_product_revisions_pending_key','clearance_reports_open_key') ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(idx, ["clearance_product_revisions_pending_key", "clearance_reports_open_key"]);
    });

    await test("M 库这一层也挡：员工商品不能用 th / 带卖家价；客户商品 warehouse 必须 th；府只认 77 个键；待审核缺取货信息、上架中对外价低于卖家价都拒；一件商品两条待审改动、同一客户两条 open 举报都拒", async () => {
      const ins = (cols: string) => raw.$executeRawUnsafe(`INSERT INTO clearance_products (id, company_id, name, category_id, unit_price_satang, unit, min_order_qty, stock, warehouse, status, created_by, seller_id, seller_price_satang, location_province, pickup_address, pickup_contact_name, pickup_contact_phone, updated_at)
        VALUES ('zz_sel_bad_${seq++}', '${CO}', 'x', '${CAT1}', ${cols}, now())`);
      const full = `'${A}', 100, 'bangkok', 'a', 'b', '1'`;
      await assert.rejects(ins(`100, 'piece', 1, 1, 'th', 'draft', '${ADMIN}', NULL, NULL, NULL, NULL, NULL, NULL`));
      await assert.rejects(ins(`100, 'piece', 1, 1, 'yiwu', 'draft', '${ADMIN}', NULL, 100, NULL, NULL, NULL, NULL`));
      await assert.rejects(ins(`100, 'piece', 1, 1, 'yiwu', 'draft', '${A}', ${full}`));
      await assert.rejects(ins(`100, 'piece', 1, 1, 'th', 'draft', '${A}', '${A}', 100, 'tokyo', NULL, NULL, NULL`));
      await assert.rejects(ins(`100, 'piece', 1, 1, 'th', 'pending', '${A}', '${A}', 100, 'bangkok', NULL, 'b', '1'`));
      await assert.rejects(ins(`99, 'piece', 1, 1, 'th', 'listed', '${A}', ${full}`));
      await ins(`100, 'piece', 1, 1, 'th', 'listed', '${A}', ${full}`);
      await ins(`1, 'piece', 1, 1, 'th', 'draft', '${A}', '${A}', NULL, NULL, NULL, NULL, NULL`);
      await raw.$executeRawUnsafe(`DELETE FROM clearance_products WHERE id LIKE 'zz_sel_bad_%'`);
      const rev = () => raw.$executeRawUnsafe(`INSERT INTO clearance_product_revisions (id, company_id, product_id, submitted_by, fields_json, images_json, updated_at) VALUES ('zz_rev_${seq++}', '${CO}', 'zz_p', '${A}', '{}', '[]', now())`);
      await rev();
      await assert.rejects(rev());
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO clearance_product_revisions (id, company_id, product_id, submitted_by, fields_json, images_json, status, updated_at) VALUES ('zz_rev_x', '${CO}', 'zz_q', '${A}', '{}', '[]', 'rejected', now())`));
      const rep = () => raw.$executeRawUnsafe(`INSERT INTO clearance_reports (id, company_id, product_id, reporter_id, reason, updated_at) VALUES ('zz_rep_${seq++}', '${CO}', 'zz_p', '${B}', 'other', now())`);
      await rep();
      await assert.rejects(rep());
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO clearance_reports (id, company_id, product_id, reporter_id, reason, updated_at) VALUES ('zz_rep_y', '${CO}', 'zz_q', '${B}', 'spam', now())`));
      await assert.rejects(raw.$executeRawUnsafe(`INSERT INTO clearance_seller_settlements (id, company_id, bill_id, bill_item_id, seller_id, product_id, qty, seller_price_satang, amount_satang, updated_at) VALUES ('zz_set_x', '${CO}', 'b', 'bi', '${A}', 'p', 2, 100, 201, now())`));
      await raw.$executeRawUnsafe(`DELETE FROM clearance_product_revisions WHERE product_id = 'zz_p'`);
      await raw.$executeRawUnsafe(`DELETE FROM clearance_reports WHERE product_id = 'zz_p'`);
    });

    /* ==================== F 主流程 ==================== */
    console.log("\n【主流程：上传 → 审核 → 买 → 结算】");
    let P1 = "";
    let billId = "";
    let settlementId = "";
    await test("F 建草稿（缺卖家价等也能存）→ 带图；缺卖家价 / 府 / 取货信息提交被拒；齐了提交 → 待审核；审核前买家接口里根本没有", async () => {
      const auditBefore = await db.auditLog.count({ where: { actorId: A } });
      const d = (await must("POST", P.create, A, { ...draftBody("test r99 ทดสอบ เอ"), companyId: OTHER_CO, sellerId: B, unitPriceSatang: 1, status: "listed", warehouse: "yiwu" })).item;
      P1 = d.id;
      assert.equal(d.status, "draft");
      const row = await db.clearanceProduct.findUnique({ where: { id: P1 } });
      assert.equal(row.companyId, CO); assert.equal(row.sellerId, A); assert.equal(row.createdBy, A); assert.equal(row.warehouse, "th"); assert.equal(row.status, "draft");
      await must("POST", P.upload, A, img(P1));
      await expectFail("POST", P.submit, A, { id: P1 }, 400, "请填好卖家价、所在府、取货地址、联系人和电话再提交审核");
      await must("POST", P.update, A, { id: P1, sellerPriceSatang: 10000, locationProvince: "chiang_mai" });
      await expectFail("POST", P.submit, A, { id: P1 }, 400, "请填好卖家价、所在府、取货地址、联系人和电话再提交审核");
      await expectFail("POST", P.update, A, { id: P1, locationProvince: "tokyo" }, 400, "请从列表里选择所在府");
      await expectFail("POST", P.update, A, { id: P1, pickupContactPhone: "abc" }, 400);
      await must("POST", P.update, A, { id: P1, ...PICKUP });
      const sub = (await must("POST", P.submit, A, { id: P1 })).item;
      assert.equal(sub.status, "pending");
      await expectFail("POST", P.update, A, { id: P1, name: "x" }, 400, "待审核的商品不能修改，可以先下架（撤回）再改");
      assert.ok(!(await mustRaw("GET", P.pub, null)).includes(P1));
      assert.ok(!(await mustRaw("GET", P.cList, B)).includes(P1));
      await expectFail("GET", `${P.cDetail}?id=${P1}`, B, undefined, 404);
      await expectFail("POST", P.inqCreate, B, { productId: P1, qty: 2 }, 404);
      assert.ok((await db.auditLog.count({ where: { actorId: A } })) - auditBefore >= 5, "卖家每个改数据的动作都写审计");
      const created = await db.auditLog.findFirst({ where: { actorId: A, action: "CREATE", resourceId: P1 } });
      assert.equal(created.actorRole, "client");
    });

    await test("F 员工端：所有员工都看得到客户上传的（第 100 轮）、来源 / 卖家名字电话 / 卖家价 / 府 / 取货信息，对外价还是 null；员工不能改内容", async () => {
      assert.ok((await mustRaw("GET", P.sList, STAFF_P)).includes(P1));
      assert.equal((await must("GET", `${P.sDetail}?id=${P1}`, STAFF_N)).item.source, "seller");
      const d = (await must("GET", `${P.sDetail}?id=${P1}`, STAFF_R)).item;
      assert.equal(d.source, "seller");
      assert.deepEqual(d.seller, { id: A, name: `名字 ${A}`, phone: A_PHONE });
      assert.equal(d.sellerPriceSatang, 10000);
      assert.equal(d.listPriceSatang, null);
      assert.equal(d.locationProvince, "chiang_mai");
      assert.equal(d.pickupAddress, PICKUP.pickupAddress);
      assert.equal(d.pendingRevision, null);
      const pend = await must("GET", P.pending, STAFF_R);
      assert.ok(pend.items.some((i: Row) => i.id === P1 && i.source === "seller"));
      const seller = await must("GET", `${P.sList}?source=seller`, ADMIN);
      assert.ok(seller.items.every((i: Row) => i.source === "seller"));
      const staffOnly = await must("GET", `${P.sList}?source=staff`, ADMIN);
      assert.ok(staffOnly.items.every((i: Row) => i.source === "staff" && i.seller === null));
      await expectFail("POST", P.sUpdate, ADMIN, { id: P1, name: "改" }, 403, "客户上传的商品不能在后台改内容，可以退回让卖家改");
      await expectFail("POST", P.sUpload, ADMIN, img(P1), 403);
      await expectFail("GET", `${P.sDetail}?id=${P1}`, ADMIN_X, undefined, 404);
    });

    await test("F 审核：不填对外价拒、低于卖家价拒、客户 403；填 12000 通过 → 上架，买家看到 12000 和府，卖家看不到对外价", async () => {
      await expectFail("POST", P.approve, STAFF_R, { id: P1 }, 400, "客户上传的商品审核通过时要填对外价");
      await expectFail("POST", P.approve, STAFF_R, { id: P1, listPriceSatang: 9999 }, 400, "对外价不能低于卖家价");
      await expectFail("POST", P.approve, A, { id: P1, listPriceSatang: 12000 }, 403);
      const d = (await must("POST", P.approve, STAFF_R, { id: P1, listPriceSatang: 12000 })).item;
      assert.equal(d.status, "listed"); assert.equal(d.listPriceSatang, 12000); assert.equal(d.unitPriceSatang, 12000);
      const cd = (await must("GET", `${P.cDetail}?id=${P1}`, B)).item;
      assert.equal(cd.unitPriceSatang, 12000); assert.equal(cd.locationProvince, "chiang_mai"); assert.equal(cd.warehouse, "th");
      assert.ok((await must("GET", P.pub, null)).items.some((i: Row) => i.id === P1 && i.unitPriceSatang === 12000));
      const mine = await mustRaw("GET", `${P.detail}?id=${P1}`, A);
      assertSellerClean(mine, ["12000"]);
      assert.equal(JSON.parse(mine).data.item.status, "listed");
      assert.ok(notify.__recentSellerEventsForTest().some((e) => e.kind === "product_approved" && e.sellerId === A && "productId" in e && e.productId === P1));
      // 员工发的商品照旧：不带对外价也能通过（老测试也覆盖）
    });

    await test("V 卖家不能给自己的商品询单；卖家自己浏览也只看到对外价", async () => {
      await expectFail("POST", P.inqCreate, A, { productId: P1, qty: 2 }, 400, "不能给自己上传的商品提交询单");
      const cd = (await must("GET", `${P.cDetail}?id=${P1}`, A)).item;
      assert.equal(cd.unitPriceSatang, 12000);
    });

    await test("F 买家询单 → 客服出账单（单价改成 11500）→ 买家确认 → 按卖家价生成结算（2 × 10000）；买家所有接口没有卖家信息", async () => {
      const inq = (await must("POST", P.inqCreate, B, { productId: P1, qty: 2 })).item;
      const bill = (await must("POST", P.billCreate, STAFF_R, { clientId: B, items: [{ inquiryId: inq.id, unitPriceSatang: 11500 }] })).item;
      billId = bill.id;
      assert.equal(await db.clearanceSellerSettlement.count(), 0, "确认前不该有结算");
      const conf = (await must("POST", P.confirm, B, { id: billId })).item;
      assert.equal(conf.status, "confirmed");
      const rows = await db.clearanceSellerSettlement.findMany();
      assert.equal(rows.length, 1);
      settlementId = rows[0].id;
      assert.equal(rows[0].sellerId, A); assert.equal(rows[0].qty, 2); assert.equal(rows[0].sellerPriceSatang, 10000); assert.equal(rows[0].amountSatang, 20000);
      assert.equal(rows[0].status, "pending"); assert.equal(rows[0].billId, billId);
      await must("POST", P.confirm, B, { id: billId });
      assert.equal(await db.clearanceSellerSettlement.count(), 1, "重复确认不重复建");
      assertBuyerClean(await buyerDump(B, P1));
      assert.ok(notify.__recentSellerEventsForTest().some((e) => e.kind === "settlements_created" && e.sellerId === A));
      const audit = await db.auditLog.findFirst({ where: { resourceType: "ClearanceSellerSettlement", action: "CREATE", resourceId: settlementId } });
      assert.equal(audit.actorId, B);
    });

    await test("F 卖家看结算和商品：时间、品名、数量、卖家价、应收金额、状态、累计卖出；没有账单号、账单单价、对外价、买家", async () => {
      const billNo = (await db.clearanceBill.findUnique({ where: { id: billId } })).billNo;
      const text = await mustRaw("GET", P.settlements, A);
      assertSellerClean(text, [billNo, B, "11500", "12000", "23000"]);
      const s = JSON.parse(text).data;
      assert.equal(s.items.length, 1);
      assert.deepEqual(Object.keys(s.items[0]).sort(), ["amountSatang", "createdAt", "id", "productId", "productName", "qty", "sellerPriceSatang", "status", "transferredAt", "unit"]);
      assert.equal(s.items[0].amountSatang, 20000); assert.equal(s.totals.pending.amountSatang, 20000);
      const mine = await mustRaw("GET", `${P.detail}?id=${P1}`, A);
      assertSellerClean(mine, [billNo, B, "11500", "12000"]);
      assert.equal(JSON.parse(mine).data.item.soldQty, 2);
      assertSellerClean(await mustRaw("GET", P.list, A), [billNo, B, "11500", "12000"]);
      assert.equal((await must("GET", P.settlements, B)).items.length, 0, "买家看不到别人的结算");
      assert.equal((await must("GET", P.settlements, X)).items.length, 0);
    });

    await test("F 员工结算列表（所有员工 / admin，第 100 轮）：账单号、是否已收款、买家唛头、卖家名字电话；客户 403；标已转只给 admin", async () => {
      const l = await must("GET", `${P.setList}?sellerId=${A}`, STAFF_R);
      assert.equal(l.items.length, 1);
      const it = l.items[0];
      assert.equal(it.billPaid, false); assert.equal(it.buyerMark, B); assert.equal(it.billUnitPriceSatang, 11500);
      assert.deepEqual(it.seller, { id: A, name: `名字 ${A}`, phone: A_PHONE });
      assert.match(it.billNo, /^DHC-/);
      assert.ok(!("transferredBy" in it), "员工看不到是谁标的");
      assert.equal((await must("GET", `${P.setList}?sellerId=${A}`, STAFF_P)).items.length, 1);
      assert.equal((await must("GET", `${P.setList}?sellerId=${A}`, STAFF_N)).totals.pending.amountSatang, 20000);
      await expectFail("GET", P.setList, A, undefined, 403);
      await expectFail("POST", P.mark, STAFF_R, { ids: [settlementId] }, 403);
      await expectFail("POST", P.mark, ADMIN_X, { ids: [settlementId] }, 404);
      const m = await must("POST", P.mark, ADMIN, { ids: [settlementId] });
      assert.equal(m.items[0].status, "transferred"); assert.equal(m.items[0].transferredBy, ADMIN);
      assert.equal((await must("GET", P.settlements, A)).items[0].status, "transferred");
      assert.equal(await db.auditLog.count({ where: { resourceType: "ClearanceSellerSettlement", action: "MARK_TRANSFERRED" } }), 1);
      await must("POST", P.mark, ADMIN, { ids: [settlementId] });
      assert.equal(await db.auditLog.count({ where: { resourceType: "ClearanceSellerSettlement", action: "MARK_TRANSFERRED" } }), 1, "重复标不重复写");
    });

    await test("F 有已转卖家的结算 → 作废账单被拒；撤销已转后作废 → 结算 voided、库存退回", async () => {
      const stockBefore = (await db.clearanceProduct.findUnique({ where: { id: P1 } })).stock;
      await expectFail("POST", P.billVoid, STAFF_R, { id: billId, reason: "ไม่จ่าย" }, 400, /已转卖家/);
      assert.equal((await db.clearanceBill.findUnique({ where: { id: billId } })).status, "confirmed");
      await expectFail("POST", P.unmark, STAFF_R, { id: settlementId }, 403);
      await must("POST", P.unmark, ADMIN, { id: settlementId });
      await must("POST", P.billVoid, STAFF_R, { id: billId, reason: "ไม่จ่าย" });
      const s = await db.clearanceSellerSettlement.findUnique({ where: { id: settlementId } });
      assert.equal(s.status, "voided"); assert.match(s.voidReason, /ไม่จ่าย/);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: P1 } })).stock, stockBefore + 2);
      await expectFail("POST", P.mark, ADMIN, { ids: [settlementId] }, 400, "已作废的结算记录不能标「已转卖家」");
      assert.equal((await must("GET", `${P.detail}?id=${P1}`, A)).item.soldQty, 0, "作废的不算卖出");
    });

    /* ==================== R 改动重审 ==================== */
    console.log("\n【改动重审】");
    await test("R 上架后改品名、卖家价、加图 → 写进待审改动，商品和买家看到的都是旧版；卖家看到改动待审", async () => {
      await must("POST", P.update, A, { id: P1, name: "test r99 ชื่อใหม่", sellerPriceSatang: 10500, stock: 1 });
      await must("POST", P.upload, A, img(P1));
      const row = await db.clearanceProduct.findUnique({ where: { id: P1 } });
      assert.equal(row.name, "test r99 ทดสอบ เอ"); assert.equal(row.sellerPriceSatang, 10000); assert.equal(row.unitPriceSatang, 12000); assert.equal(row.status, "listed");
      assert.notEqual(row.stock, 1, "update 不改库存");
      assert.equal(await db.clearanceProductImage.count({ where: { productId: P1 } }), 1);
      assert.equal(await db.clearanceProductRevision.count({ where: { productId: P1, status: "pending" } }), 1);
      const cd = (await must("GET", `${P.cDetail}?id=${P1}`, B)).item;
      assert.equal(cd.name, "test r99 ทดสอบ เอ"); assert.equal(cd.images.length, 1);
      const mine = (await must("GET", `${P.detail}?id=${P1}`, A)).item;
      assert.equal(mine.revision.status, "pending"); assert.equal(mine.revision.fields.name, "test r99 ชื่อใหม่"); assert.equal(mine.revision.images.length, 2);
      assert.equal(mine.name, "test r99 ทดสอบ เอ");
      assertBuyerClean(await buyerDump(B, P1));
      const sd = (await must("GET", `${P.sDetail}?id=${P1}`, STAFF_R)).item;
      assert.deepEqual(sd.pendingRevision.changedKeys, ["name", "sellerPriceSatang", "images"]);
    });

    await test("R 员工通过改动：卖家价变了不填对外价拒、低于新卖家价拒、客户 403；填 13000 → 买家看到新品名、新价、两张图；商品保持上架", async () => {
      const list = await must("GET", P.revPending, STAFF_R);
      const rev = list.items.find((i: Row) => i.productId === P1);
      assert.ok(rev);
      assert.equal(rev.seller.phone, A_PHONE); assert.equal(rev.product.listPriceSatang, 12000); assert.equal(rev.fields.sellerPriceSatang, 10500);
      assert.ok((await must("GET", P.revPending, STAFF_N)).items.some((i: Row) => i.id === rev.id), "从没勾过的员工也看得到待审改动");
      await expectFail("POST", P.revApprove, B, { revisionId: rev.id, listPriceSatang: 13000 }, 403);
      await expectFail("POST", P.revApprove, ADMIN_X, { revisionId: rev.id, listPriceSatang: 13000 }, 404);
      await expectFail("POST", P.revApprove, STAFF_R, { revisionId: rev.id }, 400, "卖家价改了，请重新填对外价");
      await expectFail("POST", P.revApprove, STAFF_R, { revisionId: rev.id, listPriceSatang: 10400 }, 400, "对外价不能低于卖家价");
      const done = (await must("POST", P.revApprove, STAFF_R, { revisionId: rev.id, listPriceSatang: 13000 })).item;
      assert.equal(done.status, "approved");
      const cd = (await must("GET", `${P.cDetail}?id=${P1}`, B)).item;
      assert.equal(cd.name, "test r99 ชื่อใหม่"); assert.equal(cd.unitPriceSatang, 13000); assert.equal(cd.images.length, 2);
      const row = await db.clearanceProduct.findUnique({ where: { id: P1 } });
      assert.equal(row.status, "listed"); assert.equal(row.sellerPriceSatang, 10500);
      await expectFail("POST", P.revApprove, STAFF_R, { revisionId: rev.id, listPriceSatang: 13000 }, 400, "这条改动已经审核过了");
      assert.ok(await db.auditLog.findFirst({ where: { resourceType: "ClearanceProduct", action: "REVISION_APPLY", resourceId: P1 } }));
      assert.ok(notify.__recentSellerEventsForTest().some((e) => e.kind === "revision_approved"));
    });

    await test("R 退回改动：必须写意见；卖家看到意见，商品保持旧版上架；卖家价没变的改动可以不填对外价（沿用）", async () => {
      await must("POST", P.update, A, { id: P1, specText: "สเปกใหม่ test r99" });
      const rev = (await db.clearanceProductRevision.findFirst({ where: { productId: P1, status: "pending" } }));
      await expectFail("POST", P.revReject, STAFF_R, { revisionId: rev.id, comment: "  " }, 400);
      await must("POST", P.revReject, STAFF_R, { revisionId: rev.id, comment: "รูปไม่ชัด test r99" });
      const mine = (await must("GET", `${P.detail}?id=${P1}`, A)).item;
      assert.equal(mine.revision.status, "rejected"); assert.equal(mine.revision.rejectComment, "รูปไม่ชัด test r99");
      assert.equal(mine.status, "listed");
      assert.equal((await must("GET", `${P.cDetail}?id=${P1}`, B)).item.specText, "ไซส์ M");
      await must("POST", P.update, A, { id: P1, name: "test r99 ชื่อสาม" });
      const rev2 = await db.clearanceProductRevision.findFirst({ where: { productId: P1, status: "pending" } });
      await must("POST", P.revApprove, STAFF_R, { revisionId: rev2.id });
      const cd = (await must("GET", `${P.cDetail}?id=${P1}`, B)).item;
      assert.equal(cd.name, "test r99 ชื่อสาม"); assert.equal(cd.unitPriceSatang, 13000);
    });

    /* ==================== S 改库存 / 下架 ==================== */
    console.log("\n【改库存、下架】");
    await test("S 有冻结：改库存低于冻结拒、卖家下架拒（「有客户正在询价」）；取消询单后改 0 → 自动下架（已售完）；改库存马上生效不用审核", async () => {
      const inq = (await must("POST", P.inqCreate, C, { productId: P1, qty: 5 })).item;
      await expectFail("POST", P.stock, A, { id: P1, stock: 3 }, 400, "已有 5 件被冻结");
      await expectFail("POST", P.offline, A, { id: P1 }, 400, "有客户正在询价，暂时不能下架");
      const d = (await must("POST", P.stock, A, { id: P1, stock: 50 })).item;
      assert.equal(d.stock, 50); assert.equal(d.frozenQty, 5); assert.equal(d.availableQty, 45);
      assert.equal((await must("GET", `${P.cDetail}?id=${P1}`, B)).item.availableQty, 45);
      await must("POST", P.sInqCancel, STAFF_R, { id: inq.id, reason: "test r99" });
      const z = (await must("POST", P.stock, A, { id: P1, stock: 0 })).item;
      assert.equal(z.status, "sold_out");
      await expectFail("GET", `${P.cDetail}?id=${P1}`, B, undefined, 404);
      assert.ok(await db.auditLog.findFirst({ where: { actorId: A, action: "STOCK", resourceId: P1 } }));
      await expectFail("POST", P.stock, A, { id: P1, stock: -1 }, 400);
    });

    await test("S 卖家下架（没冻结）→ 已下架，可以直接改、再提交（要重新审核，又要填对外价）；挂着的改动自动作废", async () => {
      const P2 = await listedSellerProduct("test r99 บี");
      await must("POST", P.update, A, { id: P2, name: "test r99 บี ใหม่" });
      const off = (await must("POST", P.offline, A, { id: P2 })).item;
      assert.equal(off.status, "offline");
      assert.equal(off.revision.status, "rejected", "下架后挂着的改动作废");
      await must("POST", P.update, A, { id: P2, name: "test r99 บี สอง", sellerPriceSatang: 20000 });
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: P2 } })).name, "test r99 บี สอง");
      await must("POST", P.submit, A, { id: P2 });
      await expectFail("POST", P.approve, STAFF_R, { id: P2 }, 400, "客户上传的商品审核通过时要填对外价");
      await expectFail("POST", P.approve, STAFF_R, { id: P2, listPriceSatang: 15000 }, 400, "对外价不能低于卖家价");
      await must("POST", P.approve, STAFF_R, { id: P2, listPriceSatang: 21000 });
      assert.equal((await must("GET", `${P.cDetail}?id=${P2}`, B)).item.unitPriceSatang, 21000);
    });

    await test("S 员工（第 100 轮起都有审核权限）可以下架任何一件客户上传的，写审计", async () => {
      const P3 = await listedSellerProduct("test r99 ซี");
      await must("POST", P.sOffline, STAFF_N, { id: P3 });
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: P3 } })).status, "offline");
      assert.ok(await db.auditLog.findFirst({ where: { actorId: STAFF_N, action: "OFFLINE", resourceId: P3 } }));
      assert.equal((await must("GET", `${P.detail}?id=${P3}`, A)).item.status, "offline");
    });

    await test("S 卖完下架后作废账单：卖家价没改的重新上架；下架期间卖家把卖家价改得比对外价高的不重新上架（保持已售完）", async () => {
      const sellOut = async (productId: string) => {
        const inq = (await must("POST", P.inqCreate, B, { productId, qty: 100 })).item;
        const bill = (await must("POST", P.billCreate, STAFF_R, { clientId: B, items: [{ inquiryId: inq.id }] })).item;
        await must("POST", P.confirm, B, { id: bill.id });
        assert.equal((await must("GET", `${P.detail}?id=${productId}`, A)).item.status, "sold_out");
        return bill.id as string;
      };
      const G1 = await listedSellerProduct("test r99 จีหนึ่ง");
      const b1 = await sellOut(G1);
      await must("POST", P.billVoid, STAFF_R, { id: b1, reason: "test r99" });
      const g1 = await db.clearanceProduct.findUnique({ where: { id: G1 } });
      assert.equal(g1.status, "listed"); assert.equal(g1.stock, 100);
      const G2 = await listedSellerProduct("test r99 จีสอง");
      const b2 = await sellOut(G2);
      await must("POST", P.update, A, { id: G2, sellerPriceSatang: 15000 });
      await must("POST", P.billVoid, STAFF_R, { id: b2, reason: "test r99" });
      const g2 = await db.clearanceProduct.findUnique({ where: { id: G2 } });
      assert.equal(g2.status, "offline"); assert.equal(g2.offlineReason, "sold_out"); assert.equal(g2.stock, 100);
      assert.equal((await db.clearanceSellerSettlement.findFirst({ where: { billId: b2 } })).status, "voided");
    });

    await test("S 被退回：卖家看到 rejected + 原因", async () => {
      const d = (await must("POST", P.create, A, draftBody("test r99 ดี", SELLER_FULL))).item;
      await must("POST", P.upload, A, img(d.id));
      await must("POST", P.submit, A, { id: d.id });
      await must("POST", P.reject, STAFF_R, { id: d.id, comment: "ห้ามขาย test r99" });
      const mine = (await must("GET", `${P.detail}?id=${d.id}`, A)).item;
      assert.equal(mine.status, "rejected"); assert.equal(mine.rejectComment, "ห้ามขาย test r99");
      assert.ok((await must("GET", `${P.list}?status=rejected`, A)).items.some((i: Row) => i.id === d.id));
      assert.ok(notify.__recentSellerEventsForTest().some((e) => e.kind === "product_rejected"));
    });

    /* ==================== P 隔离 ==================== */
    console.log("\n【隔离】");
    await test("P 客户 A 看不到、改不了客户 B 的商品；别家公司的客户也一样；员工 / 代理 / 没登录调卖家接口被拒", async () => {
      const bp = (await must("POST", P.create, B, draftBody("test r99 ของบี"))).item;
      for (const who of [A, X]) {
        await expectFail("GET", `${P.detail}?id=${bp.id}`, who, undefined, 404);
        await expectFail("POST", P.update, who, { id: bp.id, name: "x" }, 404);
        await expectFail("POST", P.stock, who, { id: bp.id, stock: 1 }, 404);
        await expectFail("POST", P.offline, who, { id: bp.id }, 404);
        await expectFail("POST", P.submit, who, { id: bp.id }, 404);
        await expectFail("POST", P.upload, who, img(bp.id), 404);
        assert.ok(!(await mustRaw("GET", P.list, who)).includes(bp.id));
      }
      await expectFail("GET", `${P.detail}?id=${P1}`, X, undefined, 404);
      await expectFail("GET", `${P.detail}?id=zz_sel_legacy`, A, undefined, 404, "找不到这件商品");
      await expectFail("GET", P.list, ADMIN, undefined, 403);
      await expectFail("GET", P.list, STAFF_R, undefined, 403);
      await expectFail("GET", P.list, AGENT, undefined, 403);
      await expectFail("GET", P.list, null, undefined, 401);
      // 卖家 B 的草稿用了 X 公司的分类也不行
      const otherCat = (await db.clearanceCategory.findFirst({ where: { companyId: OTHER_CO } })).id;
      await expectFail("POST", P.create, B, draftBody("x", { categoryId: otherCat }), 400);
      await expectFail("POST", P.update, B, { id: bp.id, categoryId: CAT2 + "zz" }, 400);
    });

    /* ==================== V 卖家停用 ==================== */
    console.log("\n【卖家停用】");
    await test("V 卖家账号停用 → 他上架中的商品在买家 public / list / detail / 询单 / 举报里都没有；员工的商品照常；恢复后回来", async () => {
      const P4 = await listedSellerProduct("test r99 อี");
      assert.ok((await mustRaw("GET", P.cList, B)).includes(P4));
      await raw.user.update({ where: { id: A }, data: { status: "inactive" } });
      assert.ok(!(await mustRaw("GET", P.pub, null)).includes(P4));
      const list = await must("GET", P.cList, B);
      assert.ok(!list.items.some((i: Row) => i.id === P4));
      assert.ok(list.items.some((i: Row) => i.id === "zz_sel_legacy"), "员工的商品照常出现");
      await expectFail("GET", `${P.cDetail}?id=${P4}`, B, undefined, 404);
      await expectFail("POST", P.inqCreate, B, { productId: P4, qty: 2 }, 404);
      await expectFail("POST", P.report, B, { productId: P4, reason: "other" }, 404);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: P4 } })).status, "listed", "不改商品状态");
      await raw.user.update({ where: { id: A }, data: { status: "active" } });
      assert.ok((await mustRaw("GET", P.cList, B)).includes(P4));
    });

    /* ==================== K 举报 ==================== */
    console.log("\n【举报】");
    await test("K 举报：原因只认固定几类、说明最多 500 字；同一客户同一商品重复 open 拒；别的客户可以；所有员工能看；处理要写备注；客户调员工接口 403", async () => {
      const P5 = await listedSellerProduct("test r99 เอฟ");
      await expectFail("POST", P.report, B, { productId: P5, reason: "spam" }, 400, "请选择举报原因");
      await expectFail("POST", P.report, B, { productId: P5, reason: "other", note: "ก".repeat(501) }, 400);
      const r1 = (await must("POST", P.report, B, { productId: P5, reason: "counterfeit", note: "ของปลอม test r99" })).item;
      assert.deepEqual(Object.keys(r1).sort(), ["createdAt", "id", "status"]);
      await expectFail("POST", P.report, B, { productId: P5, reason: "other" }, 400, "你已经举报过这件商品，我们正在处理");
      const r2 = (await must("POST", P.report, C, { productId: P5, reason: "misleading" })).item;
      await expectFail("POST", P.report, X, { productId: P5, reason: "other" }, 404);
      assert.equal((await must("GET", P.repList, STAFF_N)).counts.open, 2);
      await expectFail("GET", P.repList, B, undefined, 403);
      await expectFail("POST", P.resolve, B, { id: r1.id, action: "dismiss", note: "x" }, 403);
      await expectFail("POST", P.resolve, STAFF_P, { id: r1.id, action: "dismiss" }, 400, "请填写处理备注");
      await expectFail("POST", P.resolve, STAFF_P, { id: r1.id, action: "offline", note: "   " }, 400, "请填写处理备注");
      assert.equal((await db.clearanceReport.findUnique({ where: { id: r1.id } })).status, "open", "没写备注的不能处理");
      const list = await must("GET", P.repList, STAFF_R);
      const it = list.items.find((i: Row) => i.id === r1.id);
      assert.equal(it.reporterMark, B); assert.equal(it.source, "seller"); assert.equal(it.seller.phone, A_PHONE); assert.equal(it.reason, "counterfeit");
      assert.equal(list.counts.open, 2);
      // 驳回 → 同一客户可以再举报
      await expectFail("POST", P.resolve, STAFF_R, { id: r1.id, action: "delete", note: "x" }, 400);
      await expectFail("POST", P.resolve, ADMIN_X, { id: r1.id, action: "dismiss", note: "x" }, 404);
      assert.equal((await must("POST", P.resolve, STAFF_R, { id: r1.id, action: "dismiss", note: "ไม่ผิด" })).item.status, "dismissed");
      await expectFail("POST", P.resolve, STAFF_R, { id: r1.id, action: "offline", note: "x" }, 400, "这条举报已经处理过了");
      await must("POST", P.report, B, { productId: P5, reason: "other" });
      // 处理 offline → 商品下架
      const done = (await must("POST", P.resolve, STAFF_R, { id: r2.id, action: "offline", note: "ปลอมจริง test r100" })).item;
      assert.equal(done.status, "actioned"); assert.equal(done.handleNote, "ปลอมจริง test r100"); assert.equal(done.handledByMe, true);
      assert.ok(!("handledBy" in done), "员工看不到处理人是谁（只有我 / 同事）");
      const adminView = (await must("GET", `${P.repList}?status=actioned`, ADMIN)).items.find((i: Row) => i.id === r2.id);
      assert.equal(adminView.handledBy, STAFF_R); assert.equal(adminView.handledByMe, false);
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: P5 } })).status, "offline");
      await expectFail("GET", `${P.cDetail}?id=${P5}`, B, undefined, 404);
      assert.ok(await db.auditLog.findFirst({ where: { resourceType: "ClearanceReport", action: "ACTION", resourceId: r2.id } }));
      assert.ok(await db.auditLog.findFirst({ where: { resourceType: "ClearanceProduct", action: "OFFLINE", resourceId: P5, actorId: STAFF_R } }));
      // 卖家这边看不到谁举报的
      assertSellerClean(await mustRaw("GET", `${P.detail}?id=${P5}`, A), [B, C, "counterfeit"]);
    });

    /* ==================== A 其他 ==================== */
    console.log("\n【其他】");
    await test("A 卖家图片：上架中删到 0 张拒、调顺序进改动；草稿直接删 / 排；第 10 张拒", async () => {
      const d = (await must("POST", P.create, A, draftBody("test r99 รูป", SELLER_FULL))).item;
      for (let i = 0; i < 9; i++) await must("POST", P.upload, A, img(d.id));
      await expectFail("POST", P.upload, A, img(d.id), 400, "每件商品最多 9 张图片");
      const det = (await must("GET", `${P.detail}?id=${d.id}`, A)).item;
      const ids = det.images.map((i: Row) => i.id);
      await must("POST", P.imgReorder, A, { productId: d.id, ids: [...ids].reverse() });
      assert.equal((await must("GET", `${P.detail}?id=${d.id}`, A)).item.images[0].id, ids[8]);
      await must("POST", P.imgDelete, A, { productId: d.id, imageId: ids[0] });
      assert.equal(await db.clearanceProductImage.count({ where: { productId: d.id } }), 8);
      const PL = await listedSellerProduct("test r99 รูปสอง");
      const one = (await must("GET", `${P.detail}?id=${PL}`, A)).item.images[0].id;
      await expectFail("POST", P.imgDelete, A, { productId: PL, imageId: one }, 400, "至少要留 1 张图片");
      assert.equal(await db.clearanceProductRevision.count({ where: { productId: PL } }), 0, "被拒的不留改动");
    });

    await test("A 员工发布尾货照旧：员工商品不带对外价也能通过、价格不变；员工端来源 staff、卖家字段全空", async () => {
      const cat = CAT1;
      const s = (await must("POST", "/staff/clearance-products/create", STAFF_P, { name: "test r99 staff", categoryId: cat, unitPriceSatang: 777, unit: "box", minOrderQty: 1, stock: 5, warehouse: "guangzhou" })).item;
      await must("POST", "/staff/clearance-products/images/upload", STAFF_P, img(s.id));
      await must("POST", "/staff/clearance-products/submit", STAFF_P, { id: s.id });
      const ok = (await must("POST", P.approve, STAFF_R, { id: s.id, listPriceSatang: 99999 })).item;
      assert.equal(ok.unitPriceSatang, 777); assert.equal(ok.source, "staff"); assert.equal(ok.seller, null); assert.equal(ok.sellerPriceSatang, null);
      assert.equal(ok.listPriceSatang, 777);
      const audit = await db.auditLog.findFirst({ where: { action: "APPROVE", resourceId: s.id } });
      assert.ok(!audit.afterJson.includes("sellerId"), "员工商品的审计快照跟原来一样");
    });

    /* ==================== N 第 100 轮权限放开 ==================== */
    console.log("\n【第 100 轮：所有员工都能发布和审核】");
    await test("N 从没勾过的员工 STAFF_N：能发布、能审别人发的、不能审自己发的、能审客户上传的（买家看到对外价）", async () => {
      assert.equal(await db.staffPermission.count({ where: { userId: STAFF_N } }), 0, "STAFF_N 从没被勾过");
      const staffBody = (name: string) => ({ name, categoryId: CAT1, unitPriceSatang: 888, unit: "box", minOrderQty: 1, stock: 5, warehouse: "guangzhou" });
      const own = (await must("POST", "/staff/clearance-products/create", STAFF_N, staffBody("test r100 ของ N"))).item;
      await must("POST", "/staff/clearance-products/images/upload", STAFF_N, img(own.id));
      await must("POST", "/staff/clearance-products/submit", STAFF_N, { id: own.id });
      assert.equal((await must("GET", `${P.sDetail}?id=${own.id}`, STAFF_N)).item.isMine, true);
      await expectFail("POST", P.approve, STAFF_N, { id: own.id }, 403, "不能审核自己发布的商品");
      await expectFail("POST", "/staff/clearance-review/reject", STAFF_N, { id: own.id, comment: "x" }, 403, "不能审核自己发布的商品");
      // 别的员工发的：STAFF_N 能审
      const other = (await must("POST", "/staff/clearance-products/create", STAFF_P, staffBody("test r100 ของ P"))).item;
      await must("POST", "/staff/clearance-products/images/upload", STAFF_P, img(other.id));
      await must("POST", "/staff/clearance-products/submit", STAFF_P, { id: other.id });
      assert.equal((await must("POST", P.approve, STAFF_N, { id: other.id })).item.status, "listed");
      await must("POST", P.approve, STAFF_P, { id: own.id });
      // 客户上传的：STAFF_N 能审，买家看到的是对外价
      const d = (await must("POST", P.create, A, draftBody("test r100 ลูกค้า", SELLER_FULL))).item;
      await must("POST", P.upload, A, img(d.id));
      await must("POST", P.submit, A, { id: d.id });
      await expectFail("POST", P.approve, STAFF_N, { id: d.id }, 400, "客户上传的商品审核通过时要填对外价");
      await expectFail("POST", P.approve, STAFF_N, { id: d.id, listPriceSatang: 9999 }, 400, "对外价不能低于卖家价");
      await must("POST", P.approve, STAFF_N, { id: d.id, listPriceSatang: 12500 });
      assert.equal((await must("GET", `${P.cDetail}?id=${d.id}`, B)).item.unitPriceSatang, 12500);
      assert.ok(!(await mustRaw("GET", `${P.detail}?id=${d.id}`, A)).includes("12500"), "卖家看不到对外价");
    });

    await test("N admin 能审自己发的；能改、能下架别的员工发的；员工改不了别人发的", async () => {
      const staffBody = (name: string) => ({ name, categoryId: CAT1, unitPriceSatang: 999, unit: "box", minOrderQty: 1, stock: 5, warehouse: "yiwu" });
      const mine = (await must("POST", "/staff/clearance-products/create", ADMIN, staffBody("test r100 ของแอดมิน"))).item;
      await must("POST", "/staff/clearance-products/images/upload", ADMIN, img(mine.id));
      await must("POST", "/staff/clearance-products/submit", ADMIN, { id: mine.id });
      assert.equal((await must("POST", P.approve, ADMIN, { id: mine.id })).item.status, "listed");
      const p = (await must("POST", "/staff/clearance-products/create", STAFF_P, staffBody("test r100 ของ P สอง"))).item;
      await expectFail("POST", P.sUpdate, STAFF_N, { id: p.id, specText: "x" }, 403, "只能改自己发布的商品");
      await expectFail("POST", P.sUpload, STAFF_N, img(p.id), 403, "只能改自己发布的商品");
      assert.equal((await must("POST", P.sUpdate, ADMIN, { id: p.id, specText: "test r100 แอดมินแก้" })).item.specText, "test r100 แอดมินแก้");
      await must("POST", P.sUpload, ADMIN, img(p.id));
      await must("POST", "/staff/clearance-products/submit", ADMIN, { id: p.id });
      assert.equal((await must("POST", P.sOffline, ADMIN, { id: p.id })).item.status, "offline");
      assert.equal((await db.clearanceProduct.findUnique({ where: { id: p.id } })).createdBy, STAFF_P, "admin 改了以后发布人不变");
    });

    await test("N 待审改动、结算列表、举报所有员工都能看；「已转卖家 / 撤销」仍只给 admin", async () => {
      for (const who of [STAFF_N, STAFF_P, STAFF_R]) {
        await must("GET", P.revPending, who);
        await must("GET", P.setList, who);
        await must("GET", `${P.repList}?status=all`, who);
      }
      const any = await db.clearanceSellerSettlement.findFirst({ select: { id: true } });
      for (const who of [STAFF_N, STAFF_P]) {
        await expectFail("POST", P.mark, who, { ids: [any ? any.id : "x"] }, 403);
        await expectFail("POST", P.unmark, who, { id: any ? any.id : "x" }, 403);
      }
      for (const who of [A, AGENT]) await expectFail("GET", P.setList, who, undefined, 403);
    });

    await test("G 第 102 轮给卖家的推送：五种事件都交给发送（收件人 = 卖家本人、分类 chatReply、点开 /m、泰 / 英）；不带价格、退回意见；员工发的商品不推；发送抛错不影响审核和确认账单", async () => {
      await notify.waitForSellerPushForTest();
      assert.ok(sellerPushes.length >= 5, `推送次数太少：${sellerPushes.length}`);
      const kinds = new Set<string>();
      for (const m of sellerPushes) {
        assert.deepEqual(m.clientIds, [A], "收件人只有卖家本人");
        assert.equal(m.companyId, CO);
        assert.equal(m.category, "chatReply");
        assert.equal(m.path, "/m");
        assert.ok(m.th.body && m.en.body && m.th.title && m.en.title);
        const all = JSON.stringify(m);
        // 不带价格（卖家价 / 对外价 / 账单单价 / 金额）、退回意见、买家
        assert.doesNotMatch(all, /12000|13000|11500|10500|10000|20000|฿|รูปไม่ชัด|ห้ามขาย|ZZSELB|名字/, all);
        const th = m.th.body as string;
        kinds.add(th.startsWith("สินค้าของคุณผ่านการตรวจสอบแล้ว") ? "product_approved" : th.startsWith("สินค้าของคุณถูกส่งกลับ") ? "product_rejected"
          : th.startsWith("การแก้ไขสินค้าของคุณผ่าน") ? "revision_approved" : th.startsWith("การแก้ไขสินค้าของคุณถูกส่งกลับ") ? "revision_rejected"
          : th.startsWith("มีคำสั่งซื้อสินค้าโละสต็อกของคุณ") ? "settlements_created" : th);
      }
      assert.deepEqual([...kinds].sort(), ["product_approved", "product_rejected", "revision_approved", "revision_rejected", "settlements_created"]);
      // 品名是推的那一刻现查的：改动通过后推的是新品名
      assert.ok(sellerPushes.some((m) => m.th.body.startsWith("การแก้ไขสินค้าของคุณผ่าน") && m.th.body.includes("test r99 ชื่อใหม่")));
      assert.ok(sellerPushes.some((m) => m.th.body === "มีคำสั่งซื้อสินค้าโละสต็อกของคุณ 1 รายการ (ดูได้ที่เว็บไซต์ › สินค้าโละสต็อกของฉัน)"));
      assert.ok(sellerPushes.some((m) => m.en.body.startsWith("Your item has been approved: ")));
      // 每次都抛了错：只记了警告，上面的审核、确认账单都照样成功（各自的用例已经核过结果）
      assert.ok(logLines.some((l) => l.includes("尾货卖家提醒：推送没发出去")), "替身抛的错被接住、记了警告");
      notify.setSellerPushSenderForTest(null);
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
