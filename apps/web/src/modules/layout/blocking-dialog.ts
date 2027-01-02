/**
 * 页面上有没有盖着的弹窗 / 遮罩（2027-01-02 装柜管理撤销，Codex 第 3、5 轮）。
 *
 * 为什么有这个：撤销是先问后台预览、回来再弹「确定撤销这个柜子的…吗？」。等预览的这一下，页面上可能已经盖上了别的东西 ——
 * 比如另一个柜加货时后台回的「超过 85 方」提醒（挂在 document.body 上，写着那个柜的柜号）。这时再弹撤销确认框，
 * 员工看着那个弹窗里的柜号，会以为问的是它，点了确定撤的却是这个柜。
 *
 * 认这几种（只算真显示出来的，藏起来的不算）：
 *   - 超方提醒（data-sanity-dialog）、标了 aria-modal 的弹窗（物流轨迹、卸柜 / 删柜、详情弹窗、手机 app 的预览层……）、浏览器自带的 <dialog open>；
 *   - 全站外壳自己的几个（第 5 轮审查 Codex 4 / dsh 1）：修改密码框（data-blocking-dialog）、手机左边菜单展开时的遮罩（.sidebar-overlay.open）、
 *     手机底栏「集货」「账号」那种选一项的小面板（.phone-tab-sheet）。
 *     这几个没去加 aria-modal / role=dialog：加了手机 app 的返回键（app-shell/native-app.ts）会换一种方式处理它们，跟这件事无关，不碰。
 * 页面自己没标的弹窗（装柜页的选件数）由页面自己另外看。
 */
export const BLOCKING_DIALOG_SELECTOR =
  '[data-sanity-dialog], [aria-modal="true"], dialog[open], [data-blocking-dialog], .sidebar-overlay.open, .phone-tab-sheet';

export function blockingDialogOpen(): boolean {
  if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return false;
  return Array.from(document.querySelectorAll(BLOCKING_DIALOG_SELECTOR)).some(shown);
}

function shown(el: Element): boolean {
  if (el.getClientRects().length === 0) return false; // display:none、还没挂上去
  return typeof getComputedStyle !== "function" || getComputedStyle(el).visibility !== "hidden";
}
