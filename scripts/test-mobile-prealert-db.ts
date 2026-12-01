import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { emptyPrealert, prealertPayload } from "../apps/web/src/app/m/prealert-data";
async function main() {
  // Verify the exact serialized request shape without creating or changing any record.
  const draft = emptyPrealert();
  draft.warehouse = "wh_guangzhou_01"; draft.method = "sea";
  draft.receiver = { id: "test", contactName: "Net Test", contactPhone: "0811111111", addressDetail: "net address", isDefault: true };
  draft.products[0] = { id: 1, itemName: "ทดสอบ App", quantity: "3", cargo: "normal", domestic: "" };
  const body = JSON.parse(JSON.stringify(prealertPayload(draft, "no-remark-test-0001")));
  assert.equal(Object.hasOwn(body, "remark"), false, "submission has no remark field");
  assert.equal(Object.hasOwn(body, "notes"), false);
  assert.ok(process.argv.length > 2, "pass existing test request IDs to avoid an empty DB check");
  const env = Object.fromEntries(readFileSync(process.env.DOUBLEH_QA_ENV ?? assert.fail("set DOUBLEH_QA_ENV to the local test env file"), "utf8").split(/\r?\n/).filter(l=>/^[A-Z_]+=/.test(l)).map(l=>{const i=l.indexOf("=");return [l.slice(0,i),l.slice(i+1).replace(/^['"]|['"]$/g,"")];}));
  assert.equal(new URL(env.DATABASE_URL).pathname,"/doubleh_app_qa");
  const prisma = new PrismaClient({datasources:{db:{url:env.DATABASE_URL}}});
  try {
    const rows = await prisma.order.findMany({where:{id:{in:process.argv.slice(2).map(id=>`o_req_${id}`)}},include:{products:true,shipments:{include:{statusLogs:true}}}});
    assert.equal(rows.length,process.argv.length-2);
    for(const o of rows) {
      assert.equal(o.warehouseId,"wh_guangzhou_01");assert.equal(o.transportMode,"sea");assert.equal(o.packageCount,3);assert.equal(o.clientId,"u_client_001");
      assert.equal(o.products.reduce((n,p)=>n+p.packageCount,0),3);
      assert.equal(o.receiverNameTh,"Net Test");assert.equal(o.receiverPhoneTh,"0811111111");assert.equal(o.receiverAddressTh,"net address");
      assert.equal(o.shipments.length,1);assert.equal(o.shipments[0].statusLogs.filter(l=>l.toStatus==="created").length,1);
      assert.ok(o.orderNo);assert.match(o.orderNo,/^GZ/);
      console.log(JSON.stringify({trackingNo:o.orderNo,products:o.products.map(p=>({name:p.itemName,cargo:p.cargoType,count:p.packageCount})),total:o.packageCount,shipments:o.shipments.length,createdSteps:1}));
    }
    const a=await prisma.clientAddress.findMany({where:{clientId:"u_client_001"},select:{isDefault:true}});
    console.log("Client 1 default addresses:",a.filter(a=>a.isDefault).length);
    const response=await fetch("http://127.0.0.1:3101/auth/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({account:"u_client_002",password:env.SEED_PASSWORD,role:"client"})});
    assert.equal(response.status,200);const login=await response.json();const token=login.data.token;
    for(const o of rows) {
      const r=await fetch(`http://127.0.0.1:3101/client/shipments/track?trackingNo=${o.orderNo}`,{headers:{Authorization:`Bearer ${token}`}});assert.equal(r.status,403);
      const list=await fetch(`http://127.0.0.1:3101/client/orders?trackingNo=${o.orderNo}&pageSize=100`,{headers:{Authorization:`Bearer ${token}`}});assert.equal((await list.json()).data.items.length,0);
    }
    console.log("PASS: test DB fields/products/one order per ID/created timeline and client 2 isolation (track 403, list empty)");
  } finally {await prisma.$disconnect();}
}
main().catch(()=>{console.error("Prealert test DB checks failed (details withheld)");process.exitCode=1;});
