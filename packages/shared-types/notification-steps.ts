/**
 * Double H App 通知的七个步骤，和它们给客户看的泰语 / 英文叫法（2026-12-12，手机推送第 53 轮）。
 *
 * 这是**唯一的一份**，三处一起用，改叫法只改这里：
 *   · 后台通知页的查询（apps/api/src/modules/client-notifications）—— 只列这七步；
 *   · 后台的货物状态推送（apps/api/src/modules/push-devices/shipment-status-push.ts）—— 只推这七步，推送正文里的状态名用这里的；
 *   · App 页面（apps/web/src/app/m/i18n.ts 把这里的文字盖进词条表，页面上显示的就是这一份）。
 * messageKey 是这一步在 App 词条表（apps/web/src/app/m/messages.json）里用的词条名：那个文件里同名的词条还留着
 * （别的测试直接读那个文件），必须跟这里一字不差 —— scripts/test-push-shipment-status.ts 钉着，改了一边没改另一边就红。
 *
 * ⚠️ 只放纯数据和纯函数：后台和网页都要引用，不能带任何一边专有的东西。
 */
export const NOTIFICATION_STEPS = [
  { status: "inWarehouseCN", messageKey: "statusInWarehouseCN", th: "เข้าคลังจีนแล้ว", en: "In China warehouse" },
  { status: "departed", messageKey: "statusDeparted", th: "เรือออกแล้ว", en: "Departed by sea" },
  { status: "inVietnam", messageKey: "statusInVietnam", th: "กำลังผ่านเวียดนาม", en: "In transit through Vietnam" },
  { status: "customsCleared", messageKey: "statusCustomsCleared", th: "ผ่านพิธีการศุลกากรแล้ว", en: "Customs cleared" },
  { status: "inWarehouseTH", messageKey: "arrived", th: "ถึงคลังไทย", en: "At Thai warehouse" },
  { status: "outForDelivery", messageKey: "statusOutForDelivery", th: "กำลังนำส่ง", en: "Out for delivery" },
  { status: "delivered", messageKey: "delivered", th: "จัดส่งแล้ว", en: "Delivered" },
] as const;

export type NotificationStatus = (typeof NOTIFICATION_STEPS)[number]["status"];
export type NotificationStepMessageKey = (typeof NOTIFICATION_STEPS)[number]["messageKey"];

/** 七个步骤的状态代码，按流程先后 */
export const NOTIFICATION_STATUSES: readonly NotificationStatus[] = NOTIFICATION_STEPS.map((step) => step.status);

/** 这个状态的泰语 / 英文叫法；不在七步里的返回 null */
export function notificationStepName(status: string): { th: string; en: string } | null {
  const step = NOTIFICATION_STEPS.find((item) => item.status === status);
  return step ? { th: step.th, en: step.en } : null;
}

/** 一种语言里这七步的词条（词条名 → 文字），给 App 的词条表用 */
export function notificationStepMessages(language: "th" | "en"): Record<NotificationStepMessageKey, string> {
  return Object.fromEntries(NOTIFICATION_STEPS.map((step) => [step.messageKey, step[language]])) as Record<NotificationStepMessageKey, string>;
}
