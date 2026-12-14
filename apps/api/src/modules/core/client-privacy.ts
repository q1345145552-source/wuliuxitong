/**
 * 对外（客户 / 免登录）下发数据前的脱敏。**唯一定义处。**
 *
 * 用户红线：**客户不能看到柜号。**
 *
 * 柜号会从三条缝里漏出去，堵一条不够：
 *   ① 字段：shipments.batchNo、containers[].containerNo —— 直接就是柜号
 *   ② 正文：装柜时写的轨迹备注是「装入柜子 SELU4640250（分装 30件）」，柜号藏在句子里；
 *      **还有一种**：事后补建柜子时写的「到达凭祥口岸（随柜 L2608219129 补记）」——
 *      2026-08-29 上线前排查才发现这种一直没堵（生产实测 9 条轨迹 / 3 张运单在漏）
 *   ③ 免登录查轨迹：连账号都不用，只要运单号 + 手机后 4 位
 *
 * ⚠️ 2026-08-11 审出来的：①③ 两条一直没堵 ——
 *    /client/shipments/search 照发 batchNo（19 张运单 / 8 个客户），
 *    /public/track 照发 batchNo 且备注原样下发（136 张运单 / 21 个客户）。
 *    「前端不显示」不算堵住 —— 数据到了浏览器就是泄漏，开发者工具一开就能看到。
 *    **对外接口一律不下发，而不是让前端别显示。**
 */

/**
 * 把轨迹备注里的柜号抹掉，只留「已装柜」和后面的分装件数。
 *
 * 柜号后面可能紧跟「（分装 N件）」，中间没有空格，
 * 所以匹配到括号就停，别把后半句一起吃掉。
 *
 * @param remark 原始备注
 * @param hide   true=对外（客户/免登录），要抹；false=内部（员工/管理员），原样返回
 */
/** 正则转义 —— 柜号里可能有 . - 之类的字符，直接拼进正则会变成通配 */
function escapeForRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 国际标准柜号（ISO 6346）：3 个字母 + U/J/Z + 6 位数字 + 1 位校验码，中间偶尔带个空格。
 * 员工手写、系统里没录过的海运柜号靠这一条认（2026-09-28 Codex 复核：卸柜会删掉柜内记录，
 * 原来那个柜号就不在「这票货装过的柜」名单里了，之前备注里写的柜号会重新露出来）。
 * 生产库只读核过（2026-09-28）：运单号没有一个长这样（SZ / YW / GZ / JL 开头），不会误抹。
 */
const ISO_CONTAINER_NO_RE = /\b[A-Z]{3}[UJZ]\s?\d{6}\s?\d\b/gi;

/** 同一份柜号清单（同一个数组）只编译一次：客户运单列表一次要抹几千条备注，柜号几百个 */
const matcherCache = new WeakMap<readonly string[], RegExp | null>();
function containerNosMatcher(list: readonly string[]): RegExp | null {
  if (matcherCache.has(list)) return matcherCache.get(list) ?? null;
  const parts = [...new Set(list.map((no) => String(no ?? "").trim()).filter((no) => no.length >= 4))]
    // 长的排前面：一个柜号是另一个的前缀时先把长的整个抹掉
    .sort((a, b) => b.length - a.length)
    .map(escapeForRegExp);
  const re = parts.length > 0 ? new RegExp(parts.join("|"), "gi") : null;
  matcherCache.set(list, re);
  return re;
}

export function sanitizeRemarkForClient(remark: string, hide: boolean, containerNos: readonly string[] = []): string {
  if (!hide) return remark;
  /* ③ ⚠️ **按真实柜号精确抹一遍**（2026-09-24 复核抓到，Codex 报的，实测确认）。
     上面①②那两条正则只认「装入柜子 XXX」和「（随柜 XXX 补记）」两种**固定写法**。
     可员工推状态时那个备注框是**随便写的**，写成「柜号 MEDU1234567 已开船」
     或者干脆只填个柜号，两条正则一条都认不出来，原样就发给客户了
     （2026-09-24 测试库实测：备注和「下一站」两处都漏）。
     所以调用方把这票货真实装的柜号传进来，按号精确抹 —— 不猜写法，只认号。
     太短的号不抹：3 个字符以下容易误伤正常文字。
     2026-09-28 起调用方传的是「这票货的柜 + 本公司全部柜号」（core/container-nos.ts），
     再加一道按标准柜号样子认（ISO_CONTAINER_NO_RE），接住手写的、系统里没录过的。 */
  let out = remark;
  const matcher = containerNosMatcher(containerNos);
  if (matcher) out = out.replace(matcher, "柜号已隐藏");
  out = out.replace(ISO_CONTAINER_NO_RE, "柜号已隐藏");
  return (
    out
      // ① 装柜当时写的：「装入柜子 SELU4640250（分装 30件）」
      .replace(/装入柜子\s*[^\s（(]+/g, "已装柜")
      /**
       * ② ⚠️ **随柜补记的那种**（2026-08-29 上线前排查补的）。
       *
       * 员工事后补建柜子时，系统会给这票货补一串历史轨迹，备注写成
       *   「到达凭祥口岸（随柜 L2608219129 补记）」
       *   「已封柜（随柜 L2608219129 补记）」
       * 柜号就夹在这句话里。上面①那条正则只认「装入柜子 XXX」这一种写法，
       * **认不出这一种**，于是原样发给了客户。
       *
       * 生产库只读实测（2026-08-29）：**9 条轨迹、3 张运单**正在漏，
       * 客户在「我的订单」和「查轨迹」两个地方都看得到。
       * 这是上线前就存在的老洞，不是这次改动弄坏的，顺手一起堵上。
       *
       * 抹成「（随柜补记）」而不是整段删掉 —— 客户需要知道
       * 「这条是事后补的，不是实时记录」，那个信息本身没问题。
       */
      .replace(/（随柜\s*[^\s）)]+\s*补记）/g, "（随柜补记）")
      .replace(/\(随柜\s*[^\s）)]+\s*补记\)/g, "（随柜补记）")
  );
}

/**
 * 员工 / 管理员**手写**的一段话里写着「柜号: XXX」：从「柜号:」抹到换行 / 标点为止
 * （柜号带空格、系统里没录过的写法都能盖住）。普通版集货 08-28、仓库版 09-29 起就这么抹，这里是同一条正则。
 */
export function maskLabeledContainerNo(text: string): string {
  return text.replace(/柜号\s*[:：][^\n，,。；;、]*/g, "柜号（不对外显示）");
}

/**
 * 员工 / 管理员手写、要给客户或代理看的一段话（取消原因、撤销付款原因、驳回原因……）抹柜号：
 * 先抹「柜号: …」，再按真实柜号 + 标准柜号样子各抹一遍。containerNos 用 core/container-nos.ts 取。
 * 2026-10-14 全系统审查：客户钱包流水的备注、代理仓库版集货详情的取消 / 驳回原因原来没走这一道，柜号原样给了出去。
 */
export function maskFreeTextForClient(text: string, containerNos: readonly string[] = []): string {
  return sanitizeRemarkForClient(maskLabeledContainerNo(text), true, containerNos);
}

// 同一次导出共用一份名单，避免每票都扫一遍全公司柜号。其他客户端接口不启用短号匹配。
const receiptMatcherCache = new WeakMap<readonly string[], { known: string[]; short: RegExp | null }>();
function receiptMatchers(list: readonly string[]) {
  const cached = receiptMatcherCache.get(list);
  if (cached) return cached;
  // companyContainerNosForMasking 已含去空白的写法，且排除了客户自己的运单号。
  const known = list.map((no) => no.replace(/\p{Cf}/gu, "").trim()).filter(Boolean);
  const tokens = [...new Set(known.filter((no) => no.length < 4 && !/\s/.test(no)))]
    .sort((a, b) => b.length - a.length)
    .map((no) => [...no].map(escapeForRegExp).join("\\s*"));
  // 同时取出「柜号是/为」和「号柜/柜」，替换整段称呼，不留下「柜号是柜号已隐藏」。
  const short = tokens.length ? new RegExp(
    String.raw`(柜号\s*[是为]\s*(?:[:：]\s*)?)?` +
    String.raw`(?<![a-z0-9])(${tokens.join("|")})(?![a-z0-9])` +
    String.raw`(\s*号\s*柜(?![台号])|\s*柜(?![号台型子]))?`, "gi",
  ) : null;
  const matchers = { known, short };
  receiptMatcherCache.set(list, matchers);
  return matchers;
}

// 先识别“这是柜号列表”的语境，再查每个号码是否登记。未登记的数字不打断列表，数量和说明会打断。
const receiptLabel = String.raw`(?:柜号(?:\s*[是为])?|柜子|随柜|装柜|货柜)\s*(?:[:：]\s*)?`;
const afterReceiptLabel = new RegExp(receiptLabel + "$");
const afterReceiptList = new RegExp(
  String.raw`${receiptLabel}(?:(?:柜号已隐藏|(?:[a-z.-]\s*)*\d(?:\s*[-.a-z0-9])*)\s*、\s*)+$`, "i",
);
// 订单支持箱、袋；备注里也会用件、个等。列表终点和分段匹配必须使用同一组量词。
const receiptQuantityUnits = "箱袋件包托个台套盒捆板";
// 号码右侧若接的是数量，不把「123 - 3件」当作运单号 123-3。
const receiptIdContinuation = new RegExp(
  String.raw`^[^\S\r\n]*[._/-][^\S\r\n]*(?!\d+\s*[${receiptQuantityUnits}])[a-z0-9]`, "i",
);
const receiptListItemEnd = new RegExp(String.raw`^(?:\s*(?:[、，,。；;]|$)|\s+(?=[^\s\d号${receiptQuantityUnits}]))`);
// 不论 12 是否登记，都不能把「柜号是12 3件」拼成 123。只在数量前断开，保留原空格。
const receiptQuantityBoundary = new RegExp(
  String.raw`(?<=(?:${receiptLabel}|、\s*)\d(?:\s*\d){0,2})(?=\s+\d+\s*[${receiptQuantityUnits}])`,
);

/**
 * 装柜管理的客户签收单：备注常把一个号码分成几段写。只在匹配时忽略间隔，
 * 按原文位置替换，不能把电话、地址和其他派送说明里的空格也删掉。
 * 沿用公司名单、长号优先和运单号排除规则；不改变整柜清单、正式派送和轨迹的处理。
 */
export function sanitizeReceiptRemark(remark: string, containerNos: readonly string[]): string {
  if (!remark) return "";
  const { known, short } = receiptMatchers(containerNos);
  const matcher = containerNosMatcher(known);
  const parts = remark.replace(/\p{Cf}/gu, "").split(receiptQuantityBoundary);
  const masked = parts.map((part) => maskReceiptCodes(part, matcher, short)).join("");
  const text = sanitizeRemarkForClient(masked, true, known);
  return maskLabeledContainerNo(text.replace(/柜号\s*[:：]\s*柜号已隐藏/g, "柜号已隐藏"));
}

function maskReceiptCodes(text: string, matcher: RegExp | null, short: RegExp | null): string {
  if (matcher && /\s/.test(text)) {
    const offsets: number[] = [];
    let compact = "";
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue;
      offsets.push(i);
      compact += text[i];
    }
    let start = 0;
    let masked = "";
    for (const match of compact.matchAll(matcher)) {
      masked += text.slice(start, offsets[match.index]) + "柜号已隐藏";
      start = offsets[match.index + match[0].length - 1] + 1;
    }
    text = masked + text.slice(start);
  } else if (matcher && short) {
    // 没有空格也要长号优先，否则「柜号是123-456」会先抹掉短号 123，留下 -456。
    text = text.replace(matcher, "柜号已隐藏");
  }
  // 没有登记的标准海运柜号也可能分段写。先抹已识别的号，保住号后面的说明；
  // 对仍认不出的「柜号：…」再按标注兜底。
  text = text.replace(/\b(?:[A-Z]\s*){3}[UJZ](?:\s*\d){7}\b/gi, "柜号已隐藏");
  // 手填的 A12 等短号只认独立词。纯数字短号只认整条备注或明确的柜号语境，别误抹电话、件数。
  if (short) {
    const trimmed = text.trim();
    text = text.replace(short, (match, prefix: string | undefined, code: string, suffix: string | undefined, offset: number) => {
      // 字母短号沿用原规则，只替换号码，不吞掉「A12 柜里易碎」中的空格或「柜」。
      if (/[a-z]/i.test(code)) return (prefix ?? "") + "柜号已隐藏" + (suffix ?? "");
      // 完整长号已先处理；不截取客户运单号 YW- 123 的尾段或 123 - 1 的首段。
      // 连接符两侧容许同一行内的空白，只判断边界，不改原文。
      const start = offset + (prefix?.length ?? 0);
      const joinedLeft = /[a-z0-9][^\S\r\n]*[._/-][^\S\r\n]*$/i.test(text.slice(0, start));
      const joinedRight = receiptIdContinuation.test(text.slice(start + code.length));
      if (joinedLeft || joinedRight) return match;
      if (suffix?.includes("号") || trimmed === code) return "柜号已隐藏";
      const before = text.slice(0, offset);
      const labeled = prefix || afterReceiptLabel.test(before);
      // 「柜号是123、12」共用标注；「柜号是123、12件」则不能抹掉数量。
      const listed = afterReceiptList.test(before) && receiptListItemEnd.test(text.slice(offset + match.length));
      // 已有前置标注时，后面的单个「柜」可能属于下一句话，例如「柜号是123 柜里易碎」。
      if (labeled || listed) return "柜号已隐藏" + (suffix ?? "");
      // 「123柜」须在句首、分隔符或指代词后，避免把「共123柜」等数量当作编号。
      const named = suffix && /(?:^|[，,。；;、随跟第])\s*$/.test(before);
      return named ? "柜号已隐藏" : match;
    });
  }
  return text;
}
