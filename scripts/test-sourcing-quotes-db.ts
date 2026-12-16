// 第 87 轮。由 test-sourcing-db 的独立临时库和真实 HTTP 服务调用。
import assert from "node:assert/strict";
import type { testSourcingInquiries } from "./test-sourcing-inquiries-db";

export async function testSourcingQuotes(f: Parameters<typeof testSourcingInquiries>[0]) {
  const { db, test, http, must, expectFail, CO, OTHER_CO, ADMIN, STAFF_N: staff, C1, C2 } = f;
  const s = "/staff/sourcing-quotes/", c = "/client/sourcing-quotes/";
  const product = async (companyId = CO, status = "listed") => {
    const factory = await db.sourcingFactory.create({ data: { ...f.factory, createdBy: ADMIN, companyId } });
    return db.sourcingProduct.create({ data: {
      companyId, status, nameTh: "สินค้า", nameZh: "内部品名", manufacturerId: factory.id,
      categoryId: companyId === CO ? f.CAT1 : f.otherCategory, createdBy: ADMIN, unit: "piece",
      unitPriceFen: 416000, minOrderQty: 1, images: { create: { sortOrder: 0, imagePath: "/images/first.jpg" } },
    } });
  };
  const p = await product(), foreign = await product(OTHER_CO), offline = await product(CO, "offline");
  await test("无货源权限可选本公司上架产品，双语搜索、同厂优先且分页不重漏", async () => {
    const second = await product();
    const url = s + "products?companyId=" + OTHER_CO + "&factoryId=" + p.manufacturerId;
    for (const who of [C1, f.AGENT]) await expectFail("GET", url, who, undefined, 403);
    for (const q of ["内部品名", "สินค้า"]) {
      const path = url + "&q=" + encodeURIComponent(q) + "&pageSize=1";
      const result = await must("GET", path, staff);
      assert.equal(result.total, 2);
      assert.deepEqual(result.items, [{ id: p.id, nameZh: p.nameZh, nameTh: p.nameTh, factoryId: p.manufacturerId,
        unit: p.unit, unitPriceFen: p.unitPriceFen, minOrderQty: 1, mainImageUrl: "/images/first.jpg" }]);
      assert.equal((await must("GET", path + "&page=2", ADMIN)).items[0].id, second.id);
    }
    assert.equal((await must("GET", url + "&q=doesNotExist", staff)).total, 0);
  });
  const inquiry = async () => (await must("POST", "/client/sourcing-inquiries/create", C1, { productId: p.id, qty: 2 })).item.id;
  const inquiryId = await inquiry();
  const item = { type: "product", productId: p.id, qty: 2 };
  const sample = { type: "sample", itemName: "样品", qty: 1, unitPriceFen: 1300 };
  const fee = { type: "other", itemName: "包装", qty: 3, unitPriceFen: 11 };
  const body = { inquiryId, lines: [item, sample, fee], companyId: OTHER_CO, clientId: C2, deliveryNote: "3 天", remark: "备注" };
  const hide = (x: unknown) => assert.doesNotMatch(JSON.stringify(x),
    /rate|thb|baht|汇率|泰铢|内部|名字|zz_clr_staff|zz_clr_admin|voidReason|createdBy|voidedBy|PaidBy|orderedBy/i);
  const status = async (id: string) => (await db.sourcingInquiry.findUniqueOrThrow({ where: { id } })).status;
  const list = async (group: string, who = C1) => (await must("GET", c + "list?group=" + group, who)).items;
  const post = async (path: string, data: unknown, who = staff) => (await must("POST", s + path, who, data)).item;
  const reason = "内部原因";
  let id = "";
  await test("权限、公司、行数、单价、产品和费用校验", async () => {
    for (const who of [null, f.AGENT, C1]) {
      for (const action of ["create", "void", "advance", "mark-deposit", "mark-balance"])
        await expectFail("POST", s + action, who, body, who ? 403 : 401);
    }
    for (const who of [staff, ADMIN, f.AGENT]) await expectFail("GET", c + "list", who, undefined, 403);
    await expectFail("POST", s + "create", f.STAFF_X, body, 404);
    for (const lines of [[fee], Array(21).fill(sample), [item, { ...item, productId: foreign.id }],
      [item, { ...item, productId: offline.id }], [{ ...item, unitPriceFen: 0 }], [{ ...item, unitPriceFen: -2 }]])
      await expectFail("POST", s + "create", staff, { ...body, lines }, 400);
    assert.equal(await db.sourcingQuote.count(), 0);
  });
  await test("并发出单唯一，泰国流水、金额、消息卡片与快照", async () => {
    const race = await Promise.all([1, 2].map(() => http("POST", s + "create", staff, body)));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 400]);
    const q = race.find(r => r.status === 200)!.body.data.item;
    id = q.id;
    const day = new Date(Date.parse(q.createdAt) + 7 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
    assert.equal(q.quoteNo, "DHS-" + day + "-001");
    assert.equal(q.clientId, C1);
    assert.equal(Date.parse(q.expiresAt) - Date.parse(q.createdAt), 7 * 86400000);
    assert.deepEqual([q.totalFen, q.depositPercent, q.depositFen, q.balanceFen], [833333, 30, 250000, 583333]);
    assert.deepEqual(q.lines.map((l: { subtotalFen: number }) => l.subtotalFen), [832000, 1300, 33]);
    assert.equal(await status(inquiryId), "quoted");
    assert.equal(await db.sourcingInquiryMessage.count({ where: { inquiryId, kind: "quote", quoteId: id, content: q.quoteNo } }), 1);
    await db.sourcingProduct.update({ where: { id: p.id }, data: { nameTh: "修改", unitPriceFen: 300 } });
    const detail = await must("GET", c + "detail?id=" + id, C1);
    hide(detail);
    assert.deepEqual(detail.item.lines, q.lines);
    assert.equal(q.lines[0].name, "สินค้า");
    assert.equal(q.lines[0].mainImageUrl, "/images/first.jpg");
    assert.equal((await list("pending", C2)).length, 0);
    await expectFail("GET", c + "detail?id=" + id, C2, undefined, 404);
    await expectFail("GET", s + "detail?id=" + id, f.STAFF_X, undefined, 404);
    await expectFail("POST", c + "confirm", C2, { id, clientId: C1 }, 404);
  });
  await test("待确认作废要原因，重复作废不重复写，跟进中重开", async () => {
    await expectFail("POST", s + "void", staff, { id, reason: " " }, 400);
    await post("void", { id, reason });
    await post("void", { id, reason });
    assert.equal(await status(inquiryId), "following");
    assert.equal(await db.sourcingInquiryMessage.count({ where: { quoteId: id, content: "quote_voided" } }), 1);
    hide(await list("voided"));
    hide(await must("GET", c + "detail?id=" + id, C1));
    const q = await post("create", body, ADMIN);
    assert.match(q.quoteNo, /-002$/);
    id = q.id;
  });
  await test("即读失效、过期拒绝确认、并发扫描只写一次", async () => {
    await db.sourcingQuote.update({ where: { id }, data: { expiresAt: new Date(0) } });
    assert.equal((await must("GET", c + "detail?id=" + id, C1)).item.status, "expired");
    assert.equal((await list("expired"))[0].id, id);
    assert.equal((await list("pending")).length, 0);
    await expectFail("POST", c + "confirm", C1, { id }, 400, "报价单已失效");
    const { runQuoteExpiryOnce } = await import("../apps/api/src/modules/sourcing/quote-expiry");
    assert.deepEqual((await Promise.all([runQuoteExpiryOnce(), runQuoteExpiryOnce()])).sort(), [0, 1]);
    assert.equal(await runQuoteExpiryOnce(), 0);
    assert.equal(await status(inquiryId), "following");
    assert.equal((await db.sourcingQuote.findUniqueOrThrow({ where: { id } })).status, "expired");
    assert.equal(await db.sourcingInquiryMessage.count({ where: { quoteId: id, content: "quote_expired" } }), 1);
  });
  await test("确认幂等，定金锁、撤销、退回和审计", async () => {
    const q = await post("create", { ...body, depositPercent: 0, lines: [{ ...item, unitPriceFen: 123 }] });
    id = q.id;
    assert.equal(q.totalFen, 246);
    assert.equal(q.depositFen, 0);
    const confirmed = await Promise.all([1, 2].map(() => must("POST", c + "confirm", C1, { id })));
    hide(confirmed);
    assert.deepEqual(confirmed[0], confirmed[1]);
    assert.equal(await status(inquiryId), "done");
    assert.equal(await db.sourcingInquiryMessage.count({ where: { quoteId: id, content: "quote_confirmed" } }), 1);
    assert.equal((await list("ongoing"))[0].progress, "confirmed");
    await expectFail("POST", s + "advance", staff, { id, progress: "ordered" }, 400, "请先确认已收定金");
    await expectFail("POST", s + "advance", staff, { id, progress: "deposit_paid" }, 400);
    await post("mark-deposit", { id });
    assert.equal((await post("unmark-deposit", { id })).depositPaidAt, null);
    await post("mark-deposit", { id });
    await expectFail("POST", s + "advance", staff, { id, progress: "producing" }, 400);
    await post("advance", { id, progress: "ordered" });
    await expectFail("POST", s + "unmark-deposit", staff, { id }, 400);
    await expectFail("POST", s + "rollback", staff, { id }, 400);
    const back = await post("rollback", { id, reason });
    assert.equal(back.progress, "deposit_paid");
    assert.equal(back.orderedAt, null);
    assert.equal(await db.auditLog.count({ where: { resourceId: id, action: "ROLLBACK", remark: reason } }), 1);
    for (const progress of ["ordered", "producing", "left_factory"]) await post("advance", { id, progress });
  });
  await test("只读核对运单归属、尾款锁、完成分组、管理员作废", async () => {
    for (const [trackingNo, companyId, clientId] of [["other", CO, C2], ["foreign", OTHER_CO, C1], ["own", CO, C1]]) {
      await db.order.create({ data: { id: trackingNo, companyId, clientId, warehouseId: "wh", itemName: "test",
        productQuantity: 1, packageCount: 1, packageUnit: "box", transportMode: "sea", receiverNameTh: "t",
        receiverPhoneTh: "1", receiverAddressTh: "a", shipments: { create: { id: trackingNo, companyId, trackingNo,
          warehouseId: "wh", currentStatus: "inWarehouseCN" } } } });
    }
    const snapshot = () => db.order.findMany({ orderBy: { id: "asc" }, include: { shipments: true } });
    const before = await snapshot();
    for (const trackingNo of ["other", "foreign", "missing"])
      await expectFail("POST", s + "advance", staff, { id, progress: "in_warehouse", trackingNo }, 400, "找不到这个客户的这张运单");
    await post("advance", { id, progress: "in_warehouse", trackingNo: "own" });
    assert.equal((await post("rollback", { id, reason })).trackingNo, null);
    await post("advance", { id, progress: "in_warehouse" });
    await expectFail("POST", s + "link-shipment", staff, { id, trackingNo: "other" }, 400);
    await post("link-shipment", { id, trackingNo: "own" });
    await expectFail("POST", s + "advance", staff, { id, progress: "shipped" }, 400, "请先确认已收尾款");
    await post("mark-balance", { id });
    await post("unmark-balance", { id });
    await post("mark-balance", { id });
    await post("advance", { id, progress: "shipped" });
    await expectFail("POST", s + "unmark-balance", staff, { id }, 400);
    const detail = (await must("GET", s + "detail?id=" + id, ADMIN)).item;
    for (const key of ["depositPaid", "ordered", "producing", "leftFactory", "inWarehouse", "shipped", "balancePaid"]) {
      assert.equal(detail[key + "By"], staff);
      assert.ok(Date.parse(detail[key + "At"]));
    }
    assert.equal(detail.confirmedBy, C1);
    const completed = await list("completed");
    hide(completed);
    assert.equal(completed[0].trackingNo, "own");
    assert.equal((await list("ongoing")).length, 0);
    assert.deepEqual(await snapshot(), before);
    await expectFail("POST", s + "void", staff, { id, reason }, 403);
    await post("void", { id, reason }, ADMIN);
    assert.equal(await status(inquiryId), "done");
    hide(await must("GET", c + "detail?id=" + id, C1));
    hide(await must("GET", "/client/sourcing-inquiries/messages?id=" + inquiryId, C1));
    assert.equal(await db.auditLog.count({ where: { resourceId: id } }), await db.sourcingInquiryMessage.count({ where: { quoteId: id } }));
  });
  await test("各公司独立编号，样品可单独出单，确认和收定金后均可由客服作废", async () => {
    const find = await db.sourcingInquiry.create({ data: { companyId: OTHER_CO, clientId: "ZZCLRCX",
      type: "find", description: "找样品", lastMessageAt: new Date() } });
    const other = await post("create", { inquiryId: find.id, lines: [sample] }, f.STAFF_X);
    assert.match(other.quoteNo, /-001$/);
    for (const deposit of [false, true]) {
      const ref = await inquiry();
      const q = await post("create", { inquiryId: ref, lines: [sample], depositPercent: 100 });
      await must("POST", c + "confirm", C1, { id: q.id });
      if (deposit) {
        await post("mark-deposit", { id: q.id });
        await post("mark-balance", { id: q.id });
        await expectFail("POST", s + "unmark-deposit", staff, { id: q.id }, 400);
        await post("unmark-balance", { id: q.id });
      }
      assert.equal((await post("void", { id: q.id, reason })).status, "voided");
      assert.equal(await status(ref), "done");
    }
  });
}
