import assert from "node:assert/strict";
import { emptyPrealert, prealertIssues, prealertPayload, prealertError, createPrealertRequestId, submitPrealert, prealertWarehouses, warehouses, warehouseKeys, normalizePrealertWarehouse } from "../apps/web/src/app/m/prealert-data";
import { chinaWarehouses } from "../apps/web/src/app/m/china-warehouses";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";
async function main() {
  const d = emptyPrealert();
  assert.equal(d.remark, "", "new draft starts with an empty optional remark");
  assert.deepEqual(prealertIssues(d).map(i=>i.key),["prealertWarehouseRequired","prealertMethodRequired","prealertAddressRequired","prealertNameRequired","prealertQuantityInvalid"]);
  d.warehouse="wh_guangzhou_01"; d.method="sea";
  d.receiver={id:"a",contactName:"ผู้รับ",contactPhone:"0812345678",addressDetail:"Bangkok",isDefault:true};
  d.products[0].itemName="ท".repeat(200);
  for(const q of ["0","-1","1.2","","2147483648","1e2"]) { d.products[0].quantity=q; assert.ok(prealertIssues(d).some(i=>i.key==="prealertQuantityInvalid")); }
  d.products[0].quantity="2";
  d.products.push({id:2,itemName:"sensitive",quantity:"1",cargo:"sensitive",domestic:"SF-test"});
  assert.equal(prealertIssues(d).length,0);
  const id=createPrealertRequestId(); assert.match(id,/^[A-Za-z0-9-]{16,64}$/); assert.notEqual(createPrealertRequestId(),id);
  const payload=prealertPayload(d,id); assert.equal(payload.products.reduce((s,p)=>s+p.packageCount,0),3);
  assert.equal(payload.receiverNameTh,d.receiver.contactName); assert.equal(payload.receiverPhoneTh,d.receiver.contactPhone); assert.equal(payload.receiverAddressTh,d.receiver.addressDetail);
  assert.equal(payload.products[0].itemName,d.products[0].itemName); assert.equal(Object.hasOwn(payload,"remark"),false,"payload omits remark");
  d.remark = "  ระวังแตก 3 กล่อง\n";
  assert.equal(prealertPayload(d,id).remark, "ระวังแตก 3 กล่อง");
  d.remark = "ท".repeat(201); assert.ok(prealertIssues(d).some(i=>i.key === "prealertRemarkTooLong"));
  d.remark = "ระวังแตก 3 กล่อง";
  for(const [error,key] of [[new MobileApiError("connection"),"prealertNetwork"],[new MobileApiError("response",400),"prealertInvalid"],[new MobileApiError("response",403),"prealertDisabled"],[new MobileApiError("response",500),"prealertServer"]] as const) assert.equal(prealertError(error),key);
  const storage=new Map();
  globalThis.window={location:new URL("http://localhost/m"),dispatchEvent:()=>true,localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k),key:(i:number)=>[...storage.keys()][i],get length(){return storage.size;}}} as unknown as Window & typeof globalThis;
  saveCustomerSession({userId:"test",companyId:"test",role:"client",token:"test"});
  const bodies:string[]=[]; let lost=true;
  globalThis.fetch=async(_input,init)=>{assert.equal(init?.method,"POST");assert.equal(JSON.parse(String(init?.body)).remark,"ระวังแตก 3 กล่อง","initial/retry requests retain the same remark");bodies.push(String(init?.body));if(lost){lost=false;throw new TypeError("lost");}return Response.json({code:"OK",data:{prealertId:"o",trackingNo:"GZ-test",createdAt:"today",alreadyCreated:true}});};
  const attempt={draft:structuredClone(d),requestId:id};
  assert.deepEqual(prealertWarehouses, chinaWarehouses.map(w => w.warehouseId));
  assert.deepEqual(prealertWarehouses, ["wh_yiwu_01", "wh_guangzhou_01"]);
  assert.deepEqual(warehouses, ["wh_yiwu_01", "wh_guangzhou_01", "wh_dongguan_01", "wh_shenzhen_01"]);
  for (const warehouse of ["wh_dongguan_01", "wh_shenzhen_01", "unknown"]) {
    const old = { ...structuredClone(d), warehouse };
    assert.ok(prealertIssues(old).some(i => i.key === "prealertWarehouseRequired"));
    assert.deepEqual(normalizePrealertWarehouse(old), { ...old, warehouse: "" });
    const before = bodies.length;
    assert.throws(() => submitPrealert({ draft: old, requestId: id }), e => e instanceof MobileApiError && e.status === 400);
    assert.equal(bodies.length, before, "invalid warehouse never reaches fetch");
    if (warehouse !== "unknown") assert.ok(warehouseKeys[warehouse], "historical warehouse label retained");
  }
  for (const warehouse of prealertWarehouses) {
    const valid = { ...d, warehouse };
    assert.equal(normalizePrealertWarehouse(valid), valid);
    assert.equal(prealertPayload(valid, id).warehouseId, warehouse);
  }
  await assert.rejects(submitPrealert(attempt),e=>e instanceof MobileApiError&&e.kind==="connection");
  d.products[0].quantity="99";
  const result=await submitPrealert(attempt); assert.equal(result.trackingNo,"GZ-test");assert.equal(bodies[0],bodies[1]);
  console.log("PASS: required fields, invalid integers, row payload/recipient/original text, HTTP-compatible random IDs, empty remark omitted, trimmed remark included, 201 rejected, localized errors, immutable retry through mobile API");
}
main().catch(()=>{console.error("Mobile prealert checks failed");process.exitCode=1;});
