/**
 * 「这个账号在系统里留没留下过东西」要核的列（2026-11-14 员工号改客户号用）。
 *
 * 老板：员工在「员工管理」误把客户建成了员工号（XHH-6669 那次）→「a」：管理员能在系统里直接改成客户号，
 * 但只许改「还什么都没做过」的员工号 —— 经手过单子、留下过记录的真员工改了，那些记录就挂到一个客户名下了。
 *
 * 列名是数据库里的真名（有 @map 的用 map 后的名字，client_wallet_accounts 那一列没 map、就是驼峰的 clientId，CLAUDE.md 第 26 条）。
 * scripts/test-staff-to-client-source.ts 会从 schema.prisma 推一份「记账号的列」跟这里逐条对：以后新加了记账号的列没加进来就红。
 *
 * 三份清单（scripts/test-staff-to-client-source.ts 的 T1 逐条对 schema）：
 *  - USER_REFERENCE_COLUMNS：这一列的值 = 账号（等于就算用过）
 *  - USER_REFERENCE_TEXT_COLUMNS：一大段文字 / JSON 里出现过带引号的这个号就算（审计记录里存着被删掉的轨迹，恢复时 operatorId 会原样回来，dsh 第 1 轮）
 *  - USER_REFERENCE_EXCLUDED：名字像、或者是大段文字 / JSON，但不记账号的（每条写明理由）
 *
 * ⚠️ 只能保证「查的那一刻」这个号没留下东西：员工正在提交的请求（已经过了登录检查）可能在改号之后才落库——
 *    写不锁账号那一行的表（比如轨迹）随时能落；连着账号外键的（比如审计 actor_id）会被改号的行锁挡到改号提交之后。
 *    要硬挡得让所有员工写入都核角色，那就不止「员工管理」了（dsh / Codex 第 1、2 轮，老板要的是改误建、没人用的号）。
 *
 * T1 只认得 schema 里 Json 和 @db.Text 的大段文字列；普通 String 里塞 JSON（比如 users.warehouse_ids）不在它眼里，加这种列时自己归类。
 */
import type { Prisma } from "@prisma/client";

export const USER_REFERENCE_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["orders", "client_id"],
  ["origin_transfers", "client_id"],
  ["origin_transfers", "requested_by"],
  ["origin_transfers", "resolved_by"],
  ["orders", "paid_by"],
  ["container_push_batches", "operator_id"],
  ["status_logs", "operator_id"],
  ["ai_session_memory", "user_id"],
  ["ai_knowledge_items", "created_by"],
  ["ai_audit_logs", "user_id"],
  ["ai_knowledge_gaps", "user_id"],
  ["ai_knowledge_gaps", "resolved_by"],
  ["client_addresses", "client_id"],
  ["client_documents", "client_id"],
  ["client_wallet_accounts", "clientId"],
  ["wallet_recharges", "client_id"],
  ["wallet_recharges", "reviewed_by"],
  ["consolidation_balance_ledger", "client_id"],
  ["consolidation_balance_ledger", "operator_id"],
  ["staff_inbound_photos", "operator_id"],
  ["order_product_images", "uploaded_by"],
  ["pricing_rules", "customer_id"],
  ["invoices", "customer_id"],
  ["payments", "recorded_by"],
  ["customer_credit", "customer_id"],
  ["credit_histories", "customer_id"],
  ["audit_logs", "actor_id"],
  ["client_notes", "client_id"],
  ["cs_conversations", "client_id"],
  ["cs_messages", "sender_id"],
  ["fcl_inquiries", "client_id"],
  ["fcl_inquiries", "created_by"],
  ["fcl_inquiries", "quoted_by"],
  ["fcl_inquiries", "converted_by"],
  ["consolidation_tasks", "client_id"],
  ["consolidation_tasks", "payment_reviewed_by"],
  ["consolidation_prealerts", "client_id"],
  ["consolidation_status_logs", "operator_id"],
  ["whr_consolidation_plans", "created_by"],
  ["whr_consolidation_plan_customers", "client_id"],
  ["whr_consolidation_prealerts", "payment_reviewed_by"],
  ["whr_consolidation_status_logs", "operator_id"],
  ["client_whr_prices", "client_id"],
  ["client_whr_prices", "updated_by"],
  ["agent_rebate_statements", "paid_by"],
  ["agent_rebate_lines", "client_id"],
  ["arrival_notices", "client_id"],
  ["arrival_notices", "notified_by"],
  ["arrival_notices", "created_by"],
  ["arrival_notice_images", "uploaded_by"],
  ["arrival_notice_snapshots", "converted_by_id"],
  ["finance_link_requests", "user_id"],
  ["finance_link_authorizations", "user_id"],
  ["agent_applications", "reviewed_by_id"],
  ["agent_applications", "approved_login_id"],
  // 2026-11-19 财务系统2 扣货名单：员工被拦、点「重新核对」的记录
  ["finance2_hold_logs", "operator_id"],
  ["finance2_hold_clears", "operator_id"],
  // 2026-11-27 财务系统2 客户余额：来扣 / 退这个客户余额的请求登记（扣的是谁的钱）
  ["finance2_balance_requests", "client_id"],
  // 2026-11-27 管理员调整客户余额：给谁调的、谁调的、谁冲掉的
  ["wallet_adjustments", "client_id"],
  ["wallet_adjustments", "operator_id"],
  ["wallet_adjustments", "reversed_by_id"],
  // 2026-12-12 Double H App 手机推送：哪位客户的手机、哪位客户的通知开关（只有客户号会有行，员工号不会有）
  ["push_devices", "client_id"],
  ["push_preferences", "client_id"],
  // 2026-12-13 Double H App 首页轮播图：谁传的这张图（只有管理员号会有行）
  ["app_banners", "created_by"],
  // 2026-12-14 Double H App 尾货清仓（第 70 轮）：谁发布的、谁审的商品；给了哪个员工权限、谁给的
  ["clearance_products", "created_by"],
  ["clearance_products", "reviewed_by"],
  ["sourcing_factories", "created_by"],
  ["sourcing_products", "created_by"],
  ["sourcing_products", "reviewed_by"],
  ["sourcing_inquiries", "client_id"],
  ["sourcing_inquiries", "claimed_by"],
  ["sourcing_inquiries", "cancelled_by"],
  ["sourcing_inquiry_messages", "sender_id"],
  ["sourcing_quotes", "client_id"],
  ["sourcing_quotes", "created_by"],
  ["sourcing_quotes", "voided_by"],
  ["sourcing_quotes", "confirmed_by"],
  ["sourcing_quotes", "deposit_paid_by"],
  ["sourcing_quotes", "balance_paid_by"],
  ["sourcing_quotes", "ordered_by"],
  ["sourcing_quotes", "producing_by"],
  ["sourcing_quotes", "left_factory_by"],
  ["sourcing_quotes", "in_warehouse_by"],
  ["sourcing_quotes", "shipped_by"],
  ["staff_permissions", "user_id"],
  ["staff_permissions", "granted_by"],
  // 2026-12-14 Double H App 尾货清仓（第 72 轮）：询单是哪个客户的、谁接的单、谁取消的；询单消息谁发的（超时扫描写的是 system，不是账号）
  ["clearance_inquiries", "client_id"],
  ["clearance_inquiries", "claimed_by"],
  ["clearance_inquiries", "cancelled_by"],
  ["clearance_inquiry_messages", "sender_id"],
  // 2026-12-14 Double H App 尾货清仓（第 73 轮）：采购账单是哪个客户的、谁出的、谁作废的、谁记的收款；收款账户最后谁改的
  ["clearance_bills", "client_id"],
  ["clearance_bills", "created_by"],
  ["clearance_bills", "voided_by"],
  ["clearance_bills", "paid_by"],
  ["clearance_payment_accounts", "updated_by"],
  // 2026-12-16 工厂货源运费估算（第 95 轮）：估算运价表、时效最后谁改的（只有管理员号会有行）
  ["sourcing_freight_rates", "updated_by"],
  ["sourcing_freight_transit", "updated_by"],
  // 2026-12-18 尾货客户上传（第 99 轮）：待审改动谁提交的（客户）/ 谁审的；卖家结算谁标的「已转卖家」；举报谁处理的
  //   （商品的 seller_id、举报的 reporter_id 也记客户号，但名字不像记账号的列、schema 推不出来，而且只会是客户号，员工号改客户号的检查用不上）
  ["clearance_product_revisions", "submitted_by"],
  ["clearance_product_revisions", "reviewed_by"],
  ["clearance_seller_settlements", "transferred_by"],
  ["clearance_reports", "handled_by"],
  // 2026-12-20 预装柜清单：谁建的、谁确认装柜 / 取消的；报关资料每一版谁存的（2026-12-16 Codex 做的报关资料，接手时补登记）
  ["container_preloads", "created_by_id"],
  ["container_preloads", "closed_by_id"],
  ["customs_sheet_revisions", "author_id"],
  // 录入数不正常提醒（2026-12-22）：谁点了「我核对过，确实是这个数」
  ["data_sanity_confirmations", "actor_id"],
  // 签收图多张（2026-12-24）：谁补传的、谁作废的
  ["admin_lastmile_sign_photos", "uploaded_by"],
  ["admin_lastmile_sign_photos", "voided_by"],
];

/** 大段文字 / JSON 里出现过 "号"（带双引号，跟 JSON.stringify 一样）就算用过 */
export const USER_REFERENCE_TEXT_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ["audit_logs", "before_json"], // 删轨迹 / 撤销整柜时整条存进来，带 operatorId，能恢复
  ["audit_logs", "after_json"],
];

/** 故意不算的列：[表, 列, 理由] */
export const USER_REFERENCE_EXCLUDED: ReadonlyArray<readonly [table: string, column: string, reason: string]> = [
  ["cs_push_subscriptions", "user_id", "浏览器通知订阅：发之前按账号现在的角色再核，对不上自己删（cs-chat/push.ts），不算做过事"],
  ["audit_logs", "user_agent", "浏览器标识，名字里碰巧带 user"],
  ["finance_link_requests", "warehouse_ref", "仓库编号，名字里碰巧带 user（wareHOUSERef）"],
  ["finance_link_authorizations", "warehouse_ref", "仓库编号，名字里碰巧带 user（wareHOUSERef）"],
  ["whr_consolidation_prealerts", "customer_id", "指向 whr_consolidation_plan_customers.id（那张表的 client_id 已在清单里），不是账号"],
  ["agent_applications", "login_id", "代理申请时想要的登录名，交申请时不查有没有人用（finance-link/agent-applications.ts），不是已有账号；开出来的号记在 approved_login_id"],
  ["credit_histories", "evaluator", "全仓库没有写入方；格式是「ADMIN:号」，记的是超管"],
  // 大段文字 / JSON / 图片：不记员工号
  ["orders", "payment_proof_base64", "付款截图"],
  ["orders", "payment_proofs", "付款截图列表"],
  ["ai_knowledge_items", "content", "AI 知识正文"],
  ["ai_audit_logs", "question", "提问原文（谁问的记在 user_id）"],
  ["ai_audit_logs", "answer_summary", "回答摘要"],
  ["ai_knowledge_gaps", "question", "提问原文（谁问的记在 user_id）"],
  ["ai_knowledge_gaps", "answer_summary", "回答摘要"],
  ["client_documents", "content_base64", "客户资料文件"],
  ["wallet_recharges", "proof_image", "充值截图"],
  ["wallet_adjustments", "proof_image", "管理员加金额时传的水单图（谁传的记在 operator_id）"],
  ["staff_inbound_photos", "content_base64", "入库照片（谁拍的记在 operator_id）"],
  ["order_product_images", "content_base64", "产品图（谁传的记在 uploaded_by）"],
  ["admin_lastmile_orders", "sign_product_image_base64", "签收图"],
  ["credit_histories", "reason", "信用评估说明"],
  ["credit_histories", "metrics", "信用评估指标"],
  ["cs_messages", "content", "聊天内容（谁发的记在 sender_id）"],
  ["clearance_inquiry_messages", "content", "尾货询单的聊天内容 / 系统提示的事件键（谁发的记在 sender_id）"],
  ["clearance_bills", "pay_account_no", "出单时抄下来的公司银行收款账号，不是系统账号"],
  ["clearance_payment_accounts", "account_no", "公司的银行收款账号，不是系统账号（谁改的记在 updated_by）"],
  ["fcl_inquiries", "product_name", "品名"],
  ["fcl_inquiries", "address", "地址"],
  ["fcl_inquiries", "cert_file_base64", "认证文件"],
  ["fcl_inquiries", "product_images", "产品图"],
  ["fcl_inquiries", "quote_note", "报价备注"],
  ["consolidation_tasks", "destination_th", "泰国地址"],
  ["consolidation_tasks", "payment_proof_base64", "付款截图"],
  ["consolidation_tasks", "payment_reject_reason", "驳回原因"],
  ["consolidation_prealerts", "received_proof_base64", "签收截图"],
  ["consolidation_prealert_products", "product_image_base64", "产品图"],
  ["whr_consolidation_plans", "destination_th", "泰国地址"],
  ["whr_consolidation_plan_customers", "delivery_address", "送货地址"],
  ["whr_consolidation_prealerts", "warehouse_receipt_proofs", "入库截图"],
  ["whr_consolidation_prealerts", "payment_proofs", "付款截图"],
  ["whr_consolidation_prealerts", "payment_reject_reason", "驳回原因"],
  ["whr_consolidation_prealerts", "thailand_receipt_proofs", "泰国签收截图"],
  ["whr_consolidation_prealerts", "cancel_reason", "取消原因"],
  ["whr_consolidation_prealert_items", "product_image_base64", "产品图"],
  ["agent_rebate_lines", "product_names", "品名"],
  ["arrival_notice_snapshots", "data", "转正式那一刻的到货通知原样（里面的唛头是客户；原样跟着到货通知一起删，到货通知本身的 client_id / created_by 已在清单里）"],
  ["customs_sheet_revisions", "snapshot", "报关资料每一版的原样（货物、唛头是客户、申报值，不记员工账号；谁存的在同表 author_id，已在清单里）"],
  ["data_sanity_confirmations", "issues", "当时弹出来的提醒（哪一项、多少、正常多少、品名），不记账号；谁确认的在同表 actor_id，已在清单里"],
  ["chaipai_callback_events", "payload", "拆派仓回传原文（运单 / 柜子 / 照片，不记湘泰账号）"],
  ["chaipai_shipment_states", "released_routes", "拆派仓放行的路线"],
];

const ident = (name: string) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`bad identifier: ${name}`);
  return `"${name}"`;
};

/** 这个账号在哪些列里出现过（一条 SQL 查完；返回 "表.列"，没出现过就是空数组） */
export async function findUserReferences(tx: Prisma.TransactionClient, userId: string): Promise<string[]> {
  const all = [
    ...USER_REFERENCE_COLUMNS.map(([t, c]) => ({ key: `${t}.${c}`, sql: `EXISTS (SELECT 1 FROM ${ident(t)} WHERE ${ident(c)} = $1)` })),
    // 审计里「被操作的是这个账号」（现在没有写这种的，以后给账号操作加审计时不用再记得来补，dsh 第 2 轮）
    { key: "audit_logs.resource_id(User)", sql: `EXISTS (SELECT 1 FROM "audit_logs" WHERE "resource_type" = 'User' AND "resource_id" = $1)` },
    // strpos 不认通配符（号里有 _ % 也不会误中）；带引号找，「XHH-66」不会被「XHH-6669」带上
    ...USER_REFERENCE_TEXT_COLUMNS.map(([t, c]) => ({ key: `${t}.${c}`, sql: `EXISTS (SELECT 1 FROM ${ident(t)} WHERE strpos(${ident(c)}, $2) > 0)` })),
  ];
  const sql = `SELECT ${all.map((x, i) => `${x.sql} AS c${i}`).join(", ")}`;
  const rows = await tx.$queryRawUnsafe<Array<Record<string, boolean>>>(sql, userId, JSON.stringify(userId));
  const row = rows[0] ?? {};
  return all.filter((_, i) => row[`c${i}`] === true).map((x) => x.key);
}
