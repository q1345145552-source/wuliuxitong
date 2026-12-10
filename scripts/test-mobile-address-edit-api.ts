/** 真路由 + 内存 Prisma 替身；禁止连接数据库。 */
import assert from "node:assert/strict";
import type { HttpRequest, HttpResponse, MinimalHttpApp } from "../apps/api/src/server";
process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/never?connect_timeout=1";
process.env.NODE_ENV = "test";
type Row = Record<string, any>;
const rows: Row[] = [
  { id: "one", companyId: "co", clientId: "client1", contactName: "Recipient", contactPhone: "0812345678", addressDetail: "Bangkok 1", label: "Home", isDefault: 0, lat: null, lng: null, createdAt: new Date(1), updatedAt: new Date(2) },
  { id: "default", companyId: "co", clientId: "client1", contactName: "Default", contactPhone: "0899999999", addressDetail: "Bangkok 2", label: null, isDefault: 1, lat: null, lng: null, createdAt: new Date(1), updatedAt: new Date(3) },
  { id: "two", companyId: "co", clientId: "client2", contactName: "Other", contactPhone: "0822222222", addressDetail: "Else", label: null, isDefault: 1, lat: null, lng: null, createdAt: new Date(1), updatedAt: new Date(3) },
];
const matches = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => row[k] === v);
let writes = 0;
let vanish = false;
const store = {
  clientAddress: {
    async findFirst({ where, select }: Row) {
      const row = rows.find(row => matches(row, where));
      return row ? Object.fromEntries(Object.keys(select).map(k => [k, row[k]])) : null;
    },
    async updateMany({ where, data }: Row) {
      assert.deepEqual(Object.keys(where).sort(), ["clientId", "companyId", "id"]);
      assert.deepEqual(Object.keys(data).sort(), ["addressDetail", "contactName", "contactPhone", "label", "updatedAt"]);
      if (vanish) return { count: 0 };
      const found = rows.filter(row => matches(row, where));
      for (const row of found) { assert.equal(data.updatedAt, row.updatedAt); Object.assign(row, data); writes++; }
      return { count: found.length };
    },
    async findMany({ where }: Row) {
      return rows.filter(row => matches(row, where)).sort((a,b) => b.isDefault - a.isDefault || +b.updatedAt - +a.updatedAt);
    },
  },
};
(globalThis as any).__prisma = store;
async function main() {
  const routes = new Map<string, (req: HttpRequest, res: HttpResponse) => unknown>();
  const { registerClientAddressRoutes } = await import("../apps/api/src/modules/client-addresses/routes");
  registerClientAddressRoutes(Object.fromEntries(["get", "post", "delete"].map(method => [method, (path: string, h: any) => routes.set(`${method} ${path}`, h)])) as unknown as MinimalHttpApp);
  async function call(body: Row, role: string | null = "client", userId = "client1", companyId = "co", method = "post", path = "/client/addresses/update") {
    let status = 0; let payload: any;
    const res = { status(s: number) { status = s; return res; }, json(p: unknown) { payload = p; } };
    await routes.get(`${method} ${path}`)!({ method: method.toUpperCase(), path, headers: {}, query: {}, body,
      auth: role ? { role, userId, companyId, name: "internal", agentId: null } : undefined } as HttpRequest, res);
    return { status, data: payload.data };
  }
  const good = { id: "one", contactName: "Recipient", contactPhone: "0812345678", addressDetail: "Bangkok 1", label: "Home" };
  const snapshot = structuredClone(rows);
  for (const role of [null, "staff", "admin", "agent"]) assert.equal((await call(good, role)).status, role ? 403 : 401);
  assert.equal((await call(good, "client", "client2")).status, 404);
  assert.equal((await call(good, "client", "client1", "other-co")).status, 404);
  assert.equal((await call({ ...good, id: "missing" })).status, 404);
  for (const field of ["id", "contactName", "contactPhone", "addressDetail"]) {
    for (const value of [undefined, "", "   ", 123, {}, []]) assert.equal((await call({ ...good, [field]: value })).status, 400);
  }
  for (const label of [123, null, {}]) assert.equal((await call({ ...good, label })).status, 400);
  assert.equal(writes, 0); assert.deepEqual(rows, snapshot);
  const other = structuredClone(rows.slice(1));
  const result = await call({ ...good, id: " one ", contactName: " Recipient ", contactPhone: " 0833333333 ", addressDetail: " Bangkok 9 ", label: " Work ", clientId: "client2", companyId: "other", isDefault: true, lat: 123, lng: 123 });
  assert.equal(result.status, 200); assert.equal(writes, 1);
  assert.deepEqual(result.data, { id: "one", contactName: "Recipient", contactPhone: "0833333333", addressDetail: "Bangkok 9", label: "Work" });
  assert.deepEqual(rows.slice(1), other); assert.equal(rows[0].isDefault, 0); assert.equal(rows[0].lat, null);
  assert.deepEqual((await call({}, "client", "client1", "co", "get", "/client/addresses")).data.items.map((a: Row) => a.id), ["default", "one"]);
  assert.equal((await call({ ...good, contactName: "x".repeat(500), label: "  " })).status, 200);
  assert.equal(rows[0].contactName.length, 500); assert.equal(rows[0].label, null);
  vanish = true; const before = writes;
  assert.equal((await call(good)).status, 404); assert.equal(writes, before);
  // 替身只有 clientAddress，任何碰订单、预报、运单的访问都会直接失败。
  delete (globalThis as any).__prisma;
  console.log("PASS address edit API: role/auth, client/company isolation, missing/deleted row, required/type/space checks, 500 characters, four fields only, trimmed values, default/order/other rows preserved, no submitted-document writes");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
