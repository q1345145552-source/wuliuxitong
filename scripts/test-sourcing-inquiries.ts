import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { prisma } from "../apps/api/src/db/prisma";
import type { HttpRequest, MinimalHttpApp } from "../apps/api/src/server";
import { registerSourcingInquiryRoutes } from "../apps/api/src/modules/sourcing/inquiry-routes";
import { topicForWrite } from "../apps/api/src/modules/realtime/topics";
import { BusinessError } from "../apps/api/src/modules/core/business-error";
import { parseSubmission } from "../apps/api/src/modules/sourcing/inquiries";

type Data = Record<string, any>;
const dir = mkdtempSync(join(tmpdir(), "sourcing-inquiries-"));
process.env.IMAGES_DIR = dir;
const png = (size: number) => {
  const bytes = Buffer.alloc(size);
  Buffer.from("89504e470d0a1a0a", "hex").copy(bytes);
  return { mime: "image/png", base64: bytes.toString("base64") };
};

async function main() {
  const routes = new Map<string, Parameters<MinimalHttpApp["post"]>[1]>();
  const source = readFileSync("apps/api/src/modules/sourcing/inquiry-routes.ts", "utf8").split("*/")[0];
  const register = (method: string): MinimalHttpApp["post"] => (path, fn) => {
    assert.ok(source.includes(method + " " + (method === "GET" ? " " : "") + path));
    if (method === "POST") assert.equal(topicForWrite(path), "sourcing");
    routes.set(path, fn);
  };
  registerSourcingInquiryRoutes({ get: register("GET"), post: register("POST"), delete: register("DELETE"), listen() {} });
  assert.equal(routes.size, 14);
  const client = "/client/sourcing-inquiries/", staff = "/staff/sourcing-inquiries/";
  async function call(path: string, userId: string, body: Data = {}, query: Data = {}, status = 200) {
    const role = userId.startsWith("c") ? "client" : userId === "agent" ? "agent" : userId === "admin" ? "admin" : "staff";
    const auth: HttpRequest["auth"] = userId ? { role, userId, name: "secret" + userId, companyId: userId === "otherStaff" ? "other" : "co", agentId: null } : undefined;
    let result = 0, data: any;
    try {
      await routes.get(path)!({ method: "POST", path, headers: {}, auth, body, query },
        { status(n) { result = n; return this; }, json(v) { data = v; } });
    } catch (e) {
      if (!(e instanceof BusinessError)) throw e;
      result = e.httpStatus;
      data = { message: e.message };
    }
    assert.equal(result, status, path + " " + JSON.stringify(data));
    if (role === "client") assert.doesNotMatch(JSON.stringify(data), /secret|factoryName|senderName|senderId|claimedBy|cancelReason|13800138000/);
    return status === 200 ? data.data : data.message;
  }
  for (const path of routes.keys()) {
    await call(path, "", {}, {}, 401);
    await call(path, "agent", {}, {}, 403);
    await call(path, path.startsWith(client) ? "A" : "c", {}, {}, 403);
  }
  console.log("14 个入口的鉴权和实时主题通过");

  // 内存替身只模拟持久化，实际执行路由、校验、文件读写、消息和审计逻辑。SQL 另在连库测试中验证。
  const rows: Data[] = [], messages: Data[] = [], audits: Data[] = [];
  const matches = (row: Data, where: Data) => ["id", "companyId", "clientId", "productId", "inquiryId"].every(k =>
    where[k] == null || (where[k].in ? where[k].in.includes(row[k]) : where[k] === row[k]));
  const find = ({ where }: Data) => rows.find(row => matches(row, where) && (!where.status || where.status.in.includes(row.status)));
  const saveMessage = ({ data }: Data) => {
    const row = { id: String(messages.length), kind: "text", ...data };
    messages.push(row);
    return row;
  };
  const tx = {
    $executeRaw() {},
    $queryRaw: (strings: TemplateStringsArray, ...args: unknown[]) => {
      const { sql, values } = Prisma.sql(strings, ...args);
      assert.match(sql, /i.company_id = /);
      const own = sql.includes("i.client_id = ");
      const target = values.find((x: unknown) => typeof x === "string" && x.startsWith("inq"));
      return rows.filter(r => r.companyId === values[0] && (!own || r.clientId === values[1]) &&
        (!target || r.id === target)).map(r => ({ id: r.id, n: 0 }));
    },
    sourcingProduct: { findFirst: ({ where }: Data) => where.companyId === "co" && where.status === "listed" &&
      ["p", "p2"].includes(where.id) ? { minOrderQty: 5 } : null },
    sourcingInquiry: {
      count: ({ where }: Data) => rows.filter(row => matches(row, where)).length,
      create({ data }: Data) {
        const row = { ...data, status: "open", id: "inq" + rows.length, messages: [], factoryName: "13800138000",
          product: data.productId ? { nameTh: "สินค้า", unit: "piece", images: [{ imagePath: "/images/main.jpg" }] } : null };
        rows.push(row);
        return row;
      },
      findFirst: find, findMany: ({ where }: Data) => rows.filter(r => matches(r, where)),
      update: (args: Data) => Object.assign(find(args)!, args.data),
    },
    sourcingInquiryMessage: {
      create: saveMessage, createMany: ({ data }: Data) => data.forEach((m: Data) => saveMessage({ data: m })),
      findMany: ({ where }: Data) => messages.filter(m => matches(m, where)).reverse(),
    },
    user: { findMany: () => ["A", "B"].map(id => ({ id, name: "secret" + id })) },
    auditLog: { create: ({ data }: Data) => audits.push(data) },
  };
  Object.assign(prisma, { $transaction: (fn: (db: typeof tx) => unknown) => fn(tx) });
  const now = new Date();
  const factory = { id: "f", factoryName: "secret", phone: "13800138000", internalNote: "secret" };
  Object.assign(prisma.sourcingInquiry, tx.sourcingInquiry);
  Object.assign(prisma, { $queryRaw: tx.$queryRaw });
  Object.assign(prisma.sourcingProduct, { findFirst: ({ where }: Data) => where.companyId === "co" ? {
    id: where.id, nameTh: "สินค้า", nameZh: "secret", manufacturerId: "f", factory, internalNote: "secret",
    category: { categoryName: "category" }, images: [], _count: { images: 0 }, priceUpdatedAt: now,
    createdAt: now, updatedAt: now, createdBy: "A", reviewedBy: "B",
  } : null });
  Object.assign(prisma.sourcingFactory, { findFirst: ({ where }: Data) => where.companyId === "co" ? factory : null });
  const product = { productId: "p", qty: 5, companyId: "other", clientId: "wrong", description: "hi" };
  for (const qty of [0, -1, 1.1, "5", null]) await call(client + "create", "c", { ...product, qty }, {}, 400);
  assert.equal(await call(client + "create", "c", { ...product, qty: 4 }, {}, 400), "起订量是 5");
  await call(client + "create", "c", { ...product, productId: "offline" }, {}, 404);
  await call(client + "create", "c", { ...product, description: "a".repeat(1001) }, {}, 400);
  const { id } = (await call(client + "create", "c", product)).item;
  assert.equal(rows[0].companyId, "co");
  assert.equal(rows[0].clientId, "c");
  assert.equal(messages[0].content, "submitted");
  const first = (await call(client + "list", "c")).items[0];
  assert.equal(first.mainImageUrl, "/images/main.jpg");
  assert.equal(first.productName, "สินค้า");
  assert.equal(first.qty, 5);
  const detail = (await call(staff + "product", "A", {}, { id })).item;
  assert.deepEqual(detail.factory, factory);
  assert.equal(detail.internalNote, "secret");
  assert.equal(detail.nameZh, "secret");
  assert.ok(!("createdBy" in detail) && !("reviewedBy" in detail));
  const admin = (await call(staff + "product", "admin", {}, { id })).item;
  assert.equal(admin.createdBy, "A");
  assert.equal(admin.reviewedBy, "B");
  await call(staff + "product", "otherStaff", {}, { id }, 404);
  await call(client + "messages", "c2", {}, { id }, 404);
  assert.equal(await call(client + "create", "c", product, {}, 400), "这个产品你已有进行中的询价");
  await call(client + "create", "c", { ...product, productId: "p2" });
  const image = png(30);
  const findBody = { description: "หา", images: [image, image] };
  for (const change of [{ description: " " }, { description: "字".repeat(1001) }, { images: [] },
    { images: Array(10).fill(image) }, { images: [image, { mime: "image/gif", base64: "R0lGODlhAAAAAAAA" }] },
    { images: [{ mime: "image/png", base64: Buffer.from("text pretending to be png").toString("base64") }] },
    { images: [png(2097153)] }, { qty: -1 }]) await call(client + "find", "c", { ...findBody, ...change }, {}, 400);
  assert.deepEqual(readdirSync(dir), []);
  assert.equal(parseSubmission("find", { ...findBody, images: [png(2097152)] }).images.length, 1);
  const webp = { mime: "image/webp", base64: Buffer.from("RIFF0000WEBPVP8 ").toString("base64") };
  const jpeg = { mime: "image/jpeg", base64: Buffer.from("ffd8ffe000104a4649460000", "hex").toString("base64") };
  assert.equal(parseSubmission("find", { ...findBody, images: [webp, jpeg, ...Array(7).fill(image)] }).images.length, 9);
  const found = (await call(client + "find", "c", findBody)).item;
  assert.equal((await call(staff + "product", "A", {}, { id: found.id })).item, null);
  assert.equal(messages[2].content, findBody.description);
  assert.equal(messages[2].imagePath, found.mainImageUrl);
  assert.equal(readdirSync(dir).length, 2);
  for (const who of ["A", "B"]) assert.equal((await call(staff + "claim", who, { id })).item.handler.id, who);
  for (const [prefix, who] of [[client, "c"], [staff, "B"]]) {
    await call(prefix + "send", who, { id, content: "hello" });
    await call(prefix + "send", who, { id, image });
    await call(prefix + "read", who, { id });
  }
  assert.ok(rows[0].clientReadAt && rows[0].staffReadAt);
  assert.equal((await call(client + "messages", "c", {}, { id })).messages[2].event, "claimed");
  await call(client + "send", "c2", { id, image }, {}, 404);
  await call(staff + "cancel", "B", { id }, {}, 400);
  rows[0].status = "quoted";
  assert.equal(await call(staff + "cancel", "B", { id, reason: "secret" }, {}, 400), "请先作废报价单");
  rows[0].status = "following";
  await call(staff + "cancel", "B", { id, reason: "secret" });
  await call(client + "messages", "c", {}, { id });
  await call(client + "send", "c", { id, image }, {}, 400);
  assert.equal(readdirSync(dir).length, 4);
  await call(client + "create", "c", product);
  assert.deepEqual(audits.filter(a => a.resourceId === id).map(a => a.action),
    ["CREATE", "CLAIM", "CLAIM", "MESSAGE", "MESSAGE", "READ", "MESSAGE", "MESSAGE", "READ", "CANCEL"]);
  for (let i = rows.length; i < 20; i++) await call(client + "find", "c", findBody);
  const fileCount = readdirSync(dir).length;
  await call(client + "find", "c", findBody, {}, 429);
  assert.equal(readdirSync(dir).length, fileCount);
  assert.equal(rows.length, 20);
  console.log("数量、查重、找货图片、限频、接手、互发、已读、取消、审计、客户字段隔离通过（内存替身）");
}
main().finally(() => rmSync(dir, { recursive: true, force: true })).catch(e => { console.error(e); process.exitCode = 1; });
