import { isOriginTransferStatus, TRANSFER_LOCKED_MESSAGE } from "../../../../../packages/shared-types/shipment-status";
import { assertCargoMode, loadCargoModes, recordContainerMode } from "../containers/loading-mode";
import { loadingModeProblem } from "../../../../../packages/shared-types/loading-mode";
import { assertNotInLastmile, assertParentNotInLastmile, cargoRevision, isCorrection, unloadItemFully } from "../shipments/unload-item";
import { RELEASE_STATUSES, assertReleasable } from "../finance2-holds/gate";
import { finance2HoldsConfig } from "../finance2-holds/config";
import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma";
import { FCL_BLOCKED_MESSAGE } from "../core/fcl-scope";
import { syncParentStatusFromChildren } from "../shipments/parent-status";
import { holdsWholeOrder, loadedWeightKg } from "../shipments/split-metrics";
import type { HttpRequest, MinimalHttpApp } from "../../server";
import { fail, ok, requireRole } from "../core/http-utils";
import { sanitizeReceiptRemark } from "../core/client-privacy";
import { LOADING_TERMINAL_ZH } from "./loading-rules";
import { companyContainerNosForMasking } from "../core/container-nos";
import { BusinessError } from "../core/business-error";
import { checkContainerSanity } from "../core/data-sanity";
import { requirePositiveInt } from "../core/int-guard";
import { summarizeOrderProductDims } from "../orders/routes";
import { alignedProductDims } from "../orders/aligned-product-dims";
import { productNamesLabel } from "../../../../../packages/shared-types/product-names";
// 柜子状态流程只在 containers/status-flow.ts 定义一处，本文件不再自己抄
import {
  CONTAINER_STATUS_LABEL,
  nextStopOf,
  CONTAINER_TO_SHIPMENT_STATUS,
  flowOf,
  neverGuessOf,
  LASTMILE_ONLY_CONTAINER_STATUSES,
} from "../containers/status-flow";
import { STATUS_FLOW as SHIP_FLOW, STATUS_FLOW_LAND as SHIP_FLOW_LAND } from "../shipments/status-flow";
import { DEFAULT_STATUS_LABELS } from "../ai/ai-config-store";
import { displayNoFrom, displayNoOr, displayNosForMessage, loadDisplayFamilies, loadDisplayTrackingNos } from "../shipments/display-tracking-no";
import { readSnapshot } from "../shipments/read-snapshot";

/** 改运输方式被拦时给员工看的货状态中文名（名单唯一来源在 ai-config-store） */
const SHIPMENT_STATUS_ZH: Record<string, string> = Object.fromEntries(DEFAULT_STATUS_LABELS.map((i) => [i.status, i.labelZh]));

/**
 * 装柜单号里的日期：按北京日期 YYYYMMDD（2026-10-14 全系统审查）。原来 getFullYear / getMonth / getDate 取的是
 * 服务器时区（线上 UTC），北京 0～8 点建的柜号日期是前一天。系统里别的「今天」09-29 起都按北京时间了。
 * 单独拿出来是为了测试能用固定时刻验，不靠跑测试那一刻的钟点。
 */
export function manifestDateKey(now: Date): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * 生成装柜单号：CN-TH-YYYYMMDDNNN。
 */
async function issueManifestNo(now: Date): Promise<string> {
  const dateKey = manifestDateKey(now);
  const prefix = `CN-TH-${dateKey}`;
  const list = await prisma.container.findMany({
    where: { containerNo: { startsWith: prefix } },
    select: { containerNo: true },
  });
  let max = 0;
  for (const item of list) {
    const n = Number.parseInt(item.containerNo.slice(prefix.length), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

/** Prisma / 数据库抛的错（不是本文件自己 throw new Error 的业务提示） */
export function isPrismaError(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError ||
    e instanceof Prisma.PrismaClientUnknownRequestError ||
    e instanceof Prisma.PrismaClientRustPanicError ||
    e instanceof Prisma.PrismaClientInitializationError ||
    e instanceof Prisma.PrismaClientValidationError;
}

/** 死锁 / 串行化冲突：P2034（Prisma 普通写法），P2010 + 40P01/40001（$queryRaw），或者 ConnectorError 原文里带 40P01 */
export function isDbConflict(e: unknown): boolean {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === "P2034") return true;
    const pg = String((e.meta as { code?: unknown } | undefined)?.code ?? "");
    if (pg === "40P01" || pg === "40001") return true;
  }
  return isPrismaError(e) && /40P01|40001|deadlock detected/.test(String((e as Error).message ?? ""));
}

/** 撞唯一约束（P2002） */
export function isUniqueClash(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
}

/** 柜里没挂客户的货，清单上唛头那一格写这个（按客户导出不许拿它导） */
const NO_CLIENT_MARK = "未关联客户";

/**
 * 整柜派送清单、按客户导出派送单共用。只认本公司的柜，客户导出时只取该客户的装柜明细。
 */
/** `db`：放进只读快照里读时传快照的 tx（装柜记录和家底同一个时刻，见 read-snapshot.ts） */
async function loadContainerForExport(id: string, companyId: string, clientId?: string, db: Prisma.TransactionClient = prisma) {
  return db.container.findFirst({
    where: { id, companyId },
    include: {
      items: {
        where: clientId ? { shipment: { companyId, order: { companyId, clientId, client: { companyId } } } } : undefined,
        orderBy: { createdAt: "asc" },
        include: {
          shipment: {
            select: {
              id: true,
              trackingNo: true,
              parentTrackingNo: true,
              volumeM3: true,
              itemName: true,
              packageCount: true,
              packageUnit: true,
              weightKg: true,
              remark: true,
              currentStatus: true,
              order: {
                select: {
                  clientId: true,
                  itemName: true,
                  packageCount: true,
                  weightKg: true,
                  volumeM3: true,
                  // 产品行：长宽高、品名拼进合并行；整票都在这柜时按产品一行一行展开（2026-10-07）
                  products: {
                    where: clientId ? { companyId } : undefined,
                    orderBy: { sortOrder: "asc" },
                    select: {
                      itemName: true,
                      packageCount: true,
                      lengthCm: true,
                      widthCm: true,
                      heightCm: true,
                      weightKg: true,
                      sortOrder: true,
                    },
                  },
                  receiverNameTh: true,
                  receiverPhoneTh: true,
                  receiverAddressTh: true,
                  client: {
                    select: {
                      phone: true,
                      addresses: {
                        where: clientId ? { companyId } : undefined,
                        orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
                        take: 1,
                        select: { contactName: true, contactPhone: true, addressDetail: true, label: true },
                      },
                    },
                  },
                  shipments: {
                    where: clientId ? { companyId } : undefined,
                    select: {
                      trackingNo: true,
                      parentTrackingNo: true,
                      packageCount: true,
                      weightKg: true,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
}

type ContainerForExport = NonNullable<Awaited<ReturnType<typeof loadContainerForExport>>>;

/**
 * 整柜清单保持原口径。客户单在相同明细上逐票取收货人、区分方数未知和实际零；
 * 只在客户接口返回前遮柜号、清空派送信息。
 */
function buildContainerExportPayload(
  container: ContainerForExport,
  items: ContainerForExport["items"],
  scope: "container" | "customer" = "container",
) {
  // 与客户模板的 hasVisibleText 一致：只粘进了不可见字符视同没填，整柜内部清单保持原值。
  const orderField = (value?: string | null) => {
    const text = value?.trim() ?? "";
    return scope === "customer" && !text.replace(/\p{Cf}/gu, "").trim() ? "" : text;
  };
  const customerMap = new Map<string, {
    clientId: string;
    contactName: string;
    contactPhone: string;
    address: string;
    addressLabel: string;
    shipments: Array<Record<string, unknown>>;
  }>();

  for (const item of items) {
    const shipment = item.shipment;
    const order = shipment.order;
    const products = order?.products ?? [];
    // 长宽高记在「产品行」上，运单本身没有（2026-08-27）；产品行随柜子一起查回来了，这里直接拼
    const productDims = summarizeOrderProductDims(products);
    // 长宽高按产品对齐（2026-12-04）：原来三列各自去重，个数对不上，看不出哪个尺寸是哪件货的；品名还是用上面这个
    const sizes = alignedProductDims(products);
    const clientId = order?.clientId ?? NO_CLIENT_MARK;
    const defaultAddress = order?.client?.addresses?.[0];
    const name = orderField(order?.receiverNameTh);
    const phone = orderField(order?.receiverPhoneTh);
    const address = orderField(order?.receiverAddressTh);
    let customer = customerMap.get(clientId);
    if (!customer) {
      // 模板在某票信息为空时会退到客户层。多票客户单不能让第一票的地址、电话成为其他票的默认值。
      const useOrder = scope === "container" || items.length === 1;
      customer = {
        clientId,
        // 收货人没填就留空，不退到客户名字（签收单要交给收货人，名字只给内部看，2026-09-19）
        contactName: (useOrder && name) || defaultAddress?.contactName || "",
        contactPhone: (useOrder && phone) || defaultAddress?.contactPhone || order?.client?.phone || "",
        address: (useOrder && address) || defaultAddress?.addressDetail || "",
        addressLabel: defaultAddress?.label || "",
        shipments: [],
      };
      customerMap.set(clientId, customer);
    }
    const receiverName = name || customer.contactName;
    const receiverPhone = phone || customer.contactPhone;
    const receiverAddress = address || customer.address;
    // 这一票在本柜里的重量：口径抽到 split-metrics.ts 的 loadedWeightKg，拆派仓拉清单共用（2026-10-12）
    const loadedWeight = loadedWeightKg({ shipment, order, loadedPieceCount: item.loadedPieceCount });
    const wholeOrder = holdsWholeOrder(
      shipment.trackingNo,
      item.loadedPieceCount,
      order?.shipments ?? [],
      products,
    );
    customer.shipments.push({
      lastmileOrderId: item.id,
      trackingNo: shipment.trackingNo,
      parentTrackingNo: shipment.parentTrackingNo ?? "",
      // 不展开产品行时清单一行一票（见下面 products），所以品名这一格必须把全部产品名带上；
      // 运单的 itemName 只存了第一个产品名（2026-09-10，老板反馈「品类不全」）
      itemName: productDims?.names || shipment.itemName || order?.itemName || "",
      packageCount: item.loadedPieceCount,
      packageUnit: shipment.packageUnit || "",
      // ⚠️ 同 admin-ops：没填就是没填，不要变成 0（2026-08-26 修）
      weightKg: loadedWeight ?? null,
      // 装柜记录方数必填，运单没量过时记录 0 占位；只对客户单还原为未知。
      volumeM3: scope === "customer" && shipment.volumeM3 == null && Number(item.loadedVolumeM3) === 0
        ? null : Number(item.loadedVolumeM3),
      // 长宽高（2026-08-27 加）：来自订单的产品行；
      // 同一票有多个不同尺寸时是 "60/50" 这样的字符串（2026-12-04 起按产品对齐，见 aligned-product-dims.ts），没填就是 null
      lengthCm: sizes.lengthCm ?? null,
      widthCm: sizes.widthCm ?? null,
      heightCm: sizes.heightCm ?? null,
      remark: shipment.remark || "",
      status: shipment.currentStatus,
      containerNos: [container.containerNo],
      receiverName,
      receiverPhone,
      receiverAddress,
      /**
       * 按产品展开（2026-10-07，老板：「导出没有分详细」）。
       * 柜里都是分柜子单，产品行挂在原订单上：货拆到了几个柜时展开，每个柜都会印出整张订单的件数，
       * 所以只在「整张订单的货全在这一票」时展开（判断见 holdsWholeOrder），否则照旧一票一行。
       * 方数、重量仍是上面算好的本柜实际装入数，由前端按产品分摊、合计不变（见 productLinesKeepTotals）。
       */
      products: wholeOrder
        ? products.map((product) => ({
          itemName: product.itemName,
          packageCount: product.packageCount,
          lengthCm: product.lengthCm,
          widthCm: product.widthCm,
          heightCm: product.heightCm,
          weightKg: product.weightKg,
        }))
        : [],
      productLinesKeepTotals: wholeOrder,
    });
  }

  const customers = [...customerMap.values()];
  const shipments = customers.flatMap((customer) => customer.shipments) as Array<Record<string, any>>;
  const warehouseName: Record<string, string> = {
    wh_yiwu_01: "义乌",
    wh_guangzhou_01: "广州",
    wh_dongguan_01: "东莞",
    wh_shenzhen_01: "深圳",
  };
  return {
    containerId: container.id,
    containerNo: container.containerNo,
    containerType: container.containerType,
    origin: warehouseName[container.warehouseId ?? ""] ?? (container.warehouseId || ""),
    destination: container.transportMode === "land"
      ? "泰国仓库"
      : (container.transportMode === "sea" ? "林查班" : ""),
    carrierInfo: container.carrierName ?? "",
    deliveryNo: "",
    scope: "container",
    carrierName: "",
    driverName: "",
    licensePlate: "",
    phoneNumber: "",
    deliveryDate: "",
    status: container.currentStatus,
    customerCount: customers.length,
    shipmentCount: shipments.length,
    signedCount: 0,
    totalPackageCount: shipments.reduce((sum, shipment) => sum + Number(shipment.packageCount || 0), 0),
    totalVolumeM3: scope === "customer" && shipments.every((s) => s.volumeM3 == null)
      ? null : Number(shipments.reduce((sum, shipment) => sum + Number(shipment.volumeM3 || 0), 0).toFixed(3)),
    totalWeightKg: Number(shipments.reduce((sum, shipment) => sum + Number(shipment.weightKg || 0), 0).toFixed(2)),
    containerNos: [container.containerNo],
    customers,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * 注册装柜管理接口。
 */
/**
 * 建一个普通装柜（2026-12-20 从 POST /staff/loading-manifests 原样抽出来）：新建装柜和「预装柜清单确认装柜」共用。
 * 柜号查重、自动取号留在调用方；这里只管在调用方的事务里建柜、记下运输方式。
 */
export async function createLoadingContainer(
  tx: Prisma.TransactionClient,
  auth: NonNullable<HttpRequest["auth"]>,
  input: { warehouse: string; transportMode: "sea" | "land"; containerNo: string; carrierInfo?: string },
) {
  const box = await tx.container.create({
    data: {
      id: `ctr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      companyId: auth.companyId,
      containerNo: input.containerNo,
      containerType: input.warehouse === "wh_dongguan_01" ? "40HQ" : "20GP",
      warehouseId: input.warehouse,
      transportMode: input.transportMode,
      currentStatus: "LOADING",
      carrierName: input.carrierInfo?.trim() || null,
    },
  });
  await recordContainerMode(tx, auth, box);
  return box;
}

/**
 * 直接装柜时的预装清单提醒（2026-12-20 老板选 B：被预装清单占着的箱数照样能装，只提醒一句）。
 * 装完以后（事务外、只读）看这票父单还在哪些「预装中」的清单里、一共占了几箱、现在还剩几箱：
 * 剩的不够清单占的 → 说清楚那张清单确认装柜时会不够；够 → 只说一声它也排在清单里。没有就返回 null。
 */
export async function preloadReminder(companyId: string, parentShipmentId: string): Promise<string | null> {
  const [parent, rows] = await Promise.all([
    prisma.shipment.findFirst({ where: { id: parentShipmentId, companyId }, select: { trackingNo: true, packageCount: true } }),
    prisma.containerPreloadItem.findMany({
      where: { companyId, shipmentId: parentShipmentId, preload: { companyId, status: "open" } },
      select: { pieces: true, preload: { select: { preloadNo: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  if (!parent || rows.length === 0) return null;
  const reserved = rows.reduce((n, r) => n + r.pieces, 0);
  const left = parent.packageCount ?? 0;
  const lists = rows.map((r) => `${r.preload.preloadNo}（${r.pieces} 箱）`).join("、");
  return reserved > left
    ? `${parent.trackingNo}：这票货在预装清单 ${lists} 里一共排了 ${reserved} 箱，现在只剩 ${left} 箱，那张清单确认装柜时会不够，记得去调整`
    : `${parent.trackingNo}：这票货也排在预装清单 ${lists} 里（现在还剩 ${left} 箱，够）`;
}

/**
 * 往一个普通柜里装一票货（2026-12-20 从 /staff/loading-manifests/add-shipment 原样抽出来，逻辑一行没改）。
 * 原来那个接口和「预装柜清单确认装柜」都走这里 —— 锁序、拆子单、扣父单剩余、补轨迹、推进账本、扣货名单、同步父单全在这一处，
 * 别在别处另写一份装柜。必须在调用方的事务里跑（tx）；出错照原样抛（业务提示是 Error / BusinessError，数据库错原样往外抛）。
 * pieceCount 不给 = 整票（父单当前还剩的全部箱数）。
 */
export async function loadShipmentIntoContainer(
  tx: Prisma.TransactionClient,
  auth: NonNullable<HttpRequest["auth"]>,
  containerId: string,
  trackingNo: string,
  pieceCount: number | undefined,
  /**
   * 装柜记录写进去之后、查扣货名单之前调（2026-12-22 录入数不正常提醒，dsh 第 1 轮）：
   * 往柜里加一票时在这里看柜子合计超没超、要不要录入员确认 —— 要在扣货那道之前：扣货试运行的「本来会拦」日志不跟事务走，
   * 放在它后面的话，这里一抛 409 整票撤回，日志却已经写了一条「本来会拦，没拦」的假放行。
   */
  hooks?: { afterItemCreated?: (loadedVolumeM3: number) => Promise<void> },
): Promise<{ loadTrackingNo: string; isPartial: boolean; parentTrackingNo: string; holdNotice: string | null; parentShipmentId: string; loadShipmentId: string }> {
  /** 扣货名单的提示（加货补到预约派送时才有；Codex 审查第 7 条） */
  let holdNotice: string | null = null;
  /**
   * ⚠️⚠️ **锁序必须是【柜 → 运单】，而且柜子要锁完再读**（2026-08-28 补）。
   *
   * 「推进柜子状态」（containers/routes.ts ~426）是先锁柜再动运单；
   * 这条路原来只锁运单、柜子只读不锁，两边方向相反会死锁。
   *
   * 更要紧的是**读的时机**：柜子信息（当前状态、运输方式、statusDates）
   * 下面要拿来给这票新货**补历史轨迹**。锁之前读的话，
   * 「推进柜子状态」可以在读完之后提交 —— 这票货就按柜子的**旧状态**补轨迹、
   * 补出来的历史还少一截，而推进那条已经走完不会回头补，**永远是错的**。
   * 所以：先锁，再读，读到的才是被锁保护住的那份。
   */
  await tx.$queryRaw`SELECT id FROM containers WHERE id = ${containerId} FOR UPDATE`;
  const container = await tx.container.findFirst({ where: { id: containerId, companyId: auth.companyId } });
  if (!container) throw new Error("装柜任务不存在");
  /* 整柜的柜子不许再往里装货（2026-09-23 复核抓到）：
     整柜是一个客户包的一整柜，塞进来的货会跟着它一路推到「已签收」，
     柜内统计和整柜页面也会对不上。整柜的事都在「整柜管理」里做。 */
  if (container.isFcl) throw new Error("这是整柜，不能再往里装货；整柜请到「整柜管理」里处理");
  /* 「派送中 / 已签收」的柜子不许再装货（2026-10-23 安全审查 S3 复核，Codex 第 2 轮）：
     下面会按柜子走过的环节给新货补轨迹，最后一步落在「已送达 / 派送中」—— 没有派送单、也没有签收照片。
     这两步只归尾端派送按票推（推柜子也挡了）；线上停在这两步的只有 6 月以前推到「已签收」的 3 个老柜。按锁后的状态判断 */
  if (LASTMILE_ONLY_CONTAINER_STATUSES.has(container.currentStatus)) {
    throw new Error(`这个柜子已经「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」，不能再往里装货；请换一个还在路上或刚到仓的柜子`);
  }

  // 先锁再读，防并发 TOCTOU
  const shipment = await tx.shipment.findFirst({
    where: { trackingNo: trackingNo.trim(), companyId: auth.companyId },
  });
  if (!shipment) throw new Error("未找到该运单号");

  /* 先对订单拿 KEY SHARE，再锁运单（2026-10-08 模拟数据测试）：下面插子单时外键本来就要对这张订单拿 KEY SHARE，
     原来是「锁运单 → 插子单才拿订单」，跟删运单（admin/orders/delete：订单 FOR UPDATE → 运单）反着，
     两人同时操作同一张单 PostgreSQL 判死锁（实测 30 次 12 次）。提前拿，锁序就成了全系统统一的「订单 → 运单」；
     KEY SHARE 不挡改单 / 收货的 FOR NO KEY UPDATE，只跟删单排队。
     ⚠️ 整柜的单要在拿订单锁**之前**先挡掉：改 / 删整柜的锁序是「柜 → 运单 → 订单（FOR UPDATE）」，
     这里先拿订单再等运单会跟它们反着。整柜的运单都是建整柜时新插的，不会半路变成整柜，所以锁前这一道就够；下面锁后照样再判一次 */
  const fclEarly = await tx.shipmentContainerItem.findFirst({
    where: { shipmentId: shipment.id, container: { isFcl: true } },
    select: { id: true },
  });
  if (fclEarly) throw new Error(FCL_BLOCKED_MESSAGE);
  await tx.$queryRaw`SELECT id FROM orders WHERE id = ${shipment.orderId} FOR KEY SHARE`;
  await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${shipment.id} FOR UPDATE`;
  const locked = await tx.shipment.findUnique({
    where: { id: shipment.id },
    select: { trackingNo: true, currentStatus: true, packageCount: true, volumeM3: true, parentTrackingNo: true, orderId: true, batchNo: true, packageUnit: true, weightKg: true, transportMode: true, domesticTrackingNo: true, warehouseId: true, itemName: true,
      order: { select: { transportMode: true } } },
  });
  if (!locked) throw new Error("未找到该运单号");
  /* 锁前按号读到的这张单，等锁期间可能被同事改了号（2026-10-08 模拟数据测试第 2 轮，第 28 条「锁后重读」）：
     原来锁后重读不读 trackingNo，下面查子单、起子单号、写 parentTrackingNo、同步父单全用锁前那份旧号 ——
     改号先提交的话，插出一张挂在旧号 X 下面的子单（X 已经不存在），父单 Y 的件数却被扣了；之后卸柜按旧号找不到父单，件数永久丢。
     号变了就不装：员工刷新后按新号重装。下面建子单 / 扣父单用到的字段也一律用锁里读到的 locked.*，不用锁前那份 */
  if (locked.trackingNo !== shipment.trackingNo) {
    throw new Error(`这张运单刚刚被改了单号（现在是 ${locked.trackingNo}），请刷新后按新单号再装柜；本次没有装柜`);
  }
  if (locked.parentTrackingNo) throw new Error("子运单不能再次装柜，请使用父运单号");
  /* 整柜的运单不许装进别的柜（2026-09-23 复核抓到）：
     它是父单，上面那道只拦子单拦不住它；装进来会拆出子单、
     把整柜的件数方数重量扣走，客户那边的整柜就对不上了。 */
  const inFcl = await tx.shipmentContainerItem.findFirst({
    where: { shipmentId: shipment.id, container: { isFcl: true } },
    select: { id: true },
  });
  if (inFcl) throw new Error(FCL_BLOCKED_MESSAGE);
  /**
   * ⚠️ 终态运单不许再装柜（2026-08-31 补）。
   * 员工批量粘贴运单号时手滑输错一个（比如输成上个月已签收的单），
   * 原来这里照单全收：切出子单塞进柜子，客户看到的状态从「已签收」
   * 倒退回「已装柜」，已取消的废货也被算进柜子的件数方数。
   * 管理员端老装柜接口（containers/routes.ts ~857）早就有这道拦截，
   * 名单和它保持一致；用锁内重读的 currentStatus 判断（CLAUDE.md 第 28 条）。
   */
  if (isOriginTransferStatus(locked.currentStatus)) throw new Error(TRANSFER_LOCKED_MESSAGE);
  if (LOADING_TERMINAL_ZH[locked.currentStatus]) {
    throw new Error(`这张单已经「${LOADING_TERMINAL_ZH[locked.currentStatus]}」，已完结的运单不能再装柜`);
  }
  /* 2026-10-06「待入库」不许装柜：到货通知转过来、资料还没补全的货（老板定的流程是补全后转正式运单才算入库）。
     它不在流程表里，柜子推进本来就推不动它；这里是装柜这一步的闸，同样用锁内重读的状态判断。 */
  if (locked.currentStatus === "pendingInbound") {
    throw new Error("这票货还是「待入库」（资料没补全），请先到「到货通知」里补全资料、转成正式运单再装柜");
  }
  // 柜和父单已锁，拆子单、扣件数和写轨迹前强制核对。不接受前端传来的运输方式或放行标记。
  const shipmentMode = locked.transportMode ?? locked.order.transportMode;
  const modeProblem = loadingModeProblem(container.transportMode, shipmentMode);
  if (modeProblem) throw new BusinessError(locked.trackingNo + "：" + modeProblem + "，本次没有装柜", 409, "VALIDATION_ERROR");
  const totalPkg = locked?.packageCount ?? 0;
  const reqPieces = typeof pieceCount === "number" && pieceCount > 0 ? pieceCount : totalPkg;
  if (reqPieces > totalPkg) throw new Error(`装柜件数(${reqPieces})超过运单总件数(${totalPkg})`);

  /**
   * ⚠️⚠️ 这里的 vol / weight 必须是**父单当前剩下的**，不是原始总量。
   *
   * 2026-08-22 修复的 bug：分柜时件数会从父单扣掉（`packageCount - reqPieces`），
   * **但体积和重量以前从来不扣**。于是第二次分柜时算式变成
   *   childVolume = 原始总体积 × 本次件数 ÷ 剩余件数
   * 剩余件数已经变小、分子却还是整票的体积 —— 分母减了分子不减。
   *
   * 生产实测样本 GZ260801300（客户报 233 件、每件 45×43×32 = 0.06192 方）：
   *   第一次拆 212 件 → 14.427 × 212/233 = 13.127 方 ✅ 对
   *   第二次拆  21 件 → 14.427 ×  21/ 21 = 14.427 方 ❌ 应为 1.300 方
   * 21 件货被记成了整票 233 件的体积，这个数还写进了柜子的已装体积。
   * 全库核查：36 张运单多算、累计 166.474 方、涉及 20 个柜子
   *（最严重的 FFAU7779699 系统认为装 38.38 方，实际只有 9.19 方）。
   *
   * 重量同理：以前直接 `weightKg: shipment.weightKg` 把整票重量复制给每个子单。
   *
   * 修法：拆的时候父单同步扣减体积和重量，下一次分柜自然按剩余的算。
   */
  const vol = locked?.volumeM3 ? Number(locked.volumeM3) : 0;
  /* 体积没填（null）要跟「0 方」分开（2026-09-29 Codex 全系统检查）：原来一装柜，
     父单、子单都被写成 0，「还没量」和「量了是 0」从此分不清。没填的：子单也留空、父单不动；
     只有柜内记录那一列不许空，照旧记 0（柜子的已装方数本来就只能算量过的）。 */
  const volUnknown = locked?.volumeM3 == null;
  const weight = locked?.weightKg != null ? Number(locked.weightKg) : null;
  if (reqPieces === 0) throw new Error("装柜件数不能为0");

  let loadShipmentId = shipment.id;
  let loadTrackingNo = locked.trackingNo;
  // 这一票实际装进柜子的体积 —— 由下面切分子单时算出，装柜记录直接复用同一个数
  let childVolumeForItem = 0;

  // 全部走子运单，不再区分部分装/全部装
  {
    const children = await tx.shipment.findMany({
      where: { parentTrackingNo: locked.trackingNo, companyId: auth.companyId },
      select: { trackingNo: true },
      orderBy: { trackingNo: "asc" },
    });
    let nextSeq = 1;
    for (const c of children) {
      const match = c.trackingNo.match(/-(\d+)$/);
      if (match) { const n = parseInt(match[1]); if (n >= nextSeq) nextSeq = n + 1; }
    }
    const childTrackingNo = `${locked.trackingNo}-${nextSeq}`;
    // 子单 id 补随机后缀（2026-08-31）：只用毫秒时间戳的话，两个员工同一毫秒
    // 各自装柜会撞出一模一样的 id，后写的整单回滚报数据库错。
    // 写法对齐同文件的 sci_ / 运单模块拆单的 s_（shipments/routes.ts 的手工分柜路由（2026-08-31 已删，见该文件注释）当年的同款写法）。
    const childId = `s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    // 按「父单当前剩余」的比例切分；全部拆完时直接给剩余量，避免除法留下零头
    const childVolume: number = reqPieces === totalPkg
      ? Number(vol.toFixed(3))
      : Number(((vol * reqPieces) / totalPkg).toFixed(3));
    const childWeight = weight == null
      ? null
      : (reqPieces === totalPkg ? Number(weight.toFixed(2)) : Number(((weight * reqPieces) / totalPkg).toFixed(2)));

    try {
      await tx.shipment.create({
        data: {
          id: childId, companyId: auth.companyId, orderId: locked.orderId,
          trackingNo: childTrackingNo, parentTrackingNo: locked.trackingNo,
          batchNo: locked.batchNo, currentStatus: "loaded",
          packageCount: reqPieces, packageUnit: locked.packageUnit,
          weightKg: childWeight, volumeM3: volUnknown ? null : childVolume,
          transportMode: shipmentMode, domesticTrackingNo: locked.domesticTrackingNo,
          warehouseId: locked.warehouseId, itemName: locked.itemName,
        },
      });
    } catch (e: any) {
      /* 子单号被一张普通运单占着（员工手填过「X-1」这种号，建单不拦这个格式；2026-10-08 模拟数据测试第 2 轮）：
         原来撞唯一约束抛 Prisma 原错 → 外层按 500「服务器繁忙」，员工不知道是号撞了、一直重试。翻成能照做的一句 */
      if (e?.code === "P2002" && /tracking/i.test(String(e?.meta?.target ?? ""))) {
        throw new Error(`拆出来的子单号 ${childTrackingNo} 已经被另一张运单占用了，请先核对那张单（改号或删掉）再装柜；本次没有装柜`);
      }
      throw e;
    }

    // 父单同步扣减：件数、体积、重量三样一起减，缺一样下次分柜就会算错
    await tx.shipment.update({
      where: { id: shipment.id },
      data: {
        packageCount: totalPkg - reqPieces,
        ...(volUnknown ? {} : { volumeM3: Number((vol - childVolume).toFixed(3)) }),
        ...(weight == null || childWeight == null
          ? {}
          : { weightKg: Number((weight - childWeight).toFixed(2)) }),
        updatedAt: new Date(),
      },
    });

    loadShipmentId = childId;
    loadTrackingNo = childTrackingNo;
    childVolumeForItem = childVolume;
  }

  // 装柜
  const existing = await tx.shipmentContainerItem.findFirst({
    where: { containerId, shipmentId: loadShipmentId },
  });
  if (existing) throw new Error("该运单已在本柜中");

  const loadPieces = reqPieces;
  // 装柜体积直接用上面切好的子单体积 —— 同一个数不要再算第二遍，
  // 以前这里重复了一次同样的错误算式（分母是剩余件数、分子是原始体积）
  const loadVolume = childVolumeForItem;
  const itemId = `sci_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await tx.shipmentContainerItem.create({
      data: { id: itemId, containerId, shipmentId: loadShipmentId, loadedVolumeM3: loadVolume, loadedPieceCount: loadPieces },
    });
  } catch (e: any) {
    if (e?.code === "P2002") throw new Error("该运单已在本柜中");
    throw e;
  }
  if (hooks?.afterItemCreated) await hooks.afterItemCreated(loadVolume);

  // ===== 状态同步 + 随柜补记轨迹（2026-08-06）=====
  //
  // 为什么要补记：柜子经常是**事后补建**的 —— 货已经到泰国仓了，员工才在系统里
  // 建柜、把运单装进去。原来这里只写一条「当前状态」的轨迹，前面的装柜、发车、
  // 过口岸、清关在系统里对这票货从未存在过。
  // 生产实测：有轨迹的 515 票里 242 票（47%）轨迹是从半路开始的，
  // 其中 74 票直接从「泰国已到仓」起步，中国段整段空白。
  //
  // 现在：把柜子**已经走过的每一个环节**都给这票货补一条轨迹，
  // 时间尽量用柜子自己记的真实日期（封柜/开船/到港/清关放行），
  // 没有对应日期的环节在前后两个已知时间之间按比例推算，备注标明是补记。
  const now = new Date();
  const flow = flowOf(container.transportMode);
  const curIdx = flow.indexOf(container.currentStatus);

  // ⚠️ 只补**柜子真的走过**的环节，不能把流程里排在前面的都补上。
  // 实测踩过：柜子从「老挝边境已放行」直接推到「清关已放行」，跳过了「海关查验」，
  // 但补记时按流程顺序把「海关查验」也补了 —— 等于给客户编造了没发生过的事。
  // statusDates 记录的就是「真的推过的那几步」（2026-08-06 起有）。
  let recordedDates: Record<string, string> = {};
  try { recordedDates = container.statusDates ? JSON.parse(container.statusDates) : {}; } catch { recordedDates = {}; }
  const recordedSteps = flow.filter((cs) => recordedDates[cs]);

  // 「滞留 / 查验 / 延迟」这类是意外情况，没记录就绝不能凭空补
  // 名单挪到 containers/status-flow.ts 了（2026-08-10），撤销状态那边也要用同一份
  // 2026-08-13：名单改成按运输方式取，海运陆运各一份（见 status-flow.ts 的 neverGuessOf）
  const NEVER_GUESS = neverGuessOf(container.transportMode);
  const passed = recordedSteps.length > 0
    ? recordedSteps
    // 老柜子没有 statusDates（这个功能之前建的），只能按流程尽力补，但跳过意外状态
    : (curIdx >= 0 ? flow.slice(0, curIdx + 1).filter((cs) => !NEVER_GUESS.has(cs)) : ["LOADING"]);

  // 柜子身上真实记录过日期的节点，拿来当锚点。
  // statusDates 是每次推进状态时记下的实际日期（2026-08-06 加的），最准；
  // 另外几个老字段（封柜/开船/到港/清关放行）作为兜底。
  const anchor: Record<string, Date | null> = {
    LOADING: container.createdAt ?? null,
    SEALED: container.sealedAt ?? container.loadingDate ?? null,
    IN_TRANSIT: container.departureDate ?? null,
    ARRIVED: container.ata ?? null,
    CUSTOMS_CLEARED: container.customsClearedAt ?? null,
  };
  for (const [st, iso] of Object.entries(recordedDates)) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) anchor[st] = d;
  }

  type Step = { containerStatus: string; shipmentStatus: string; at: Date | null };
  const steps: Step[] = passed
    .map((cs: string) => ({ containerStatus: cs, shipmentStatus: CONTAINER_TO_SHIPMENT_STATUS[cs] ?? "", at: anchor[cs] ?? null }))
    // LOADING 不对应运单状态，跳过（2026-08-13 起 UNLOADING 已经有了，会被补记）
    .filter((s: Step) => s.shipmentStatus);
  // 柜子还在装柜中：至少给一条「已装柜」，否则这票货的轨迹会完全没有起点
  if (steps.length === 0) steps.push({ containerStatus: "SEALED", shipmentStatus: "loaded", at: container.createdAt ?? now });

  // 没有真实日期的环节：在前后两个已知时间之间按比例推算；最后一步用当前时间兜底
  const firstAt = steps.find((s) => s.at)?.at ?? container.createdAt ?? now;
  if (!steps[0]!.at) steps[0]!.at = firstAt;
  if (!steps[steps.length - 1]!.at) steps[steps.length - 1]!.at = now;
  for (let i = 0; i < steps.length; i++) {
    if (steps[i]!.at) continue;
    let prev = i - 1; while (prev >= 0 && !steps[prev]!.at) prev--;
    let next = i + 1; while (next < steps.length && !steps[next]!.at) next++;
    const a = steps[prev]?.at ?? firstAt;
    const b = steps[next]?.at ?? now;
    const span = b.getTime() - a.getTime();
    steps[i]!.at = new Date(a.getTime() + Math.round((span * (i - prev)) / (next - prev)));
  }
  // 保证严格递增，免得同一秒的几条在界面上乱序
  for (let i = 1; i < steps.length; i++) {
    if (steps[i]!.at!.getTime() <= steps[i - 1]!.at!.getTime()) {
      steps[i]!.at = new Date(steps[i - 1]!.at!.getTime() + 1000);
    }
  }

  const finalStatus = steps[steps.length - 1]!.shipmentStatus;
  /* 兜底（2026-10-23 安全审查 S3 复核，dsh 第 3 轮）：上面已按柜子当前状态挡了「派送中 / 已签收」的柜子，
     但补轨迹走的是柜子的状态时间表 —— 老数据里时间表要是记过这两步，这里照样会算出派送中 / 已送达。加货永远不许写出这两种 */
  if (finalStatus === "delivered" || finalStatus === "outForDelivery") {
    throw new Error("这个柜子的状态记录里已经到了派送 / 签收那一步，不能再往里装货；请换一个柜子，或联系管理员核对这个柜子的状态");
  }
  /* 财务系统2 扣货名单（2026-11-19 第 9 期）：柜子已经在「预约派送」，加进来的货会直接补到预约派送 = 往外放货。
     唛头在名单上就整个不装（事务一起撤），报错里写明按几点的名单；钱付了点「重新核对」后再装。 */
  if (RELEASE_STATUSES.has(finalStatus) && finance2HoldsConfig()) { // 开关 off 时一条都不多查
    const owner = await tx.order.findUnique({ where: { id: locked.orderId }, select: { clientId: true } });
    // 按员工输的那张（母运单）判断、记日志：分装时新拆的子单号会跟着事务一起撤掉，记它查不到
    holdNotice = (await assertReleasable(tx, [{
      shipmentId: shipment.id,
      trackingNo: locked.trackingNo,
      parentTrackingNo: null,
      customerMark: owner?.clientId ?? null,
    }], { entry: "往预约派送的柜子加货", operatorId: auth.userId })).notice;
  }
  await tx.shipment.update({ where: { id: loadShipmentId }, data: { currentStatus: finalStatus, updatedAt: now } });

  const partial = reqPieces < totalPkg ? `（分装 ${reqPieces}件）` : "";
  const writtenMnf: Array<{ id: string; toStatus: string }> = [];
  // 柜子已经不在装柜中、而且有推进账本（2026-09-17）：先单独写一条「装入柜子」（已装柜），后面每一步都是随柜补记、挂进账本。
  // 原来最后一步那条同时当「装入柜子」，撤销那一步时它会跟着删，撤到底这票货一条「已装柜」都不剩（对抗测试 I/J 报的）。
  // 没有账本的老柜子（上线前推的）照原来的写法：老路子撤销不删随柜补记，单独多写的补记会撤不掉、留在轨迹里跟柜子对不上。
  const pushBatches = await tx.containerPushBatch.findMany({
    where: { containerId, companyId: auth.companyId },
    orderBy: { seq: "asc" },
    select: { id: true, fromContainerStatus: true, toContainerStatus: true },
  });
  const boxAlreadyMoved = container.currentStatus !== "LOADING" && pushBatches.length > 0;
  if (boxAlreadyMoved) {
    await tx.statusLog.create({
      data: {
        id: `sl_mnf_${Date.now()}_load_${Math.random().toString(36).slice(2, 6)}`,
        companyId: auth.companyId, shipmentId: loadShipmentId,
        operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
        fromStatus: "loaded", toStatus: "loaded",
        remark: `装入柜子 ${container.containerNo}${partial}`,
        nextStop: nextStopOf("SEALED", container.transportMode),
        changedAt: new Date(firstAt.getTime() - 1000),
      },
    });
  }
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    const isLast = i === steps.length - 1 && !boxAlreadyMoved;
    const mnfLogId = `sl_mnf_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
    if (boxAlreadyMoved) writtenMnf.push({ id: mnfLogId, toStatus: s.shipmentStatus });
    await tx.statusLog.create({
      data: {
        id: mnfLogId,
        companyId: auth.companyId, shipmentId: loadShipmentId,
        operatorId: auth.userId, operatorRole: auth.role, operatorName: auth.name ?? "",
        fromStatus: i === 0 ? "loaded" : steps[i - 1]!.shipmentStatus,
        toStatus: s.shipmentStatus,
        // 最后一条是真的「刚装进柜子」，前面几条是随柜补上的，要标清楚别让人以为是实时记录
        remark: isLast
          ? `装入柜子 ${container.containerNo}${partial}`
          : `${CONTAINER_STATUS_LABEL[s.containerStatus] ?? s.containerStatus}（随柜 ${container.containerNo} 补记）`,
        // 默认下一站要按柜子的运输方式取，否则海运柜补出来的轨迹会写成
        // 陆运的「广西凭祥出口」（2026-08-10 修，同一个病根三处都有）
        nextStop: nextStopOf(s.containerStatus, container.transportMode),
        changedAt: s.at!,
      },
    });
  }
  const syncStatus = finalStatus;

  /**
   * 2026-09-17（推进账本）：柜子已经推过的，把这票后装进来的货记进每一笔推进账本，撤销时它也跟着退。
   * 状态从「第一笔账之前柜子的状态」开始按每一笔柜子状态顺下去；每一步的随柜补记挂上，撤销那一步时一起删。
   * 「装入柜子」单独一条（上面 boxAlreadyMoved 那段），不挂任何一笔 —— 撤到底它也留着，货确实装进过这个柜。
   */
  {
    const batches = pushBatches;
    if (batches.length > 0) {
      const used = new Set<string>();
      // 起点：第一笔账之前柜子是什么状态，货就是什么状态（上线前已经在路上的柜子不能一律当「已装柜」）
      let prevSt = CONTAINER_TO_SHIPMENT_STATUS[batches[0]!.fromContainerStatus] ?? "loaded";
      const entryRows: Array<Record<string, unknown>> = [];
      const stamp = Date.now();
      for (const b of batches) {
        const to = CONTAINER_TO_SHIPMENT_STATUS[b.toContainerStatus] ?? prevSt;
        const rec = writtenMnf.find((w) => w.toStatus === to && !used.has(w.id));
        if (rec) used.add(rec.id);
        const attach = rec ? rec.id : null;
        entryRows.push({
          id: `cpe_${stamp}_${String(entryRows.length).padStart(5, "0")}_${Math.random().toString(36).slice(2, 6)}`,
          companyId: auth.companyId,
          batchId: b.id,
          shipmentId: loadShipmentId,
          fromStatus: prevSt,
          toStatus: to,
          statusLogId: attach,
          kind: "late_add",
        });
        prevSt = to;
      }
      await tx.containerPushEntry.createMany({ data: entryRows as any });
    }
  }

  // 同步父运单状态（2026-08-22 改成统一推算）
  //
  // ⚠️ 原来这里是「把父单直接写成本次子单的状态」，不看其它子单走到哪 ——
  // 分柜后另一票子货还在更早的环节时，父单会被推快。
  // 现在交给 syncParentStatusFromChildren：父单自己还有货就不动它，
  // 货全在子单上时按**最慢的子单**推算。
  if (loadShipmentId !== shipment.id) {
    await syncParentStatusFromChildren(tx, locked.trackingNo, auth.companyId);
  }

  return { loadTrackingNo, isPartial: reqPieces < totalPkg, parentTrackingNo: locked.trackingNo, holdNotice, parentShipmentId: shipment.id, loadShipmentId };
}

export function registerLoadingManifestRoutes(app: MinimalHttpApp): void {
  // 装柜任务列表
  app.get("/staff/loading-manifests", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const keyword = (req.query.query ?? "").trim();
    const trackingNo = (req.query.trackingNo ?? "").trim();
    const status = (req.query.status ?? "").trim();
    const transportMode = (req.query.transportMode ?? "").trim();
    const where: any = { companyId: auth.companyId };
    if (keyword) where.containerNo = { contains: keyword, mode: "insensitive" };
    if (status && status !== "ALL") where.currentStatus = status;
    // 运输方式筛选。"none" = 只看还没标运输方式的老柜子（方便员工把 9 个判不出来的补齐）
    if (transportMode === "sea" || transportMode === "land") where.transportMode = transportMode;
    else if (transportMode === "none") where.transportMode = null;
    // 按运单号过滤：查找包含该运单号的柜子
    if (trackingNo) {
      const matchingItems = await prisma.shipmentContainerItem.findMany({
        where: { shipment: { trackingNo: { contains: trackingNo, mode: "insensitive" } } },
        select: { containerId: true },
      });
      where.id = { in: [...new Set(matchingItems.map(i => i.containerId))] };
    }
    const list = await prisma.container.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: { items: { select: { id: true } } },
    });
    ok(res, {
      items: list.map((c) => ({
        id: c.id,
        manifestNo: c.containerNo,
        warehouse: c.warehouseId ?? "未知",
        status: c.currentStatus ?? "LOADING",
        transportMode: c.transportMode ?? null,
        /* 是不是整柜（2026-09-24 复核抓到）：员工要在这一页给整柜推状态，
           但整柜跟拼柜长得一模一样，只能靠记柜号 —— 点「加货/卸货/删柜/改运输方式」
           才被后端弹回来。列表上给个标记，顺手把那几个按钮禁掉。 */
        isFcl: c.isFcl === true,
        carrierInfo: c.carrierName ?? null,
        sealedAt: c.sealedAt?.toISOString() ?? null,
        totalBills: c.items.length,
        createdAt: c.createdAt.toISOString(),
      })),
    });
  });

  // 新建装柜任务
  app.post("/staff/loading-manifests", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { warehouse?: string; carrierInfo?: string; containerNo?: string; transportMode?: string };
    if (!body.warehouse) { fail(res, 400, "BAD_REQUEST", "仓库参数无效"); return; }
    // 2026-08-05：新建时必须说清楚这是海运柜还是陆运柜。
    // 老柜子允许为空（迁移里判不出来的留了 null），但新建的不再放行。
    const transportMode = typeof body.transportMode === "string" ? body.transportMode.trim() : "";
    if (transportMode !== "sea" && transportMode !== "land") {
      fail(res, 400, "BAD_REQUEST", "请选择运输方式：海运或陆运");
      return;
    }
    const manualNo = body.containerNo?.trim() || "";
    /* 自动取号是「查最大 + 1 → 插」，两个员工同时点「新建装柜」会取到同一个号，后到的撞唯一约束 500（2026-10-08 模拟数据测试）。
       自动取的号撞了就重新取号再插（最多 5 次）；员工自己填的号撞了说「已存在」 */
    for (let attempt = 0; ; attempt++) {
      const containerNo = manualNo || await issueManifestNo(new Date());
      // 查重
      const existed = await prisma.container.findUnique({ where: { containerNo }, select: { id: true } });
      if (existed) {
        if (!manualNo && attempt < 5) continue;
        fail(res, 409, "VALIDATION_ERROR", `柜号 ${containerNo} 已存在`);
        return;
      }
      try {
        const container = await prisma.$transaction((tx) => createLoadingContainer(tx, auth, {
          warehouse: body.warehouse!, transportMode, containerNo, carrierInfo: body.carrierInfo,
        }));
        ok(res, { message: "装柜任务已创建", manifest: { id: container.id, manifestNo: container.containerNo } });
        return;
      } catch (e) {
        if (!isUniqueClash(e)) throw e;
        if (!manualNo && attempt < 5) continue;
        fail(res, 409, "VALIDATION_ERROR", `柜号 ${containerNo} 已存在（刚刚被别人建了），请刷新后再看`);
        return;
      }
    }
  });

  /**
   * 改柜子的运输方式（2026-08-06）。
   *
   * 为什么要有这个：运输方式原来只能在新建时选，线上还有 9 个老柜子是「未标注」
   * （5 个海陆混装 + 4 个空柜，迁移时判不出来故意留空的），界面上没地方补。
   * 而状态流程是按运输方式分的 —— 不补上运输方式，这些柜子就只能按海运走。
   *
   * ⚠️ 只有当柜子**当前的状态在目标流程里也存在**时才允许改，
   * 否则会出现「柜子停在『已到港』却被改成陆运」这种走不下去的死局（陆运没有到港）。
   */
  app.post("/staff/loading-manifests/transport-mode", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { id?: string; transportMode?: string };
    const id = body.id?.trim();
    const mode = typeof body.transportMode === "string" ? body.transportMode.trim() : "";
    if (!id) { fail(res, 400, "BAD_REQUEST", "id is required"); return; }
    if (mode !== "sea" && mode !== "land") {
      fail(res, 400, "BAD_REQUEST", "请选择运输方式：海运或陆运");
      return;
    }
    const container = await prisma.container.findFirst({
      where: { id, companyId: auth.companyId },
      select: { id: true, containerNo: true, currentStatus: true, transportMode: true, isFcl: true },
    });
    if (!container) { fail(res, 404, "NOT_FOUND", "柜子不存在"); return; }
    /* 整柜不许在这里改运输方式（2026-09-23 第 2 轮复核抓到）。
       下面那道闸只拦「柜子已经走到对方流程独有的状态」，而整柜的起点「已封柜」
       是**海陆共有**的，正好从缝里漏过去：柜子改成陆运了，这票货的订单和运单
       还记着海运 —— 柜子按陆运推、客户的轨迹按运单的运输方式显示，两套流程就串了。
       整柜要改运输方式得在「整柜管理」里连运单一起改。 */
    if (container.isFcl) { fail(res, 400, "VALIDATION_ERROR", FCL_BLOCKED_MESSAGE); return; }
    // 没改（选的跟现在一样）：什么都不做。线上有陆运老柜子的货轨迹里带着早年按海运推的「已开船」，
    // 下面「走过对方流程独有步骤」那道闸会把这种原样保存也拦掉
    if (container.transportMode === mode) {
      ok(res, { id: container.id, containerNo: container.containerNo, transportMode: mode });
      return;
    }
    // 两条流程共有的状态才允许切换；陆运/海运专属状态上不许改
    // ⚠️ 2026-08-13 跟着流程改了两处归属：
    //    CUSTOMS（清关中）陆运也有了 → 从 SEA_ONLY 拿掉
    //    EXPORT_CLEARED（出口已放行）海运也有了 → 从 LAND_ONLY 拿掉
    //    CUSTOMS_INSPECT_CN / INSPECT_CLEARED_CN 两条流程都有 → 两边都不放
    const SEA_ONLY = [
      "HOLD_LOADING", "DELAY_DEPARTED", "ETA_UPDATED", "PORT_CLOSED", "BERTHED",
      "IN_TRANSIT", "DELAY_IN_TRANSIT", "ARRIVED",
      "CUSTOMS_INSPECT_TH", "INSPECT_CLEARED_TH", "DELIVERY_BOOKED",
    ];
    const LAND_ONLY = ["AT_PORT_CN", "IN_VIETNAM", "LAOS_CLEARED", "BORDER_DELAY", "CUSTOMS_INSPECT"];
    const blocked = mode === "land" ? SEA_ONLY : LAND_ONLY;
    if ((container.transportMode || mode !== "sea") && blocked.includes(container.currentStatus)) {
      fail(
        res,
        400,
        "VALIDATION_ERROR",
        `这个柜子已经走到「${CONTAINER_STATUS_LABEL[container.currentStatus] ?? container.currentStatus}」了，` +
        `${mode === "land" ? "陆运" : "海运"}流程里没有这一步，不能改。要改就得先把柜子退回装柜中重来。`,
      );
      return;
    }

    /**
     * ⚠️ 上面那道「这个状态不许改运输方式」是**事务外**读的（2026-08-29 补）。
     * 另一个人正好在这一刻把柜推到「已开船」，这边照样把它改成陆运 ——
     * 柜子就落在一个陆运流程里根本不存在的状态上，后面推进和撤销全乱。
     * 现在跟推进柜子状态走同一把锁（containers 那一行），锁完拿新状态再判一次。
     */
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM containers WHERE id = ${container.id} FOR UPDATE`;
      const fresh = await tx.container.findUnique({
        where: { id: container.id },
        select: { currentStatus: true, transportMode: true, statusDates: true, departureDate: true, ata: true },
      });
      if (!fresh) throw new BusinessError("装柜任务不存在", 404, "NOT_FOUND");
      if (fresh.transportMode !== container.transportMode) {
        throw new BusinessError("柜子运输方式已被修改，请刷新后重试", 409, "VALIDATION_ERROR");
      }
      const saveMode = async () => {
        const updated = await tx.container.update({ where: { id: container.id }, data: { transportMode: mode } });
        await recordContainerMode(tx, auth, updated, fresh.transportMode);
      };
      // 旧柜补标海运不切换流程，但同样要锁柜并核对实际货物。
      if (!fresh.transportMode && mode === "sea") {
        await assertCargoMode(tx, auth.companyId, await loadCargoModes(tx, auth.companyId, container.id), mode);
        return saveMode();
      }
      if (blocked.includes(fresh.currentStatus)) {
        throw new BusinessError(
          `这个柜刚刚被推到「${CONTAINER_STATUS_LABEL[fresh.currentStatus] ?? fresh.currentStatus}」了，` +
            `${mode === "land" ? "陆运" : "海运"}流程里没有这一步，运输方式没有改，请刷新后再看`,
        );
      }
      /**
       * 2026-09-17（Codex 第三批 P1-1）：光看当前状态不够，还要看柜子**走过的**步骤。
       * 海运柜走过「运输中」「已到港」、停在两边都有的「清关中」时改成陆运，撤销会把柜子退回陆运流程里没有的「已到港」，
       * 后装进来的货按陆运补轨迹、却按推进账本里的海运步骤跟着退，货的状态和客户看到的轨迹就对不上了。
       * 走过的步骤看两处：时间表（真推过的步骤，撤销会删掉）和推进账本每一笔的前后状态。撤回到这些步骤之前就能改。
       */
      let walkedDates: Record<string, string> = {};
      try { walkedDates = fresh.statusDates ? JSON.parse(fresh.statusDates) : {}; } catch { walkedDates = {}; }
      const batches = await tx.containerPushBatch.findMany({
        where: { containerId: container.id, companyId: auth.companyId },
        select: { fromContainerStatus: true, toContainerStatus: true },
      });
      const walked = new Set<string>([
        ...Object.keys(walkedDates),
        ...batches.flatMap((b: { fromContainerStatus: string; toContainerStatus: string }) => [b.fromContainerStatus, b.toContainerStatus]),
      ]);
      /**
       * 上线前推的老柜子没有时间表、也没有账本（Codex 第三批第 2 轮 P1），再看开船 / 到港日期：
       * 这两个日期是柜子自己身上的，只有推「运输中」「已到港」时才写（新建柜子的接口页面没在用）。
       * 「对方流程独有」按两条真流程算，不用上面手抄的名单。
       *
       * ⚠️ 不看柜里货的推进轨迹（sl_ctn_）：那种记录上没记是哪个柜推的，货从别的柜挪进来会带着别的柜的记录，
       * 按时间先后猜归属两头都会错（Codex 第三批第 3、4 轮）。老柜子只剩这种证据时，改运输方式放行，
       * 撤销那一刻再核对柜子和货会不会退进两条流程（containers/routes.ts 的 crossFlowUndoMessage），对不上就不撤。
       */
      // ⚠️ 只在柜子**现在已经走到那一步或更后面**时才算数（Opus 第 6 轮复核报的）：
      // 老柜子撤销时如果找不到这次推进的时间，开船 / 到港日期不会被清掉，柜子明明已经退回「已封柜」，
      // 日期还留着，改陆运就被永远拦住。日期对应的是海运流程里的步骤，所以按海运流程比。
      const seaFlow = flowOf("sea");
      const walkedPast = (st: string): boolean => {
        const a = seaFlow.indexOf(st);
        const b = seaFlow.indexOf(fresh.currentStatus);
        return a >= 0 && b >= 0 && b >= a;
      };
      if (fresh.departureDate && walkedPast("IN_TRANSIT")) walked.add("IN_TRANSIT");
      if (fresh.ata && walkedPast("ARRIVED")) walked.add("ARRIVED");
      const targetFlow = flowOf(mode);
      const otherOnly = flowOf(mode === "land" ? "sea" : "land").filter((st) => !targetFlow.includes(st));
      const walkedBlocked = [...new Set([...blocked, ...otherOnly])].filter((st) => walked.has(st));
      if (walkedBlocked.length > 0) {
        throw new BusinessError(
          `这个柜子走过${walkedBlocked.map((st) => `「${CONTAINER_STATUS_LABEL[st] ?? st}」`).join("")}，` +
            `${mode === "land" ? "陆运" : "海运"}流程里没有这些步骤，改了以后撤销会退到对不上的状态，运输方式没有改。` +
            `要改请先在装柜管理把柜子撤销回这些步骤之前。`,
        );
      }
      /**
       * 柜里的货**现在**停在另一种运输方式才有的状态上（Codex 第三批第 5 轮：海运柜撤销后一票货退回「已到港」、柜子回到已封柜），
       * 改了以后柜子和货就在两条流程里。看的是货现在的状态，不是历史记录，不存在「记录是哪个柜的」判不准的问题。
       * 锁在柜子这一行上，推进、撤销、装柜都拿这把锁，读到的是它们提交以后的状态。退回 / 取消 / 异常两条流程都没有，不算。
       */
      const targetShipFlow: readonly string[] = mode === "land" ? SHIP_FLOW_LAND : SHIP_FLOW;
      const otherShipFlow: readonly string[] = mode === "land" ? SHIP_FLOW : SHIP_FLOW_LAND;
      const cargo = await loadCargoModes(tx, auth.companyId, container.id);
      const stuck = cargo.map(it => it.shipment)
        .filter(sp => otherShipFlow.includes(sp.currentStatus) && !targetShipFlow.includes(sp.currentStatus));
      if (stuck.length > 0) {
        // 话里写对外显示的号（2026-12-30 没分柜不显示 -1 第二批），跟装柜管理页面上一样；接下来就是报错回滚
        const shown = await displayNosForMessage(tx, auth.companyId, stuck.slice(0, 3));
        const sample = stuck.slice(0, 3).map((sp: { trackingNo: string; currentStatus: string }) => `${displayNoOr(shown, sp.trackingNo)}「${SHIPMENT_STATUS_ZH[sp.currentStatus] ?? sp.currentStatus}」`).join("、");
        throw new BusinessError(
          `柜里 ${stuck.length} 票货现在的状态是${mode === "land" ? "海运" : "陆运"}才有的（${sample}${stuck.length > 3 ? " 等" : ""}），` +
            `改成${mode === "land" ? "陆运" : "海运"}以后柜子和货对不上，运输方式没有改。`,
        );
      }
      await assertCargoMode(tx, auth.companyId, cargo, mode);
      return saveMode();
    });
    ok(res, { id: container.id, containerNo: container.containerNo, transportMode: mode });
  });

  /**
   * 「哪票运单装在哪个柜」一次查出来（2026-10-05）。装柜页「可选运单」那张表要标「已装 → 柜号」，
   * 原来是先拉全部柜子、再把每个柜的详情挨个拉一遍（线上 353 个柜 = 353 个请求，打开一次页面就这么多），
   * 加了实时更新以后别人一改它还要重算，Codex 复查点名。结果跟原来那套一样：
   * 同一票在好几个柜里时，原来是按「新柜在前」挨个覆盖、最后留下的是**最早建的那个柜**，这里照样取最早的。
   */
  app.get("/staff/loading-manifests/shipment-map", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    /* 2026-10-14 全系统审查：装柜一律切出子单，这里的键全是子单 id；页面「可选运单」只有父单，
       原来按父单 id 对不上，「已装柜(柜号)」和父单下面那行已装子单从来不显示。现在把子单号、属于哪张父单、几件一起给，
       页面按父单号归拢。 */
    /* 装柜记录和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）：分两次读、中间正好有人卸了重装，会拿新子单的家底换老记录的号 */
    const { oldest, families } = await readSnapshot(async (tx) => {
      const rows = await tx.shipmentContainerItem.findMany({
        where: { container: { companyId: auth.companyId } },
        select: {
          shipmentId: true,
          container: { select: { containerNo: true, createdAt: true } },
          shipment: { select: { trackingNo: true, parentTrackingNo: true, packageCount: true, orderId: true } },
        },
      });
      type MapRow = { manifestNo: string; createdAt: number; trackingNo: string; parentTrackingNo: string | null; packageCount: number | null; orderId: string | null };
      const oldest = new Map<string, MapRow>();
      for (const r of rows) {
        const at = r.container.createdAt.getTime();
        const cur = oldest.get(r.shipmentId);
        if (!cur || at < cur.createdAt) {
          oldest.set(r.shipmentId, {
            manifestNo: r.container.containerNo, createdAt: at,
            trackingNo: r.shipment.trackingNo, parentTrackingNo: r.shipment.parentTrackingNo, packageCount: r.shipment.packageCount,
            orderId: r.shipment.orderId,
          });
        }
      }
      /* 没分柜不显示 -1（2026-12-30 第二批）：每条带
         ① displayTrackingNo 对外显示的号 —— 页面「可选运单」原单下面那行，没分柜的写「整票已装」，真分柜的照旧写子单号；
         ② familyParentTrackingNo 核过的原单号 —— 跟原单同一张订单才给（Codex 审查第 1 轮：页面按它把子单归到原单下面、按子单号搜原单，
            挂错订单的脏子单不能被归到别人的原单下面）。parentTrackingNo 照旧原样给。
         只给人看、只用来搜；页面认柜子、认「已在本柜」照旧按 shipmentId */
      const families = await loadDisplayFamilies(tx, auth.companyId, [...oldest.values()].map((v) => v.parentTrackingNo));
      return { oldest, families };
    });
    ok(res, {
      items: [...oldest].map(([shipmentId, v]) => {
        const family = v.parentTrackingNo ? families.get(v.parentTrackingNo) : undefined;
        return {
          shipmentId, manifestNo: v.manifestNo, trackingNo: v.trackingNo, parentTrackingNo: v.parentTrackingNo, packageCount: v.packageCount,
          displayTrackingNo: displayNoFrom(families, v),
          familyParentTrackingNo: v.parentTrackingNo && family?.parentOrderId && family.parentOrderId === v.orderId ? v.parentTrackingNo : null,
        };
      }),
    });
  });

  // 装柜详情
  app.get("/staff/loading-manifests/detail", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) { fail(res, 400, "BAD_REQUEST", "id is required"); return; }
    /* 柜里的装柜记录和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）：家底见下面 familyParentOf 那一段的说明 */
    const { container, families } = await readSnapshot(async (tx) => {
      const container = await tx.container.findFirst({
        where: { id, companyId: auth.companyId },
        include: {
          items: {
            orderBy: { createdAt: "asc" },
            include: {
              shipment: {
                select: {
                  id: true, trackingNo: true, batchNo: true, currentStatus: true, parentTrackingNo: true, orderId: true,
                  weightKg: true, volumeM3: true, packageCount: true, packageUnit: true,
                  transportMode: true, domesticTrackingNo: true,
                  order: {
                    select: {
                      itemName: true, clientId: true, productQuantity: true, cargoType: true, transportMode: true,
                      // 柜内货物那一行的品名要把全部产品名带出来（2026-09-10 老板点的）；order.itemName 只存了第一个
                      products: { orderBy: { sortOrder: "asc" }, select: { itemName: true, sortOrder: true } },
                    },
                  },
                },
              },
            },
          },
        },
      });
      const families = container ? await loadDisplayFamilies(tx, auth.companyId, container.items.map((item) => item.shipment?.parentTrackingNo)) : new Map();
      return { container, families };
    });
    if (!container) { fail(res, 404, "NOT_FOUND", "装柜任务不存在"); return; }
    /* 当前这一步是什么时候推的（2026-10-14）：推下一步时员工可以改时间，填得比这一步还早，客户轨迹会倒着排
       （线上有 12 次），页面拿它先提醒一句。statusDates 是每次推进记的时间（撤销会还原）；老柜子没有就给 null，页面不提醒 */
    let statusChangedAt: string | null = null;
    try {
      const dates = container.statusDates ? JSON.parse(container.statusDates) as Record<string, unknown> : {};
      const at = dates[container.currentStatus ?? ""];
      statusChangedAt = typeof at === "string" && !Number.isNaN(Date.parse(at)) ? new Date(at).toISOString() : null;
    } catch { statusChangedAt = null; }
    /* 没分柜不显示 -1（2026-12-30 第二批）：柜里每票带对外显示的号（没分柜的子单是原单号，跟箱子标签一样），
       和核过的原单号 familyParentTrackingNo（跟原单同一张订单才给，页面「← 原单号」只写它，Codex 审查第 1 轮）。
       只给人看：卸柜认 itemId、「已在本柜」认 shipmentId，都不靠单号 */
    const familyParentOf = (shipment: { parentTrackingNo: string | null; orderId: string | null }) => {
      const family = shipment.parentTrackingNo ? families.get(shipment.parentTrackingNo) : undefined;
      return shipment.parentTrackingNo && family?.parentOrderId && family.parentOrderId === shipment.orderId ? shipment.parentTrackingNo : null;
    };
    ok(res, {
      id: container.id,
      manifestNo: container.containerNo,
      cargoRevision: cargoRevision(container.items),
      warehouse: container.warehouseId,
      status: container.currentStatus ?? "LOADING",
      statusChangedAt,
      transportMode: container.transportMode ?? null,
      /* 整柜标记（2026-09-28 审查报告）：装柜页详情里「删柜 / 改运输方式」禁用、「整柜请到整柜管理处理」提示
         全看 detail.isFcl，但这里原来不返回它 —— 前端拿到 undefined，整柜在详情里照样能点删柜、改运输方式 */
      isFcl: container.isFcl === true,
      carrierInfo: container.carrierName ?? null,
      sealedAt: container.sealedAt?.toISOString() ?? null,
      bills: container.items.map((item) => ({
        id: item.id,
        shipmentId: item.shipmentId,
        trackingNo: item.shipment?.trackingNo ?? null,
        displayTrackingNo: item.shipment ? displayNoFrom(families, item.shipment) : null,
        familyParentTrackingNo: item.shipment ? familyParentOf(item.shipment) : null,
        batchNo: item.shipment?.batchNo ?? null,
        itemName: productNamesLabel(item.shipment?.order?.products, item.shipment?.order?.itemName) || null,
        clientId: item.shipment?.order?.clientId ?? null,
        productQuantity: item.shipment?.order?.productQuantity ?? null,
        cargoType: item.shipment?.order?.cargoType ?? null,
        packageCount: item.shipment?.packageCount ?? null,
        transportMode: item.shipment?.transportMode ?? item.shipment?.order?.transportMode ?? null,
        currentStatus: item.shipment?.currentStatus ?? null,
        parentTrackingNo: item.shipment?.parentTrackingNo ?? null,
        loadedPieces: item.loadedPieceCount,
        loadedVolume: Number(item.loadedVolumeM3),
      })),
    });
  });

  /**
   * 给尾端拆柜仓的整柜派送清单数据。
   *
   * 入口放在装柜管理，所以唯一主键就是 Container.id：不生成 WD，也不读取司机/车辆。
   * 一票装柜记录给一条，严格使用该柜实际装入的件数和方数，避免分柜子单被按原订单重复计算；
   * 整张订单都装在这一票里时带上产品行，Excel 里按产品一行一行列出（2026-10-07）。
   */
  app.get("/staff/loading-manifests/export-data", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) { fail(res, 400, "BAD_REQUEST", "id is required"); return; }

    /* 柜里的装柜记录和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）：这张清单要打印出去交给拆柜仓，
       分两次读、中间正好有人卸了重装，只装了一部分的那票会被印成整票的原单号 */
    const { container, displayNos } = await readSnapshot(async (tx) => {
      const container = await loadContainerForExport(id, auth.companyId, undefined, tx);
      const displayNos = container ? await loadDisplayTrackingNos(tx, auth.companyId, container.items.map((item) => item.shipment)) : new Map<string, string>();
      return { container, displayNos };
    });
    if (!container) { fail(res, 404, "NOT_FOUND", "装柜任务不存在"); return; }
    if (container.items.length === 0) { fail(res, 400, "VALIDATION_ERROR", "空柜没有可导出的货物"); return; }

    /* 清单「运单号」那一格写对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：没分柜的子单写原单号，跟箱子标签对得上。
       合并格子、去重、算「总票数」照旧认 trackingNo（前端 exportDispatchWorkbooks.ts）。拆派仓那边收到的号不动 */
    const base = buildContainerExportPayload(container, container.items);
    ok(res, {
      ...base,
      customers: base.customers.map((customer) => ({
        ...customer,
        shipments: customer.shipments.map((shipment) => ({
          ...shipment,
          displayTrackingNo: displayNos.get(String(shipment.trackingNo)) ?? shipment.trackingNo,
        })),
      })),
    });
  });

  /**
   * 按客户导出派送单（2026-12-14 老板「要」「确认没问题就改」）：装柜管理里一个柜、一个客户，
   * 给前端用尾端派送「导出该客户派送单」同一个模板（customer-receipt-template）生成表。
   *
   * 为什么：每个客户一份的派送单原来只有尾端派送建了派送单（WD）才能导，而尾端派送只收已到泰国仓的货 ——
   * 客服想在货到仓、派送之前先准备，只能先把柜子推到「已到仓」，客户轨迹跟着变。
   *
   * 只读：不改货的状态、不写轨迹、不建派送单；柜子什么状态都能导。
   * 件数、方数、重量按本柜实际装入量，方数未知留空；收货人逐票回退到客户默认地址，不退到客户名字。
   * 这张单是给客户签字的：柜号一个不给（containerNo / containerNos 置空、仓库航线也不给），
   * 备注里按公司柜号清单抹掉手写柜号（含分段写法）；
   * 派送日期、司机、车牌、电话留空 —— 这时还没定，现场手写，或货到仓后在尾端派送建派送单再导正式的。
   */
  app.get("/staff/loading-manifests/customer-export-data", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    const clientId = req.query.clientId?.trim();
    if (!id || !clientId) { fail(res, 400, "BAD_REQUEST", "id 和 clientId 为必填"); return; }
    if (clientId === NO_CLIENT_MARK) { fail(res, 400, "VALIDATION_ERROR", "这些货没有唛头，不能按客户导出"); return; }

    /* 柜里的装柜记录和家底在同一个时刻读（只读快照，2026-12-30 第二批 Codex 审查第 3 轮）：签收单要交到客户手上，原因同整柜派送清单 */
    const { container, items, displayNos } = await readSnapshot(async (tx) => {
      const container = await loadContainerForExport(id, auth.companyId, clientId, tx);
      // 关联查询可能分多次读取。按返回的订单再核一次，避免其间改唛头后发错客户。
      const items = container ? container.items.filter((item) => item.shipment.order?.clientId === clientId) : [];
      const displayNos = items.length > 0 ? await loadDisplayTrackingNos(tx, auth.companyId, items.map((item) => item.shipment)) : new Map<string, string>();
      return { container, items, displayNos };
    });
    if (!container) { fail(res, 404, "NOT_FOUND", "装柜任务不存在"); return; }
    if (items.length === 0) { fail(res, 404, "NOT_FOUND", "这个柜里没有这个客户的货"); return; }

    const base = buildContainerExportPayload(container, items, "customer");
    const maskContainerNos = await companyContainerNosForMasking(auth.companyId, [clientId], [container.containerNo]);
    // 签收单「单号」那一格写对外显示的号（2026-12-26）：没分柜的子单写原单号，跟箱子标签、客户手上的号一样（上面快照里算好的）
    const customers = base.customers.map((customer) => ({
      ...customer,
      shipments: customer.shipments.map((shipment) => ({
        ...shipment,
        displayTrackingNo: displayNos.get(String(shipment.trackingNo)) ?? shipment.trackingNo,
        remark: sanitizeReceiptRemark(String(shipment.remark ?? ""), maskContainerNos),
        containerNos: [],
      })),
    }));
    ok(res, {
      ...base,
      containerId: "",
      containerNo: "",
      containerType: "",
      origin: "",
      destination: "",
      carrierInfo: "",
      deliveryNo: "",
      scope: "customer",
      carrierName: "",
      driverName: "",
      licensePlate: "",
      phoneNumber: "",
      deliveryDate: "",
      status: "",
      signedCount: 0,
      containerNos: [],
      customers,
    });
  });

  // 封柜
  app.post("/staff/loading-manifests/seal", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const id = req.query.id?.trim();
    if (!id) { fail(res, 400, "BAD_REQUEST", "id is required"); return; }
    const container = await prisma.container.findFirst({ where: { id, companyId: auth.companyId } });
    if (!container) { fail(res, 404, "NOT_FOUND", "装柜任务不存在"); return; }
    /**
     * ⚠️ 2026-08-28 补：封柜原来**没有事务、没有锁** ——
     * 上面那道「已封柜/已运输/已到达就拦住」读的是事务外的快照，
     * 另一个人正好在这一刻把柜推到「已开船」，这边照样把它改回 SEALED，
     * 柜子状态直接倒退，而轨迹里已经写了开船。
     * 现在跟推进柜子状态走同一把锁（containers 那一行），先锁再重查。
     */
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM containers WHERE id = ${id} FOR UPDATE`;
      const fresh = await tx.container.findUnique({ where: { id }, select: { currentStatus: true, transportMode: true, isFcl: true } });
      if (!fresh) throw new BusinessError("装柜任务不存在", 404, "NOT_FOUND");
      /**
       * ⚠️ 用**白名单**：只有还在装柜中的柜子能封（2026-08-29 修）。
       * 上一版是黑名单，只拦 SEALED / IN_TRANSIT / ARRIVED ——
       * 已经到「清关放行」「入泰仓」「已签收」的柜子照样能被写回 SEALED，
       * 状态直接倒退，而轨迹里早就写了后面那些环节。
       * 柜子的状态流程有十几档，黑名单永远补不全；白名单只有一档，加新状态也不会漏。
       */
      if (fresh.currentStatus !== "LOADING") {
        throw new BusinessError(
          `这个柜现在是「${CONTAINER_STATUS_LABEL[fresh.currentStatus] ?? fresh.currentStatus}」，只有装柜中的柜子能封柜，本次操作没有执行`,
        );
      }
      if (!fresh.isFcl) await assertCargoMode(tx, auth.companyId, await loadCargoModes(tx, auth.companyId, id), fresh.transportMode);
      return tx.container.update({
        where: { id },
        data: { currentStatus: "SEALED", sealedAt: new Date() },
      });
    });
    ok(res, { message: "封柜成功", manifest: { id: updated.id, status: updated.currentStatus } });
  });

  // 添加运单到装柜（通过运单号 trackingNo，可选 pieceCount 按件数分装）
  app.post("/staff/loading-manifests/add-shipment", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const containerId = req.query.id?.trim();
    if (!containerId) { fail(res, 400, "BAD_REQUEST", "container id is required"); return; }
    const body = (req.body ?? {}) as { trackingNo?: string; pieceCount?: number; sanityAck?: unknown };
    // 运单号不是文字（比如传了个数字）原来 .trim 直接 500（2026-09-29 实跑发现）
    if (typeof body.trackingNo !== "string" || !body.trackingNo.trim()) { fail(res, 400, "BAD_REQUEST", "运单号不能为空"); return; }
    /**
     * 装柜件数必须是正整数（2026-08-31 收尾补）。
     * 原来只判 typeof === "number" && > 0，填 2.5 能一路穿进事务：
     * 子单 packageCount 和柜内 loadedPieceCount 在 schema 里都是 Int，
     * 写库那一刻才炸 500，员工只看到「服务器繁忙」——正是 int-guard 点名要拦的那类。
     * pieceCount 可以不填（不填走整票），所以 undefined 要先放过。
     */
    if (body.pieceCount !== undefined) {
      const pieceErr = requirePositiveInt(body.pieceCount, "装柜件数");
      if (pieceErr) { fail(res, 400, "VALIDATION_ERROR", pieceErr); return; }
    }

    /** 扣货名单的提示（加货补到预约派送时才有；Codex 审查第 7 条） */
    let holdNotice: string | null = null;
    try {
      const result = await prisma.$transaction((tx) => loadShipmentIntoContainer(tx, auth, containerId, body.trackingNo!, body.pieceCount, {
        /* 柜子合计超 85 方就提醒（2026-12-22 老板，core/data-sanity.ts）：装柜记录一写进去就看合计（在扣货名单那道之前，理由见 hooks 注释），
           要确认没带对 sanityAck 就抛 409（下面 catch 原样往外扔），整个回滚、这票没装进去 */
        afterItemCreated: (loadedVolumeM3) => checkContainerSanity(tx, {
          companyId: auth.companyId, auth, containerId, addedVolumeM3: loadedVolumeM3,
          ack: body.sanityAck, source: "loading_manifests_add_shipment",
        }),
      }));
      holdNotice = result.holdNotice;
      /* 预装清单提醒（2026-12-20 老板选 B）：装已经成功了，这一步只读、出错也不影响装柜结果 */
      const preloadWarning = await preloadReminder(auth.companyId, result.parentShipmentId).catch(() => null);

    ok(res, {
      message: "运单已添加到装柜",
      trackingNo: result.loadTrackingNo,
      isPartial: result.isPartial,
      parentTrackingNo: result.parentTrackingNo,
      // 原来恒为 null（方式不一致不再成功）；2026-12-20 起用来带预装清单提醒（老板选 B：不拦，只提醒）
      warning: preloadWarning,
      holdNotice,
    });
    } catch (e: any) {
      /* 数据库自己的错（死锁 / 别的 Prisma 报错）不把英文原文甩给员工（2026-10-08 模拟数据测试：
         原来弹一大段「ConnectorError … deadlock detected」）。死锁 / 并发冲突给一句能照做的，其余交给外层按 500 处理 */
      // 只有装柜校验冲突透传 409，原有扣货等业务错误仍按本接口的 400 返回。
      if (e instanceof BusinessError && e.code === "VALIDATION_ERROR") throw e;
      if (isDbConflict(e)) {
        fail(res, 409, "VALIDATION_ERROR", "刚好有人在改这张运单，请稍后重试；本次没有装柜");
        return;
      }
      if (isPrismaError(e)) throw e;
      fail(res, 400, "BAD_REQUEST", e.message ?? "装柜失败");
    }
  });

  // 从装柜卸下运单（可选 pieceCount 部分卸柜）
  app.post("/staff/loading-manifests/remove-shipment", async (req, res) => {
    const auth = requireRole(req, res, ["staff", "admin"]);
    if (!auth) return;
    const body = (req.body ?? {}) as { itemId?: string; pieceCount?: number; reason?: unknown; expectedPieces?: number };
    const internalCorrection = isCorrection(body.reason);
    if (!body.itemId) { fail(res, 400, "BAD_REQUEST", "itemId required"); return; }
    /**
     * 卸柜件数也必须是正整数（2026-08-31 收尾补，跟装柜那条 ~515 同一批）。
     * 原来只靠下面 typeof === "number" && > 0 那句：填 2.5 能一路穿进事务，
     * 算出 newLoaded=7.5 这种小数，写 Int 字段（loadedPieceCount / packageCount）
     * 时 Prisma 才炸，员工看到的是英文报错。
     * pieceCount 可以不填（不填走全量卸柜），所以 undefined 要先放过。
     */
    if (body.pieceCount !== undefined) {
      const pieceErr = requirePositiveInt(body.pieceCount, "卸柜件数");
      if (pieceErr) { fail(res, 400, "VALIDATION_ERROR", pieceErr); return; }
    }

    try {
      await prisma.$transaction(async (tx) => {
      /**
       * ⚠️ 锁序【柜 → 柜内记录 → 运单】（2026-08-29 补）。
       * 上一版这条只锁了柜内记录，不碰柜子那把锁 —— 推进柜子状态那条握着柜锁、
       * 正在按锁后的清单推进时，这边可以同时把一条记录删掉，
       * 推进那边就会对着一条已经不存在的记录写状态和轨迹。
       * 先锁柜之后，卸柜和推进必须排队。
       */
      const lockTarget = await tx.shipmentContainerItem.findFirst({
        where: { id: body.itemId, container: { companyId: auth.companyId } },
        select: { containerId: true, shipmentId: true, shipment: { select: { parentTrackingNo: true } } },
      });
      if (!lockTarget) throw new Error("装柜记录不存在");
      /**
       * ⚠️⚠️ **锁序必须是【柜 → 运单 → 柜内记录】**（2026-08-29 第七轮复核之后改的）。
       *
       * 原来这里是【柜 → 柜内记录 → 运单】，跟装柜那条路（同文件 ~521/531 行，
       * 【柜 → 运单 → 柜内记录】）**方向相反**。复核在本地库开两个连接实测，
       * PostgreSQL 直接报 `deadlock detected`。
       *
       * 真实场景：一个人卸柜 item(C,S)，另一个人同时把 S 装进 C ——
       *   卸柜：拿着 item(C,S) 这一行，去要运单 S
       *   装柜：拿着运单 S，去 insert item(C,S) —— 撞上唯一索引
       *         `(container_id, shipment_id)`，于是要等卸柜手里那一行
       * 两边互等。**装柜那边只是 create，不代表它不拿柜内记录的锁** ——
       * 唯一索引冲突照样要等对方那一行，这是我上一轮漏掉的一环。
       *
       * 为什么统一到「运单在前」而不是「柜内记录在前」：
       * 装柜插的是**一行还不存在的记录**，没法提前锁它，所以只能让另一边让步。
       *
       * ⚠️ 先锁再读：`lockTarget` 是锁之前读的，只拿它做「锁哪几行」的依据；
       * 真正干活用的 `item` 必须是锁完之后重查的那一份（CLAUDE.md 第 28 条）。
       */
      await tx.$queryRaw`SELECT id FROM containers WHERE id = ${lockTarget.containerId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM shipments WHERE id = ${lockTarget.shipmentId} FOR UPDATE`;
      /**
       * ⚠️ 父单的锁也要在**柜内记录之前**拿。
       * 装柜那条路锁的就是父单（同文件 ~531，子运单不许再装柜），顺序是
       * 【柜 → 父单 → 柜内记录】；这边原来把父单留到最后
       * （下面 syncParentStatusFromChildren 里才锁），又是一对反向。
       * 下面那两处 syncParentStatusFromChildren 仍然会再锁一次 ——
       * 同一个事务里重复锁同一行是免费的，不用去删。
       */
      if (lockTarget.shipment?.parentTrackingNo) {
        await tx.$queryRaw`SELECT id FROM shipments WHERE tracking_no = ${lockTarget.shipment.parentTrackingNo} AND company_id = ${auth.companyId} FOR UPDATE`;
      }
      await tx.$queryRaw`SELECT id FROM shipment_container_items WHERE id = ${body.itemId} FOR UPDATE`;
      const item = await tx.shipmentContainerItem.findFirst({
        where: { id: body.itemId, container: { companyId: auth.companyId } },
        // ⚠️ weightKg 必须一起查：2026-08-22 分柜改成从父单扣体积和重量之后，
        // 卸柜就必须把这两样也还回去，否则一装一卸这票货的体积重量会凭空变小。
        include: {
          shipment: { select: { id: true, trackingNo: true, parentTrackingNo: true, packageCount: true, volumeM3: true, weightKg: true } },
          container: { select: { isFcl: true } },
        },
      });
      if (!item) throw new Error("装柜记录不存在");
      /* 整柜不许在这里卸（2026-09-23 复核抓到）：
         卸下来会把柜内记录删掉、把运单写成「已入库」并留一条「退回国内仓」的轨迹 ——
         客户那边整柜当场消失，而且跟「整柜的货不走仓库收货流程」直接打架；
         更要命的是柜子还在、状态已经不是「装柜中」，而删柜只允许「装柜中」，
         于是留下一个永远删不掉的空壳整柜。 */
      if (item.container?.isFcl) throw new Error(FCL_BLOCKED_MESSAGE);

      // 运单的锁已经在上面按【柜 → 运单 → 柜内记录】的顺序拿过了

      /* 已经排了尾端派送（派送中 / 已签收）的货不许卸，整票和部分都挡（2026-09-29 老板选 A，
         原因和做法见 shipments/unload-item.ts 的 assertNotInLastmile）。运单锁上面已经拿了。 */
      await assertNotInLastmile(tx, item.shipment.id, auth.companyId, item.shipment.trackingNo, item.shipment.parentTrackingNo);
      /* 父运单自己排进了派送单也不许卸（部分卸、整票卸都会把件数还给它、把它退回国内仓，跟派送单对不上；
         Codex 第二轮复核）。父运单的锁上面已经拿了。 */
      if (item.shipment.parentTrackingNo) {
        await assertParentNotInLastmile(tx, item.shipment.parentTrackingNo, auth.companyId, item.shipment.trackingNo);
      }

      const totalLoaded = item.loadedPieceCount;
      if (body.expectedPieces !== undefined && body.expectedPieces !== totalLoaded) {
        throw new Error("装柜件数已变化，请刷新后核对件数，本次没有卸柜");
      }
      /* 卸柜件数比已装件数还多：挡住（2026-09-29 老板选 A）。原来一律按整票卸 ——
         员工想卸 5 件多敲一位变 55，整票就被卸下来了，也不提示。跟装柜那边「超了就报错」一个口径。 */
      if (typeof body.pieceCount === "number" && body.pieceCount > totalLoaded) {
        throw new Error(`卸柜件数（${body.pieceCount} 件）超过了这票货已装的 ${totalLoaded} 件，请核对后再卸`);
      }
      const reqPieces = typeof body.pieceCount === "number" && body.pieceCount > 0 && body.pieceCount < totalLoaded ? body.pieceCount : totalLoaded;
      const childPkg = item.shipment.packageCount ?? 0;
      const childVol = item.shipment.volumeM3 ? Number(item.shipment.volumeM3) : 0;
      // 子单体积没填（null）：卸的时候子单、父单的体积都不动，别写成 0（2026-09-29，跟装柜那边同一口径）
      const childVolUnknown = item.shipment.volumeM3 == null;
      const childWt = item.shipment.weightKg != null ? Number(item.shipment.weightKg) : null;

      // 部分卸柜：减装柜件数；有父单的再减子运单本身、把卸掉的还给父运单
      if (reqPieces < totalLoaded) {
        const newLoaded = totalLoaded - reqPieces;
        let archiveOwnerId = item.shipment.id;
        /**
         * ⚠️ 装柜记录的「已装体积」按**记录自己的已装量**等比缩（2026-08-31 修）。
         * 原来这里写的是按运单总体积重算出来的数 —— 对管理员端「只装了
         * 一部分体积」的整票记录来说，loadedVolumeM3 本来就比运单总体积小，
         * 一次部分卸柜就把它覆盖成按总体积算的错数。
         */
        const itemVol = Number(item.loadedVolumeM3);
        const newItemVol = Number((totalLoaded > 0 ? (itemVol * newLoaded) / totalLoaded : 0).toFixed(3));
        await tx.shipmentContainerItem.update({
          where: { id: body.itemId },
          data: { loadedPieceCount: newLoaded, loadedVolumeM3: newItemVol },
        });

        /**
         * ⚠️ 没有父单 = 整票直接装柜的记录（老数据有，管理员端今天还能造）——
         * 只减装柜记录，**不许动运单自己的件数/体积/重量**（2026-08-31 修）。
         * 原来不分这两种：先把运单本身砍小，又因为没父单跳过「还回去」那步，
         * 砍掉的货在系统里凭空消失。全量卸柜（shipments/unload-item.ts ~47）
         * 早就这么区分了，这里照着补齐。
         */
        if (item.shipment.parentTrackingNo) {
          const newPkg = childPkg - reqPieces;
          const newVol = Number((newPkg > 0 && childPkg > 0 ? (childVol * newPkg) / childPkg : 0).toFixed(3));
          // 卸下这部分对应的体积/重量 —— 要原样加回父单，不能凭空消失
          const backVol = Number((childVol - newVol).toFixed(3));
          const newWt = childWt == null ? null
            : Number((newPkg > 0 && childPkg > 0 ? (childWt * newPkg) / childPkg : 0).toFixed(2));
          const backWt = childWt == null || newWt == null ? null : Number((childWt - newWt).toFixed(2));

          await tx.shipment.update({
            where: { id: item.shipment.id },
            data: {
              packageCount: newPkg,
              ...(childVolUnknown ? {} : { volumeM3: newVol as any }),
              ...(newWt == null ? {} : { weightKg: newWt as any }),
              updatedAt: new Date(),
            },
          });
          // 恢复父运单（把卸下来的件数/体积/重量还回去）
          await tx.$queryRaw`SELECT id FROM shipments WHERE tracking_no = ${item.shipment.parentTrackingNo} FOR UPDATE`;
          const parent = await tx.shipment.findFirst({
            where: { trackingNo: item.shipment.parentTrackingNo, companyId: auth.companyId },
            select: { id: true, packageCount: true, volumeM3: true, weightKg: true, currentStatus: true },
          });
          if (parent) {
            archiveOwnerId = parent.id;
            const pv = parent.volumeM3 != null ? Number(parent.volumeM3) : 0;
            const pw = parent.weightKg != null ? Number(parent.weightKg) : null;
            const parentNewPkg = (parent.packageCount ?? 0) + reqPieces;
            /**
             * ⚠️ 状态也要退回来（2026-08-31 补，抄的是全量卸柜 unload-item.ts 的口径）。
             * 装柜时父单件数被扣到 0，状态跟着子单走；这里把货还回去之后
             * 父单又「自己有货」了，syncParentStatusFromChildren 就不再接管它 ——
             * 不退的话状态永远冻在还货前那一刻（比如已发运），货其实躺在仓库。
             * 同样只在父单确实拿回了货、且状态确实往前走过时才退。
             * 2026-09-02：退回目标从「已创建」改成「已入库」（inWarehouseCN）——
             * 货卸下来就在国内仓里；created / inWarehouseCN 都不再退（跟那边同一口径）。
             */
            const 要退状态 =
              parentNewPkg > 0 &&
              parent.currentStatus !== "created" &&
              parent.currentStatus !== "inWarehouseCN";
            await tx.shipment.update({
              where: { id: parent.id },
              data: {
                packageCount: parentNewPkg,
                ...(childVolUnknown ? {} : { volumeM3: Number((pv + backVol).toFixed(3)) as any }),
                ...(pw == null || backWt == null ? {} : { weightKg: Number((pw + backWt).toFixed(2)) as any }),
                ...(要退状态 ? { currentStatus: "inWarehouseCN" } : {}),
                updatedAt: new Date(),
              },
            });
            if (要退状态) {
              // 写一条轨迹，让客户看得懂「货为什么退回去了」，措辞跟全量卸柜一致
              await tx.statusLog.create({
                data: {
                  internalCorrection,
                  id: `sl_unld_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                  companyId: auth.companyId,
                  shipmentId: parent.id,
                  // 记点「卸柜」的人，不写死「系统」（老板 2026-09-17）；只有超级管理员看得到，见 core/operator-visibility.ts
                  operatorId: auth.userId,
                  operatorRole: auth.role,
                  operatorName: auth.name ?? "",
                  fromStatus: parent.currentStatus,
                  toStatus: "inWarehouseCN",
                  remark: "已从柜子卸下，退回国内仓等待重新装柜",
                  changedAt: new Date(),
                },
              });
            }
          }
        }
        // 部分卸柜不删除子单，也不一定改变父单状态。单独记调整件数，不制造假的退仓状态。
        if (internalCorrection) {
          await tx.auditLog.create({ data: {
            companyId: auth.companyId, actorId: auth.userId, actorRole: auth.role,
            action: "CORRECTION", resourceType: "Shipment", resourceId: archiveOwnerId,
            beforeJson: JSON.stringify({ kind: "partial", trackingNo: item.shipment.trackingNo,
              id: item.shipment.id, itemId: item.id, loadedPieces: totalLoaded, removedPieces: reqPieces, statusLogs: [] }),
            remark: "部分纠错卸柜 " + item.shipment.trackingNo,
          } });
        }
      } else {
        /**
         * 全量卸柜 —— 走共用实现（2026-08-29 抽出去了）。
         * 「删除柜子」那条路以前完全没做这件事，子单变孤儿、父单数字回不来；
         * 现在两处同一份代码，改一处不会漏另一处。
         * 状态退回「已入库」（2026-09-02 起）+ 写轨迹也在那个函数里，见 shipments/unload-item.ts。
         */
        await unloadItemFully(
          tx,
          {
            id: body.itemId!,
            shipment: {
              id: item.shipment.id,
              parentTrackingNo: item.shipment.parentTrackingNo,
              packageCount: item.shipment.packageCount,
              volumeM3: item.shipment.volumeM3,
              weightKg: item.shipment.weightKg,
            },
          },
          auth.companyId,
          { internalCorrection, userId: auth.userId, role: auth.role, name: auth.name },
        );
      }
    });

    ok(res, { message: "运单已从装柜卸下" });
    } catch (e: any) {
      fail(res, 400, "BAD_REQUEST", e.message ?? "卸柜失败");
    }
  });
}
