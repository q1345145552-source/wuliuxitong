// npm run test:sourcing-inquiries-db。复用第 84 轮的独立临时库、真实 HTTP、测试账号和图片目录。
import assert from "node:assert/strict";
import type { PrismaClient } from "@prisma/client";

type Result = { status: number; body: Record<string, any> };
type Args = [method: "GET" | "POST", path: string, user: string | null, body?: unknown];
type Fixtures = {
  db: PrismaClient;
  test(label: string, fn: () => Promise<void>): Promise<void>;
  must(...args: Args): Promise<any>;
  http(...args: Args): Promise<Result>;
  expectFail(method: "GET" | "POST", path: string, who: string | null, body: unknown, status: number, msg?: string | RegExp): Promise<Result>;
  files(): string[];
  factory: { factoryName: string; city: string; foundedYear: number; phone: string; wechat: string; internalNote: string };
  CO: string; OTHER_CO: string; ADMIN: string; C1: string; C2: string; STAFF_N: string; STAFF_R: string;
  STAFF_X: string; AGENT: string; BANNED: string; CAT1: string; otherCategory: string;
};

export async function testSourcingInquiries(f: Fixtures) {
  const { db, test, must, expectFail, files, http, CO, OTHER_CO, C1, C2, STAFF_N: A, STAFF_R: B, ADMIN } = f;
  const c = "/client/sourcing-inquiries/", s = "/staff/sourcing-inquiries/";
  const product = async (companyId = CO, status = "listed") => {
    const factory = await db.sourcingFactory.create({ data: { ...f.factory, createdBy: ADMIN, companyId } });
    return db.sourcingProduct.create({ data: {
      companyId, status, nameTh: "สินค้า", nameZh: "产品中文", internalNote: "内部备注", manufacturerId: factory.id,
      categoryId: companyId === CO ? f.CAT1 : f.otherCategory, createdBy: ADMIN, reviewedBy: B, unit: "piece",
      unitPriceFen: 500, minOrderQty: 10, images: { create: { sortOrder: 0, imagePath: "/images/first.jpg" } },
    } });
  };
  const p = await product(), p2 = await product(), foreign = await product(OTHER_CO), offline = await product(CO, "offline");
  const body = { productId: p.id, qty: 10, description: "留言", companyId: OTHER_CO, clientId: C2 };
  const image = { mime: "image/jpeg", base64: Buffer.from("ffd8ffe000104a4649460000", "hex").toString("base64") };
  const find = { description: "😀".repeat(41), images: [image, image] };
  const hide = (value: unknown) => assert.doesNotMatch(JSON.stringify(value),
    /13800138000|内部工厂|wechatSecret|产品中文|内部备注|工厂备注|zz_clr_staff|zz_clr_admin|senderName|senderId|cancelReason|内部取消/);
  const get = (who: string, action: string) => must("GET", (who === C1 || who === C2 ? c : s) + action, who);
  const post = (who: string, action: string, data: unknown) => must("POST", (who === C1 || who === C2 ? c : s) + action, who, data);
  let id = "", findId = "";

  await test("上架、公司、正整数和起订量，两个并发提交只成功一个", async () => {
    for (const qty of [0, -1, 1.5, "10"]) await expectFail("POST", c + "create", C1, { ...body, qty }, 400);
    await expectFail("POST", c + "create", C1, { ...body, qty: 9 }, 400, "起订量是 10");
    for (const item of [foreign, offline]) await expectFail("POST", c + "create", C1, { ...body, productId: item.id }, 404);
    const race = await Promise.all([1, 2].map(() => http("POST", c + "create", C1, body)));
    assert.deepEqual(race.map(x => x.status).sort(), [200, 400]);
    assert.equal(race.find(x => x.status === 400)!.body.message, "这个产品你已有进行中的询价");
    hide(race);
    id = race.find(x => x.status === 200)!.body.data.item.id;
    const list = await get(C1, "list");
    hide(list);
    assert.equal(list.items[0].mainImageUrl, "/images/first.jpg");
    assert.equal(list.items[0].productName, "สินค้า");
    assert.equal(list.items[0].qty, 10);
    assert.equal((await get(C1, "messages?id=" + id)).messages[0].event, "submitted");
    assert.equal((await get(C2, "list")).total, 0);
    await post(C1, "create", { ...body, productId: p2.id });
  });
  await test("找货先全校验再落盘，首图和描述、筛选、角标", async () => {
    const before = files();
    for (const change of [{ description: null }, { description: "a".repeat(1001) }, { images: [] }, { images: Array(10).fill(image) },
      { images: [image, { mime: "image/gif", base64: "R0lGODlhAAAAAAAA" }] },
      { images: [image, { mime: "image/jpeg", fileName: "f.jpg", base64: "YWJjZGVmZ2hpamts" }] }]) {
      await expectFail("POST", c + "find", C1, { ...find, ...change }, 400);
    }
    assert.deepEqual(files(), before);
    const item = (await post(C1, "find", find)).item;
    findId = item.id;
    assert.equal(item.qty, null);
    assert.equal(files().length, before.length + 2);
    const thread = await get(C1, "messages?id=" + findId);
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[0].content, find.description);
    assert.equal(thread.messages[0].side, "client");
    assert.equal(thread.messages[0].imageUrl, item.mainImageUrl);
    assert.equal((await get(C1, "list")).items[0].description, "😀".repeat(40));
    const list = await get(A, "list?status=open&type=find");
    assert.equal(list.total, 1);
    assert.equal(list.items[0].clientMark, C1);
    assert.equal(list.items[0].description, find.description);
    assert.equal(list.items[0].unreadCount, 2);
    assert.equal((await get(A, "list?pageSize=1")).items[0].id, findId);
    assert.deepEqual(await get(A, "badge"), { count: 4, pendingClaim: 3, withUnread: 1 });
    assert.equal((await get(A, "product?id=" + findId)).item, null);
  });
  await test("无货源权限客服可查工厂，发布和审核身份只给管理员，换人接单不泄漏", async () => {
    const detail = (await get(A, "product?id=" + id)).item;
    for (const [key, value] of Object.entries(f.factory)) assert.equal(detail.factory[key], value);
    assert.equal(detail.nameZh, p.nameZh);
    assert.equal(detail.internalNote, p.internalNote);
    assert.ok(!("createdBy" in detail) && !("reviewedBy" in detail));
    const admin = (await get(ADMIN, "product?id=" + id)).item;
    assert.equal(admin.createdBy, ADMIN);
    assert.equal(admin.reviewedBy, B);
    for (const who of [A, B]) assert.equal((await post(who, "claim", { id })).item.handler.id, who);
    const thread = await get(C1, "messages?id=" + id);
    hide(thread);
    assert.deepEqual(thread.messages.map((m: any) => m.event), ["submitted", "claimed", "claimed"]);
  });
  await test("互发文字和图，已读水位只前进，共享客服已读", async () => {
    const payloads = [{ id, content: "test" }, { id, image }];
    for (const data of payloads) hide(await post(C1, "send", data));
    for (const data of payloads) {
      const { message } = await post(A, "send", data);
      assert.equal(message.senderLabel, A); // 测试令牌的 userName 与账号相同
    }
    const thread = await get(C1, "messages?id=" + id);
    hide(thread);
    hide(await get(C1, "list"));
    const replies = thread.messages.filter((m: any) => m.side === "cs");
    assert.equal(replies.length, 2);
    for (const reply of replies) assert.ok(!("senderLabel" in reply) || reply.senderLabel === "Double H");
    const adminThread = await get(ADMIN, "messages?id=" + id);
    assert.deepEqual(adminThread.messages.filter((m: any) => m.side === "cs").map((m: any) => m.senderLabel), [A, A]);
    assert.equal(thread.inquiry.unreadCount, 4);
    assert.equal((await get(A, "messages?id=" + id)).inquiry.unreadCount, 2);
    await post(A, "read", { id });
    assert.equal((await get(B, "messages?id=" + id)).inquiry.unreadCount, 0);
    await post(C1, "read", { id });
    await post(C1, "read", { id, upTo: thread.messages[0].createdAt });
    assert.equal((await get(C1, "messages?id=" + id)).inquiry.unreadCount, 0);
    assert.equal((await get(C1, "messages?id=" + id + "&before=" + encodeURIComponent(thread.messages[2].createdAt))).messages.length, 2);
  });
  await test("反面鉴权、封号、跨公司和其他客户，不能代发或代读", async () => {
    await db.user.update({ where: { id: f.BANNED }, data: { status: "banned" } });
    for (const prefix of [c, s]) {
      await expectFail("GET", prefix + "list", null, undefined, 401);
      await expectFail("GET", prefix + "list", f.AGENT, undefined, 403);
    }
    await expectFail("GET", c + "list", f.BANNED, undefined, 401);
    await expectFail("GET", s + "product?id=" + id, C1, undefined, 403);
    await expectFail("GET", s + "product?id=" + id + "&companyId=" + CO, f.STAFF_X, undefined, 404);
    await expectFail("GET", c + "messages?id=" + id, C2, undefined, 404);
    await expectFail("POST", c + "send", C2, { id, image }, 404);
    await expectFail("POST", c + "read", C2, { id }, 404);
  });
  await test("取消原因、报价保护、已结束只读、取消后再询、审计逐条核对", async () => {
    await expectFail("POST", s + "cancel", B, { id, reason: " " }, 400);
    await db.sourcingInquiry.update({ where: { id }, data: { status: "quoted" } });
    await expectFail("POST", s + "cancel", B, { id, reason: "test" }, 400, "请先作废报价单");
    await db.sourcingInquiry.update({ where: { id }, data: { status: "following" } });
    await post(B, "cancel", { id, reason: "内部取消" });
    hide(await get(C1, "messages?id=" + id));
    const before = files();
    await expectFail("POST", c + "send", C1, { id, image }, 400);
    await expectFail("POST", s + "send", A, { id, image }, 400);
    assert.deepEqual(files(), before);
    await post(C1, "create", body);
    hide(await get(C1, "list"));
    assert.equal((await get(C1, "list")).items.at(-1).id, id);
    const logs = await db.auditLog.findMany({ where: { resourceType: "SourcingInquiry", resourceId: id } });
    assert.deepEqual(logs.map(x => x.action).sort(), ["CREATE", "CLAIM", "CLAIM", "MESSAGE", "MESSAGE", "MESSAGE", "MESSAGE", "READ", "READ", "CANCEL"].sort());
    assert.equal(await db.auditLog.count({ where: { resourceType: "SourcingInquiry", resourceId: findId, action: "CREATE" } }), 1);
    await db.sourcingInquiry.update({ where: { id: findId }, data: { status: "done" } });
    await expectFail("POST", c + "send", C1, { id: findId, content: "test" }, 400);
  });
  await test("两种提交共用 20 张额度，拒绝不留文件，尾货和客服表为空", async () => {
    await post(C2, "create", body);
    for (let i = 1; i < 20; i++) await post(C2, "find", { ...find, images: [image], qty: 1 });
    const before = files();
    await expectFail("POST", c + "find", C2, find, 429);
    assert.deepEqual(files(), before);
    assert.equal((await get(C2, "list")).total, 20);
    assert.deepEqual(await Promise.all([db.clearanceInquiry.count(), db.clearanceInquiryMessage.count(),
      db.csConversation.count(), db.csMessage.count()]), [0, 0, 0, 0]);
  });
}
