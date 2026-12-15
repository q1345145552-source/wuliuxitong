import { LASTMILE_DISPATCHABLE_STATUSES, matchesShipmentListFilter, type ClientStatusGroup } from "../../../../packages/shared-types/shipment-status";
import { productNamesLabel } from "../../../../packages/shared-types/product-names";
import { authHeaders, apiBaseUrl, parseApiResponse, apiRequest, fetchWithSession as fetch } from "./core-api";
import { SubmitOutcomeUnknownError } from "../modules/wallet/submit-keys";

export interface StaffOrderPrealertMatch {
  orderId: string;
  trackingNo: string | null;
  clientId: string;
  domesticTrackingNo: string;
  received: boolean;
  itemName: string;
}

export class StaffOrderPrealertConflict extends Error {
  constructor(public readonly matches: StaffOrderPrealertMatch[]) {
    super("国内快递单号已有客户预报单，本次没有建单，请核对。");
  }
}

export interface StaffCreateOrderPayload {
  acknowledgedPrealertIds?: string[];
  clientId: string;
  warehouseId: string;
  batchNo?: string;
  /** 必填（后端 6-05 起要求）。写成必填，漏传的地方编译就过不去（2026-09-29：超管建单 / 批量导入漏了三个多月） */
  trackingNo: string;
  arrivedAt: string;
  itemName: string;
  productQuantity?: number;
  packageCount: number;
  packageUnit: "bag" | "box";
  weightKg?: number;
  volumeM3?: number;
  domesticTrackingNo?: string;
  transportMode: "sea" | "land";
  cargoType?: string;
  receiverNameTh?: string;
  receiverPhoneTh?: string;
  receiverAddressTh?: string;
  products?: Array<{
    itemName: string;
    packageCount: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    productQuantity?: number;
    /** 单箱重量；后端按 packageCount 汇总整票重量 */
    weightKg?: number;
    cargoType?: string;
    domesticTrackingNo?: string;
  }>;
  remark?: string;
}

export interface ClientPrealertPayload {
  /** 批量下单每一行的请求编号（2026-10-18）：重试同一行不变，服务器认出来就回第一次建好的那张、不再建 */
  requestId?: string;
  warehouseId: string;
  itemName?: string;
  packageCount: number;
  packageUnit: "bag" | "box";
  weightKg?: number;
  volumeM3?: number;
  shipDate?: string;
  domesticTrackingNo?: string;
  transportMode: "sea" | "land";
  receiverNameTh?: string;
  receiverPhoneTh?: string;
  receiverAddressTh?: string;
  trackingNo?: string;
  /** 整票货型（2026-09-11）：normal / inspection / sensitive / special（特别货，10-11 加），不传按普货 */
  cargoType?: string;
  products?: Array<{
    itemName: string;
    packageCount: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    productQuantity?: number;
    weightKg?: number;
    cargoType?: string;
    domesticTrackingNo?: string;
  }>;
}

export interface ClientAddressItem {
  id: string;
  companyId: string;
  clientId: string;
  contactName: string;
  contactPhone: string;
  addressDetail: string;
  lat?: number;
  lng?: number;
  label?: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UniversalExpressTrackResult {
  trackingNo: string;
  companyCode: string;
  statusCode: string;
  statusText: string;
  events: Array<{
    time: string;
    content: string;
  }>;
}

/**
 * ⚠️ 这个类型必须和后端 /client/wallet/overview 的返回**逐字对齐**
 * （apps/api/src/modules/client-compliance/routes.ts）。
 *
 * 2026-08-07 教训：这里原来还声明着 `exchangeRate: { pair, rate, updatedAt }`，
 * 但后端在集货余额改造时早就不返回它了。TypeScript 只信这里写的，不会去核对后端，
 * 所以类型检查和构建全绿，客户一打开首页却报
 * 「Cannot read properties of undefined (reading 'rate')」。
 * 改后端返回结构时，务必回来同步这里。
 */
export interface ClientWalletOverview {
  balance: number;
  currency: string;
  updatedAt: string | null;
  accounts: Array<{
    currency: string;
    balance: number;
    updatedAt: string;
  }>;
}

// ===== 充值相关类型 =====

export interface WalletRechargeItem {
  id: string;
  currency: string;
  amount: number;
  paymentMethod: string;
  status: string; // PENDING | APPROVED | REJECTED
  remark: string | null;
  reviewRemark: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminWalletRechargeItem {
  id: string;
  clientId: string;
  companyName: string | null;
  currency: string;
  amount: number;
  paymentMethod: string;
  proofImage: string;
  status: string;
  remark: string | null;
  reviewRemark: string | null;
  reviewedBy: string | null;
  reviewerName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffWalletBalanceItem {
  clientId: string;
  companyName: string | null;
  cny: number;
  thb: number;
}

export interface OrderProductImageItem {
  id: string;
  fileName: string;
  mime: string;
  contentBase64?: string;
  filePath?: string | null;
  imageUrl?: string;
  createdAt: string;
}

export interface ShipmentItem {
  id: string;
  orderId?: string;
  /** 订单的 updatedAt（员工运单列表给，2026-10-18）：超管在员工页「保存订单信息」时带回去核对 */
  orderUpdatedAt?: string;
  orderNo?: string;
  trackingNo: string;
  parentTrackingNo?: string;
  batchNo?: string;
  containerNo?: string;
  cargoType?: string;
  clientId?: string;
  clientName?: string;
  itemName?: string;
  domesticTrackingNo?: string;
  packageCount?: number;
  packageUnit?: "bag" | "box";
  totalPackageCount?: number;
  productQuantity?: number;
  weightKg?: number;
  volumeM3?: number;
  totalWeightKg?: number | null;
  totalVolumeM3?: number | null;
  arrivedAt?: string;
  currentStatus: string;
  /** 子单进度不一样时，最快的那批走到哪了（2026-09-16）。空 = 没有子单或进度一致 */
  partialAhead?: string;
  currentLocation?: string;
  updatedAt?: string;
  warehouseId?: string;
  remark?: string | null;
  transportMode?: string;
  loadingTransportMode?: string;
  shipDate?: string;
  /** 录入时间（员工运单列表给，2026-11-23）：同一天到仓的按它排；后端老版本没有这个字段时退回按运单号排 */
  createdAt?: string;
  receiverNameTh?: string;
  receiverPhoneTh?: string;
  receiverAddressTh?: string;
  receivableAmountCny?: number;
  receivableCurrency?: string;
  paymentStatus?: "paid" | "unpaid";
  canEdit?: boolean;
  productImages?: OrderProductImageItem[];
  products?: OrderProductItem[];
}

export interface OrderProductItem {
  id: string;
  itemName: string;
  packageCount: number;
  lengthCm?: number | null;
  widthCm?: number | null;
  heightCm?: number | null;
  productQuantity?: number | null;
  cargoType?: string;
  domesticTrackingNo?: string;
  weightKg?: number | null;
}

export interface StaffInboundPhotoItem {
  id: string;
  shipmentId: string;
  /** 上传人账号：只有超级管理员拿得到（2026-09-15），员工的接口返回里没有 */
  operatorId?: string;
  fileName: string;
  mime: string;
  contentBase64: string;
  note?: string;
  createdAt: string;
}

export interface OrderItem {
  /** 子单进度不一样时，最快的那批走到哪了（2026-09-16）。空 = 没有子单或进度一致 */
  partialAhead?: string;
  id: string;
  /** 客户端 /client/orders 才有：列表这一行那张运单（父单）的 id（2026-10-14） */
  shipmentId?: string | null;
  orderNo?: string;
  clientId?: string;
  clientName?: string;
  warehouseId?: string;
  remark?: string | null;
  batchNo?: string;
  latestRemark?: string;
  logisticsRecords?: Array<{
    remark: string;
    changedAt: string;
    fromStatus?: string;
    toStatus?: string;
    // 2026-09-15：operatorRole / operatorName 已不再下发（/client/orders 只给客户，操作人只有超级管理员能看）
  }>;
  itemName: string;
  transportMode: string;
  cargoType?: string;
  approvalStatus?: "pending" | "approved" | "shipped" | "received";
  domesticTrackingNo?: string;
  trackingNo?: string;
  currentStatus?: string;
  statusGroup?: "pending" | "transit" | "arrived" | "delivered" | "closed";
  productQuantity: number;
  packageCount: number;
  packageUnit: string;
  weightKg?: number;
  volumeM3?: number;
  totalWeightKg?: number | null;
  totalVolumeM3?: number | null;
  receivableAmountCny?: number | null;
  receivableCurrency?: "CNY" | "THB";
  paymentStatus?: "paid" | "unpaid";
  paidAt?: string;
  paidBy?: string;
  paymentProofUploadedAt?: string;
  shipDate?: string;
  createdAt: string;
  updatedAt?: string;
  productImages?: OrderProductImageItem[];
  products?: OrderProductItem[];
}

/**
 * ⚠️ 必须和后端 /admin/dashboard/overview 的返回逐字对齐
 * （apps/api/src/modules/admin/routes.ts）。这里写了后端没有的字段，
 * TypeScript 不会报错，页面上却会读到 undefined —— 2026-08-07 客户端就这么崩过一次。
 */
export interface AdminOverview {
  staffAccountCount: number;
  clientAccountCount: number;
  newOrderCountToday: number;
  inTransitOrderCount: number;
  receivedVolumeM3Today: number;
  /**
   * 柜子分段统计（2026-08-07 新增，取代前端按柜号去重的老算法）。
   * 四段相加 = containerTotalCount，后端用减法保证不漏任何状态。
   */
  containerLoadingCount: number;
  containerOnTheWayCount: number;
  containerAtWarehouseCount: number;
  containerDoneCount: number;
  containerTotalCount: number;
  /**
   * 卡住的柜子（2026-08-21 新增）：装柜太久还没到仓，或者太久没人推状态。
   * reason: overdue=超期未到仓，idle=长时间没推进。
   */
  stalledContainers: Array<{
    containerNo: string;
    transportMode: string;
    currentStatus: string;
    /** 中文状态名，由后端下发（前端不再自己维护一份对照表） */
    currentStatusZh: string;
    loadedDays: number | null;
    idleDays: number | null;
    shipmentCount: number;
    reason: "overdue" | "idle";
  }>;
}

export interface AdminUserItem {
  id: string;
  companyId: string;
  role: string;
  name: string;
  phone: string;
  status: string;
  createdAt: string;
  companyName?: string;
  email?: string;
  /** 员工备注（2026-10-20，如「义乌仓管」「广州仓管」「泰国员工」）：只有超管看得到；null / 没有 = 没写 */
  remark?: string | null;
  /**
   * 2026-09-16 代理账号：以下三项只有 GET /admin/users?role=client 才有（只给超级管理员的接口）。
   * 员工端客户下拉走 /staff/clients，那边没有这些字段。
   */
  agentId?: string | null;
  agentName?: string | null;
  whrPrice?: AdminClientWhrPrice | null;
}

/** 客户长期价（仓库版集货，元/方） */
export interface AdminClientWhrPrice {
  normal: number;
  inspection: number;
  sensitive: number;
  /** 特别货（2026-10-11 加，默认 1250） */
  special: number;
  /** 谁填的：admin / agent；null = 上线时按这个客户最近一个柜的价自动填的 */
  filledByRole: string | null;
  updatedAt: string;
}

/** 开客户选归属用的代理下拉（B2 的 GET /admin/agents/list 里只取 id 和名字；不能用 /admin/agents，那是页面地址，请求到不了后端） */
export interface AgentOption {
  id: string;
  name: string;
  /** 代理的登录账号：代理能重名，客户管理按归属筛的下拉遇到同名时拿它区分（2026-11-08）；接口没给是空串 */
  loginId?: string;
}

/**
 * 代理下拉列表。接口没好 / 出错时返回 null，不让「客户管理」整块报错（选不了代理时照样能开湘泰自己的客户）。
 * 2026-11-08 起出错不再返回空数组：要跟「成功了、但一个代理都没有」分开 —— 调用方拿到 null 就留着上一次的名单，
 * 不然 10 秒兜底刷新碰上一次失败，下拉里的代理就全没了（Codex 审查）。
 */
export async function fetchAgentOptions(): Promise<AgentOption[] | null> {
  try {
    const data = await apiRequest<{ items?: Array<{ id: string; name: string; loginId?: string }> }>(`${apiBaseUrl()}/admin/agents/list`);
    return (data.items ?? []).map((a) => ({ id: a.id, name: a.name, loginId: a.loginId ?? "" }));
  } catch {
    return null;
  }
}

/**
 * 超管填 / 改湘泰自己客户的长期价（2026-09-16）。代理的客户后端会 403。
 * 改完「计划中/收货中/装柜中」柜里没付款的单自动按新价重算，updatedPlanRows = 跟着改了几个柜。
 */
export async function setAdminClientWhrPrice(payload: {
  clientId: string;
  unitPriceNormal: number;
  unitPriceInspection: number;
  unitPriceSensitive: number;
  /** 特别货：不传就不动原来的特别货价 */
  unitPriceSpecial?: number;
}): Promise<{ clientId: string; whrPrice: { normal: number; inspection: number; sensitive: number; special: number }; updatedPlanRows: number }> {
  return apiRequest(`${apiBaseUrl()}/admin/clients/whr-price`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export interface AdminOrderItem {
  /** 子单进度不一样时，最快的那批走到哪了（2026-09-16）。空 = 没有子单或进度一致 */
  partialAhead?: string;
  id: string;
  orderId?: string;
  /** 订单的 updatedAt（2026-10-18）：「运单管理」改单弹窗打开时记下，改了产品行 / 合计保存时带回去核对（下面 updatedAt 是运单的） */
  orderUpdatedAt?: string;
  shipmentId?: string;
  cargoType?: string;
  clientId: string;
  clientName: string | null;
  warehouseId: string;
  orderNo: string | null;
  itemName: string;
  transportMode: string;
  domesticTrackingNo: string | null;
  batchNo: string | null;
  approvalStatus: string;
  productQuantity: number;
  packageCount: number;
  packageUnit: string;
  weightKg: number | null;
  /** 长/宽/高来自「产品行」；一张单有多个不同尺寸时是 "60/50" 这样的字符串（2026-08-27 加） */
  lengthCm?: number | string;
  widthCm?: number | string;
  heightCm?: number | string;
  volumeM3: number | null;
  /** 整票箱数 = 父单剩余 + 全部子单（2026-09-28 起跟员工端一样带；子单行上没有） */
  totalPackageCount?: number;
  totalWeightKg?: number | null;
  totalVolumeM3?: number | null;
  receiverAddressTh?: string;
  containerNo?: string;
  remark?: string | null;
  trackingNo?: string;
  currentStatus?: string;
  canEdit?: boolean;
  receivableAmountCny?: number | null;
  receivableCurrency?: "CNY" | "THB";
  paymentStatus?: "paid" | "unpaid";
  shipDate: string | null;
  /* 2026-09-03：收窄成五个分组的联合类型（原来是宽松的 string）。
     后端已改成按运单当前状态实时算，不再发数据库那个从没更新过的死字段。
     ⚠️ 必须和 packages/shared-types 的 ClientStatusGroup 对得上 —— 导出 Excel
     那列靠它查中文名，写成 string 的话拼错一个字母 TypeScript 也不会拦。 */
  statusGroup?: ClientStatusGroup;
  createdAt: string;
  updatedAt: string;
  productImages?: OrderProductImageItem[];
  products?: OrderProductItem[];
}

export interface AdminAiSessionMemoryItem {
  key: string;
  companyId: string;
  userId: string;
  sessionId: string;
  intent?: string;
  itemName?: string;
  statusScope?: string;
  timeHint?: string;
  metric?: string;
  updatedAt: string;
}

export interface AdminAiKnowledgeGapItem {
  id: string;
  companyId: string;
  userId: string;
  sessionId?: string;
  question: string;
  answerSummary: string;
  knowledgeCountAtAsk: number;
  status: "open" | "resolved";
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export interface AdminLmpRateItem {
  id: string;
  routeCode: string;
  supplierName: string;
  transportMode: string;
  seasonTag: string;
  supplierCost: number;
  quotePrice: number;
  currency: string;
  effectiveFrom: string;
  effectiveTo?: string;
  updatedAt: string;
}

export interface AdminCustomsCaseItem {
  id: string;
  shipmentId?: string;
  orderId?: string;
  status: string;
  remark?: string;
  updatedAt: string;
}

export interface AdminLastmileItem {
  id: string;
  deliveryNo: string;
  shipmentId: string;
  carrierName: string;
  externalTrackingNo: string;
  driverName?: string | null;
  licensePlate?: string | null;
  phoneNumber?: string | null;
  status: string;
  updatedAt: string;
}

/* 2026-08-31（Codex 二轮）：删掉 AdminSettlementEntryItem / AdminProfitItem 两个类型——
   只有下面三个零调用的死包装在用，随包装一起删（后端 /admin/settlement 接口另一路处理） */

export interface AdminOpsOverview {
  // 2026-08-27：后端已不再返回 profitSummary / profitTrend（按运单算利润那套已废弃）
  customsAlerts: Array<{
    id: string;
    /** 2026-08-27 补：后端一直在返回，类型里漏了，页面只能用 any 绕过 */
    shipmentTrackingNo?: string | null;
    shipmentId?: string;
    orderId?: string;
    status: string;
    remark?: string;
    updatedAt: string;
  }>;
  supplierPriceAlerts: Array<{
    routeCode: string;
    supplierName: string;
    transportMode: string;
    seasonTag: string;
    currency: string;
    previousQuotePrice: number;
    latestQuotePrice: number;
    delta: number;
    updatedAt: string;
  }>;
}

/**
 * 财务页的一行 = 一张集货单（2026-08-27 改）。
 * 改之前这一行是「一张运单」，但老板口径：运单跟钱无关，钱只在集货那两个功能里。
 */
export interface FinanceRow {
  /** normal=普通版集货 | warehouse=仓库版集货 */
  kind: "normal" | "warehouse";
  kindLabel: string;
  /** 普通版是任务号 JH…，仓库版是预报单号 WHRP… */
  no: string;
  /** 普通版是唛头（账号），仓库版是客户下单时自己填的唛头 */
  client: string;
  /** 唛头（账号），只给搜索用（仓库版那一行显示的 client 是客户自填的唛头，按账号搜要靠它） */
  clientId: string;
  status: string;
  statusZh: string;
  /** ⚠️ null = 还没报价，页面上要显示「—」，不能显示 ¥0.00 */
  amount: number | null;
  paid: boolean;
  createdAt: string;
}

export interface FinanceSummary {
  /** 货已到仓、报了价、客户还没付 —— 真正该催的钱 */
  receivableAmount: number;
  receivableCount: number;
  receivedAmount: number;
  receivedCount: number;
  /** 还没到该收钱的环节：仓库版「等收货」+ 普通版「收集中/已满待报价」。不算应收 */
  notYetAmount: number;
  notYetCount: number;
  /** 客户充值了还没花掉的钱 */
  balanceAmount: number;
  balanceClientCount: number;
  rows: FinanceRow[];
}

/**
 * ⚠️ 超时（2026-08-29 加）。
 * 批量建单是**一张一张顺序发**的，中间任何一张卡住（服务器僵住、网络半死不活），
 * 整批就停在那里，员工只看到「正在创建第 37/100 个运单…」一直不动，
 * 也不知道该等还是该重来。给一个上限，卡住的那张按失败处理，后面继续跑。
 *
 * ⚠️ 超时**不等于没建成**：请求可能已经到服务器并且建好了，只是回话没回来。
 * 所以提示语里必须让员工先去运单列表搜一下再重试，
 * 不能让他闭着眼睛点「继续建剩下的」（那样会撞「运单号已存在」）。
 */
const STAFF_ORDER_TIMEOUT_MS = 30_000;

export async function createStaffOrder(payload: StaffCreateOrderPayload): Promise<{
  orderId: string;
  createdAt: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STAFF_ORDER_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`${apiBaseUrl()}/staff/orders`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(
        `服务器 ${STAFF_ORDER_TIMEOUT_MS / 1000} 秒没有回应。这张单**可能已经建好了**，` +
        `请先去运单列表搜一下这个运单号，确认没有再重试`,
      );
    }
    throw new Error("网络中断，这张单可能已经建好了，请先去运单列表搜一下这个运单号，确认没有再重试");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 409) {
    const envelope = await response.clone().json().catch(() => null);
    const matches = envelope?.data?.prealertMatches;
    if (Array.isArray(matches) && matches.length > 0) throw new StaffOrderPrealertConflict(matches);
  }
  return parseApiResponse(response);
}

/**
 * 上传订单详情产品图（单订单最多 999 张，后端 MAX_ORDER_PRODUCT_IMAGES）。客户只能在报预报单那一下传（2026-10-24），员工 / 超管随时能传。
 */
export async function uploadStaffOrderProductImage(payload: {
  orderId: string;
  fileName: string;
  mime: string;
  contentBase64: string;
}): Promise<{ id: string; orderId: string; fileName: string; mime: string; createdAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/orders/product-images`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 员工删除订单详情产品图。
 */
export async function deleteStaffOrderProductImage(id: string): Promise<{ deleted: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/orders/product-images?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function createClientPrealert(payload: ClientPrealertPayload): Promise<{
  prealertId: string;
  createdAt: string;
}> {
  /* 带请求编号的（批量下单那一行）加 30 秒超时（2026-10-18 dsh 第 2 轮）：原来没有超时，卡住就一直「提交中」；
     有了编号，超时 / 断网后再点「一键提交」重交这一行，服务器已经建好的会认出来、不会多建，所以可以放心叫客户重试。
     不带编号的（单张下单）照旧不加 —— 那边重交会多建一张，宁可等 */
  const controller = payload.requestId ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), STAFF_ORDER_TIMEOUT_MS) : null;
  let response: Response | null = null;
  try {
    response = await fetch(`${apiBaseUrl()}/client/prealerts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(),
      },
      body: JSON.stringify(payload),
      ...(controller ? { signal: controller.signal } : {}),
    });
    /* 读回话正文也在 30 秒里（Codex 第 3 轮）：原来拿到响应头就清了计时，正文一直不结束就永远停在「提交中」。
       到点 abort 会连正文一起断，下面 catch 认出来 */
    const result = await parseApiResponse<{ prealertId: string; createdAt: string }>(response);
    /* 带编号的：回来的必须是这一行那张（o_req_<编号>）—— 网关 / 代理回个 {"code":"OK"} 空壳、或者别的单，
       页面会当成功把这行拿掉，其实不知道建没建（Codex 第 5 轮）。对不上就当「回的内容不完整」，下面 catch 标不确定 */
    if (controller && result?.prealertId !== `o_req_${(payload.requestId ?? "").trim()}`) throw new Error("服务器回的内容不完整");
    return result;
  } catch (error) {
    /* 这一行到底建没建成不知道的，标成「结果不确定」：页面叫客户直接再点「一键提交」（同一个编号，服务器认得出来），
       别改了重新上传（重新上传换编号，会当新单）。只有后端明确拒了的（4xx，后端写的中文原因）才算确定没建、原样往上抛（第 3、4 轮）：
       - 没拿到回话：断网（TypeError）/ 到点（我们自己 abort 的，看 signal 就知道）；还没发出去就拦下的（内容太大，普通 Error）不算
       - 拿到了但不是 4xx：5xx（网关 / 后端出错）、2xx 但内容是空的 / 坏的 / 读到一半断了 */
    const aborted = controller?.signal.aborted === true;
    const network = aborted || error instanceof TypeError;
    const rejected = response !== null && response.status >= 400 && response.status < 500;
    if (controller && !rejected && (response !== null || network)) {
      const original = (error instanceof Error ? error.message : "").replace(/[。.\s]+$/, "");
      const why = network ? "网络中断或服务器太久没回应"
        : response !== null && response.status >= 500 ? original || "服务器出错了"
        : "服务器回的内容不完整";
      const unknown = new Error(`${why}。这一行可能已经下单了：直接再点「一键提交」重交，系统会自动认出已经建好的，不会重复下单；先别改了重新上传`) as Error & { resultUnknown?: boolean };
      unknown.resultUnknown = true;
      throw unknown;
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 拉取客户端地址簿。
 */
export async function fetchClientAddresses(): Promise<ClientAddressItem[]> {
  const response = await fetch(`${apiBaseUrl()}/client/addresses`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: ClientAddressItem[] }>(response);
  return data.items;
}

/**
 * 新增客户端地址。
 */
export async function createClientAddress(payload: {
  contactName: string;
  contactPhone: string;
  addressDetail: string;
  lat?: number;
  lng?: number;
  label?: string;
  isDefault?: boolean;
}): Promise<ClientAddressItem> {
  const response = await fetch(`${apiBaseUrl()}/client/addresses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 设置默认地址。
 */
export async function setDefaultClientAddress(id: string): Promise<{ id: string; isDefault: true; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/client/addresses/set-default`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ id }),
  });
  return parseApiResponse(response);
}

/**
 * 删除客户端地址。
 */
export async function deleteClientAddress(id: string): Promise<{ deleted: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/client/addresses?id=${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

/**
 * 通用快递查询（快递100代理）。
 */
export async function fetchUniversalExpressTrack(params: {
  trackingNo: string;
  companyCode?: string;
}): Promise<UniversalExpressTrackResult> {
  const query = new URLSearchParams();
  query.set("trackingNo", params.trackingNo);
  if (params.companyCode?.trim()) {
    query.set("companyCode", params.companyCode.trim());
  }
  const response = await fetch(`${apiBaseUrl()}/client/express/universal?${query.toString()}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

/**
 * 获取多币种账户概览与汇率。
 */
export async function fetchClientWalletOverview(): Promise<ClientWalletOverview> {
  const response = await fetch(`${apiBaseUrl()}/client/wallet/overview`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

// ===== 客户端充值 =====

/**
 * 客户端提交充值申请。
 */
export async function submitRecharge(payload: {
  amount: number;
  /** 2026-08-07 起集货余额只有人民币，后端强制按 CNY 入账，这里不用再传 */
  paymentMethod: string;
  proofImage: string;
  remark?: string;
}): Promise<{ id: string; status: string; message: string }> {
  const response = await fetch(`${apiBaseUrl()}/client/wallet/recharge`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/** 集货余额流水一行（2026-08-07 新增） */
export interface ConsolidationLedgerItem {
  id: string;
  type: string;
  typeLabel: string;
  /** 正数进账、负数出账 */
  amount: number;
  balanceAfter: number;
  source: string;
  refNo: string;
  remark: string;
  createdAt: string;
}

/**
 * 客户端获取集货余额流水（充值到账 / 集货付款 / 撤销退款）。
 * 2026-09-01 Codex 复核收尾：加分页参数（照抄 fetchClientPrealerts 的写法）。
 * 原来固定只拿前 200 条、total 就是本次条数，流水多了老记录静默消失（教训21）。
 */
export async function fetchConsolidationLedger(
  params?: { page?: number; pageSize?: number },
): Promise<{ items: ConsolidationLedgerItem[]; total: number; page: number; pageSize: number }> {
  const query = new URLSearchParams();
  if (params?.page) query.set("page", String(params.page));
  if (params?.pageSize) query.set("pageSize", String(params.pageSize));
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const response = await fetch(`${apiBaseUrl()}/client/wallet/ledger${suffix}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: ConsolidationLedgerItem[]; total?: number; page?: number; pageSize?: number }>(response);
  /* 2026-09-01 终验收尾：page/pageSize 不再丢掉，原样透传给调用方（钱包页用后端
     回的 page 校准页码；非法页码后端直接 400 中文报错（2026-09-01 起不再静默夹紧），前端不能自己猜）。
     后端现在一定返回这三个字段；?? 兜底只为兼容还没部署新版的老后端——
     老响应缺字段时 page/pageSize 退回请求参数，total 退回本页条数（至少不显示 undefined）。 */
  return {
    items: data.items,
    total: data.total ?? data.items.length,
    page: data.page ?? params?.page ?? 1,
    pageSize: data.pageSize ?? params?.pageSize ?? data.items.length,
  };
}

/**
 * 客户端获取充值记录。
 */
export async function fetchClientWalletRecharges(): Promise<{ recharges: WalletRechargeItem[] }> {
  const response = await fetch(`${apiBaseUrl()}/client/wallet/recharges`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

// ===== 管理员充值审核 =====

/**
 * 管理员获取充值审核列表。
 */
export async function fetchAdminRecharges(status?: string): Promise<{ recharges: AdminWalletRechargeItem[] }> {
  const query = status ? `?status=${status}` : "";
  const response = await fetch(`${apiBaseUrl()}/admin/wallet/recharges${query}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

/**
 * 管理员通过充值申请。
 */
export async function approveRecharge(id: string): Promise<{ approved: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/wallet/recharges/approve`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return parseApiResponse(response);
}

/**
 * 管理员拒绝充值申请。
 */
export async function rejectRecharge(id: string, reviewRemark: string): Promise<{ rejected: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/wallet/recharges/reject`, {
    method: "POST",
    headers: { ...authHeaders(), "Content-Type": "application/json" },
    body: JSON.stringify({ id, reviewRemark }),
  });
  return parseApiResponse(response);
}

// ===== 员工端客户余额 =====

/**
 * 员工端获取所有客户余额。
 */
export async function fetchStaffWalletBalances(): Promise<{ balances: StaffWalletBalanceItem[] }> {
  const response = await fetch(`${apiBaseUrl()}/staff/wallet/balances`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

// ===== 客户余额：员工 / 管理员按客户看流水，管理员加 / 减 / 冲掉（2026-11-27，财务系统2 ADR 0191 第 2 轮） =====
// ⚠️ 手写类型，跟后端 wallet/admin-adjust-routes.ts 逐字段对着写（CLAUDE.md 第 22 条），后端改了这里一起改

/** /staff/wallet/clients 一行：客户只给唛头（2026-09-19「显示唛头就行了」） */
export interface StaffWalletClientItem {
  clientId: string;
  /** active | inactive（封禁） */
  status: string;
  /** 人民币余额，可以是负数 */
  balance: number;
  /** 余额最后变动的时间；从没有过余额的是 null */
  updatedAt: string | null;
}

/**
 * 客户和余额（2026-11-27 起后端排好序：负数最前 → 有余额的多的在上 → 0 的按唛头）。
 * onlyNonZero：只要余额不是 0 的（含负数）。matched / positiveCount / negativeCount 是按唛头搜出来的总数和其中正 / 负的个数（不受 onlyNonZero 影响）
 */
export async function fetchStaffWalletClients(keyword?: string, onlyNonZero = false): Promise<{
  clients: StaffWalletClientItem[];
  total: number;
  matched: number;
  positiveCount: number;
  negativeCount: number;
}> {
  const q = new URLSearchParams();
  if (keyword?.trim()) q.set("keyword", keyword.trim());
  if (onlyNonZero) q.set("onlyNonZero", "1");
  const suffix = q.size > 0 ? `?${q.toString()}` : "";
  const response = await fetch(`${apiBaseUrl()}/staff/wallet/clients${suffix}`, { method: "GET", headers: { ...authHeaders() } });
  return parseApiResponse(response);
}

/** 管理员调整单在流水那一行上的状态 */
export interface StaffWalletLedgerAdjustment {
  id: string;
  /** topup | deduction */
  kind: string;
  /** 这一行是「管理员充值」、还没冲掉（只有管理员页面会用它出「冲掉」按钮） */
  canReverse: boolean;
  /** 这一行带水单图（管理员点开看） */
  hasProof: boolean;
  /** 冲掉了：什么时候、为什么；谁冲的只给管理员（员工拿到的是 undefined） */
  reversed: { at: string; reason: string; byName?: string } | null;
}

export interface StaffWalletLedgerItem {
  id: string;
  type: string;
  typeLabel: string;
  amount: number;
  balanceAfter: number;
  source: string;
  refNo: string;
  remark: string;
  /** 谁做的，只给管理员（员工拿到的是 undefined） */
  operatorName?: string;
  createdAt: string;
  adjustment: StaffWalletLedgerAdjustment | null;
}

export async function fetchStaffWalletLedger(
  clientId: string,
  page: number,
  pageSize: number,
): Promise<{ clientId: string; balance: number; updatedAt: string | null; items: StaffWalletLedgerItem[]; page: number; pageSize: number; total: number }> {
  const q = new URLSearchParams({ clientId, page: String(page), pageSize: String(pageSize) });
  const response = await fetch(`${apiBaseUrl()}/staff/wallet/ledger?${q.toString()}`, { method: "GET", headers: { ...authHeaders() } });
  return parseApiResponse(response);
}

export interface AdminWalletAdjustResult {
  adjustment: { id: string; kind: string; clientId: string; amount: number; remark: string; hasProof: boolean; createdAt: string };
  balanceAfter: number;
  /** 同一个提交编号已经办过：这次没再动钱，回的是第一次的结果 */
  duplicate: boolean;
}

/**
 * 管理员加 / 减 / 冲掉都走这里（2026-11-27 审查第 1 条）：分清「后端明确说没办」和「不知道办没办成」。
 *   · 网断、等了 20 秒没回话、5xx、2xx 却看不懂 → 抛 SubmitOutcomeUnknownError（页面记下这个编号，同样的内容再交还用它）；
 *   · 4xx（带原因）、401 → 照常抛带原因的错（后端没办）；
 *   · 请求体太大（fetchWithSession 当场拦下、没发出去）→ 照常抛（没发出去就是没办）。
 */
async function postAdjust<T>(path: string, payload: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    let response: Response;
    try {
      response = await fetch(`${apiBaseUrl()}${path}`, {
        method: "POST",
        headers: { ...authHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (e) {
      // 到点掐断 / 浏览器连不上、中途断了（TypeError）：不知道办没办成；别的（比如请求体太大、没发出去）照常抛
      if (controller.signal.aborted) throw new SubmitOutcomeUnknownError("等了 20 秒没回话");
      if (e instanceof TypeError) throw new SubmitOutcomeUnknownError("网络断了");
      throw e;
    }
    if (response.status >= 500) throw new SubmitOutcomeUnknownError(`服务器回了 ${response.status}`);
    try {
      return await parseApiResponse<T>(response);
    } catch (e) {
      // 2xx 却读不出来（读到一半断了）：不知道办没办成；4xx 是后端明确没办，照原因抛
      if (response.ok || controller.signal.aborted || e instanceof TypeError) throw new SubmitOutcomeUnknownError("回话没收全");
      throw e;
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 管理员给客户加金额。submitKey 见 modules/wallet/submit-keys.ts（网断以后同样的内容还用原来那个） */
export async function adminWalletTopup(payload: { clientId: string; amount: string; remark: string; proofImage: string; submitKey: string }): Promise<AdminWalletAdjustResult> {
  return postAdjust("/admin/wallet/adjustments/topup", payload);
}

/** 管理员减金额（把余额退给客户）。不能减成负数 */
export async function adminWalletDeduct(payload: { clientId: string; amount: string; reason: string; submitKey: string }): Promise<AdminWalletAdjustResult> {
  return postAdjust("/admin/wallet/adjustments/deduct", payload);
}

/** 管理员冲掉一笔管理员充值（整笔）。clientId 是那一笔的客户（后端会核对） */
export async function adminWalletReverse(payload: { adjustmentId: string; clientId: string; reason: string; submitKey: string }): Promise<{
  adjustmentId: string; clientId: string; amount: number; reason: string; reversedAt: string; balanceAfter: number; duplicate: boolean;
}> {
  return postAdjust("/admin/wallet/adjustments/reverse", payload);
}

/** 管理员看一张调整单的水单图 */
export async function fetchAdminAdjustmentProof(id: string): Promise<{ id: string; proofImage: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/wallet/adjustments/proof?id=${encodeURIComponent(id)}`, { method: "GET", headers: { ...authHeaders() } });
  return parseApiResponse(response);
}

export async function fetchClientOrders(params?: {
  statusGroup?: ClientStatusGroup | "attention";
}): Promise<OrderItem[]> {
  const query = new URLSearchParams();
  if (params?.statusGroup) query.set("statusGroup", params.statusGroup);
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  const orders = await fetchAllPages<OrderItem>(`/client/orders${suffix}`);
  /* 「异常」2026-09-05 起后端也认（每页只回异常单，不再整页拉全量）。
     这里再筛一道是兜底：万一后端还是老版本、不认 attention 就当「不过滤」把全量回来，
     前端照样能筛对——两边谁先上线都不会出错。 */
  return params?.statusGroup === "attention"
    ? orders.filter((order) => matchesShipmentListFilter(order.currentStatus, "attention"))
    : orders;
}

/** 物流轨迹里「现在什么状态、最近一条到哪了」要用的那几样（客服对话里点运单卡片看详情顶上那一行，2026-10-06） */
export interface ShipmentTrackBrief {
  trackingNo: string;
  currentStatus: string;
  /** 拆了子单、有的子单走得快：快的那批到了哪一步 */
  partialAhead?: string;
  /** 从早到晚；父单这份已经并进了子单的记录 */
  timeline: Array<{ toStatus: string; remark: string; nextStop?: string; changedAt: string }>;
}

/** 跟「物流轨迹」弹窗同一个接口（客户、员工都走它，后端按身份管能看什么）。查不到返回 null */
export async function fetchShipmentTrackBrief(trackingNo: string): Promise<ShipmentTrackBrief | null> {
  const response = await fetch(`${apiBaseUrl()}/client/shipments/track?trackingNo=${encodeURIComponent(trackingNo)}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<ShipmentTrackBrief | null>(response);
  return data && data.trackingNo ? data : null;
}

/**
 * 客户那头：按运单 id 找自己的这一票（2026-10-14）。客服对话卡片上的号可能是改号前的旧号，按 id 找不受影响。
 * 只认 shipmentId 对得上的那条。supported = 后端认不认这个参数（后端回包里明说 supportsShipmentIdQuery: true；老版本不认，
 * 会把客户别的单当成整页回来）（Codex 第 9 轮：要分清「老后端不认」和「真没有这票」——
 * 后者不能再退回按旧单号找，旧号可能已经被这位客户的另一票用了，会打开另一票）。
 */
export async function fetchClientOrderByShipmentId(shipmentId: string): Promise<{ item: OrderItem | null; supported: boolean }> {
  const response = await fetch(`${apiBaseUrl()}/client/orders?shipmentId=${encodeURIComponent(shipmentId)}&pageSize=5`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: OrderItem[]; supportsShipmentIdQuery?: boolean }>(response);
  const items = data.items ?? [];
  return {
    item: items.find((item) => item.shipmentId === shipmentId) ?? null,
    // 后端明说认不认（dsh 第 10 轮：原来看条目里有没有 shipmentId 这个键，哪天后端收紧字段就会误判）
    supported: data.supportsShipmentIdQuery === true,
  };
}

/**
 * 客户那头：客服对话里点运单卡片看详情（2026-10-06），按运单号精确找自己的这一票（2026-10-14 起先按运单 id 找，这个留作后端老版本不认 id 时的退路）。
 * 跟「运单查询」同一个接口、同一套处理（柜号不给客户看之类全在后端），只认单号完全对得上的那条。
 */
export async function fetchClientOrderByTrackingNo(trackingNo: string): Promise<OrderItem | null> {
  const response = await fetch(`${apiBaseUrl()}/client/orders?trackingNo=${encodeURIComponent(trackingNo)}&pageSize=5`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: OrderItem[] }>(response);
  return (data.items ?? []).find((item) => item.trackingNo === trackingNo) ?? null;
}

/**
 * 获取客户端预报单列表
 * @param status 预报单状态：pending(待审核), approved(已审核/待发货), shipped(已发货), all(全部)
 */
export async function fetchClientPrealerts(
  status: string = "pending",
  params?: { page?: number; pageSize?: number },
): Promise<{ items: OrderItem[]; total: number }> {
  // 2026-08-31：原来固定只拿一页、也不给总数，客户端两处列表都被砍到前 50 条还看不出来。
  const query = new URLSearchParams({ status });
  if (params?.page) query.set("page", String(params.page));
  if (params?.pageSize) query.set("pageSize", String(params.pageSize));
  const response = await fetch(`${apiBaseUrl()}/client/prealerts?${query.toString()}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: OrderItem[]; total?: number }>(response);
  return { items: data.items, total: data.total ?? data.items.length };
}

/* 2026-08-31（复查条目24 / 条目48收尾）：deleteClientPrealert / updateClientPrealert 已删 ——
   唯一调用方是客户端那个没有入口的「编辑预报单」死弹窗，弹窗条目48已删，
   全 web 目录 grep 引用为 0，留着就是新的死导出（教训9）。
   连带删掉上面那段「客户确认发货」的孤儿注释（它说的函数早就没了）。
   后端 /client/prealerts/update、/client/prealerts/delete 两个接口已于 2026-09-02 按老板拍板下线，
   客户还能不能自助改/删预报单要老板拍板。 */

export async function fetchStaffPrealerts(): Promise<OrderItem[]> {
  const response = await fetch(`${apiBaseUrl()}/staff/prealerts`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: OrderItem[] }>(response);
  return data.items;
}

export async function receiveStaffPrealert(payload: {
  orderId: string;
  itemName?: string;
  packageCount?: number;
  packageUnit?: "bag" | "box";
  productQuantity?: number;
  weightKg?: number;
  volumeM3?: number;
  domesticTrackingNo?: string;
  /** 员工真改过国内单号（2026-10-14）：带了它后端才把号同步到运单、唯一那行产品；老页面不带，后端照旧只改订单 */
  domesticTrackingNoEdited?: boolean;
  transportMode?: "sea" | "land";
  cargoType?: string;
  /* 2026-08-31：柜号随收货保存；应收金额一度接过、当晚按老板拍板拆除（钱只在集货里）。 */
  batchNo?: string;
  /* 2026-09-28（审查修复 #12）：仓库、发货日期随收货保存（四个仓库 id 之一 / YYYY-MM-DD） */
  warehouseId?: string;
  shipDate?: string;
}): Promise<{ orderId: string; status: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/prealerts/receive`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}




export async function fetchClientShipments(): Promise<ShipmentItem[]> {
  const response = await fetch(`${apiBaseUrl()}/client/shipments/search`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: ShipmentItem[] }>(response);
  return data.items;
}

/* ==========================================================================
   按 total 翻页拿完，不要只拿第一页（2026-08-10）
   --------------------------------------------------------------------------
   原来这里写死 `pageSize=500&page=1`，只拿第一页。生产上运单已经 663 条，
   **第 501 条往后的 163 条在页面上等于不存在** —— 而且搜索是在已拿回来的
   那批里用 useMemo 筛的，所以那些老运单不管怎么搜都搜不到（用户实测
   搜 YW0001276 显示「暂无匹配订单」，但它在库里好好的）。

   这跟 CLAUDE.md 第 19 条是同一个坑（尾端派送丢货）：
   **前端筛只对「已经全拿到」的数据成立。要拿全就得按 total 翻页拿完。**
   ========================================================================== */
const PAGE_SIZE = 500;
/** 安全上限：50 页 = 25000 条。到顶了在控制台喊一声，别再像以前那样静默截断 */
const MAX_PAGES = 50;
/** 第 1 页回来知道一共几页以后，剩下的几页同时拉几个（浏览器对同一个网站最多开 6 条连接，实时推送占 1 条） */
const PAGE_CONCURRENCY = 4;

/**
 * 列表超过 50 页上限、没全拿回来（2026-12-01 全系统审查 F2：尾端派送原来写死 20 页、静默只给前 1 万条）。
 * keptNewest：按 id 翻页时留的是最近建的那一批（更早建的看不到，复查 dsh 第 1 轮：原来留的是最早的那批、丢了最新的）。
 * total 为 -1 = 后端没给总数，只知道「超过上限」。
 */
export class ListTruncatedError extends Error {
  /**
   * hidden：没拿回来的条数（按后端分页的总数和拿回来的条数算，-1 = 不知道）。尾端候选拿回来以后还要按规则筛掉零件分柜父单，
   * 所以别拿筛后的 items.length 去减 total（复查 dsh 第 2 轮：会把按规则不列出的也算成「看不到」）。
   */
  constructor(public readonly path: string, public readonly items: unknown[], public readonly total: number, public readonly keptNewest: boolean, public readonly hidden: number) {
    const cap = MAX_PAGES * PAGE_SIZE;
    super(total < 0
      ? `列表超过 ${cap} 条（一次最多拿这么多），其余的这里看不到`
      : keptNewest
        ? `列表一共 ${total} 条，一次最多拿 ${cap} 条：最早建的 ${hidden} 条这里看不到`
        : `列表一共 ${total} 条，一次最多拿 ${cap} 条：其余 ${hidden} 条这里看不到`);
  }
}

interface FetchAllPagesOptions<T> {
  /**
   * 按 id 翻页（后端 order=id；2026-12-01 全系统审查 A3）。原来按「最后修改时间」排着翻页，
   * 拉第 1 页和拉第 3 页之间有人装柜 / 推状态，那几张单就挪到最前面去了 —— 后面几页整体往后错一格，
   * 有的单两页都拿到（重复）、被改的那几张一页都没拿到（漏了），导出的表格也跟着少几张、多几张。
   * 按 id 排就不会挪。⚠️ 只给自己会重新排序的页面用（员工 / 超管运单管理、尾端派送候选会再排），
   * 老后端不认这个参数时照旧按修改时间给，下面的去重和对总数照样兜着。
   */
  stable?: boolean;
  /**
   * 后端 total 是「满足条件的准确条数」（筛选写在查询条件里的接口才是）。拉完按 id 去重以后跟它对：
   * 对不上（拉的过程中有人建单 / 删单 / 改单）就整份重拉一次；重拉还对不上就用去重后的那份，控制台记一笔。
   * 「先分页、再筛状态」的老接口 total 是筛之前的数，不能开。
   */
  exactTotal?: boolean;
  /** 超过 50 页上限时：warn = 控制台喊一声、返回拿到的那部分（原来的行为）；throw = 抛 ListTruncatedError（页面要明说） */
  onTruncated?: "warn" | "throw";
  /** 去重用的键，默认 id */
  key?: (item: T) => string;
}

/**
 * 一页的时限分两段（2026-12-02 复查 dsh 第 3～5 轮）：
 *   ① 发出去到收到回话头：最多 90 秒 —— 浏览器对一个网站只开 6 条连接（线上没开 http2），超管页一打开 50 多个请求，
 *      慢网上排队、服务器在算都算这一段；原来 30 秒从发出就开始算，还没轮到发出去就被断了（第 5 轮）；
 *   ② 收到回话头以后：30 秒一点内容都没收到才断，每收到一块重新计时 —— 卡住不回的会断（第 3 轮），慢网还在收的不断（第 4 轮）。
 * round：同一轮拉整份的几页共用，一页失败就把这一轮其它还在拉的页一起断掉（第 5 轮：原来别的页照样一直拉、还接着领后面的页，
 * 加载器 10 秒后重拉又开 4 页，跟旧的叠在一起占着连接）。
 */
const LIST_PAGE_HEADERS_MS = 90_000;
const LIST_PAGE_IDLE_MS = 30_000;

async function fetchListPage<T>(path: string, page: number, stable: boolean, round?: AbortSignal): Promise<{ items: T[]; total?: number; appliedOrder?: string }> {
  const sep = path.includes("?") ? "&" : "?";
  const controller = new AbortController();
  const onRoundAbort = () => controller.abort();
  if (round) {
    if (round.aborted) controller.abort();
    else round.addEventListener("abort", onRoundAbort);
  }
  let timedOut = false;
  const arm = (ms: number) => setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  let timer = arm(LIST_PAGE_HEADERS_MS);
  const stillReceiving = () => { clearTimeout(timer); timer = arm(LIST_PAGE_IDLE_MS); };
  try {
    const response = await fetch(`${apiBaseUrl()}${path}${sep}pageSize=${PAGE_SIZE}&page=${page}${stable ? "&order=id" : ""}`, {
      method: "GET",
      headers: { ...authHeaders() },
      signal: controller.signal,
    });
    stillReceiving();
    // 另拿一份边收边重新计时；原件留给 parseApiResponse（它认原件来判断「登录失效要不要跳登录页」，不能换成新拼的）
    const watch = response.clone().body;
    if (watch && typeof watch.getReader === "function") {
      const reader = watch.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
        stillReceiving();
      }
    }
    const data = await parseApiResponse<{ items: T[]; total?: number; appliedOrder?: string }>(response);
    return { items: data.items ?? [], total: data.total, appliedOrder: data.appliedOrder };
  } catch (e) {
    // 是自己到点断开的就说超时（自己记一笔，不读报错的类型：唛头显示那道扫描会把读 .name 当成读客户名字；被同一轮别的页连带断掉的不算超时）
    if (timedOut) throw new Error("请求超时，请检查网络后重试");
    throw e;
  } finally {
    clearTimeout(timer);
    round?.removeEventListener("abort", onRoundAbort);
  }
}

/**
 * 拉一遍：第 1 页先回来（知道一共几页），剩下的同时拉（2026-12-01 老板「用起来一点也不丝滑」：
 * 原来 8 页排着队一页一页拉，线上每页要半秒，点进「运单管理」、每次刷新都要等 4 秒左右）。
 */
async function fetchAllPagesOnce<T>(path: string, stable: boolean): Promise<{ pages: T[][]; totals: number[]; truncated: boolean; keptNewest: boolean }> {
  const round = new AbortController();
  const first = await fetchListPage<T>(path, 1, stable, round.signal);
  const pages: T[][] = [first.items];
  const totals: number[] = typeof first.total === "number" ? [first.total] : [];
  if (typeof first.total !== "number") {
    // 不回 total 的接口：照老办法一页一页拉，拿到不满 500 条的那页就停
    let page = 1;
    let last = first.items;
    while (last.length >= PAGE_SIZE && page < MAX_PAGES) {
      page += 1;
      last = (await fetchListPage<T>(path, page, stable, round.signal)).items;
      pages.push(last);
    }
    // 第 50 页也是满的：再探一下第 51 页，真有才算没拿全（正好 25000 条时不能误报，复查 Codex 第 1 轮）
    const truncated = last.length >= PAGE_SIZE && page >= MAX_PAGES && (await fetchListPage<T>(path, MAX_PAGES + 1, stable, round.signal)).items.length > 0;
    return { pages, totals, truncated, keptNewest: false };
  }
  // 有些老接口是先分页、再做状态筛选，total 仍是筛选前总数 —— 页数按后端分页的总数算，两种接口都对
  const needPages = Math.ceil(first.total / PAGE_SIZE);
  const truncated = needPages > MAX_PAGES;
  // 超上限：按 id 翻页（id 从早到晚）时留最近建的那 50 页，第 1 页那份最早的不要了（复查 dsh 第 1 轮：原来留的是最早的 2.5 万条，
  // 刚建的单反而选不到）；按后端默认顺序翻时照旧留前 50 页。
  // 要后端亲口说「认了 order=id」才这么取（复查 dsh 第 2 轮：上线那一刻新前端碰上老后端，老后端按修改时间给，丢第 1 页等于丢了最近改的那批）
  const keepNewest = truncated && stable && first.appliedOrder === "id";
  const rest: number[] = [];
  if (keepNewest) for (let page = needPages - MAX_PAGES + 1; page <= needPages; page++) rest.push(page);
  else for (let page = 2; page <= Math.min(needPages, MAX_PAGES); page++) rest.push(page);
  if (keepNewest) pages.length = 0;
  const results: Array<{ items: T[]; total?: number }> = new Array(rest.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    // 这一轮已经有一页失败了：不再领新页（整份反正要重拉）
    while (!failed && next < rest.length) {
      const i = next++;
      try {
        results[i] = await fetchListPage<T>(path, rest[i], stable, round.signal);
      } catch (e) {
        // 第一页失败的：把这一轮别的还在拉的页一起断掉（第 5 轮）；被连带断掉的那几页的报错不用管，Promise.all 只报第一个
        if (!failed) { failed = true; round.abort(); }
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, rest.length) }, worker));
  for (const r of results) {
    pages.push(r.items);
    if (typeof r.total === "number") totals.push(r.total);
  }
  return { pages, totals, truncated, keptNewest: keepNewest };
}

async function fetchAllPages<T>(path: string, options: FetchAllPagesOptions<T> = {}): Promise<T[]> {
  const stable = options.stable === true;
  const keyOf = options.key ?? ((item: T) => String((item as { id?: unknown }).id ?? ""));
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const { pages, totals, truncated, keptNewest } = await fetchAllPagesOnce<T>(path, stable);
    // 按 id 去重：页与页交界处可能拿到同一张两次（拉的过程中有人建单 / 删单，后面整体错一格）
    const seen = new Set<string>();
    const all: T[] = [];
    for (const items of pages) {
      for (const item of items) {
        const k = keyOf(item);
        if (k) {
          if (seen.has(k)) continue;
          seen.add(k);
        }
        all.push(item);
      }
    }
    if (truncated) {
      const total = totals.length > 0 ? Math.max(...totals) : -1;
      if (stable) all.sort(compareUpdatedDescIdDesc);
      // 看不到的条数 = 总数 − 拿回来去重后的条数（这时还没按规则筛，尾端候选筛父单是后面的事）
      const err = new ListTruncatedError(path, all, total, keptNewest, total >= 0 ? Math.max(0, total - all.length) : -1);
      console.warn(`[列表没拿全] ${path} ${err.message}；请改用后端搜索`);
      if (options.onTruncated === "throw") throw err;
      return all;
    }
    if (options.exactTotal && totals.length > 0) {
      // 每一页报的总数都一样、去重后的条数也正好是它 = 这一遍拿全了，没漏也没重。
      // 做不到的一点：拉的那一两秒里正好一边删一张、一边建一张，总数不变，会漏一张、多一张已删的 —— 那两下都会推送，下一次刷新补齐
      const consistent = totals.every((t) => t === totals[0]) && all.length === totals[0];
      if (!consistent) {
        if (attempt < 2) continue;
        console.warn(`[列表对不上] ${path} 两遍都跟总数对不上（${all.length} / ${totals.join(",")}），先用这一份；有人在改单，下一次刷新会补齐`);
      }
    }
    // 按 id 翻页拿回来的，排回原来后端给的顺序（最后修改时间倒序、同一时间 id 倒序）：自己不排序、照拿到的顺序显示的地方（尾端派送候选、
    // 装柜页编号一样时的先后）看着跟以前一样
    if (stable) all.sort(compareUpdatedDescIdDesc);
    return all;
  }
}

/** 同后端列表原来的排序：updatedAt 倒序，一样再按 id 倒序（ISO 时间字符串可以直接比大小） */
function compareUpdatedDescIdDesc(a: unknown, b: unknown): number {
  const ra = a as { updatedAt?: unknown; id?: unknown } | null;
  const rb = b as { updatedAt?: unknown; id?: unknown } | null;
  const ta = String(ra?.updatedAt ?? "");
  const tb = String(rb?.updatedAt ?? "");
  if (ta !== tb) return ta < tb ? 1 : -1;
  const ia = String(ra?.id ?? "");
  const ib = String(rb?.id ?? "");
  return ia === ib ? 0 : ia < ib ? 1 : -1;
}

export async function fetchStaffShipments(): Promise<ShipmentItem[]> {
  // 员工页拿回来会按到仓日期重新排（staff/page.tsx compareWaybillsByArrival），所以可以按 id 翻页
  return fetchAllPages<ShipmentItem>("/staff/shipments", { stable: true, exactTotal: true });
}

/**
 * 员工那头：客服对话里点运单卡片看详情（2026-10-06），按运单 id 取这一张。
 * 跟「运单管理」同一个接口（带产品明细、产品图）；后端认 id 参数前是老版本也不会拿错 —— 只认 id 对得上的那条。
 */
export async function fetchStaffShipmentById(id: string): Promise<ShipmentItem | null> {
  const response = await fetch(`${apiBaseUrl()}/staff/shipments?id=${encodeURIComponent(id)}&pageSize=1`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: ShipmentItem[] }>(response);
  return (data.items ?? []).find((item) => item.id === id) ?? null;
}

/** 运单列表顶部那排数字（A3 方案 §3.2）。三端同一套字段，口径一致。
 *  ⚠️ 必须和后端 countShipmentOverview() 的返回逐字对齐 —— TypeScript 不会替你核对。 */
export interface StaffShipmentOverview {
  /** 在途：从国内仓发出、还没进泰国仓（含「正在卸柜」）*/
  inTransitCount: number;
  /** 延迟 · 查验：延迟开船 / 海上延误 / 口岸滞留 / 港口封港 / 三种海关查验（国内·泰国·陆运口岸）/ 异常。
   *  2026-09-03 从 5 个补到 8 个 —— 清单在 packages/shared-types 的 ATTENTION_STATUSES，
   *  查验类从流程表推导，别在这条注释里手抄一份，会过期。 */
  attentionCount: number;
  /** 已到仓：进泰国仓到客户签收之前的整段（已到仓 + 预约派送 + 派送中）。
   *  2026-09-03 起含派送中 —— 原来只数 inWarehouseTH。 */
  atWarehouseCount: number;
  /** 本月已签收 */
  signedThisMonthCount: number;
  /** 下面几个是后端返回的对账字段，界面不显示 */
  totalCount: number;
  /** 未发出（已创建 + 已入库）—— 2026-09-02 起后端把 inWarehouseCN 也算进这格 */
  createdCount: number;
  deliveringCount: number;
  doneCount: number;
  /** 异常单数（2026-09-02 复核整改：后端已从「在途」减法里扣掉并单独返回；
   *  对账等式 2026-09-03 起 = 未发出 + 已到仓（含派送中）+ 已完成 + 异常 + 在途。
   *  设成可选：老后端没这字段时前端拿到 undefined 不报错 —— TypeScript 不会替你核对 */
  exceptionCount?: number;
}

/** 员工端和管理员端共用这个接口（后端 requireRole 里就允许这两个角色） */
export async function fetchStaffShipmentOverview(): Promise<StaffShipmentOverview> {
  const response = await fetch(`${apiBaseUrl()}/staff/shipments/overview`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse<StaffShipmentOverview>(response);
}

/** 客户端只数自己的运单，所以是另一个接口，返回结构完全一样 */
export async function fetchClientShipmentOverview(): Promise<StaffShipmentOverview> {
  const response = await fetch(`${apiBaseUrl()}/client/shipments/overview`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse<StaffShipmentOverview>(response);
}


/**
 * 尾端派送能挑的运单状态：已到仓 / 预约派送 / 派送中 / 已签收
 *
 * ⚠️ 2026-08-13 补上 deliveryBooked（预约派送）。加这个状态时漏了这里，
 *    结果是**推到「预约派送」的货在尾端派送页面上直接消失**，员工找不到就发不出去。
 *    跟 2026-08-06「445 张运单选不到」是同一个坑：状态清单写死在好几处，加状态要全找一遍。
 * 2026-10-14 起清单放在 shared-types（LASTMILE_DISPATCHABLE_STATUSES），后端建派送单用同一份复查。
 */
const LASTMILE_STATUSES = LASTMILE_DISPATCHABLE_STATUSES.join(",");

export interface LastmileShipmentItem {
  id: string;
  trackingNo: string;
  clientId: string;
  itemName: string;
  packageCount: number;
  hasChildren?: boolean;
  containerNo?: string;
  receiverName?: string;
  receiverPhone?: string;
  receiverAddress?: string;
}

/**
 * 拉取尾端派送可选的全部运单。
 *
 * ⚠️ 2026-08-06 修的一个真丢货的 bug：
 * 原来 staff 和 admin 两个页面各自写 `/staff/shipments?pageSize=500&all=1`，
 * 拿回「按更新时间倒序的前 500 条（所有状态混在一起）」再在前端筛这三种状态。
 * 生产实测：能派送的运单 571 张，但排进前 500 的只有 126 张 —— **445 张、5791 件货
 * 页面上根本选不到**，粘贴运单号批量勾选时这些号码会被静默丢弃，员工以为加进去了。
 *
 * 现在：① 让后端按状态筛（新增 status 参数）；② 按 total 翻页拿完，不止第 1 页。
 * 两个页面都改成调这个函数，别再各写各的。
 *
 * 2026-12-01：原来写死最多翻 20 页（1 万条）、到了静默只给前 1 万条（全系统审查 F2；已签收的也在里面，只增不减，
 * 线上那时已经 6300 条）。改走 fetchAllPages：上限 50 页，超了抛 ListTruncatedError，页面上明说没拿全；
 * 按 id 翻页 + 同时拉几页 + 去重对总数（同运单列表）。
 */
export async function fetchLastmileShipments(): Promise<LastmileShipmentItem[]> {
  return lastmileCandidatesFrom(`/staff/shipments?all=1&status=${encodeURIComponent(LASTMILE_STATUSES)}`);
}

/** 候选（fetchAllPages 已经排回「最近有动静的在上」）→ 筛掉零件分柜父单 → 转成工作台用的样子 */
async function lastmileCandidatesFrom(path: string, opts: { dropSplitParents?: boolean } = {}): Promise<LastmileShipmentItem[]> {
  const dropSplitParents = opts.dropSplitParents !== false;
  const toCandidates = (rows: any[]) => rows
    .filter((s) => !dropSplitParents || s.parentTrackingNo || !s.hasChildren || (s.packageCount ?? 0) !== 0)
    .map(toLastmileCandidate);
  try {
    return toCandidates(await fetchAllPages<any>(path, { stable: true, exactTotal: true, onTruncated: "throw" }));
  } catch (e) {
    // 没拿全：拿到的那部分照样给页面，页面上明说「后面的选不到」
    if (e instanceof ListTruncatedError) throw new ListTruncatedError(e.path, toCandidates(e.items as any[]), e.total, e.keptNewest, e.hidden);
    throw e;
  }
}

/** /staff/shipments 的一行 → 尾端派送候选（普通和整柜共用，2026-10-18 全系统审查 B-P2-2：整柜那边原来直接强转，
 *  品名只有第一个产品、按第二个产品名搜不到；收货人 / 电话 / 地址的字段名也对不上，工作台读不到） */
function toLastmileCandidate(s: any): LastmileShipmentItem {
  return {
    id: s.id,
    trackingNo: s.trackingNo,
    clientId: s.clientId ?? "",
    // 候选列表上的品名把全部产品名带出来（2026-09-10）：s.itemName 只存了第一个产品名
    itemName: productNamesLabel(s.products, s.itemName ?? ""),
    packageCount: s.packageCount ?? 0,
    hasChildren: s.hasChildren,
    containerNo: s.containerNo || undefined,
    receiverName: s.receiverNameTh || undefined,
    receiverPhone: s.receiverPhoneTh || undefined,
    receiverAddress: s.receiverAddressTh || undefined,
  };
}

export async function fetchShipmentImages(orderId: string): Promise<OrderProductImageItem[]> {
  const response = await fetch(`${apiBaseUrl()}/staff/shipments/images?orderId=${encodeURIComponent(orderId)}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ images: OrderProductImageItem[] }>(response);
  return data.images;
}

/** status：active / inactive（封禁）。2026-10-17 加，挂单的下拉用它去掉封禁的唛头（modules/shared/client-ban.ts） */
export type StaffClientItem = { id: string; name: string; status?: string };

export async function fetchStaffClients(): Promise<StaffClientItem[]> {
  const response = await fetch(`${apiBaseUrl()}/staff/clients`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: StaffClientItem[] }>(response);
  return data.items;
}

/** 超管改员工备注（2026-10-20）：空串 = 清掉；后端只认本公司员工号。
 *  expectedRemark = 点开「改备注」时看到的那份，别的超管这期间改过后端回 409（不盖掉人家的） */
export async function setAdminStaffRemark(id: string, remark: string, expectedRemark: string | null, signal?: AbortSignal): Promise<{ id: string; remark: string | null }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/staff-remark`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id, remark, expectedRemark }),
  });
  return parseApiResponse<{ id: string; remark: string | null }>(response);
}

/** 员工重置客户密码（2026-10-19）：后端只认客户号，员工 / 超管 / 代理的号会 403 */
export async function resetStaffClientPassword(id: string, password: string): Promise<{ updated: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/clients/set-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id, password }),
  });
  return parseApiResponse<{ updated: boolean; id: string }>(response);
}

/** 修复运单-订单关联接口的返回结果。 */
export type RepairStaffShipmentOrderLinksResult = {
  ok: boolean;
  repairedCount: number;
  repairedShipmentIds: string[];
  skipped: Array<{ shipmentId: string; reason: string }>;
};

/**
 * 请求后端修复运单与订单脱节（补建缺失订单并写回 order_id）。
 * @param payload.shipmentId 仅修复该运单，便于列表页定向处理。
 */
export async function repairStaffShipmentOrderLinks(
  payload?: { shipmentId?: string },
): Promise<RepairStaffShipmentOrderLinksResult> {
  const response = await fetch(`${apiBaseUrl()}/staff/shipments/repair-order-links`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload ?? {}),
  });
  return parseApiResponse(response);
}

/**
 * 为运单设置装柜号（Container No.）。
 */
export async function setStaffShipmentContainer(payload: {
  shipmentId: string;
  containerNo: string;
}): Promise<{ shipmentId: string; containerNo: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/shipments/set-container`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 上传入库拍照记录。
 */
export async function uploadStaffInboundPhoto(payload: {
  shipmentId: string;
  fileName: string;
  mime: string;
  contentBase64: string;
  note?: string;
}): Promise<{ id: string; shipmentId: string; createdAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/inbound-photos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 查询指定运单的入库拍照记录。
 */
export async function fetchStaffInboundPhotos(shipmentId: string): Promise<StaffInboundPhotoItem[]> {
  const response = await fetch(`${apiBaseUrl()}/staff/inbound-photos?shipmentId=${encodeURIComponent(shipmentId)}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: StaffInboundPhotoItem[] }>(response);
  return data.items;
}

/**
 * 员工端：按运单保存关联订单与运单的基础信息（运单列表展开区「订单详情」）。
 */
export async function patchStaffShipmentOrderBundle(payload: {
  shipmentId: string;
  trackingNo: string;
  batchNo?: string | null;
  itemName: string;
  productQuantity: number;
  packageCount: number;
  /** 打开编辑框时看到的剩余件数；后端锁里跟运单现在的对不上就拦（2026-10-08） */
  basePackageCount?: number | null;
  /** 打开编辑框时订单的 updatedAt（2026-10-18）：后端锁里核对，对不上 409 */
  expectedOrderUpdatedAt?: string;
  packageUnit: "bag" | "box";
  weightKg?: number | null;
  volumeM3?: number | null;
  domesticTrackingNo?: string | null;
  orderCreatedDate: string;
  transportMode: "sea" | "land";
  shipDate?: string | null;
  receiverAddressTh: string;
  containerNo?: string | null;
  /* 2026-08-31：应收金额/币种从这个「写」载荷里拆除——后端 2026-08-07 起就不收，
     一直是发了也白发的死字段（钱只在集货里）。列表展示用的读字段在 OrderItem 上，不受影响。 */
  warehouseId?: string;
  remark?: string | null;
}): Promise<{ shipmentId: string; orderId: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/orders/patch-shipment-bundle`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

export async function fetchAdminOverview(signal?: AbortSignal): Promise<AdminOverview> {
  const response = await fetch(`${apiBaseUrl()}/admin/dashboard/overview`, {
    method: "GET",
    headers: { ...authHeaders() },
    signal,
  });
  return parseApiResponse(response);
}

export async function fetchAdminStaff(): Promise<AdminUserItem[]> {
  const response = await fetch(`${apiBaseUrl()}/admin/users?role=staff`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: AdminUserItem[] }>(response);
  return data.items;
}

export async function fetchAdminClients(): Promise<AdminUserItem[]> {
  const response = await fetch(`${apiBaseUrl()}/admin/users?role=client`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: AdminUserItem[] }>(response);
  return data.items;
}

/** 同 fetchStaffShipments：按 total 翻页拿完，别只拿第一页（见那边的注释） */
export async function fetchAdminOrders(): Promise<AdminOrderItem[]> {
  // 超管页拿回来会按到仓日期重新排（admin/page.tsx compareAdminWaybillsByArrival），所以可以按 id 翻页（全系统审查 A3）
  return fetchAllPages<AdminOrderItem>("/admin/orders", { stable: true, exactTotal: true });
}

/**
 * 管理员更新客户端订单基础信息。
 */
export async function updateAdminOrder(payload: {
  orderId: string;
  /** 现在的页面一律带 true（写成必填，漏带编译就不过）：货型是一条产品行一条产品行选的。
      后端把没带的当成没刷新的 11-24～11-26 那版「一票一个货型」页面：库里产品行货型不止一种、这次每行又发成同一种时拦住叫刷新（2026-11-26） */
  cargoPerRow: true;
  // 除 orderId 外全部可选：只传本次改动过的项，没传的后端不会去动
  /** 到货通知里改已转正式运单时带（2026-10-16）：打开时订单的 updatedAt，后端锁里核对，对不上 409 */
  expectedOrderUpdatedAt?: string;
  clientId?: string;
  itemName?: string;
  cargoType?: string;
  transportMode?: "sea" | "land";
  domesticTrackingNo?: string;
  trackingNo?: string;
  batchNo?: string;
  warehouseId?: string;
  remark?: string | null;
  receiverAddressTh?: string;
  containerNo?: string;
  productQuantity?: number;
  packageCount?: number;
  packageUnit?: "bag" | "box";
  weightKg?: number | null;
  volumeM3?: number | null;
  paymentStatus?: "paid" | "unpaid";
  shipDate?: string;
  products?: Array<{
    /** 已有产品行的编号；不传表示新增一行 */
    id?: string;
    itemName: string;
    packageCount: number;
    lengthCm?: number;
    widthCm?: number;
    heightCm?: number;
    productQuantity?: number;
    cargoType?: string;
    domesticTrackingNo?: string;
    weightKg?: number;
  }>;
}): Promise<{ orderId: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/orders/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

export async function createAdminStaff(payload: {
  id?: string;
  name: string;
  phone: string;
  password?: string;
  /** 员工备注（2026-10-20）：空着不传 */
  remark?: string;
}, signal?: AbortSignal): Promise<{ id: string; name: string; phone: string; createdAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

// deleteAdminStaff() 已删除（2026-08-07）。
// 账号不再支持删除，改用 toggleUserBan() 封禁：账号登不进来，但单据、图片、余额全留着。
// 原因：数据库有 15 张表以 RESTRICT 认着账号，名下有任何一条记录就删不掉；
// 而且这个函数删员工时漏传管理员密码，后端第一关就打回，从来没成功过。
// 后端 DELETE /admin/users 也已停用。


export async function deleteAdminOrder(orderId: string): Promise<{ deleted: boolean; orderId: string; itemName: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/orders/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ orderId }),
  });
  return parseApiResponse(response);
}

export async function setAdminStaffPassword(userId: string, password: string): Promise<{ updated: boolean; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/set-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id: userId, password }),
  });
  return parseApiResponse(response);
}

export async function createAdminClient(payload: {
  id?: string;
  name: string;
  companyName?: string;
  phone: string;
  email?: string;
  /** 2026-10-11 起必填：不填建出来的号谁都登不进，后端会回 400 */
  password: string;
  /** 2026-09-16：开在哪个代理名下；不传 / null = 湘泰自己的客户 */
  agentId?: string | null;
}, signal?: AbortSignal): Promise<{ id: string; name: string; companyName: string | null; phone: string; email: string | null; createdAt: string; agentId: string | null; agentName: string | null }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/client`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

export async function updateAdminClient(payload: {
  id: string;
  name?: string;
  companyName?: string;
  phone?: string;
  email?: string;
  password?: string;
  /** 2026-09-16：不传 = 不改归属；null = 改回湘泰。客户已有运单/集货记录时后端会拒 */
  agentId?: string | null;
}, signal?: AbortSignal): Promise<{ id: string; name: string; companyName: string | null; phone: string; email: string | null; createdAt: string; agentId: string | null }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/client/update`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

export async function fetchAdminAiSessionMemory(params?: {
  limit?: number;
}): Promise<{ items: AdminAiSessionMemoryItem[]; total: number; limit: number }> {
  const query = new URLSearchParams();
  if (typeof params?.limit === "number") query.set("limit", String(params.limit));
  const suffix = query.toString();
  const response = await fetch(
    `${apiBaseUrl()}/admin/ai/session-memory${suffix ? `?${suffix}` : ""}`,
    {
      method: "GET",
      headers: { ...authHeaders() },
    },
  );
  return parseApiResponse(response);
}

export async function clearAdminAiSessionMemory(params?: {
  sessionId?: string;
  userId?: string;
}): Promise<{ removed: number; companyId: string; sessionId: string | null; userId: string | null }> {
  const query = new URLSearchParams();
  if (params?.sessionId) query.set("sessionId", params.sessionId);
  if (params?.userId) query.set("userId", params.userId);
  const suffix = query.toString();
  const response = await fetch(
    `${apiBaseUrl()}/admin/ai/session-memory${suffix ? `?${suffix}` : ""}`,
    {
      method: "DELETE",
      headers: { ...authHeaders() },
    },
  );
  return parseApiResponse(response);
}

export async function fetchAdminAiKnowledgeGaps(params?: {
  status?: "open" | "resolved";
}): Promise<{ items: AdminAiKnowledgeGapItem[]; total: number; status: "open" | "resolved" | "all" }> {
  const query = new URLSearchParams();
  if (params?.status) query.set("status", params.status);
  const suffix = query.toString();
  const response = await fetch(
    `${apiBaseUrl()}/admin/ai/knowledge-gaps${suffix ? `?${suffix}` : ""}`,
    {
      method: "GET",
      headers: { ...authHeaders() },
    },
  );
  return parseApiResponse(response);
}

export async function resolveAdminAiKnowledgeGap(params: {
  id: string;
}): Promise<{ resolved: true; id: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/ai/knowledge-gaps/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(params),
  });
  return parseApiResponse(response);
}

/**
 * 获取管理员渠道底价与报价列表。
 */
export async function fetchAdminLmpRates(): Promise<AdminLmpRateItem[]> {
  const response = await fetch(`${apiBaseUrl()}/admin/lmp/rates`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: AdminLmpRateItem[] }>(response);
  return data.items;
}

/**
 * 新增渠道底价与报价规则。
 */
export async function createAdminLmpRate(payload: {
  routeCode: string;
  supplierName: string;
  transportMode: string;
  seasonTag: string;
  supplierCost: number;
  quotePrice: number;
  currency?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
}): Promise<{ id: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/lmp/rates`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 获取关务监控列表。
 */
export async function fetchAdminCustomsCases(): Promise<AdminCustomsCaseItem[]> {
  const response = await fetch(`${apiBaseUrl()}/admin/customs/cases`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: AdminCustomsCaseItem[] }>(response);
  return data.items;
}

/**
 * 新增关务状态记录。
 */
export async function createAdminCustomsCase(payload: {
  shipmentId?: string;
  orderId?: string;
  status: string;
  remark?: string;
}): Promise<{ id: string; updatedAt: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/customs/cases`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/**
 * 获取末端派送单号集成列表。
 */
export async function fetchAdminLastmileOrders(): Promise<AdminLastmileItem[]> {
  const response = await fetch(`${apiBaseUrl()}/admin/lastmile/orders`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: AdminLastmileItem[] }>(response);
  return data.items;
}

/**
 * 新增末端派送对接记录。
 */
export async function createAdminLastmileOrder(payload: {
  shipmentIds: string[];
  driverName?: string;
  licensePlate?: string;
  phoneNumber?: string;
  status?: string;
}): Promise<{ deliveryNo: string; count: number }> {
  const response = await fetch(`${apiBaseUrl()}/admin/lastmile/orders`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

/* 2026-08-31（Codex 二轮）：删掉 fetchAdminSettlementEntries / createAdminSettlementEntry /
   fetchAdminProfitAnalysis 三个死包装——grep 全仓库零调用（按运单算利润那套 08-27 已废弃） */

/**
 * 获取管理员运营总控看板数据（毛利/关务预警/报价变动）。
 */
export async function fetchAdminOpsOverview(signal?: AbortSignal): Promise<AdminOpsOverview> {
  const response = await fetch(`${apiBaseUrl()}/admin/ops/overview`, {
    method: "GET",
    headers: { ...authHeaders() },
    signal,
  });
  return parseApiResponse(response);
}

/**
 * 获取财务汇总数据。
 */
/* ── 一个柜收了客户多少钱（2026-08-27）──────────────────────────
   ⚠️ 这几个类型是手写的，TypeScript 不会去核对后端。
   改后端 ok(res, {...}) 的结构后必须回来同步（CLAUDE.md 第 22 条）。 */
export interface ContainerRevenueCustomer {
  /** 唛头（账号），不是客户名字 */
  clientId: string;
  received: number;
  receivable: number;
  /** 还没到该收钱的环节（仓库版等收货 / 普通版收集中、已满待报价），不算待收 */
  notYet: number;
  orderCount: number;
  /** 名下真报过价的单数；0 = 一张都没报价 → 金额要显示「—」不是「¥0.00」 */
  quotedCount: number;
}
export interface ContainerRevenueRow {
  kind: "normal" | "warehouse";
  kindLabel: string;
  /** 普通版是任务号 JH…，仓库版是计划号 WHR… */
  no: string;
  /** 仓库版是柜型 40HQ，普通版是员工手填的柜号（可能是「—」） */
  containerType: string;
  status: string;
  customerCount: number;
  orderCount: number;
  quotedCount: number;
  received: number;
  receivable: number;
  notYet: number;
  total: number;
  /** ⚠️ 页面目前不显示它，只用于后端排序；要加日期列时直接用（注意按北京时间换算） */
  createdAt: string;
  customers: ContainerRevenueCustomer[];
}
export interface ContainerRevenueSummary {
  totalReceived: number;
  totalReceivable: number;
  totalNotYet: number;
  containerCount: number;
  rows: ContainerRevenueRow[];
}

export async function fetchContainerRevenue(): Promise<ContainerRevenueSummary> {
  const response = await fetch(`${apiBaseUrl()}/admin/settlement/by-container`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function fetchFinanceSummary(): Promise<FinanceSummary> {
  const response = await fetch(`${apiBaseUrl()}/admin/finance/summary`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

// ============================================================================
// 用户管理相关（管理员端）
// ============================================================================

// ManagedUser / fetchManagedUsers / createManagedUser / resetUserPassword 已删除（2026-08-07）。
// 它们只服务于「账号管理」页，而那个页面和「员工管理」「客户管理」是同一套功能、
// 调的还是同一批接口（/admin/users、/admin/users/set-password、toggle-ban），
// 用户要求砍掉重复入口，页面已删。
// 员工/客户列表用 fetchAdminStaff / fetchAdminClients，改密码用 setAdminStaffPassword。

/** 员工号改成客户号（2026-11-14）：只给超管；只认还没在系统里留下过东西的员工号，用过的后端回 409 */
export async function convertStaffToClient(id: string, signal?: AbortSignal): Promise<{ id: string; role: "client"; status: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/staff-to-client`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id }),
  });
  return parseApiResponse<{ id: string; role: "client"; status: string }>(response);
}

/**
 * 禁用/启用用户（管理员）。
 */
export async function toggleUserBan(userId: string, signal?: AbortSignal): Promise<{ id: string; status: string }> {
  const response = await fetch(`${apiBaseUrl()}/admin/users/toggle-ban`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify({ id: userId }),
  });
  return parseApiResponse(response);
}

// ============================================================================
// 装柜清单相关
// ============================================================================

export interface LoadingManifestItem {
  id: string;
  manifestNo: string;
  warehouse: string;
  status: string;
  /** sea = 海运 | land = 陆运 | null = 2026-08-05 之前建的老柜子，还没标 */
  transportMode: string | null;
  /** 是不是整柜（2026-09-23）。整柜在这一页只能推状态，加货/卸货/删柜/改运输方式都不许 */
  isFcl?: boolean;
  carrierInfo: string | null;
  sealedAt: string | null;
  totalBills: number;
  createdAt: string;
}

export interface LoadingManifestDetail extends LoadingManifestItem {
  cargoRevision?: string;
  /** 当前这一步是什么时候推的（2026-10-14，后端取柜子 statusDates）；老柜子没有记录是 null */
  statusChangedAt?: string | null;
  bills: Array<{
    id: string;
    shipmentId: string;
    trackingNo: string | null;
    batchNo: string | null;
    itemName: string | null;
    clientId: string | null;
    productQuantity: number | null;
    cargoType: string | null;
    packageCount: number | null;
    transportMode: string | null;
    currentStatus: string | null;
    parentTrackingNo: string | null;
    loadedPieces: number;
    loadedVolume: number;
  }>;
}

/**
 * 创建装柜清单。
 */
export async function createLoadingManifest(payload: {
  warehouse: string;
  /** 必填，后端只认 sea / land，不传会 400 */
  transportMode: string;
  carrierInfo?: string;
  containerNo?: string;
}): Promise<{ manifestNo: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  const body = await parseApiResponse<{ message: string; manifest: { id: string; manifestNo: string } }>(response);
  return { manifestNo: body.manifest.manifestNo };
}

/**
 * 获取装柜清单列表。
 */
export async function fetchLoadingManifests(filters?: { query?: string; trackingNo?: string; status?: string; transportMode?: string }): Promise<LoadingManifestItem[]> {
  const params = new URLSearchParams();
  if (filters?.query) params.set("query", filters.query);
  if (filters?.trackingNo) params.set("trackingNo", filters.trackingNo);
  if (filters?.status) params.set("status", filters.status);
  // sea / land / none（none = 只看还没标运输方式的老柜子）
  if (filters?.transportMode) params.set("transportMode", filters.transportMode);
  const qs = params.toString();
  const url = `${apiBaseUrl()}/staff/loading-manifests${qs ? `?${qs}` : ""}`;
  const response = await fetch(url, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: LoadingManifestItem[] }>(response);
  return data.items;
}

/**
 * 改柜子的运输方式（给「未标注」的老柜子补上；状态已经走到某一方专属环节时后端会拒绝）。
 */
export async function setManifestTransportMode(manifestId: string, transportMode: string): Promise<{ transportMode: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/transport-mode`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id: manifestId, transportMode }),
  });
  return parseApiResponse(response);
}

/**
 * 获取装柜清单详情。
 */
/** 「哪票运单装在哪个柜」一次拿全（2026-10-05，替掉原来按柜挨个拉详情：线上 353 个柜 = 353 个请求） */
/** 装进过柜子的每一张运单（基本都是子单）→ 最早装进的那个柜。trackingNo / parentTrackingNo / packageCount 2026-10-14 起才有 */
export interface LoadingShipmentMapRow {
  shipmentId: string;
  manifestNo: string;
  trackingNo?: string;
  parentTrackingNo?: string | null;
  packageCount?: number | null;
}

export async function fetchLoadingShipmentMap(): Promise<LoadingShipmentMapRow[]> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/shipment-map`, {
    headers: { ...authHeaders() },
  });
  const data = await parseApiResponse<{ items: LoadingShipmentMapRow[] }>(response);
  return data.items ?? [];
}

export async function fetchLoadingManifestDetail(manifestId: string): Promise<LoadingManifestDetail> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/detail?id=${manifestId}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

/**
 * 封装装柜清单。
 */
export async function sealLoadingManifest(manifestId: string): Promise<{ message: string; manifest: { id: string; status: string } }> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/seal?id=${manifestId}`, {
    method: "POST",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export type UnloadReason = "correction" | "return";

export async function removeShipmentFromManifest(manifestId: string, itemId: string, reason: UnloadReason, expectedPieces: number, pieceCount?: number): Promise<{ message: string }> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/remove-shipment?id=${manifestId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ itemId, pieceCount, reason, expectedPieces }),
  });
  return parseApiResponse(response);
}

/**
 * 管理员删除柜子（仅 LOADING 状态）。
 */
export async function deleteContainer(containerId: string, reason?: UnloadReason, cargoRevision?: string): Promise<{ deleted: boolean; id: string }> {
  const params = new URLSearchParams({ id: containerId });
  if (reason) params.set("reason", reason);
  if (cargoRevision) params.set("cargoRevision", cargoRevision);
  const response = await fetch(apiBaseUrl() + "/admin/containers?" + params.toString(), {
    method: "DELETE",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function addShipmentToManifest(manifestId: string, trackingNo: string, pieceCount?: number): Promise<{ message: string; trackingNo: string; isPartial?: boolean; parentTrackingNo?: string; warning?: string | null; holdNotice?: string | null }> {
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/add-shipment?id=${manifestId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ trackingNo, pieceCount }),
  });
  return parseApiResponse(response);
}
export async function fetchShippingConfig(): Promise<Record<string, string>> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/config`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export interface ShippingPriceItem {
  unitPriceCny: number;
  disableMinVolume: boolean;
}

/** 推进柜子状态 */
export async function updateContainerStatus(payload: {
  id: string;
  toStatus: string;
  remark?: string;
  /** 这一步发生的时间，北京时间「2026-10-12T14:30」；不传 = 现在（2026-10-14 起；以前只传日期，后端照旧认） */
  date?: string;
  /** 「下一站【泰国边境】」，不传则后端按状态取默认值 */
  nextStop?: string;
  /** 页面看到的柜子状态；跟柜子现在的对不上后端回 409、什么都不写（防超时后重点一次多写一条，2026-10-14） */
  expectStatus?: string;
}): Promise<{
  containerNo: string;
  fromStatus: string;
  toStatus: string;
  affectedShipmentCount: number;
  /** 已派送/签收（比这一步靠后）、退回、取消的货推柜子时跳过，列在这里（2026-09-17 推进账本） */
  skippedShipments?: Array<{ trackingNo: string; status: string }>;
  /** 推到「预约派送」时被财务系统2 扣货名单扣下、没跟着推的（2026-11-19 第 9 期）；holdMessage 是给人看的一句话（含唛头、按几点的名单） */
  heldShipments?: Array<{ trackingNo: string; customerMark: string }>;
  holdMessage?: string | null;
  /** 没有扣货名单 / 名单超过 1 天没更新时的提示 */
  holdNotice?: string | null;
  /** 这一步记的时间（填了用填的，没填是服务器当前时间）。必填：页面拿它当下一步「比上一步早」的基准，不许用本机时间顶替 */
  updatedAt: string;
}> {
  // 走 apiRequest（单次 30 秒超时、429 等一下再试）：原来裸 fetch 没超时，网络半死不活时装柜管理的「推进中…」
  // 会一直卡着（Codex / dsh 10-14 第 4 轮）。超时只说明回话没收到，页面会刷新详情看到底推没推上
  return apiRequest(`${apiBaseUrl()}/admin/containers/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

/**
 * 撤销预览（2026-09-17 推进账本）：点撤销之前告诉员工柜子退到哪一步、几票货跟着退、哪几票不动为什么。
 */
export async function fetchUndoPreview(id: string): Promise<{
  mode: "ledger" | "legacy";
  currentStatus: string;
  prevStatus: string;
  revertCount: number;
  keep: Array<{ trackingNo: string; reason: string }>;
}> {
  const response = await fetch(`${apiBaseUrl()}/admin/containers/status/undo-preview?id=${encodeURIComponent(id)}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

/**
 * 撤销这个柜子上一次的状态推进：柜子退回上一步，柜里还停在这一步的货跟着退、这一步的轨迹一起删掉。
 * 推错了整柜一次撤，不用一张张运单去删。
 * expectStatus 传页面上看到的柜子状态：对不上（别人刚撤过 / 推过）后端不撤，页面没刷新连点两下不会多撤一步。
 */
export async function undoContainerStatus(id: string, expectStatus?: string): Promise<{
  containerNo: string;
  undoneStatus: string;
  currentStatus: string;
  deletedLogs: number;
  affectedShipmentCount: number;
  skippedShipments?: Array<{ trackingNo: string; reason: string }>;
  restoredLogs?: number;
}> {
  const response = await fetch(`${apiBaseUrl()}/admin/containers/status/undo`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ id, ...(expectStatus ? { expectStatus } : {}) }),
  });
  return parseApiResponse(response);
}

export async function fetchShippingPrices(clientId?: string): Promise<Record<string, ShippingPriceItem>> {
  const query = clientId ? `?clientId=${encodeURIComponent(clientId)}` : "";
  const response = await fetch(`${apiBaseUrl()}/client/shipping/prices${query}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function fetchAdminShippingRates(): Promise<{
  items: Array<{
    id: string;
    transportMode: string;
    cargoType: string;
    customerId: string | null;
    customerName: string | null;
    unitPriceCny: number;
    disableMinVolume: boolean;
  }>;
  defaults: Array<{ transportMode: string; cargoType: string; unitPriceCny: number }>;
}> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/rates`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}



export async function fetchClientShippingConfig(clientId: string): Promise<{
  clientId: string;
  prices: Record<string, number>;
  disableMinVolume: boolean;
}> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/client-config?clientId=${encodeURIComponent(clientId)}`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function saveClientShippingConfig(payload: {
  clientId: string;
  prices: Record<string, number>;
  disableMinVolume: boolean;
}): Promise<{ saved: boolean }> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/client-config`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

export async function fetchClientNotes(): Promise<Record<string, { content: string; updatedAt: string }>> {
  const response = await fetch(`${apiBaseUrl()}/staff/lastmile/notes`, {
    method: "GET",
    headers: { ...authHeaders() },
  });
  return parseApiResponse(response);
}

export async function saveClientNote(clientId: string, content: string): Promise<{ saved: boolean }> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify({ clientId, content }),
  });
  return parseApiResponse(response);
}

export async function updateShippingConfig(payload: Record<string, string>): Promise<Record<string, string>> {
  const response = await fetch(`${apiBaseUrl()}/admin/shipping/config`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(response);
}

// ============================================================================
// 集货拼柜模块
// ============================================================================

/** 集货产品明细项 */
export interface ConsolidationProductItem {
  id: string;
  productName: string;
  packageCount: number;
  quantityPerBox: number;
  totalQuantity: number;
  unitWeight: number | null;
  totalWeight: number | null;
  length: number | null;
  width: number | null;
  height: number | null;
  volume: number | null;
  material: string;
  cargoValue: string;
  /** 货型：normal | inspection | sensitive | special。只作记录，不参与计价 */
  cargoType: string;
  productImageFileName: string | null;
  productImageMime: string | null;
  productImageBase64: string | null;
  sortOrder: number;
}

/** 集货预报单列表项 */
export interface ConsolidationPrealertItem {
  id: string;
  taskId: string;
  trackingNo: string;
  expressNo: string | null;
  mark: string;
  status: "pending" | "received";
  signedAt: string | null;
  receivedProofFileName: string | null;
  receivedProofMime: string | null;
  receivedProofBase64: string | null;
  products: ConsolidationProductItem[];
  createdAt: string;
}

/** 集货任务列表项 */
export interface ConsolidationTaskItem {
  id: string;
  taskNo: string;
  destinationTh: string;
  status: string;
  maxVolumeM3: number;
  totalVolumeM3: number;
  totalPackages: number;
  totalPrealerts: number;
  bookingFee: number | null;
  customsFee: number | null;
  loadingFee: number | null;
  totalFee: number | null;
  currency: string;
  paymentStatus: string;
  paidAt: string | null;
  paymentProofBase64: string | null;
  paymentProofUploadedAt: string | null;
  paymentRejectReason: string | null;
  paymentReviewedAt: string | null;
  containerNo: string | null;
  loadingDate: string | null;
  clientId?: string;
  clientName?: string;
  clientPhone?: string;
  createdAt: string;
  updatedAt: string;
  volumePercent: number;
  isNearFull: boolean;
  prealerts?: ConsolidationPrealertItem[];
  statusLogs?: any[];
}

// ============================================================================
// 客户端接口
// ============================================================================

/** 获取客户端集货任务列表 */
export async function fetchClientConsolidationTasks(status?: "active"): Promise<ConsolidationTaskItem[]> {
  try {
    const params = status ? `?status=${encodeURIComponent(status)}` : "";
    return await apiRequest<ConsolidationTaskItem[]>(
      `${apiBaseUrl()}/client/consolidation/tasks${params}`,
    );
  } catch (error) {
    throw new Error(`获取集货任务列表失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 获取客户端集货任务详情 */
export async function fetchClientConsolidationTaskDetail(taskId: string): Promise<ConsolidationTaskItem> {
  try {
    return await apiRequest<ConsolidationTaskItem>(
      `${apiBaseUrl()}/client/consolidation/tasks/detail?taskId=${encodeURIComponent(taskId)}`,
    );
  } catch (error) {
    throw new Error(`获取任务详情失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 创建集货任务 */
export async function createConsolidationTask(destinationTh: string): Promise<ConsolidationTaskItem> {
  try {
    return await apiRequest<ConsolidationTaskItem>(
      `${apiBaseUrl()}/client/consolidation/tasks`,
      { method: "POST", body: JSON.stringify({ destinationTh }) },
    );
  } catch (error) {
    throw new Error(`创建任务失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 修改任务目的地 */
export async function updateConsolidationTask(taskId: string, destinationTh: string): Promise<ConsolidationTaskItem> {
  try {
    return await apiRequest<ConsolidationTaskItem>(
      `${apiBaseUrl()}/client/consolidation/tasks/update`,
      { method: "POST", body: JSON.stringify({ taskId, destinationTh }) },
    );
  } catch (error) {
    throw new Error(`更新任务失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 创建预报单 */
export async function createConsolidationPrealert(payload: {
  taskId: string;
  mark: string;
  expressNo?: string;
  products: Array<{
    productName: string;
    packageCount: number;
    quantityPerBox: number;
    unitWeightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    material: string;
    cargoValue: string;
    cargoType?: string;
    productImage?: { fileName?: string; mime?: string; base64?: string };
  }>;
}): Promise<ConsolidationPrealertItem> {
  try {
    return await apiRequest<ConsolidationPrealertItem>(
      `${apiBaseUrl()}/client/consolidation/prealerts`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`创建预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 编辑预报单 */
export async function updateConsolidationPrealert(payload: {
  prealertId: string;
  mark?: string;
  expressNo?: string;
  products?: Array<{
    /** 已有产品行的编号；不传表示新增一行。不传 productImage 则沿用原图 */
    id?: string;
    productName: string;
    packageCount: number;
    quantityPerBox: number;
    unitWeightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    material: string;
    cargoValue: string;
    cargoType?: string;
    productImage?: { fileName?: string; mime?: string; base64?: string };
  }>;
  /** 打开编辑框那一刻这张单上有哪几行（2026-10-14）：后端据此认出「别人刚加的行」，不会把它删掉 */
  baseProductIds?: string[];
}): Promise<ConsolidationPrealertItem> {
  try {
    return await apiRequest<ConsolidationPrealertItem>(
      `${apiBaseUrl()}/client/consolidation/prealerts/update`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`编辑预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 删除预报单 */
export async function deleteConsolidationPrealert(prealertId: string): Promise<{ deleted: boolean; id: string }> {
  try {
    return await apiRequest<{ deleted: boolean; id: string }>(
      `${apiBaseUrl()}/client/consolidation/prealerts/delete`,
      { method: "POST", body: JSON.stringify({ prealertId }) },
    );
  } catch (error) {
    throw new Error(`删除预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 付款 */
/**
 * 管理员撤销一笔普通版集货付款：钱退回客户的集货余额，任务回到「未付款」。
 * 退多少由后端按流水里实际扣过的钱算。
 */
export async function revokeConsolidationPayment(payload: {
  taskId: string;
  reason?: string;
}): Promise<{ taskId: string; refunded: number; balanceAfter: number; message: string }> {
  return apiRequest(`${apiBaseUrl()}/admin/consolidation/payments/revoke`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** 2026-08-07：改成用集货余额付款，不再传付款凭证 */
export async function payConsolidationTask(payload: {
  taskId: string;
}): Promise<{ success: boolean; taskId: string; paidAmount?: number; balanceAfter?: number; message?: string }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; paidAmount?: number; balanceAfter?: number; message?: string }>(
      `${apiBaseUrl()}/client/consolidation/pay`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`付款失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

// ============================================================================
// 员工端接口
// ============================================================================

/** 员工查所有客户任务列表 */
export async function fetchStaffConsolidationTasks(status?: string): Promise<ConsolidationTaskItem[]> {
  try {
    const params = status ? `?status=${encodeURIComponent(status)}` : "";
    return await apiRequest<ConsolidationTaskItem[]>(
      `${apiBaseUrl()}/staff/consolidation/tasks${params}`,
    );
  } catch (error) {
    throw new Error(`获取任务列表失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 员工查任务详情 */
export async function fetchStaffConsolidationTaskDetail(taskId: string): Promise<ConsolidationTaskItem> {
  try {
    return await apiRequest<ConsolidationTaskItem>(
      `${apiBaseUrl()}/staff/consolidation/tasks/detail?taskId=${encodeURIComponent(taskId)}`,
    );
  } catch (error) {
    throw new Error(`获取任务详情失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/**
 * 签收预报单。
 * warning（2026-08-31 新增，可选）：这张单是任务**付款之后**才签收的，
 * 这批货不在当初报价的账里 —— 后端只提醒不拦，前端要把这句话摆给员工看清楚。
 */
export async function receiveConsolidationPrealert(payload: {
  prealertId: string;
  proofBase64: string;
  proofFileName: string;
  proofMime: string;
}): Promise<{ success: boolean; prealertId: string; status: string; warning?: string }> {
  try {
    return await apiRequest<{ success: boolean; prealertId: string; status: string; warning?: string }>(
      `${apiBaseUrl()}/staff/consolidation/prealerts/receive`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`签收预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 确认满柜 */
export async function confirmConsolidationTaskFull(taskId: string): Promise<{ success: boolean; taskId: string; status: string }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; status: string }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/confirm-full`,
      { method: "POST", body: JSON.stringify({ taskId }) },
    );
  } catch (error) {
    throw new Error(`确认满柜失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 录入报价 */
export async function quoteConsolidationTask(payload: {
  taskId: string;
  bookingFee: number;
  customsFee: number;
  loadingFee: number;
}): Promise<{ success: boolean; taskId: string; totalFee: number; isFirstQuote: boolean }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; totalFee: number; isFirstQuote: boolean }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/quote`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`报价失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 推进任务状态 */
export async function advanceConsolidationTaskStatus(payload: {
  taskId: string;
  toStatus: string;
  remark?: string;
}): Promise<{ success: boolean; taskId: string; fromStatus: string; toStatus: string }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; fromStatus: string; toStatus: string }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/advance-status`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`推进状态失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 装柜 */
export async function loadingConsolidationTask(payload: {
  taskId: string;
  containerNo?: string;
  loadingDate?: string;
}): Promise<{ success: boolean; taskId: string; status: string }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; status: string }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/loading`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`装柜失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/**
 * 取消任务。
 * 2026-08-31 起后端多了一道闸：任务里有**已签收**的预报单时，直接取消会被拦
 * （409，提示语里带「管理员密码」）—— 取消会把签收记录物理删光，等于销毁签收证据。
 * 被拦时带 confirmPassword 重试才放行，用法照 deleteAdminConsolidationTask 那套。
 * 2026-08-31 Codex 复核补：还要带 adminAccount 指名验哪个管理员——
 * 原来后端拿密码挨个试全公司管理员，等于给员工开了猜密码的口子。
 */
export async function cancelConsolidationTask(
  taskId: string,
  opts?: { confirmPassword?: string; adminAccount?: string },
): Promise<{ success: boolean; taskId: string; status: string }> {
  try {
    return await apiRequest<{ success: boolean; taskId: string; status: string }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/cancel`,
      { method: "POST", body: JSON.stringify({ taskId, ...opts }) },
    );
  } catch (error) {
    throw new Error(`取消任务失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 导出任务数据 */

/** 审核通过付款（员工/管理员） */
export async function reviewConsolidationPayment(taskId: string): Promise<void> {
  try {
    await apiRequest(`${apiBaseUrl()}/staff/consolidation/review-payment`, {
      method: "POST",
      body: JSON.stringify({ taskId }),
    });
  } catch (error) {
    throw new Error(`审核付款失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 审核拒绝付款（员工/管理员） */
export async function rejectConsolidationPayment(taskId: string, reason: string): Promise<void> {
  try {
    await apiRequest(`${apiBaseUrl()}/staff/consolidation/reject-payment`, {
      method: "POST",
      body: JSON.stringify({ taskId, reason }),
    });
  } catch (error) {
    throw new Error(`拒绝付款失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

export async function exportConsolidationTask(taskId: string): Promise<{
  taskNo: string;
  taskId: string;
  totalRows: number;
  headers: Array<{ key: string; label: string }>;
  rows: Array<Record<string, any>>;
}> {
  try {
    return await apiRequest<{
      taskNo: string;
      taskId: string;
      totalRows: number;
      headers: Array<{ key: string; label: string }>;
      rows: Array<Record<string, any>>;
    }>(
      `${apiBaseUrl()}/staff/consolidation/tasks/export?taskId=${encodeURIComponent(taskId)}`,
    );
  } catch (error) {
    throw new Error(`导出失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

// ============================================================================
// 管理员端接口
// ============================================================================

/** 管理员查所有任务 */
export async function fetchAdminConsolidationTasks(status?: string): Promise<ConsolidationTaskItem[]> {
  try {
    const params = status ? `?status=${encodeURIComponent(status)}` : "";
    return await apiRequest<ConsolidationTaskItem[]>(
      `${apiBaseUrl()}/admin/consolidation/tasks${params}`,
    );
  } catch (error) {
    throw new Error(`获取任务列表失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 管理员删除任务（级联删除） */
/** 删除集货任务时，后端返回的连带删除清单 */
export interface ConsolidationDeletePreview {
  taskNo?: string;
  planNo?: string;
  willDelete: Record<string, number>;
  blockers: string[];
  /** 删除时会退回客户集货余额的总金额（元）。2026-08-08 新增 */
  refundTotal?: number;
  /** 会退给几位客户 */
  refundCount?: number;
  /**
   * 2026-09-16 发运红线（确认单 4.15）：true = 已经发运，谁都不能删、输管理员密码也不行。
   * 这时界面不给密码框、不给确认按钮，只把 hardBlockReason 摆出来。
   */
  hardBlocked?: boolean;
  hardBlockReason?: string | null;
}

/**
 * 删除整个集货任务（管理员）。
 *
 * ⚠️ 2026-08-07 修：这个函数原来调的是 DELETE /admin/consolidation/tasks，
 * 而后端从来没有这个接口（只有 GET）—— 页面上的「删除任务」按钮点了必然失败。
 * 现在改调 POST /admin/consolidation/tasks/delete。
 *
 * dryRun=true 只预检不删，用来告诉用户「会连带删掉几张预报单」。
 * 已收货 / 任务已开始走流程时后端会拦（409），要带 confirmPassword 才放行。
 */
export async function deleteAdminConsolidationTask(
  taskId: string,
  opts?: { dryRun?: boolean; confirmPassword?: string },
): Promise<ConsolidationDeletePreview & { deleted?: boolean; forced?: boolean }> {
  return apiRequest(`${apiBaseUrl()}/admin/consolidation/tasks/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ taskId, ...opts }),
  });
}

/**
 * 删除整个集货计划（仓库版，管理员，2026-08-07 新增）。
 * 级联链最长：计划 → 计划客户 → 预报单 → 货物明细 + 状态日志。
 * 用法与 deleteAdminConsolidationTask 一致：先 dryRun 预检，被拦时带 confirmPassword 强删。
 */
export async function deleteAdminWhrConsolidationPlan(
  planId: string,
  opts?: { dryRun?: boolean; confirmPassword?: string },
): Promise<ConsolidationDeletePreview & { deleted?: boolean; forced?: boolean }> {
  return apiRequest(`${apiBaseUrl()}/admin/whr-consolidation/plans/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ planId, ...opts }),
  });
}

/** 管理员强制编辑预报单 */
export async function adminForceEditConsolidationPrealert(payload: {
  prealertId: string;
  mark?: string;
  expressNo?: string;
  products?: Array<{
    /** 已有产品行的编号；不传表示新增一行。不传 productImage 则沿用原图 */
    id?: string;
    productName: string;
    packageCount: number;
    quantityPerBox: number;
    unitWeightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    material: string;
    cargoValue: string;
    cargoType?: string;
    productImage?: { fileName?: string; mime?: string; base64?: string };
  }>;
  /** 打开编辑框那一刻这张单上有哪几行（2026-10-14）：后端据此认出「别人刚加的行」，不会把它删掉 */
  baseProductIds?: string[];
}): Promise<{ success: boolean; prealertId: string }> {
  try {
    return await apiRequest<{ success: boolean; prealertId: string }>(
      `${apiBaseUrl()}/admin/consolidation/prealerts/force-edit`,
      { method: "POST", body: JSON.stringify(payload) },
    );
  } catch (error) {
    throw new Error(`强制编辑预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

/** 管理员强制删除预报单 */
/** 管理员删单件货物明细（普通版集货，2026-08-15）。金额是人工填的，这里不动金额 */
export async function adminDeleteConsolidationProduct(productId: string): Promise<{ deleted: boolean; productId: string; productName: string }> {
  try {
    return await apiRequest<{ deleted: boolean; productId: string; productName: string }>(
      `${apiBaseUrl()}/admin/consolidation/prealerts/product-delete`,
      { method: "POST", body: JSON.stringify({ productId }) },
    );
  } catch (error) {
    throw new Error(`删除货物失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

export async function adminDeleteConsolidationPrealert(prealertId: string): Promise<{ deleted: boolean; prealertId: string }> {
  try {
    return await apiRequest<{ deleted: boolean; prealertId: string }>(
      `${apiBaseUrl()}/admin/consolidation/prealerts/delete`,
      { method: "POST", body: JSON.stringify({ prealertId }) },
    );
  } catch (error) {
    throw new Error(`删除预报单失败：${error instanceof Error ? error.message : "未知错误"}`);
  }
}

// ============================================================================
// 整柜管理（2026-09-23）：客户自己包一整柜，我们只追踪
// ============================================================================

/** 整柜货物清单的一行（员工录入 / 表格解析出来的都是这个形状） */
export interface FclProductInput {
  itemName: string;
  packageCount: number | string;
  quantityPerBox?: number | string;
  lengthCm: number | string;
  widthCm: number | string;
  heightCm: number | string;
  unitWeightKg?: number | string;
  domesticTrackingNo?: string;
  cargoType?: string;
}

export interface FclContainerRow {
  containerId: string;
  /** ⚠️ 客户那两个接口不返回这个字段（客户不能看柜号，2026-08-07） */
  containerNo?: string;
  containerType: string;
  transportMode: string | null;
  containerStatus?: string;
  loadingDate: string | null;
  departureDate?: string | null;
  eta?: string | null;
  ata?: string | null;
  remark?: string | null;
  createdAt: string;
  /** 版本号：编辑时原样带回去，后端比「你打开之后别人改过没有」。客户那两个接口不返回它 */
  updatedAt?: string | null;
  shipmentId: string | null;
  trackingNo: string | null;
  clientId?: string | null;
  warehouseId?: string | null;
  shipmentStatus: string | null;
  itemName: string | null;
  packageCount: number | null;
  weightKg: number | null;
  volumeM3: number | null;
  amountCny: number | null;
}

export interface FclProductRow {
  id: string;
  itemName: string;
  packageCount: number;
  productQuantity: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  weightKg: number | null;
  domesticTrackingNo: string | null;
  cargoType: string;
  sortOrder: number;
}

export interface FclTimelineRow {
  id: string;
  fromStatus: string;
  toStatus: string;
  remark: string | null;
  nextStop: string | null;
  /** 操作人只有超管看得到（2026-09-19） */
  operatorName?: string;
  changedAt: string;
}

export type FclContainerDetail = FclContainerRow & {
  products: FclProductRow[];
  timeline: FclTimelineRow[];
};

/** 员工 / 超管：建整柜（一次建单 + 建柜 + 装柜） */
export async function createFclContainer(payload: {
  clientId: string;
  trackingNo: string;
  containerNo: string;
  containerType: string;
  transportMode: string;
  warehouseId: string;
  loadingDate?: string;
  amountCny?: number | string;
  remark?: string;
  products: FclProductInput[];
  /** 从「整柜询价」点「转整柜」过来的：建柜同时把那张询价单标成「已转整柜」（2026-09-28） */
  inquiryId?: string;
}): Promise<{
  containerId: string; containerNo: string; shipmentId: string; trackingNo: string;
  rowCount: number; packageCount: number; volumeM3: number; weightKg: number;
}> {
  return apiRequest(`${apiBaseUrl()}/staff/fcl-containers/create`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/**
 * 员工 / 超管：改整柜（老板 2026-09-24：「加上编辑功能」）。
 *
 * 传的是**整份**（跟建单一个表单），后端拿它跟库里那份逐项比，
 * 只有真改动了的字段才会碰三道闸：
 *   ① 已签收的：除了金额和备注什么都改不了
 *   ② 已排派送单的：货物清单改不了
 *   ③ 柜子推过状态的：海运 / 陆运改不了
 */
export async function updateFclContainer(payload: {
  containerId: string;
  /** 打开编辑框时那个柜的 updatedAt。后端比不上就回 409，不闷头覆盖别人刚改的东西 */
  expectUpdatedAt?: string;
  /** 现在的页面一律带 true（写成必填，漏带编译就不过）：清单货型是一行一行选的。不带的是 11-24～11-26 那版「一柜一个货型」的老页面，
      库里清单货型不止一种时后台会拦住叫刷新（2026-11-26） */
  cargoPerRow: true;
  clientId: string;
  trackingNo: string;
  containerNo: string;
  containerType: string;
  transportMode: string;
  warehouseId: string;
  loadingDate?: string;
  amountCny?: number | string;
  remark?: string;
  products: FclProductInput[];
}): Promise<{
  containerNo: string; trackingNo: string;
  rowCount: number; packageCount: number; volumeM3: number; weightKg: number;
  changedFields: string[];
}> {
  return apiRequest(`${apiBaseUrl()}/staff/fcl-containers/update`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** 员工 / 超管：整柜列表 */
export async function fetchFclContainers(params?: {
  clientId?: string; containerNo?: string; trackingNo?: string; status?: string;
}): Promise<{ items: FclContainerRow[]; total: number; truncated?: boolean; note?: string }> {
  const query = new URLSearchParams();
  if (params?.clientId?.trim()) query.set("clientId", params.clientId.trim());
  if (params?.containerNo?.trim()) query.set("containerNo", params.containerNo.trim());
  if (params?.trackingNo?.trim()) query.set("trackingNo", params.trackingNo.trim());
  if (params?.status?.trim()) query.set("status", params.status.trim());
  const suffix = query.size > 0 ? `?${query.toString()}` : "";
  return apiRequest(`${apiBaseUrl()}/staff/fcl-containers/list${suffix}`, { method: "GET" });
}

/** 员工 / 超管：整柜详情 */
export async function fetchFclContainerDetail(containerId: string): Promise<FclContainerDetail> {
  return apiRequest(
    `${apiBaseUrl()}/staff/fcl-containers/detail?containerId=${encodeURIComponent(containerId)}`,
    { method: "GET" },
  );
}

/** 客户：我的整柜列表（返回里没有柜号） */
export async function fetchMyFclContainers(): Promise<{ items: FclContainerRow[]; total: number; truncated?: boolean; note?: string }> {
  return apiRequest(`${apiBaseUrl()}/client/fcl-containers/list`, { method: "GET" });
}

/** 客户：我的整柜详情（返回里没有柜号） */
export async function fetchMyFclContainerDetail(containerId: string): Promise<FclContainerDetail> {
  return apiRequest(
    `${apiBaseUrl()}/client/fcl-containers/detail?containerId=${encodeURIComponent(containerId)}`,
    { method: "GET" },
  );
}

/** 整柜看板（2026-09-23 老板：「运营看板再单独在整柜里面加一个」） */
export interface FclOverview {
  total: number;
  onTheWay: number;
  atWarehouse: number;
  signed: number;
  thisMonth: number;
  volumeM3: number;
  onTheWayVolumeM3: number;
  packageCount: number;
  amountCny: number;
}

export async function fetchFclOverview(): Promise<FclOverview> {
  return apiRequest(`${apiBaseUrl()}/staff/fcl-containers/overview`, { method: "GET" });
}

/**
 * 整柜的可派送运单（尾端派送用）。
 * 跟普通尾端派送走同一个接口，只是带上 scope=fcl 换成「只要整柜的」。
 */
export async function fetchFclLastmileShipments(): Promise<LastmileShipmentItem[]> {
  // 2026-12-01：同普通尾端（全系统审查 F2）—— 原来写死 20 页、静默截断；整柜这边原来就不筛零件分柜父单，照旧
  return lastmileCandidatesFrom(`/staff/shipments?all=1&scope=fcl&status=${encodeURIComponent(LASTMILE_STATUSES)}`, { dropSplitParents: false });
}

/** 整柜的派送单列表（scope=fcl，跟普通尾端各看各的） */
export async function fetchFclLastmileOrders(): Promise<AdminLastmileItem[]> {
  const data = await apiRequest<{ items: AdminLastmileItem[] }>(
    `${apiBaseUrl()}/admin/lastmile/orders?scope=fcl`,
    { method: "GET" },
  );
  return data.items ?? [];
}

/**
 * 超管删整柜（2026-09-24 老板：「可以删吧」）。
 * 要把柜号原样填一遍确认；已签收或已排派送单的删不了。
 */
export async function deleteFclContainer(payload: {
  containerId: string;
  confirmContainerNo: string;
}): Promise<{ deleted: boolean; containerNo: string }> {
  return apiRequest(`${apiBaseUrl()}/admin/fcl-containers/delete`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
