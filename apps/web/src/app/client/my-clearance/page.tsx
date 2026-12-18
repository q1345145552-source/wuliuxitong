"use client";

/**
 * 网站客户后台「我的尾货」（2026-12-18，第 101 轮）：客户自己上传尾货、看状态、改库存、下架、看成交和结算。
 * 只给客户账号（外壳 WorkbenchFrame 的 /client 只放 client）；页面内容在 modules/client-clearance/MyClearanceView.tsx。
 * ⚠️ 网址故意叫 my-clearance：接口在 /client/clearance-my-products/…，页面不能跟接口重名（浏览器请求先到 Next，页面先匹配）。
 */
import MyClearanceView from "../../../modules/client-clearance/MyClearanceView";

export default function ClientMyClearancePage() {
  return <MyClearanceView />;
}
