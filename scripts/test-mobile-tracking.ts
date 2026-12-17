import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { fetchMobileTracking, trackingTime } from "../apps/web/src/app/m/tracking-data";
import { saveCustomerSession } from "../apps/web/src/app/m/customer-session";
import { MobileApiError } from "../apps/web/src/app/m/mobile-api";

async function main() {
  const storage = new Map<string, string>();
  globalThis.window = { location: new URL("http://localhost/m"), dispatchEvent: () => true,
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string,v: string) => storage.set(k,v), removeItem: (k:string) => storage.delete(k), key: (i:number) => [...storage.keys()][i], get length(){return storage.size;} },
  } as unknown as Window & typeof globalThis;
  saveCustomerSession({userId:"test",companyId:"test",role:"client",token:"test"});
  let failure = 0;
  globalThis.fetch = async input => {
    if (failure) return Response.json({}, {status: failure});
    const url = new URL(String(input));
    const child = url.searchParams.get("trackingNo") === "P-1";
    return Response.json({code:"OK", data: url.pathname === "/client/orders" ? {items:[{trackingNo:"P",transportMode:"land",packageCount:4,warehouseId:"wh_guangzhou_01"}]} : {
      trackingNo:child?"P-1":"P", currentStatus:"customsCleared", itemName:"原文", packageUnit:"箱", receiverNameTh:"ผู้รับ", receiverAddressTh:"地址".repeat(200),
      products:[{itemName:"产品",packageCount:4,remark:"员工备注"}],partialAhead:"customsCleared",containerNo:"MSKU123",operatorName:"测试员工",
      timeline:[{toStatus:"delivered",changedAt:"2026-10-07T00:00:00Z",remark:"内部备注",nextStop:"泰国边境"},{toStatus:"outForDelivery",changedAt:"2026-10-06T00:00:00Z"}],
      children:child?[]:[{trackingNo:"P-1",currentStatus:"delivered",packageCount:2,remark:"员工备注"}],
      lastmile:{status:"SIGNED",phoneNumber:"secret",signImageBase64:"secret"},
    }});
  };
  assert.equal(trackingTime("2026-10-06T00:00:00Z"),"2026-10-06 07:00");
  const signal = new AbortController().signal;
  const parent = await fetchMobileTracking("P",signal);
  assert.equal(parent.transportMode,"land"); assert.equal(parent.packageCount,4);
  assert.equal(parent.timeline[0].toStatus,"outForDelivery");
  assert.equal(parent.lastmile?.status,"delivered"); assert.equal(parent.lastmile?.changedAt,"2026-10-07T00:00:00Z");
  assert.doesNotMatch(JSON.stringify(parent),/remark|nextStop|MSKU|operator|phone|Image|员工|边境|内部/);
  const child = await fetchMobileTracking("P-1",signal);
  assert.equal(child.parentTrackingNo,"P"); assert.equal(child.packageCount,2);
  // China warehouse (2026-12-01): from the order summary; a child shipment shares its parent's order and warehouse.
  assert.equal(parent.warehouseId,"wh_guangzhou_01"); assert.equal(child.warehouseId,"wh_guangzhou_01");
  assert.match(readFileSync("apps/web/src/app/m/orders/[id]/page.tsx","utf8"),
    /<dt>\{t\("warehouse"\)\}<\/dt><dd>\{order\.warehouseId && warehouseKeys\[order\.warehouseId\] \? t\(warehouseKeys\[order\.warehouseId\]\) : "—"\}<\/dd>/);
  for (const status of [403,404,500]) {
    failure=status; await assert.rejects(fetchMobileTracking("P",signal),e=>e instanceof MobileApiError && e.status===status);
  }
  failure=0; assert.equal((await fetchMobileTracking("P",signal)).trackingNo,"P");
  const methods = Object.getOwnPropertyDescriptors(AbortSignal);
  try {
    Object.defineProperties(AbortSignal, { any: { value: undefined, configurable: true }, timeout: { value: undefined, configurable: true } });
    const legacy = await fetchMobileTracking("P-1", signal);
    assert.deepEqual(legacy, child);
    failure = 403;
    await assert.rejects(fetchMobileTracking("P", signal), e => e instanceof MobileApiError && e.status === 403);
    assert.equal(getEventListeners(signal, "abort").length, 0, "每次刷新读完或失败都要移除取消监听");
  } finally {
    Object.defineProperties(AbortSignal, methods);
  }
  console.log("PASS: legacy mobile tracking without AbortSignal.any/timeout, including errors and listener cleanup");
  console.log("PASS: tracking allowlist, chronological events, Bangkok minutes, parent/child quantity, uppercase delivery status/time, 403/404 failures and retry recovery");
}
main().catch((e)=>{console.error("Mobile tracking checks failed:", e instanceof Error ? e.message : e);process.exitCode=1;});
