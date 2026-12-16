/**
 * Double H App 推送里带的「点开后去哪一页」的合格规则（2026-12-12，手机推送第 56 轮从后台 push-devices/message.ts 原样挪过来）。
 * 后台发推送前验一遍，App 页面点开推送时再验一遍，两边引用的是这同一份。只算不发，不碰库、不碰网络，浏览器和 Node 都能跑。
 */

/** 页面地址最长这么多字，超过的当成不合格 */
export const PUSH_PATH_MAX = 512;

/** 尾货栏目下能从推送打开的页面（第 77 轮）：/m/clearance、/m/clearance/products/编号、/m/clearance/inquiries/编号、/m/clearance/bills/编号 */
const SOURCING_PUSH_PATH = /^\/m\/sourcing(?:\/(?:products|inquiries|quotes)\/[A-Za-z0-9_-]{1,64})?$/;
const CLEARANCE_PUSH_PATH = /^\/m\/clearance(?:\/(?:products|inquiries|bills)\/[A-Za-z0-9_-]{1,64})?$/;

/**
 * 点开后去的页面地址：只许是 /m 或 /m/ 下面的站内路径（可以带 ? 查询）。合格返回原样，不合格返回 null（调用方就不带这一项）。
 * 挡掉的：外部网址（http://、https://、任何带冒号协议的）、两个斜杠开头的（//evil.com 浏览器会当成外部网站）、
 * 反斜杠（有的浏览器把 \ 当 /）、路径里再出现 // 、. 和 .. 这种往上跳的段、百分号转义过的斜杠 / 反斜杠 / 点、
 * 空白和控制字符、英文以外的字、# 片段、不在 /m 下面的路径（/admin、/mx、/m2 …）、
 * ? 后面的参数里夹带网址的（next=//evil.com、u=https://evil.com、带 @ 的）。
 * ⚠️ 两种看法都要过（CLAUDE.md 第 38 条）：自己按字符查一遍，再让 URL 解析一遍，解析出来必须还在同一个站、路径一个字没变。
 */
export function safePushPath(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > PUSH_PATH_MAX) return null;
  // 只许看得见的英文字符；反斜杠、#、引号、尖括号这些地址里用不着的符号一律不收
  if (!/^[A-Za-z0-9/_\-.~?=&%+,:@!*]+$/.test(raw)) return null;
  const q = raw.indexOf("?");
  const pathname = q === -1 ? raw : raw.slice(0, q);
  if (pathname !== "/m" && !pathname.startsWith("/m/")) return null;
  // 路径部分只许字母、数字和几个安全符号（冒号、@ 哪里都不许：路径里这一条挡，? 后面的下面挡）
  if (!/^[A-Za-z0-9/_\-.~%]+$/.test(pathname)) return null;
  if (pathname.includes("//")) return null;
  if (pathname.split("/").some((seg) => seg === "." || seg === "..")) return null;
  // 问号后面的参数里不许再夹带网址（第 53 轮收紧）：两个斜杠连着、冒号、@ 一律不收，转义过的冒号（%3A）和 @（%40）也不收
  // （转义过的斜杠 %2F 下面本来就挡）。正常的参数（?q=10061&tab=2）用不着这些。
  if (q !== -1 && (/\/\/|[:@]/.test(raw.slice(q + 1)) || /%(3a|40)/i.test(raw.slice(q + 1)))) return null;
  if (/%(2e|2f|5c|25|00)/i.test(raw) || /%(?![0-9A-Fa-f]{2})/.test(raw)) return null;
  // 尾货（第 77 轮）：/m/clearance 下面只许四种页面 —— 栏目本身、商品详情、询单对话、账单详情，编号只许字母数字和 _ -，不带 ? 参数
  if ((pathname === "/m/clearance" || pathname.startsWith("/m/clearance/")) && (q !== -1 || !CLEARANCE_PUSH_PATH.test(pathname))) return null;
  if ((pathname === "/m/sourcing" || pathname.startsWith("/m/sourcing/")) && (q !== -1 || !SOURCING_PUSH_PATH.test(pathname))) return null;
  try {
    const base = "https://app.invalid";
    const u = new URL(raw, base);
    if (u.origin !== base || u.pathname !== pathname || u.username || u.password || u.hash) return null;
    if (u.search !== (q === -1 ? "" : raw.slice(q)) && !(q === raw.length - 1 && u.search === "")) return null;
  } catch {
    return null;
  }
  return raw;
}
