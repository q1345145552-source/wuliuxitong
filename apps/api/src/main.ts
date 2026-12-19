// B-final: 完全切换到 Prisma + PostgreSQL（2026-05-20）
import { prisma } from "./db/prisma";
import { registerAdminRoutes } from "./modules/admin/routes";
import { registerClientAiRoutes } from "./modules/ai";
import { registerAdminOpsRoutes } from "./modules/admin-ops/routes";
import { registerAuthRoutes } from "./modules/auth/routes";
import { registerClientNotificationRoutes } from "./modules/client-notifications/routes";
import { registerPushDeviceRoutes } from "./modules/push-devices/routes";
import { registerAppBannerRoutes } from "./modules/app-banners/routes";
import { registerSourcingRoutes } from "./modules/sourcing/routes";
import { registerClearanceRoutes } from "./modules/clearance/routes";
import { startQuoteExpiryScheduler, stopQuoteExpiryScheduler } from "./modules/sourcing/quote-expiry";
import { startInquiryExpiryScheduler, stopInquiryExpiryScheduler } from "./modules/clearance/inquiry-expiry";
import { logPushChannelStatus } from "./modules/push-devices/config";
import { startShipmentStatusPushScheduler, stopShipmentStatusPushScheduler } from "./modules/push-devices/shipment-status-push";
import { registerClientAddressRoutes } from "./modules/client-addresses/routes";
import { registerClientComplianceRoutes } from "./modules/client-compliance/routes";
import { registerWalletAdjustRoutes } from "./modules/wallet/admin-adjust-routes";
import { registerContainerRoutes } from "./modules/containers/routes";
import { registerLoadingManifestRoutes } from "./modules/loading-manifests/routes";
import { registerCustomsSheetRoutes } from "./modules/customs-sheets/routes";
import { registerContainerPreloadRoutes } from "./modules/container-preloads/routes";
import { registerFinanceRoutes } from "./modules/finance/routes";
import { registerShippingConfigRoutes } from "./modules/shipping-config/routes";
import { registerOrderRoutes } from "./modules/orders/routes";
import { registerOriginTransferRoutes } from "./modules/origin-transfer/routes";
import { registerShipmentRoutes } from "./modules/shipments/routes";
import { registerFclInquiryRoutes } from "./modules/fcl-inquiries/routes";
import { registerCsChatRoutes } from "./modules/cs-chat/routes";
import { registerArrivalNoticeRoutes } from "./modules/arrival-notices/routes";
import { registerChaipaiRoutes } from "./modules/chaipai/routes";
import { registerFinanceLinkRoutes } from "./modules/finance-link/routes";
import { registerFinanceAgentApplicationRoutes } from "./modules/finance-link/agent-applications";
import { registerFinance2Routes } from "./modules/finance2/routes";
import { registerFinance2BalanceRoutes } from "./modules/finance2-balance/routes";
import { registerFclContainerRoutes } from "./modules/fcl-containers/routes";
import { registerConsolidationRoutes } from "./modules/consolidation/routes";
import { registerWhrConsolidationRoutes } from "./modules/whr-consolidation/routes";
import { registerWhrConsolidationStaffRoutes } from "./modules/whr-consolidation/staff-routes";
import { registerWhrConsolidationClientRoutes } from "./modules/whr-consolidation/client-routes";
import { registerAgentAdminRoutes } from "./modules/agents/admin-routes";
import { registerAgentApplicationAdminRoutes } from "./modules/agents/application-routes";
import { startAgentRebateScheduler } from "./modules/agents/rebate-scheduler";
import { registerAgentPortalRoutes } from "./modules/agent-portal/routes";
import { registerBrandingRoutes } from "./modules/branding/routes";
import { registerFinance2HoldRoutes } from "./modules/finance2-holds/routes";
import { registerFinance2WalletRoutes } from "./modules/finance2-wallet/routes";
import { registerFinance2BillsRoutes } from "./modules/finance2-bills/routes";
import { startFinance2HoldScheduler } from "./modules/finance2-holds/sync";
import { createApp } from "./server";
import { startDailyExchangeRateScheduler } from "./modules/exchange-rate/rate-sync";
import { logger } from "./modules/core/logger";

const PORT = Number(process.env.PORT ?? 3001);

const app = createApp();

// 健康检查端点
app.get("/", (_req, res) => {
  res.status(200).json({ status: "ok" });
});

// 启动时做一次 Prisma 连接探测，让链路问题尽早暴露
prisma
  .$connect()
  .then(() => {
    logger.info("connected to PostgreSQL", { module: "prisma" });
  })
  .catch((err) => {
    logger.error("Prisma connection failed", { module: "prisma", error: String(err) });
    process.exit(1);
  });

registerAuthRoutes(app);
registerOrderRoutes(app);
registerShipmentRoutes(app);
registerOriginTransferRoutes(app);
registerClientAddressRoutes(app);
registerClientNotificationRoutes(app);
// Double H App 手机推送（2026-12-12）：登记 / 注销手机的推送地址、读改通知开关
registerPushDeviceRoutes(app);
// Double H App 首页轮播图（2026-12-13）：管理员传 / 改 / 排序 / 删，客户取本公司上架的图
registerAppBannerRoutes(app);
// Double H App 尾货清仓（2026-12-14 第 70 轮）：员工发布 / 审核尾货商品、管理员管分类和员工权限、客户看上架的商品
registerClearanceRoutes(app);
registerSourcingRoutes(app);
// 尾货询单超时扫描（2026-12-14 第 72 轮）：每分钟把冻结到期、还在进行中的询单改成已超时、写一条系统提示；读的时候本来就按到期时间算。
// 开关 CLEARANCE_INQUIRY_EXPIRY=off 整个关掉（默认开）；出任何错都自己接住
startInquiryExpiryScheduler();
startQuoteExpiryScheduler();
// 谷歌（安卓）、苹果两家推送通道各记一句：开了没有、没开缺哪几项配置（APP_PUSH_*，见 env.example）。没配不影响别的功能
logPushChannelStatus();
// 货物状态推送（第 53 轮）：每分钟检查一次新出现的状态记录，给货主的手机发推送；不碰任何推进状态的入口。
// 开关 APP_PUSH_SHIPMENT_STATUS=off 整个关掉（默认开）；它出任何错都自己接住，不影响别的功能
startShipmentStatusPushScheduler();
registerClientComplianceRoutes(app);
// 客户余额：管理员加 / 减 / 冲掉，员工和管理员按客户看流水（2026-11-27，财务系统2 ADR 0191 第 2 轮）
registerWalletAdjustRoutes(app);
registerAdminRoutes(app);
registerAdminOpsRoutes(app);
registerContainerRoutes(app);
registerLoadingManifestRoutes(app);
registerCustomsSheetRoutes(app);
registerContainerPreloadRoutes(app);
registerFinanceRoutes(app);
registerShippingConfigRoutes(app);
registerFclInquiryRoutes(app);
// 客服对话（2026-09-28）
registerCsChatRoutes(app);
// 到货通知（2026-10-06）
registerArrivalNoticeRoutes(app);
// 对接拆派仓（2026-10-12）：拆派仓来拉清单、回传状态；员工看派送照片。总开关 CHAIPAI_ENABLED 默认关
registerChaipaiRoutes(app);
// 对接海外仓财务系统（2026-11-04）：长期只读授权 + 运单状态。总开关 FINANCE_LINK_ENABLED 默认关
registerFinanceLinkRoutes(app);
// 代理申请：海外仓财务系统交申请、按仓查（2026-11-08）
registerFinanceAgentApplicationRoutes(app);
// 给财务系统2 的只读接口（2026-11-19）：运单增量 / 取一票 / 对账运单号 / 客户 / 代理。没配 FINANCE2_COMPANY_ID 和密钥指纹就是关着（503）
registerFinance2Routes(app);
// 财务系统2 客户余额（2026-11-27，ADR 0191）：查余额 / 扣款 / 退回 / 流水。总开关 FINANCE2_BALANCE_ENABLED 默认关（503）
registerFinance2BalanceRoutes(app);
// 整柜管理（2026-09-23）：客户自己包一整柜，我们只追踪
registerFclContainerRoutes(app);
registerConsolidationRoutes(app);
  registerWhrConsolidationRoutes(app);
  registerWhrConsolidationStaffRoutes(app);
  registerWhrConsolidationClientRoutes(app);
startDailyExchangeRateScheduler();

// ===== 代理账号（2026-09-16）=====
registerAgentAdminRoutes(app);
// 代理申请：超管审批（2026-11-08）
registerAgentApplicationAdminRoutes(app);
registerAgentPortalRoutes(app);
// 代理端「我的钱包」（2026-11-19，财务系统2 第 13 期）：只读，从财务系统2 现取
registerFinance2WalletRoutes(app);
// 湘泰客户端和 Double H 共用；只读财务系统2 的已发账单，不走物流余额。
registerFinance2BillsRoutes(app);
registerBrandingRoutes(app);
startAgentRebateScheduler();
// 财务系统2 扣货名单（2026-11-19，第 9 期）：放货页那一块的接口 + 每 15 分钟取名单（取不到 / 恢复了报给财务）。
// 开关 FINANCE2_HOLDS_MODE：没填时配了财务地址 / 密钥就按 observe（只记不拦），都没配才是 off；off 时定时任务什么都不做
registerFinance2HoldRoutes(app);
startFinance2HoldScheduler();

// ===== AI routes =====
registerClientAiRoutes(app);

// 【审查问题 1】进程级兜底：Node 15 起，没人接的 Promise rejection 会直接杀掉进程。
// 只要漏掉一处 catch，整个 API 就会下线。这里记下日志但不退出，
// 保证单个请求出问题不至于连带所有人都用不了。
process.on("unhandledRejection", (reason) => {
  logger.error("unhandledRejection", {
    error: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});
// uncaughtException 之后进程状态已不可信，记完日志正常退出，交给 Docker 重启
process.on("uncaughtException", (error) => {
  logger.error("uncaughtException, exiting", { error: error.message, stack: error.stack });
  process.exit(1);
});

// 优雅停机
process.on("SIGINT", async () => {
  logger.info("SIGINT received, closing Prisma...");
  // 先让货物状态推送的定时检查停下来（不再开新的；正在跑的最多等 3 秒），再断数据库
  await stopInquiryExpiryScheduler();
  await stopQuoteExpiryScheduler();
  await stopShipmentStatusPushScheduler();
  await prisma.$disconnect();
  process.exit(0);
});
process.on("SIGTERM", async () => {
  logger.info("SIGTERM received, closing Prisma...");
  // 先让货物状态推送的定时检查停下来（不再开新的；正在跑的最多等 3 秒），再断数据库
  await stopInquiryExpiryScheduler();
  await stopQuoteExpiryScheduler();
  await stopShipmentStatusPushScheduler();
  await prisma.$disconnect();
  process.exit(0);
});

app.listen(PORT, () => {
  logger.info(`API server running on http://localhost:${PORT}`, {
    dataSource: "PostgreSQL via Prisma",
    port: PORT,
  });
  logger.info("Registered routes: /auth/login, /auth/register, /client/orders, /admin/dashboard/overview, /client/ai/chat, /admin/containers/*, /client/shipments/track, /client/consolidation/tasks, /client/consolidation/prealerts");
});
