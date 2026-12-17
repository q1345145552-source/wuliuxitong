/**
 * 一次性 PostgreSQL + 物流真实登录、HTTP 路由 + 仅监听本机的假财务系统2。
 * 只跑这两个模块，不启动同步、扣货、推送等后台任务。测试密钥每次临时生成。
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import fixtures from "./fixtures/finance2-bills.json";

const host = "127.0.0.1";
const path = "/client/finance2-bills";
const [first, second] = fixtures.success;
const statements = fixtures.success.map(({ name: _internal, ...statement }) => ({ state: "ok", ...statement }));
const companyId = "zz_f2b_" + randomBytes(8).toString("hex");
const otherCompany = companyId + "_other";
const password = randomBytes(20).toString("hex");
const secret = randomBytes(32).toString("hex");

async function portForApi(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, host, resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url || process.env.AGENT_PORTAL_TEST_ALLOW_DB !== "1" ||
      !["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname) || process.env.NODE_ENV === "production") {
    console.log("⚠️ 跳过：只允许本机测试库并显式设置 AGENT_PORTAL_TEST_ALLOW_DB=1");
    return;
  }

  const calls: string[] = [];
  let override: ((res: ServerResponse) => void) | undefined;
  let wrongRequest = false;
  const finance = createServer((req, res) => {
    const u = new URL(req.url!, "http://localhost");
    const mark = u.searchParams.get("mark") ?? "";
    calls.push(mark);
    if (req.method !== "GET" || u.pathname !== "/integrations/logistics/v1/customer-bills" ||
        req.headers.authorization !== "Bearer " + secret || [...u.searchParams.keys()].join() !== "mark") {
      wrongRequest = true;
      res.writeHead(401).end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    if (override) return override(res);
    const sample = fixtures.success.find(s => s.mark === mark);
    res.writeHead(sample ? 200 : 404).end(JSON.stringify(sample ?? fixtures.notFound));
  });
  await new Promise<void>(resolve => finance.listen(0, host, resolve));
  const base = `http://${host}:${(finance.address() as AddressInfo).port}`;
  Object.assign(process.env, {
    AUTH_SECRET: randomBytes(32).toString("hex"), BIND_HOST: host, LOG_LEVEL: "info", FINANCE2_COMPANY_ID: companyId,
    FINANCE2_API_BASE: base, FINANCE2_HOLDS_SECRET: secret, FINANCE2_HOLDS_MODE: "off",
  });

  const { prisma } = await import("../apps/api/src/db/prisma");
  const { createApp } = await import("../apps/api/src/server");
  const { registerAuthRoutes } = await import("../apps/api/src/modules/auth/routes");
  const { hashPassword } = await import("../apps/api/src/modules/auth/crypto-utils");
  const { registerFinance2BillsRoutes } = await import("../apps/api/src/modules/finance2-bills/routes");
  const api = createApp();
  const port = await portForApi();
  registerAuthRoutes(api);
  registerFinance2BillsRoutes(api);
  await new Promise<void>(resolve => api.listen(port, resolve));
  const local = `http://${host}:${port}`;
  let ip = 0;
  async function login(account: string): Promise<string> {
    const response = await fetch(local + "/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json", "x-real-ip": `10.91.0.${++ip}` },
      body: JSON.stringify({ account, password }),
    });
    assert.equal(response.status, 200, "测试账号登录失败");
    const body = await response.json() as { data: { token: string } };
    assert.ok(body.data.token);
    return body.data.token;
  }
  async function get(token: string, expected = 200, suffix = "", method = "GET") {
    const response = await fetch(local + path + suffix, {
      method, signal: AbortSignal.timeout(16_000),
      headers: { ...(token ? { authorization: "Bearer " + token } : {}), "x-user-id": second.mark, "x-role": "client" },
    });
    assert.equal(response.status, expected);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const text = await response.text();
    assert.ok(!text.includes(secret) && !text.includes("PRIVATE_FIXTURE"), "响应泄露密钥或内部信息");
    const body = JSON.parse(text) as { requestId: string; code: string; data?: unknown };
    assert.ok(body.requestId);
    if (expected === 200) assert.equal(body.code, "OK");
    if (expected === 401 || expected === 403) assert.equal(body.data, undefined);
    return body.data;
  }

  const captured: string[] = [];
  const original = { ...console };
  const levels = ["log", "warn", "info", "error", "debug"] as const;
  for (const level of levels) console[level] = (...args) => { captured.push(args.map(String).join(" ")); };
  let passed = 0;
  function pass(title: string) {
    original.log(`  ✅ ${++passed}. ${title}`);
  }
  const ids = { special: companyId + "_%&+ 待查", outsider: companyId + "_other", agent: companyId + "_agent" };
  const passwordHash = hashPassword(password);
  const user = (id: string, role = "client", co = companyId) => ({
    id, role, companyId: co, name: "账单测试", status: "active", phone: randomBytes(8).toString("hex"), passwordHash,
  });
  const unavailable = { state: "unavailable" };
  const scope = { companyId: { in: [companyId, otherCompany] } };
  try {
    await prisma.agent.create({ data: { id: ids.agent, companyId, name: "演示代理",
      priceNormal: 500, priceInspection: 550, priceSensitive: 600 } });
    await prisma.user.createMany({ data: [
      ...fixtures.success.map((s, i) => ({ ...user(s.mark), agentId: i === 3 ? ids.agent : null })),
      user(ids.special), user(ids.outsider, "client", otherCompany), user(ids.agent, "agent"),
      user(companyId + "_admin", "admin"), user(companyId + "_staff", "staff"),
    ] });
    const tokens = await Promise.all(fixtures.success.map(s => login(s.mark)));
    const [a, b] = tokens;
    await get("", 401);
    for (const id of [ids.agent, companyId + "_admin", companyId + "_staff"]) await get(await login(id), 403);
    assert.deepEqual(await get(await login(ids.outsider)), unavailable);
    await get(a, 404, "", "POST");
    await get(a, 404, "", "DELETE");
    await get(a, 405, "", "PUT");
    assert.equal(calls.length, 0);
    pass("无登录、非客户、非对接公司和非 GET 无法取账");

    for (const [i, sample] of fixtures.success.entries()) {
      const data = await get(tokens[i]);
      assert.deepEqual(data, statements[i]);
      assert.equal(calls.at(-1), sample.mark);
      pass(`样例 ${i + 1}：真实登录后完整取回本人的账单和付款`);
    }
    const spoof = `?mark=${second.mark}&mark=x&clientId=${second.mark}&userId=${second.mark}`;
    const [one, two] = await Promise.all([get(a, 200, spoof), get(b, 200, "?mark=" + first.mark)]);
    assert.deepEqual(one, statements[0]);
    assert.deepEqual(two, statements[1]);
    pass("两账号并发、伪造唛头和头信息均不串账");

    const special = await login(ids.special);
    assert.deepEqual(await get(special), { state: "empty" });
    assert.equal(calls.at(-1), ids.special);
    pass("样例 7：特殊字符唛头正确编码，财务 404 返回 empty");

    const before = calls.length;
    const alias = first.mark.toLowerCase();
    await prisma.user.create({ data: user(alias) });
    assert.deepEqual(await get(a), unavailable);
    assert.deepEqual(await get(await login(alias)), unavailable);
    await prisma.user.update({ where: { id: alias }, data: { status: "inactive" } });
    assert.deepEqual(await get(a), unavailable);
    await prisma.user.delete({ where: { id: alias } });
    for (const padded of [" " + alias + " ", "\t" + alias + "\u00a0"]) {
      await prisma.user.create({ data: user(padded) });
      assert.deepEqual(await get(a), unavailable);
      await prisma.user.delete({ where: { id: padded } });
    }
    assert.equal(calls.length, before);
    pass("忽略大小写或首尾空格后重名（含封禁旧账号）不向财务查询");

    const nonAscii = companyId + "ä";
    await prisma.user.createMany({ data: [user(nonAscii), user(companyId + "Ä")] });
    assert.deepEqual(await get(await login(nonAscii)), unavailable);
    assert.equal(calls.length, before);
    pass("非 ASCII 唛头同样拦截大小写重名，不依赖数据库 locale");

    for (const name of ["FINANCE2_HOLDS_SECRET", "FINANCE2_API_BASE", "FINANCE2_COMPANY_ID"]) {
      const saved = process.env[name]!;
      delete process.env[name];
      try { assert.deepEqual(await get(a), unavailable); } finally { process.env[name] = saved; }
    }
    assert.equal(calls.length, before);
    pass("缺少任何一项对接配置不出网");

    for (const status of [401, 403, 400, 429, 500, 503]) {
      override = res => res.writeHead(status).end(JSON.stringify(status === 401 ? fixtures.unauthorized : { error: "PRIVATE_FIXTURE" }));
      const priorRequests: number = calls.length;
      assert.deepEqual(await get(a), unavailable);
      assert.equal(calls.length, priorRequests + 1);
      pass(`财务 ${status} 返回 unavailable，不重试、不让物流退出登录`);
    }
    override = res => res.end(JSON.stringify({ ...first, name: "PRIVATE_FIXTURE", internal: "PRIVATE_FIXTURE" }));
    assert.deepEqual(await get(a), statements[0]);
    pass("内部姓名和未约定字段均不进入物流客户响应");

    for (const [label, send] of [
      ["网关 HTML 404", (res: ServerResponse) => res.writeHead(404).end("<html>PRIVATE_FIXTURE</html>")],
      ["非约定 JSON 404", (res: ServerResponse) => res.writeHead(404).end('{"error":"route_missing"}')],
      ["过大 404", (res: ServerResponse) => res.writeHead(404).end(JSON.stringify({ error: "not_found", extra: "x".repeat(9000) }))],
      ["返回别人的账", (res: ServerResponse) => res.end(JSON.stringify(second))],
      ["非 JSON", (res: ServerResponse) => res.end("PRIVATE_FIXTURE")],
      ["断开连接", (res: ServerResponse) => res.destroy()],
      ["重定向", (res: ServerResponse) => res.writeHead(302, { Location: base + "/another" }).end()],
      ["超过体积限制", (res: ServerResponse) => res.end(JSON.stringify({ ...first, extra: "x".repeat(4 * 1024 * 1024) }))],
    ] as const) {
      override = send;
      assert.deepEqual(await get(a), unavailable);
      pass(`${label}：不给数据，也不复用上一次成功的账`);
    }

    override = res => { res.writeHead(200); res.write("{"); }; // 已有响应头、正文一直不完
    const start = Date.now();
    assert.deepEqual(await get(a), unavailable);
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 9_500 && elapsed < 15_000, `超时边界错误：${elapsed}ms`);
    pass(`响应体超时，${elapsed}ms 返回 unavailable`);
    override = undefined;
    assert.deepEqual(await get(a), statements[0]);
    pass("恢复后重新取得本人的账单");

    // 暂停上游响应，确保账号变化发生在请求发出之后、账单返回之前。
    async function delayed(change: () => Promise<unknown>, status = 401) {
      const pending = new Promise<ServerResponse>(resolve => { override = resolve; });
      const inFlight = get(a, status);
      const held = await Promise.race([pending, inFlight.then(() => assert.fail("没有向财务发起查询"))]);
      try { await change(); } finally { override = undefined; held.end(JSON.stringify(first)); }
      const result = await inFlight;
      if (status === 200) assert.deepEqual(result, unavailable);
    }
    const where = { id: first.mark };
    await delayed(() => prisma.user.update({ where, data: { status: "inactive" } }));
    await prisma.user.update({ where, data: { status: "active" } });
    pass("等待期间账号停用，迟到的账单被拒绝");
    await delayed(() => prisma.user.update({ where, data: { passwordHash: hashPassword(password + "new") } }));
    await prisma.user.update({ where, data: { passwordHash } });
    pass("等待期间密码重置，迟到的账单被拒绝");
    await delayed(() => prisma.user.update({ where, data: { role: "staff" } }));
    await prisma.user.update({ where, data: { role: "client" } });
    pass("等待期间切换为非客户角色，不能继续取账");
    await delayed(() => prisma.user.update({ where, data: { companyId: otherCompany } }), 200);
    await prisma.user.update({ where, data: { companyId } });
    pass("等待期间账号转到非对接公司，旧身份不再有权查看账单");
    await delayed(() => prisma.user.create({ data: user(alias) }), 200);
    await prisma.user.delete({ where: { id: alias } });
    pass("等待期间新增同名户，不返回迟到的账单");
    await delayed(async () => {
      const logout = await fetch(local + "/auth/logout", { method: "POST", headers: { authorization: "Bearer " + a } });
      assert.equal(logout.status, 200);
    });
    pass("等财务答复期间退出，迟到的账单不返回给浏览器");

    await prisma.user.update({ where: { id: second.mark }, data: { status: "inactive" } });
    const last = calls.length;
    await get(b, 401);
    await get(a, 401);
    assert.equal(calls.length, last);
    pass("停用和登出后不能拿旧令牌再查");
    assert.ok(!wrongRequest, "请求方法、路径、参数或认证错误");
    assert.ok(captured.some(line => line.includes("客户账单") && line.includes("超时")));
    assert.ok(captured.every(line => !line.includes(secret) && !line.includes("PRIVATE_FIXTURE")));
    pass("只用请求头传财务密钥，失败有日志且不泄露凭据或上游正文");
  } finally {
    for (const level of levels) console[level] = original[level];
    finance.close();
    finance.closeAllConnections();
    try {
      await prisma.user.deleteMany({ where: scope });
      await prisma.agent.deleteMany({ where: { companyId } });
      assert.equal(await prisma.user.count({ where: scope }), 0);
      assert.equal(await prisma.agent.count({ where: { companyId } }), 0);
    } finally {
      await prisma.$disconnect();
    }
  }
  console.log(`通过 ${passed} 项，测试账号与代理已清理`);
}

// 物流 MinimalHttpApp 没有对外暴露 close；进程退出时一并释放测试端口。
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
