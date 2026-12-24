/**
 * 「是谁操作的」只给超级管理员看。**唯一定义处。**
 *
 * 老板 2026-09-15 拍板：客户端、员工端都不能看到是哪个员工 / 管理员账号操作的，
 * 只有超级管理员（role=admin）能看。数据库照旧记操作人，只改「谁能看到」。
 *
 * ⚠️ 前端不显示 ≠ 看不到（CLAUDE.md 第 31 条）：接口返回里带着就算泄漏，
 *    F12 一开就能看。所以给非管理员的返回要在后端**明确摘掉**，别靠前端藏。
 *
 * 用法：
 *   · 整行展开（`...row`）的地方 → `hideOperatorIdentity(row, auth.role)`，把下面这张表里的字段全删掉；
 *   · 逐个字段列出来的地方     → `canSeeOperatorIdentity(auth.role) ? 值 : undefined`；
 *   · 代码自己拼进备注里的「管理员…」→ `hideOperatorInRemark(remark, auth.role)`。
 *
 * ⚠️ 司机姓名电话（尾端派送 driverName / phoneNumber）不是员工账号，不在这张表里，别加进来。
 */

/** 各表里记「谁操作的」的字段（schema.prisma 逐个核过，2026-09-15）。表里加了新的就补到这里 */
export const OPERATOR_IDENTITY_FIELDS = [
  // StatusLog / ConsolidationStatusLog / WhrConsolidationStatusLog / ConsolidationBalanceLedger / StaffInboundPhoto
  "operatorId",
  "operatorName",
  "operatorRole",
  // WhrConsolidationPlan、FclInquiry、AiKnowledgeItem
  "createdBy",
  "createdByRole",
  "creatorName",
  // ConsolidationTask / WhrConsolidationPrealert 审核付款的人；WalletRecharge 审核充值的人
  "paymentReviewedBy",
  "reviewedBy",
  "reviewerName",
  // OrderProductImage、Payment、AiKnowledgeGap、AuditLog
  "uploadedBy",
  "recordedBy",
  "requestedBy", // 国内仓转出申请人
  "resolvedBy",
  "actorId",
  "actorRole",
  /**
   * Order.paidBy：现在没有代码写它，但 2026-06-29 的付款功能（提交 820af10）写过
   * `管理员审核(${auth.name})` —— 老数据里可能躺着管理员的名字。
   */
  "paidBy",
  /**
   * ClientWhrPrice（客户长期价，2026-09-16 代理账号）：谁最后改的价、那人是什么角色。
   * 设计文档写明「操作人只给超管看」—— 代理工作台、员工端都不许带出去。
   * AgentRebateStatement.paidBy（谁点的「已返」）走上面那个 paidBy。
   */
  "updatedBy",
  "updatedByRole",
  // FclInquiry 报价 / 转整柜的人（2026-09-28）
  "quotedBy",
  "convertedBy",
  // CsMessage 客服对话里员工 / 超管发消息时的名字（2026-09-28）。接口逐字段下发、不整行展开，这里登记兜底
  "senderName",
  // ArrivalNotice 到货通知：谁登记的、谁点的「已通知客户」（2026-10-06）。接口逐字段下发，这里登记兜底
  "createdByName",
  "notifiedBy",
  "notifiedByName",
  // ArrivalNoticeSnapshot 转正式运单时存的原样：谁转的（2026-10-19）。接口逐字段下发，这里登记兜底
  "convertedById",
  "convertedByName",
  // AgentApplication 代理申请：谁处理的（通过 / 驳回，2026-11-08）。只有超管的接口给，给财务的「申请」不带，这里登记兜底。
  // 同表的提交人是海外仓那边的人、不是员工账号，库里那一列叫 submitter_name，不在这张表里
  "reviewedById",
  // WalletAdjustment 管理员调整客户余额：谁冲掉的（2026-11-27）。谁加 / 减的走上面的 operatorId / operatorName。接口逐字段下发，这里登记兜底
  "reversedById",
  "reversedByName",
  // StaffPermission 员工功能权限：谁给开的（2026-12-14 尾货清仓第 70 轮）。接口不下发，这里登记兜底
  "grantedBy",
  // ClearanceInquiry 尾货询单：谁接的单、谁取消的（2026-12-14 尾货清仓第 72 轮）。客户接口一律不给；
  // 员工 / 管理员的询单工作台逐字段下发「谁在跟进」（同客服对话 2026-10-02 的放开：看得出是哪个同事在跟），这里登记兜底
  "claimedBy",
  "cancelledBy",
  // ClearanceBill 尾货采购账单：谁作废的（2026-12-14 尾货清仓第 73 轮）。谁出的、谁记的收款走上面的 createdBy / paidBy；
  // 收款账户谁改的走上面的 updatedBy。接口逐字段下发、只给超管（员工只拿到「是不是我」），这里登记兜底
  "voidedBy",
  // 尾货客户上传（2026-12-18 第 99 轮）：ClearanceProductRevision 谁提交的改动（卖家本人，员工接口不下发）、
  // ClearanceSellerSettlement 谁标的「已转卖家」、ClearanceReport 谁处理的举报。接口逐字段下发、只给超管（员工只拿到「是不是我」），这里登记兜底
  "submittedBy", "transferredBy", "handledBy",
  // AdminLastmileSignPhoto 补传的签收图：谁传的、谁作废的（2026-12-24 签收图多张；谁传的 / 谁作废的账号走上面的 uploadedBy / voidedBy）。接口不下发，这里登记兜底
  "uploadedByName", "voidedByName",
  // SourcingQuote 货源报价单的确认、收款和各步跟单操作人
  "confirmedBy", "depositPaidBy", "orderedBy", "producingBy",
  "leftFactoryBy", "inWarehouseBy", "shippedBy", "balancePaidBy",
  // 报关资料（2026-12-16 Codex 做、2026-12-20 接手）：每一版是谁存的。版本列表只给超管带名字（员工只看到版本号、时间、说明），这里登记兜底
  "authorId", "authorName",
  // 预装柜清单（2026-12-20）：谁建的、谁确认装柜 / 取消的（建的人名字走上面的 createdByName）。列表、详情只给超管带，这里登记兜底
  "createdById", "closedById", "closedByName",
  // 录入数不正常提醒（2026-12-22）：谁点了「我核对过，确实是这个数」（data_sanity_confirmations.actor_name）。现在没有接口往外给，这里登记兜底
  "actorName",
] as const;

export type OperatorIdentityField = (typeof OPERATOR_IDENTITY_FIELDS)[number];

/** 摘掉操作人字段之后的类型：这些字段变成可选（管理员拿得到，其他人拿不到） */
export type WithoutOperatorIdentity<T> = Omit<T, OperatorIdentityField> &
  Partial<Pick<T, Extract<keyof T, OperatorIdentityField>>>;

/** 只有超级管理员能看到操作人身份 */
export function canSeeOperatorIdentity(viewerRole: string | null | undefined): boolean {
  return viewerRole === "admin";
}

/**
 * 给非管理员的数据：把上面那张表里的字段**整个删掉**（不是清成空串）。
 * 管理员原样返回。不改传进来的对象。
 */
export function hideOperatorIdentity<T extends object>(
  row: T,
  viewerRole: string | null | undefined,
): WithoutOperatorIdentity<T> {
  if (canSeeOperatorIdentity(viewerRole)) return row as unknown as WithoutOperatorIdentity<T>;
  const out: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const key of OPERATOR_IDENTITY_FIELDS) delete out[key];
  return out as WithoutOperatorIdentity<T>;
}

/**
 * 超管看到的「操作人」写什么（2026-09-19）。
 *
 * 客户自己操作的那几步（下预报单、用余额付款），记录里存的 operatorName 是当时登录的**客户名字**。
 * 老板拍板：唛头=账号，客户名字只在「客户管理」里给内部看，其他地方标识客户一律显示唛头 ——
 * 所以客户那几步一律显示唛头（operatorId），员工 / 管理员照旧显示名字。
 * 客户接口从 2026-09-19 起写记录时就记唛头；这里兜住之前记下的老记录（线上只读查过：9 条），库里原文不动。
 * 只管「显示什么」，「谁能看」照旧走上面的 canSeeOperatorIdentity / hideOperatorIdentity。
 */
export function operatorNameForDisplay(log: {
  operatorRole?: string | null;
  operatorId?: string | null;
  operatorName?: string | null;
}): string {
  if (log.operatorRole === "client" && log.operatorId) return log.operatorId;
  return log.operatorName ?? "";
}

/**
 * 代码自己拼进备注正文里的身份词。
 *
 * 系统里有 8 处模板把「管理员」写在备注开头（生产库 2026-09-15 只读实查：目前 0 行）：
 *   普通版集货 consolidation/routes.ts   「管理员撤销付款…」「管理员删除集货任务 …，退回已付款项」
 *   仓库版集货 whr-consolidation/routes.ts「管理员撤销付款…」「管理员把「品名」的货型由…改为…」
 *                                        「管理员删除了货物「品名」（N件）」「管理员删除集货计划 …」
 * 生产只有 1 个管理员账号，「管理员」三个字就等于点了名，跟 operatorRole 是同一个信息，
 * 所以给非管理员时把开头这个词去掉，只留「做了什么」。数据库里的原文不动。
 *
 * 只认**这 8 个模板的开头**（「管理员」后面紧跟 撤销付款 / 把「 / 删除了货物「 / 删除集货计划 / 删除集货任务）。
 * 2026-09-15 复核补：原来只要备注以「管理员」开头就去掉，员工手填的「管理员已确认明天装」
 * 会被改成「已确认明天装」，意思变了。现在手填的一律原样。模板改了措辞要同步改这里（测试盯着）。
 * 员工手填备注里写人名这种事，代码没法可靠识别，不在这里处理（生产库目前 0 行）。
 */
const CODE_WRITTEN_ADMIN_REMARK = /^(\s*)管理员(?=撤销付款|把「|删除了货物「|删除集货计划 |删除集货任务 )/;
export function hideOperatorInRemark(remark: string, viewerRole: string | null | undefined): string;
export function hideOperatorInRemark(remark: string | null, viewerRole: string | null | undefined): string | null;
export function hideOperatorInRemark(remark: string | null, viewerRole: string | null | undefined): string | null {
  if (remark == null || canSeeOperatorIdentity(viewerRole)) return remark;
  return remark.replace(CODE_WRITTEN_ADMIN_REMARK, "$1");
}
