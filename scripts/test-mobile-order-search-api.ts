/** Execute the real /client/orders handler with an in-memory Prisma double. No DB/network/writes. */
import assert from "node:assert/strict";
import { customerTimeline } from "../apps/api/src/modules/shipments/customer-timeline";
import fs from "node:fs";
import ts from "typescript";
import { requireRole, ok, fail } from "../apps/api/src/modules/core/http-utils";
import { EXCLUDE_FCL_ORDER } from "../apps/api/src/modules/core/fcl-scope";
import { classifyStatusGroup, matchesShipmentListFilter } from "../packages/shared-types/shipment-status";
type Row = Record<string, any>;
const rows: Row[] = [];
function add(no: string, options: Row = {}) {
  const row: Row = { id: no, orderNo: no, companyId: "co", clientId: "one", approvalStatus: "approved", warehouseId: "wh_yiwu_01",
    domesticTrackingNo: "SFQAC" + no.slice(-5), itemName: "Cargo", transportMode: "land", products: [],
    createdAt: new Date(1), updatedAt: new Date(1), shipments: [], ...options };
  row.shipments = [{ id: "s" + no, trackingNo: no, companyId: row.companyId, parentTrackingNo: null, domesticTrackingNo: null,
    currentStatus: "departed", statusLogs: [], containerItems: [], ...options.ship }];
  rows.push(row); return row;
}
for (let i = 1; i <= 61; i++) add(`DHQAC${10000+i}`);
const parent = rows[60];
parent.shipments.push({ ...parent.shipments[0], id: "kid", trackingNo: "DHQAC10061-1", parentTrackingNo: "DHQAC10061" });
parent.products = [{ companyId: "co", domesticTrackingNo: "PRODUCT98765" }];
rows[59].shipments[0].domesticTrackingNo = "SHIPMENT87654";
rows[0].shipments[0].currentStatus = "delivered";
add("DHQAC20001", { clientId: "two" }); add("DHQAC30001", { companyId: "other" });
add("FCLQAC10061", { ship: { containerItems: [{ container: { isFcl: true } }] } });
add("PENDING10061", { approvalStatus: "pending" }); add("REJECTED10061", { approvalStatus: "rejected" });
add("SHIPPED10061", { approvalStatus: "shipped" }); add("RECEIVED10061", { approvalStatus: "received" });
for (const symbol of ["%", "_", "\\", "'"]) add(`LITERAL${symbol}END`);
// Interpret Prisma relation and scalar filters, including SQL LIKE escaping, independently of the handler.
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([k,v]: [string, any]) => {
    if (k === "AND") return (Array.isArray(v) ? v : [v]).every(w => matches(row,w));
    if (k === "OR") return v.some((w: Row) => matches(row,w));
    const actual = row[k];
    if (v && typeof v === "object") {
      if ("some" in v) return (actual ?? []).some((r: Row) => matches(r,v.some));
      if ("none" in v) return !(actual ?? []).some((r: Row) => matches(r,v.none));
      if ("in" in v) return v.in.includes(actual);
      if ("contains" in v) {
        assert.equal(v.mode, "insensitive");
        // An unescaped %/_ is a wildcard, so a missing production escape makes these tests fail.
        let pattern = "";
        for (let i=0; i<v.contains.length; i++) {
          let c=v.contains[i];
          if(c === "\\") { c=v.contains[++i]; pattern += c.replace(/[.*+?^${}()|[\]\\]/g,"\\$&"); }
          else if(c === "%") pattern += ".*";
          else if(c === "_") pattern += ".";
          else pattern += c.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        }
        return typeof actual === "string" && new RegExp(pattern,"i").test(actual);
      }
      return actual != null && matches(actual,v);
    }
    return actual === v;
  });
}
let lastWhere: Row, reads = 0;
const prisma = { order: {
  async count({where}: Row) { lastWhere=where; reads++; return rows.filter(r=>matches(r,where)).length; },
  async findMany({where, skip, take, orderBy, include}: Row) {
    assert.deepEqual(where,lastWhere); assert.deepEqual(orderBy,[{createdAt:"asc"},{id:"asc"}]);
    assert.equal(include.shipments.take,1);
    return rows.filter(r=>matches(r,where)).sort((a,b)=>a.id.localeCompare(b.id)).slice(skip,skip+take)
      .map(r=>({...r, shipments:r.shipments.filter((s: Row)=>s.parentTrackingNo === null).slice(0,1)}));
  },
},
// 子单号（2026-12-26，只给网页「运单号」框搜 -1 用）：一页一起查一次，子单也按「是自己的单」过滤
shipment: {
  async findMany({where, select, orderBy}: Row) {
    // 子单的订单也要（跟原单同一张订单才算，2026-12-26 审查第 2 轮）
    assert.deepEqual(select,{trackingNo:true,parentTrackingNo:true,orderId:true}); assert.deepEqual(orderBy,{trackingNo:"asc"});
    assert.equal(typeof where.order?.clientId,"string","子单也要按客户过滤");
    return rows.flatMap(r=>r.shipments.map((s: Row)=>({...s, orderId:r.id, order:{clientId:r.clientId}})))
      .filter(s=>matches(s,where)).map(s=>({trackingNo:s.trackingNo,parentTrackingNo:s.parentTrackingNo,orderId:s.orderId}));
  },
} };
const source=fs.readFileSync("apps/api/src/modules/orders/routes.ts","utf8");
const start=source.indexOf('  app.get("/client/orders",');
const end=source.indexOf('  // ===== 客户端付款 =====',start);
assert.ok(start>0 && end>start);
const compiled=ts.transpileModule(source.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
let handler: any;
const deps: Row = { app:{get(path: string, fn: any){assert.equal(path,"/client/orders"); handler=fn;}}, prisma, requireRole, ok, fail, EXCLUDE_FCL_ORDER,
  classifyClientStatusGroup:classifyStatusGroup, matchesShipmentListFilter,
  loadOrderTotalMetrics:async()=>new Map(), loadPartialAhead:async()=>new Map(), companyContainerNosForMasking:async()=>[],
  customerTimeline, sanitizeRemarkForClient:(v: any)=>v, decToNumber:(v: any)=>v, loadProductImagesForOrders:async()=>new Map(),loadOrderProducts:async()=>new Map() };
new Function(...Object.keys(deps),compiled)(...Object.values(deps));
async function call(query: Row, role="client", userId="one", companyId="co") {
  let status=0, body:any;
  await handler({query,auth:{role,userId,companyId},headers:{}},{status(s:number){status=s;return this;},json(b:any){body=b;}});
  return {status,...body?.data};
}
async function main(){
  const snapshot=JSON.stringify(rows);
  const search=async(value: string, extra:Row={})=>call({search:value,...extra});
  assert.deepEqual((await search("  dhqac1006 ")).items.map((r:Row)=>r.trackingNo),["DHQAC10060","DHQAC10061"]);
  assert.equal((await search("DHQAC10061")).items.length,1);
  // 子单号（2026-12-26，只给网页「运单号」框搜 -1 用）：有子单的那票带上，没有的给空数组
  assert.deepEqual((await search("DHQAC10061")).items[0].childTrackingNos,["DHQAC10061-1"]);
  assert.deepEqual((await search("DHQAC10060")).items[0].childTrackingNos,[]);
  assert.deepEqual((await search("10061-1")).items.map((r:Row)=>r.trackingNo),["DHQAC10061"]);
  assert.equal((await search("10061")).items.filter((r:Row)=>r.trackingNo === "DHQAC10061").length,1);
  assert.equal((await search("98765")).items[0].trackingNo,"DHQAC10061");
  assert.equal((await search("87654")).items[0].trackingNo,"DHQAC10060");
  for(const value of ["20001","30001","FCLQAC","PENDING","REJECTED","x".repeat(200)]) assert.equal((await search(value)).items.length,0,value);
  assert.deepEqual((await search("DHQAC",{clientId:"two",companyId:"other"})).items.map((r:Row)=>r.clientId),Array(50).fill("one"));
  assert.equal((await search("SHIPPED")).total,1);assert.equal((await search("RECEIVED")).total,1);
  const before=reads; assert.equal((await search("abc")).status,400);assert.equal(reads,before);
  assert.equal((await search("    ")).total,(await call({})).total);
  for(const symbol of ["%","_","\\","'"]){const r=await search(`AL${symbol}EN`);assert.equal(r.total,1);assert.equal(r.items[0].trackingNo,`LITERAL${symbol}END`);}
  assert.equal((await search("DHQAC100",{statusGroup:"delivered"})).items[0].trackingNo,"DHQAC10001");
  assert.equal((await search("DHQAC100",{warehouseId:"wh_shenzhen_01"})).total,0);
  const found=[]; for(let page=1;page<=4;page++){const r=await search("DHQAC100",{page:String(page),pageSize:"20"}); assert.equal(r.total,61); found.push(...r.items.map((r:Row)=>r.trackingNo));}
  assert.equal(found.length,61);assert.equal(new Set(found).size,61);
  assert.equal((await call({trackingNo:"dhqac10061"})).total,0,"legacy exact is case sensitive");
  assert.equal((await search("DHQAC100",{trackingNo:"DHQAC10061"})).total,1);
  assert.equal((await call({trackingNo:"10061"})).total,0,"legacy exact is not substring");
  assert.equal((await call({trackingNo:"DHQAC10061-1"})).items[0].trackingNo,"DHQAC10061");
  assert.equal((await call({domesticTrackingNo:"10061"})).items.length,0);
  assert.equal((await call({domesticTrackingNo:"SFQAC100061"})).items.length,0);
  assert.equal((await call({domesticTrackingNo:parent.domesticTrackingNo,pageSize:"500"})).items[0].trackingNo,"DHQAC10061");
  assert.equal((await call({shipmentId:"sDHQAC10061"})).items[0].trackingNo,"DHQAC10061");
  for(const role of ["staff","admin","agent"]) assert.equal((await call({search:"DHQAC"},role)).status,403);
  assert.equal(JSON.stringify(rows),snapshot,"read-only route");
  console.log("PASS fuzzy API real handler: literal insensitive substring, order/shipment/product domestic numbers, parent-only, dedupe, 61 rows/pagination, scope/approval/FCL, forged scope, status+warehouse, short/blank/200 chars, legacy exact/card lookups preserved (in-memory Prisma; not a PostgreSQL integration test)");
}
main().catch(e=>{console.error(e);process.exitCode=1;});
