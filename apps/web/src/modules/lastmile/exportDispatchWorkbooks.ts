import JSZip from "jszip";
import { apiBaseUrl, authHeaders, parseApiResponse, fetchWithSession as fetch } from "../../services/core-api";
import { beijingToday } from "../shared/beijing-date";

export type LastmileExportShipment = {
  lastmileOrderId: string;
  trackingNo: string;
  /**
   * 对外显示的号（2026-12-26 两个「按客户导出签收单」的接口下发；2026-12-30 柜子派送清单接口也下发）：没分柜的子单是原单号。
   * 用在客户签收单「单号」、柜子派送清单「运单号」那一格；合并格子、去重、算票数照旧认 trackingNo。老接口不下发就照旧印 trackingNo
   */
  displayTrackingNo?: string;
  parentTrackingNo: string;
  itemName: string;
  packageCount: number;
  packageUnit: string;
  /** null = 这票货没填重量。⚠️ 后端会原样下发 null，别在类型上写死非空 */
  weightKg: number | null;
  /** null = 没填体积，同上 */
  volumeM3: number | null;
  /**
   * 这一票货的长/宽/高（2026-08-27 加）。
   * 装柜导出原来 products 一直是空数组（柜里放的是分柜后的子运单，
   * 产品行属于原订单，展开会把件数重复算回整票），
   * 结果就是清单上那三列**从来没填过东西**。现在后端在运单这一层直接给尺寸。
   * （2026-10-07 起整张订单都在这一票时会带产品行、按产品展开，见 productLinesKeepTotals；
   *  货拆在几个柜时仍是空数组，走这里的运单级尺寸。）
   * 一票货有多个不同尺寸时后端会给 "60/50" 这样的字符串，那种情况留空（打印表格的格子放不下）。
   */
  lengthCm?: number | string | null;
  widthCm?: number | string | null;
  heightCm?: number | string | null;
  remark: string;
  status: string;
  containerNos: string[];
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  products: Array<{
    itemName: string;
    packageCount: number;
    lengthCm: number | null;
    widthCm: number | null;
    heightCm: number | null;
    weightKg: number | null;
  }>;
  /**
   * true = 这是分柜后的单，因为整张订单的货都在这一票里才展开了产品行（2026-10-07 加）。
   * 这时每行的方数/重量**不按产品行自己重算**，而是把本票的 volumeM3 / weightKg 按产品分摊 ——
   * 展开前印的是哪个合计，展开后加起来还是哪个（整柜清单上那是实际装柜体积，CLAUDE.md 第 33 条）。
   * 不传 / false：照旧（没分过柜的整票按产品行自己算）。
   */
  productLinesKeepTotals?: boolean;
};

export type LastmileExportCustomer = {
  clientId: string;
  contactName: string;
  contactPhone: string;
  address: string;
  addressLabel: string;
  shipments: LastmileExportShipment[];
};

export type LastmileExportData = {
  containerId: string;
  containerNo: string;
  containerType: string;
  origin: string;
  destination: string;
  carrierInfo: string;
  deliveryNo: string;
  scope: "container" | "customer";
  carrierName: string;
  driverName: string;
  licensePlate: string;
  phoneNumber: string;
  deliveryDate: string;
  status: string;
  customerCount: number;
  shipmentCount: number;
  signedCount: number;
  totalPackageCount: number;
  totalVolumeM3: number | null; // 装柜客户单整份都没有方数时为 null
  totalWeightKg: number;
  containerNos: string[];
  customers: LastmileExportCustomer[];
  generatedAt: string;
};

export type TemplateLine = {
  /**
   * 这一行来自第几票（整份数据里所有 shipments 的出现顺序，跨客户连续编号，从 0 数，2026-10-07 加）。
   * 一票按产品展开成几行时，这几行的 shipmentIndex 相同 —— 整柜清单和客户签收单都靠它判断「哪几行是同一票」，
   * 好把唛头/运单号等格子合并、整票不跨页、（签收单）序号按票编。按出现顺序编号，不依赖运单号是否唯一。
   * ⚠️ 不能每个客户从 0 重数：上一个客户最后一票和下一个客户第一票会撞号，两票被合并成一格（test-lastmile-export 第 28 项）。
   */
  shipmentIndex: number;
  clientId: string;
  trackingNo: string;
  /** 印给人看的号（2026-12-26）：没分柜的子单是原单号。客户签收单「单号」那一格（12-26 第一批）、
   *  柜子派送清单「运单号」那一格（12-30 第二批）用它；合并格子、去重、算票数照旧认 trackingNo */
  displayTrackingNo: string;
  itemName: string;
  packageCount: number;
  /** null = 这票货压根没填体积，不是 0。导出时要留空格子，不能印成 0 */
  volumeM3: number | null;
  /** null = 没填重量，同上 */
  weightKg: number | null;
  /**
   * ⚠️ 可能是字符串。一票货里有好几个不同尺寸时，后端给的是「60/50」这种并排写法
   * （orders/routes.ts:1657）。原来这里只收数字、字符串一律丢成 null，
   * 结果**多尺寸的整柜导出，长宽高三格全是空白**（2026-08-28 老板实测；单尺寸正常）。
   * 现在原样留着，写进 Excel 时数字走数字格、字符串走文本格。
   * 长宽高不参与合计（lineTotal 从没拿这三个 key 调用过），所以不会影响任何求和。
   */
  lengthCm: number | string | null;
  widthCm: number | string | null;
  heightCm: number | string | null;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  remark: string;
};

const TEMPLATE_PATHS = {
  container: "/templates/lastmile/internal-dispatch-template.xlsx",
  customer: "/templates/lastmile/customer-receipt-template.xlsx",
} as const;
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function fetchContainerExportData(containerId: string): Promise<LastmileExportData> {
  const query = new URLSearchParams({ id: containerId });
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/export-data?${query.toString()}`, {
    headers: { ...authHeaders() },
  });
  return parseApiResponse<LastmileExportData>(response);
}

export async function fetchLastmileCustomerExportData(deliveryNo: string, clientId: string): Promise<LastmileExportData> {
  const query = new URLSearchParams({ deliveryNo, clientId });
  const response = await fetch(`${apiBaseUrl()}/admin/lastmile/customer-export-data?${query.toString()}`, {
    headers: { ...authHeaders() },
  });
  return parseApiResponse<LastmileExportData>(response);
}

/**
 * 装柜管理「按客户导出派送单」的数据（2026-12-14）：一个柜里一个客户的货。
 * 后端已经按给客户的单子处理好：柜号一个不给、备注里的柜号抹掉、派送日期司机车牌留空（loading-manifests/routes.ts）。
 */
export async function fetchContainerCustomerExportData(containerId: string, clientId: string, signal: AbortSignal): Promise<LastmileExportData> {
  const query = new URLSearchParams({ id: containerId, clientId });
  const response = await fetch(`${apiBaseUrl()}/staff/loading-manifests/customer-export-data?${query.toString()}`, {
    signal,
    headers: { ...authHeaders() },
  });
  return parseApiResponse<LastmileExportData>(response);
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

class SharedStringsEditor {
  private readonly additions: string[] = [];
  /** textAt 用的缓存：模板原有那几条的文字；blankOriginal / replaceInOriginal 改过以后作废 */
  private originalTexts: string[] | null = null;
  private readonly originalCount: number;
  private readonly originalUniqueCount: number;
  private readonly prefix: string;

  constructor(private xml: string) {
    this.prefix = /<([A-Za-z_][\w.-]*:)?sst\b/.exec(xml)?.[1] ?? "";
    const itemCount = [...xml.matchAll(new RegExp(`<${escapeRegExp(this.prefix)}si\\b`, "g"))].length;
    this.originalCount = Number(/\bcount="(\d+)"/.exec(xml)?.[1] ?? itemCount);
    this.originalUniqueCount = Number(/\buniqueCount="(\d+)"/.exec(xml)?.[1] ?? itemCount);
  }

  /**
   * 把模板里**原有**的、文字满足 match 的共享字符串清成空串，返回它们的下标（2026-09-15）。
   *
   * ⚠️ 只清内容、**不删 `<si>`**：单元格是按「第几条」引用共享字符串的，
   *    删掉一条，后面所有编号整体前移，整张表串字；add() 给新字符串编号也是按原条数算的。
   */
  blankOriginal(match: (text: string) => boolean): Set<number> {
    const p = escapeRegExp(this.prefix);
    this.originalTexts = null;
    const blanked = new Set<number>();
    let index = 0;
    this.xml = this.xml.replace(new RegExp(`<${p}si\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}si>)`, "g"), (block) => {
      const current = index;
      index += 1;
      const text = [...block.matchAll(new RegExp(`<${p}t\\b[^>]*>([\\s\\S]*?)<\\/${p}t>`, "g"))].map((m) => m[1]).join("");
      if (!match(unescapeXml(text))) return block;
      blanked.add(current);
      return `<${this.prefix}si><${this.prefix}t xml:space="preserve"></${this.prefix}t></${this.prefix}si>`;
    });
    return blanked;
  }

  /**
   * 把模板里**原有**共享字符串中的一段文字换成另一段（2026-09-15）。
   * 只改 `<t>` 里的字，不增删 `<si>`，编号不变。必须在任何 add() 之前调用，
   * 这样只会改到模板自带的字，不会碰到导出时写进去的客户数据。返回改了几处。
   */
  replaceInOriginal(from: string, to: string): number {
    const p = escapeRegExp(this.prefix);
    this.originalTexts = null;
    let changed = 0;
    this.xml = this.xml.replace(new RegExp(`(<${p}t\\b[^>]*>)([\\s\\S]*?)(<\\/${p}t>)`, "g"), (whole, open: string, body: string, close: string) => {
      if (!body.includes(from)) return whole;
      changed += 1;
      return `${open}${body.split(from).join(to)}${close}`;
    });
    return changed;
  }

  add(value: string | number | null | undefined): number {
    const index = this.originalUniqueCount + this.additions.length;
    this.additions.push(String(value ?? ""));
    return index;
  }

  /** 第 index 条共享字符串的文字（模板原有的按当前内容读，含 blankOriginal / replaceInOriginal 改过的；导出新加的读 additions） */
  textAt(index: number): string {
    if (index >= this.originalUniqueCount) return this.additions[index - this.originalUniqueCount] ?? "";
    if (!this.originalTexts) {
      const p = escapeRegExp(this.prefix);
      this.originalTexts = [...this.xml.matchAll(new RegExp(`<${p}si\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}si>)`, "g"))].map((block) => unescapeXml(
        [...block[0].matchAll(new RegExp(`<${p}t\\b[^>]*>([\\s\\S]*?)<\\/${p}t>`, "g"))].map((m) => m[1]).join(""),
      ));
    }
    return this.originalTexts[index] ?? "";
  }

  finish(): string {
    if (this.additions.length === 0) return this.xml;
    const items = this.additions.map((value) => `<${this.prefix}si><${this.prefix}t xml:space="preserve">${escapeXml(value)}</${this.prefix}t></${this.prefix}si>`).join("");
    const count = this.originalCount + this.additions.length;
    const uniqueCount = this.originalUniqueCount + this.additions.length;
    let output = this.xml;
    output = /\bcount="\d+"/.test(output)
      ? output.replace(/\bcount="\d+"/, `count="${count}"`)
      : output.replace(`<${this.prefix}sst`, `<${this.prefix}sst count="${count}"`);
    output = /\buniqueCount="\d+"/.test(output)
      ? output.replace(/\buniqueCount="\d+"/, `uniqueCount="${uniqueCount}"`)
      : output.replace(`<${this.prefix}sst`, `<${this.prefix}sst uniqueCount="${uniqueCount}"`);
    return output.replace(`</${this.prefix}sst>`, `${items}</${this.prefix}sst>`);
  }
}

/** 往 styles.xml 的某个列表（borders / cellXfs）末尾追加条目，并把 count 改成新的总数 */
function appendToStyleList(xml: string, name: string, items: string[], count: number): string {
  const pattern = new RegExp(`(<(?:[A-Za-z_][\\w.-]*:)?${name}\\b)([^>]*)>([\\s\\S]*?)(<\\/(?:[A-Za-z_][\\w.-]*:)?${name}>)`);
  if (!pattern.test(xml)) throw new Error(`模板格式不符：样式表缺少 ${name}`);
  return xml.replace(pattern, (_match, open: string, attributes: string, body: string, close: string) => {
    const counted = /\bcount="\d+"/.test(attributes) ? attributes.replace(/\bcount="\d+"/, `count="${count}"`) : `${attributes} count="${count}"`;
    return `${open}${counted}>${body}${items.join("")}${close}`;
  });
}

/**
 * styles.xml 编辑器：按需克隆出「去掉某几条边框 / 换底色」的单元格样式（2026-10-07）。
 *
 * 为什么要有：模板的格子大多四周都是细边框，合并以后，块里面那些格子之间的边还留在文件里。
 * Excel、苹果预览会把合并块里面的边藏起来，可老板用的看表软件照画 —— 合并格中间一条线，跟没合并一样
 * （2026-10-07：「并没有真的实现合并，因为我发现还有一条线」，接着又指出表头柜号那几格「也还是不合并状态」）。
 * 做法：把合并区域里面那几条边从格子的样式上真正去掉（见 clearMergedInteriorBorders，那里写了取舍：
 *   「每格各画各的」和「只按左上角画整块框」两类软件没法同时照顾，按老板在用的前一类来）。
 *
 * ⚠️ 只在末尾追加、不改原有条目：单元格是按「第几个样式」引用的，改原来的会连带改掉模板别处的格子。
 *    去不去都一样的（那条边本来就没有）不克隆，原样返回。
 */
const BORDER_EDGES = ["left", "right", "top", "bottom"] as const;
type BorderEdge = (typeof BORDER_EDGES)[number];

/** 给 XML 元素的开始标签设一个属性（有就改值，没有就加在标签名后面） */
function setXmlAttribute(element: string, name: string, value: string): string {
  return new RegExp(`\\b${name}="[^"]*"`).test(element)
    ? element.replace(new RegExp(`\\b${name}="[^"]*"`), `${name}="${value}"`)
    : element.replace(/^<([\w.:-]+)/, `<$1 ${name}="${value}"`);
}

class CellStyleEditor {
  private readonly prefix: string;
  private readonly fonts: string[];
  private readonly borders: string[];
  private readonly xfs: string[];
  private readonly addedFonts: string[] = [];
  private readonly addedBorders: string[] = [];
  private readonly addedXfs: string[] = [];
  private readonly cache = new Map<string, number>();
  /** 同一条原边框去掉同样的边，只追加一次（好几个样式共用 borderId=1） */
  private readonly borderCache = new Map<string, number>();

  constructor(private readonly xml: string) {
    this.prefix = xmlPrefix(xml, "styleSheet");
    const p = escapeRegExp(this.prefix);
    this.fonts = [...xmlBlock(xml, "fonts").matchAll(new RegExp(`<${p}font\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}font>)`, "g"))].map((m) => m[0]);
    this.borders = [...xmlBlock(xml, "borders").matchAll(new RegExp(`<${p}border\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}border>)`, "g"))].map((m) => m[0]);
    this.xfs = [...xmlBlock(xml, "cellXfs").matchAll(new RegExp(`<${p}xf\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}xf>)`, "g"))].map((m) => m[0]);
  }

  private fontAt(index: number): string | undefined {
    return index < this.fonts.length ? this.fonts[index] : this.addedFonts[index - this.fonts.length];
  }

  /**
   * 照 style 克隆一个样式，只改 mutate 改的那一点（2026-12-04 起换字体、开自动换行、改数字格式都走这里）。
   * 改完跟原来一样就不克隆；同一个 key 只克隆一次。跟 restyle 一样只在末尾追加，原有条目一个字不动。
   */
  private cloneXf(style: number, key: string, mutate: (xf: string) => string): number {
    const xf = this.xfAt(style);
    if (!xf) throw new Error(`模板格式不符：找不到第 ${style} 号单元格样式`);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const clone = mutate(xf);
    if (clone === xf) {
      this.cache.set(key, style);
      return style;
    }
    const index = this.xfs.length + this.addedXfs.length;
    this.addedXfs.push(clone);
    this.cache.set(key, index);
    return index;
  }

  /**
   * 跟 style 一样、只是字体换成 fontName（2026-12-04）。
   * 为什么：模板几乎全用「微软雅黑」，里面没有泰文字。老板用的看表软件遇到泰文就把上下标拆散，
   * 字旁边带着虚线圈（截图：泰文页标题、表头、地址、「ผู้ส่งสินค้า」）；模板里本来就用 Tahoma 的几格
   * （「ใบจัดส่งสินค้า」「ผู้ลงนามรับสินค้า」）在同一个软件里显示正常。Tahoma 苹果、Windows 都自带，有泰文字。
   * 新字体只换名字，去掉字符集（原来是 GB2312）和主题字体，字号、粗细、颜色不变。
   */
  withFont(style: number, fontName: string): number {
    const p = escapeRegExp(this.prefix);
    return this.cloneXf(style, `font:${style}:${fontName}`, (xf) => {
      const fontId = Number(/\bfontId="(\d+)"/.exec(xf)?.[1] ?? 0);
      const font = this.fontAt(fontId);
      if (!font) throw new Error(`模板格式不符：找不到第 ${fontId} 号字体`);
      if (new RegExp(`<${p}name\\b[^>]*\\bval="([^"]*)"`).exec(font)?.[1] === fontName) return xf;
      let clone = font
        .replace(new RegExp(`<${p}charset\\b[^>]*\\/>`, "g"), "")
        .replace(new RegExp(`<${p}scheme\\b[^>]*\\/>`, "g"), "");
      const named = escapeXml(fontName);
      if (new RegExp(`<${p}name\\b`).test(clone)) {
        clone = clone.replace(new RegExp(`(<${p}name\\b[^>]*\\bval=")[^"]*(")`), `$1${named}$2`);
      } else if (/\/>$/.test(clone)) {
        clone = clone.replace(/\s*\/>$/, `><${this.prefix}name val="${named}"/></${this.prefix}font>`);
      } else {
        clone = clone.replace(new RegExp(`<\\/${p}font>$`), `<${this.prefix}name val="${named}"/></${this.prefix}font>`);
      }
      const existing = this.fonts.indexOf(clone);
      const added = this.addedFonts.indexOf(clone);
      let newFontId: number;
      if (existing >= 0) newFontId = existing;
      else if (added >= 0) newFontId = this.fonts.length + added;
      else {
        newFontId = this.fonts.length + this.addedFonts.length;
        this.addedFonts.push(clone);
      }
      return setXmlAttribute(setXmlAttribute(xf, "fontId", String(newFontId)), "applyFont", "1");
    });
  }

  /** 跟 style 一样、只是格子里的字自动换行（2026-12-04：整柜清单的电话格，两个号码挤不下会冒出格子压到地址上） */
  withWrapText(style: number): number {
    const p = escapeRegExp(this.prefix);
    return this.cloneXf(style, `wrap:${style}`, (xf) => {
      const alignment = new RegExp(`<${p}alignment\\b[^>]*?\\/?>`).exec(xf)?.[0];
      if (alignment && /\bwrapText="(?:1|true)"/.test(alignment)) return xf;
      const withWrap = alignment
        ? xf.replace(alignment, setXmlAttribute(alignment, "wrapText", "1"))
        : (/\/>$/.test(xf)
          ? xf.replace(/\s*\/>$/, `><${this.prefix}alignment wrapText="1"/></${this.prefix}xf>`)
          : xf.replace(new RegExp(`(<${p}xf\\b[^>]*>)`), `$1<${this.prefix}alignment wrapText="1"/>`));
      return setXmlAttribute(withWrap, "applyAlignment", "1");
    });
  }

  /** 跟 style 一样、只是数字格式换成 numFmtId（内置格式号，1 = 整数「0」）。2026-12-04：总件数印成「2051.00」 */
  withNumberFormat(style: number, numFmtId: number): number {
    return this.cloneXf(style, `numfmt:${style}:${numFmtId}`, (xf) => (
      Number(/\bnumFmtId="(\d+)"/.exec(xf)?.[1] ?? 0) === numFmtId
        ? xf
        : setXmlAttribute(setXmlAttribute(xf, "numFmtId", String(numFmtId)), "applyNumberFormat", "1")
    ));
  }

  /** 第 index 号样式（模板原有的或这次追加的；补格子算出的新样式会被再处理一次，必须查得到 —— 复核实测会崩） */
  private xfAt(index: number): string | undefined {
    return index < this.xfs.length ? this.xfs[index] : this.addedXfs[index - this.xfs.length];
  }

  private borderAt(index: number): string | undefined {
    return index < this.borders.length ? this.borders[index] : this.addedBorders[index - this.borders.length];
  }

  /** 第 style 号样式的底色（fillId）；样式不存在当 0（没有底色） */
  fillIdOf(style: number): number {
    return Number(/\bfillId="(\d+)"/.exec(this.xfAt(style) ?? "")?.[1] ?? 0);
  }

  /**
   * 跟 style 一模一样、只是去掉 drop 里那几条边、（给了 fillId 时）底色换成 fillId 的样式下标；同一种要求只克隆一次。
   * 跟原样式没区别时（边本来就没画、底色本来就一样）不克隆，直接返回原样式。
   */
  restyle(style: number, drop: ReadonlySet<BorderEdge>, fillId?: number): number {
    const edges = BORDER_EDGES.filter((edge) => drop.has(edge));
    const xf = this.xfAt(style);
    if (!xf) throw new Error(`模板格式不符：找不到第 ${style} 号单元格样式`);
    const fillChanges = fillId !== undefined && fillId !== this.fillIdOf(style);
    if (edges.length === 0 && !fillChanges) return style;
    const key = `${style}:${edges.join(",")}:${fillChanges ? fillId : ""}`;
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;
    const borderId = Number(/\bborderId="(\d+)"/.exec(xf)?.[1] ?? 0);
    const borderKey = `${borderId}:${edges.join(",")}`;
    let newBorderId = this.borderCache.get(borderKey);
    if (newBorderId === undefined) {
      const original = this.borderAt(borderId);
      if (!original) throw new Error(`模板格式不符：找不到第 ${borderId} 号边框`);
      const p = escapeRegExp(this.prefix);
      let border = original;
      for (const edge of edges) {
        border = border.replace(new RegExp(`<${p}${edge}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${p}${edge}>)`), `<${this.prefix}${edge}/>`);
      }
      // 去完边以后跟已有的某条一模一样（模板原有的或刚追加的）就直接用它，不再追加重复条目
      const existing = this.borders.indexOf(border);
      const added = this.addedBorders.indexOf(border);
      if (existing >= 0) {
        newBorderId = existing;
      } else if (added >= 0) {
        newBorderId = this.borders.length + added;
      } else {
        newBorderId = this.borders.length + this.addedBorders.length;
        this.addedBorders.push(border);
      }
      this.borderCache.set(borderKey, newBorderId);
    }
    if (newBorderId === borderId && !fillChanges) {
      this.cache.set(key, style);
      return style;
    }
    let clone = xf;
    if (newBorderId !== borderId) clone = setXmlAttribute(setXmlAttribute(clone, "borderId", String(newBorderId)), "applyBorder", "1");
    if (fillChanges) clone = setXmlAttribute(setXmlAttribute(clone, "fillId", String(fillId)), "applyFill", "1");
    const index = this.xfs.length + this.addedXfs.length;
    this.addedXfs.push(clone);
    this.cache.set(key, index);
    return index;
  }

  finish(): string {
    if (this.addedXfs.length === 0) return this.xml;
    let output = this.xml;
    if (this.addedFonts.length > 0) output = appendToStyleList(output, "fonts", this.addedFonts, this.fonts.length + this.addedFonts.length);
    if (this.addedBorders.length > 0) output = appendToStyleList(output, "borders", this.addedBorders, this.borders.length + this.addedBorders.length);
    return appendToStyleList(output, "cellXfs", this.addedXfs, this.xfs.length + this.addedXfs.length);
  }
}

function xmlPrefix(xml: string, localName: string): string {
  return new RegExp(`<([A-Za-z_][\\w.-]*:)?${localName}\\b`).exec(xml)?.[1] ?? "";
}

function withCellType(attributes: string, type: "s" | "n"): string {
  return `${attributes.replace(/\s+t="[^"]*"/g, "")} t="${type}"`;
}

function withoutCellType(attributes: string): string {
  return attributes.replace(/\s+t="[^"]*"/g, "");
}

function replaceCellXml(sheetXml: string, ref: string, type: "s" | "n", innerXml: string): string {
  const escapedRef = escapeRegExp(ref);
  const prefix = xmlPrefix(sheetXml, "c");
  const tag = `${prefix}c`;
  const emptyCell = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*\\br="${escapedRef}"[^>]*)\\s*\\/>`);
  if (emptyCell.test(sheetXml)) {
    return sheetXml.replace(emptyCell, (_match, attributes: string) => `<${tag}${withCellType(attributes, type)}>${innerXml}</${tag}>`);
  }
  const fullCell = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*\\br="${escapedRef}"[^>]*)>[\\s\\S]*?<\\/${escapeRegExp(tag)}>`);
  if (fullCell.test(sheetXml)) {
    return sheetXml.replace(fullCell, (_match, attributes: string) => `<${tag}${withCellType(attributes, type)}>${innerXml}</${tag}>`);
  }
  throw new Error(`模板格式不符：找不到单元格 ${ref}`);
}

function clearCellXml(sheetXml: string, ref: string): string {
  const escapedRef = escapeRegExp(ref);
  const prefix = xmlPrefix(sheetXml, "c");
  const tag = `${prefix}c`;
  const emptyCell = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*\\br="${escapedRef}"[^>]*)\\s*\\/>`);
  if (emptyCell.test(sheetXml)) {
    return sheetXml.replace(emptyCell, (_match, attributes: string) => `<${tag}${withoutCellType(attributes)}/>`);
  }
  const fullCell = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*\\br="${escapedRef}"[^>]*)>[\\s\\S]*?<\\/${escapeRegExp(tag)}>`);
  if (fullCell.test(sheetXml)) {
    return sheetXml.replace(fullCell, (_match, attributes: string) => `<${tag}${withoutCellType(attributes)}/>`);
  }
  throw new Error(`模板格式不符：找不到单元格 ${ref}`);
}

function unescapeXml(value: string): string {
  return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/**
 * 客户签收单底部那句「📧 请签收后拍照/扫描回传至湘泰货运 | กรุณาถ่ายรูปหรือสแกนส่งกลับ | 微信/Line：____」。
 *
 * 老板 2026-09-15：「直接把这句话去掉，尾端的拆派仓会跟司机对接的」。
 * 模板里有两条：中文页 sheet1!A55（共享字符串第 41 条）、泰文页 sheet2!A64（第 82 条，泰文在前的同义句
 * 「📧 กรุณาถ่ายรูปหรือสแกนส่งกลับ | 请签收后回传 | 微信/Line：____」），两条都认。
 * 上面那句「⚠️ 签字即代表已阅读并同意以上全部条款」不认，要留着。
 */
function isReturnInstructionText(text: string): boolean {
  return /微信\s*\/\s*Line/i.test(text) && /回传|ส่งกลับ/.test(text);
}

/**
 * 删掉引用了指定共享字符串的单元格（整个 `<c>` 去掉）。
 *
 * 为什么是删格子而不是清空：那一格的样式（s=20）带浅黄底色，只清文字会在纸上留一条空黄条。
 * 行本身、行高、合并区域（A55:H55 / A64:J64）都不动（test-dispatch-wrap 第 4 项比对行高 / 打印设置；
 * 一票一行时合并区域也跟模板一样）。2026-10-07 起样式表会在末尾追加「合并格去线、统一底色」用的样式
 * （见 clearMergedInteriorBorders）：A55 删掉后左上角没有格子，这一条合并格整条就是没有底色，跟 Excel 显示一致。
 */
function removeSharedStringCells(sheetXml: string, indexes: Set<number>): string {
  if (indexes.size === 0) return sheetXml;
  const p = escapeRegExp(xmlPrefix(sheetXml, "c"));
  return sheetXml.replace(
    new RegExp(`<${p}c\\b([^>]*)>\\s*<${p}v>(\\d+)<\\/${p}v>\\s*<\\/${p}c>`, "g"),
    (cell, attributes: string, value: string) => (/\bt="s"/.test(attributes) && indexes.has(Number(value)) ? "" : cell),
  );
}

function setTextCell(sheetXml: string, ref: string, value: string | number | null | undefined, strings: SharedStringsEditor): string {
  if (String(value ?? "") === "") return clearCellXml(sheetXml, ref);
  const prefix = xmlPrefix(sheetXml, "c");
  return replaceCellXml(sheetXml, ref, "s", `<${prefix}v>${strings.add(value)}</${prefix}v>`);
}

function setNumberCell(sheetXml: string, ref: string, value: number): string {
  const prefix = xmlPrefix(sheetXml, "c");
  return replaceCellXml(sheetXml, ref, "n", `<${prefix}v>${Number.isFinite(value) ? String(value) : "0"}</${prefix}v>`);
}

/**
 * 数值格子，但**没值时留空而不是写 0**（2026-08-25 新增）。
 *
 * 客户派送签收单是给客户签字的纸质单据。这票货没填体积重量时，
 * 原来会印成「0 m³ / 0 kg」—— 等于白纸黑字告诉客户这箱货没有重量。
 * 空着才是诚实的：不知道就是不知道。
 */
function setOptionalNumberCell(sheetXml: string, ref: string, value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return clearCellXml(sheetXml, ref);
  return setNumberCell(sheetXml, ref, value);
}

/**
 * 长/宽/高专用：一票多尺寸时值是「60/50」这种字符串，
 * 塞进数字格会把 xlsx 写坏，所以字符串走文本格。null 就留空。
 */
function setDimensionCell(
  sheetXml: string,
  ref: string,
  value: number | string | null | undefined,
  strings: SharedStringsEditor,
): string {
  if (value == null || value === "") return sheetXml;
  if (typeof value === "number") return Number.isFinite(value) ? setNumberCell(sheetXml, ref, value) : sheetXml;
  return setTextCell(sheetXml, ref, value, strings);
}

/**
 * 整柜清单的长 / 宽 / 高格（2026-12-04）：数字照旧一格一个数；「35/26/51」这种多尺寸改成一种产品占一行，
 * 格子开自动换行、行高按行数撑开（一张订单的产品尺寸按产品对齐，见后端 aligned-product-dims.ts）。
 */
function setStackedDimensionCell(
  sheetXml: string,
  column: string,
  row: number,
  value: number | string | null | undefined,
  strings: SharedStringsEditor,
  styles: CellStyleEditor,
  fonts: TemplateFonts,
): string {
  if (typeof value !== "string" || !value.includes("/")) return setDimensionCell(sheetXml, `${column}${row}`, value, strings);
  const ref = `${column}${row}`;
  const text = value.split("/").map((part) => part.trim()).join("\n");
  // 字号要在换样式之前量（换完是追加的新样式，量不到模板里的字号）
  const fontSize = cellFontSize(sheetXml, ref, fonts);
  const width = columnWidthOf(sheetXml, column) * Math.min(1, fonts.normalSize / fontSize);
  let xml = setTextCell(sheetXml, ref, text, strings);
  xml = setCellStyle(xml, ref, styles.withWrapText(cellStyleOf(xml, ref)));
  const height = wrapRowHeight(text, width, rowHeightOf(xml, row), fontSize);
  return height == null ? xml : setRowHeight(xml, row, height);
}

function setFormulaCell(sheetXml: string, ref: string, formula: string, cachedValue: number): string {
  const prefix = xmlPrefix(sheetXml, "c");
  return replaceCellXml(sheetXml, ref, "n", `<${prefix}f>${escapeXml(formula)}</${prefix}f><${prefix}v>${Number.isFinite(cachedValue) ? String(cachedValue) : "0"}</${prefix}v>`);
}

/** 半字宽单位的保守字形预算；不把窄字母、泰文声调或组合重音当成宽字。 */
function characterWidth(char: string): number {
  if (/[\p{Nonspacing_Mark}\p{Enclosing_Mark}\u200C\u200D]/u.test(char)) return 0;
  if (/[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(char) || /\p{Extended_Pictographic}/u.test(char)) return 2;
  if (char === "\t") return 4;
  if (/[MWmw@%&]/.test(char)) return 2;
  if (/[ilI1.,'`!|:;\s]/.test(char)) return 0.6;
  if (/[A-Z]/.test(char) || /[\u0E00-\u0E7F]/.test(char)) return 1.5;
  return 1.2;
}

/** 按模板实际字号和列宽估算品名折行；短名不降低或覆盖模板行高。 */
function wrappedLineCount(text: string, columnWidthChars: number): number {
  // Excel 的列宽单位是「默认字体下的字符宽」，中日韩文字大约占两个单位
  const capacity = Math.max(1, Math.floor(columnWidthChars));
  let lines = 0;
  // 显式换行独立成段，CRLF 只算一次；空段同样占一行。
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    lines += 1;
    let used = 0;
    for (const char of paragraph) {
      const width = characterWidth(char);
      if (used > 0 && used + width > capacity) {
        lines += 1;
        used = width;
      } else {
        used += width;
      }
    }
  }
  return lines;
}

/** 字号的 1.35 倍留出字形行距；这里只估高，不改模板字体。 */
const WRAP_LINE_SPACING = 1.35;
/** 超过 20 行保留完整单元格文本但限制行高；极长内容仍需在 Excel 内展开查看。 */
const WRAP_MAX_LINES = 20;
/** Excel 行高上限（磅） */
const EXCEL_MAX_ROW_HEIGHT = 409.5;

/**
 * 这一行要多高才放得下这段文字。放得下就返回 null —— 不动模板原来的行高，
 * 短品名的单子导出来和以前一模一样。
 */
function wrapRowHeight(text: string, columnWidthChars: number, baseHeight: number, fontSize: number): number | null {
  if (!text) return null;
  const needed = Math.min(wrappedLineCount(text, columnWidthChars), WRAP_MAX_LINES);
  // Excel 一行最高 409.5 磅，写超了打开会出错（dsh 12-04 第 1 轮建议）
  const height = Math.min(Math.ceil(needed * fontSize * WRAP_LINE_SPACING + 4), EXCEL_MAX_ROW_HEIGHT);
  return height > baseHeight ? height : null;
}

function rowPattern(sheetXml: string, row: number): RegExp {
  const tag = `${xmlPrefix(sheetXml, "row")}row`;
  return new RegExp(`<${escapeRegExp(tag)}\\b([^>]*\\br="${row}"[^>]*?)(\\s*\\/?)>`);
}

/** 改某一行的行高；顺手把 customHeight 置上，不然 Excel 会忽略 ht */
function setRowHeight(sheetXml: string, row: number, height: number): string {
  const tag = `${xmlPrefix(sheetXml, "row")}row`;
  const pattern = rowPattern(sheetXml, row);
  // 模板里没这一行就原样返回 —— 别为了行高把整个导出搞挂
  if (!pattern.test(sheetXml)) return sheetXml;
  return sheetXml.replace(pattern, (_match, attributes: string, closing: string) => {
    const kept = attributes.replace(/\s+ht="[^"]*"/g, "").replace(/\s+customHeight="[^"]*"/g, "");
    return `<${tag}${kept} ht="${height}" customHeight="1"${closing}>`;
  });
}

/**
 * 模板自己写的列宽 / 行高 —— 不在代码里抄死数字，模板改了这边跟着变。
 * 读不到就用 Excel 的默认值（列宽 8.43、行高 15）。
 */
function columnWidthOf(sheetXml: string, column: string): number {
  const index = columnNumber(column);
  const colsBlock = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?cols>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?cols>`).exec(sheetXml);
  if (colsBlock) {
    for (const match of colsBlock[1].matchAll(/min="(\d+)"[^>]*?max="(\d+)"[^>]*?width="([\d.]+)"/g)) {
      if (index >= Number(match[1]) && index <= Number(match[2])) return Number(match[3]);
    }
  }
  const fallback = /defaultColWidth="([\d.]+)"/.exec(sheetXml);
  return fallback ? Number(fallback[1]) : 8.43;
}

function rowHeightOf(sheetXml: string, row: number): number {
  const match = rowPattern(sheetXml, row).exec(sheetXml);
  const ht = match ? /\bht="([\d.]+)"/.exec(match[1]) : null;
  if (ht) return Number(ht[1]);
  const fallback = /defaultRowHeight="([\d.]+)"/.exec(sheetXml);
  return fallback ? Number(fallback[1]) : 15;
}

type TemplateFonts = { normalSize: number; cellSizes: number[] };

function xmlBlock(xml: string, name: string): string {
  return new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${name}>`).exec(xml)?.[1] ?? "";
}

/** XLSX 的列宽基于 Normal 字体，明细格的字号则由 cellXfs/fontId 指向。 */
function templateFonts(stylesXml: string): TemplateFonts {
  const fonts = [...xmlBlock(stylesXml, "fonts").matchAll(/<(?:[A-Za-z_][\w.-]*:)?font\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z_][\w.-]*:)?font>/g)]
    .map((match) => Number(/<(?:[A-Za-z_][\w.-]*:)?sz\b[^>]*\bval="([\d.]+)"/.exec(match[1])?.[1]) || 11);
  const styleXfs = [...xmlBlock(stylesXml, "cellStyleXfs").matchAll(/<(?:[A-Za-z_][\w.-]*:)?xf\b([^>]*)/g)]
    .map((match) => Number(/\bfontId="(\d+)"/.exec(match[1])?.[1] ?? 0));
  const normalStyle = [...xmlBlock(stylesXml, "cellStyles").matchAll(/<(?:[A-Za-z_][\w.-]*:)?cellStyle\b([^>]*)/g)]
    .find((match) => /\bname="Normal"/.test(match[1]) || /\bbuiltinId="0"/.test(match[1]));
  const normalIndex = Number(/\bxfId="(\d+)"/.exec(normalStyle?.[1] ?? "")?.[1] ?? 0);
  const normalSize = fonts[styleXfs[normalIndex] ?? 0] ?? 11;
  const cellSizes = [...xmlBlock(stylesXml, "cellXfs").matchAll(/<(?:[A-Za-z_][\w.-]*:)?xf\b([^>]*)/g)].map((match) => {
    const inherited = styleXfs[Number(/\bxfId="(\d+)"/.exec(match[1])?.[1] ?? 0)] ?? 0;
    const fontId = /\bapplyFont="0"/.test(match[1]) ? inherited : Number(/\bfontId="(\d+)"/.exec(match[1])?.[1] ?? inherited);
    return fonts[fontId] ?? normalSize;
  });
  return { normalSize, cellSizes };
}

function cellFontSize(sheetXml: string, ref: string, fonts: TemplateFonts): number {
  const cell = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?c\\b([^>]*\\br="${escapeRegExp(ref)}"[^>]*)`).exec(sheetXml);
  const style = Number(/\bs="(\d+)"/.exec(cell?.[1] ?? "")?.[1] ?? 0);
  return fonts.cellSizes[style] ?? fonts.normalSize;
}

/** 写品名，并在一行放不下时把行高撑开（列宽和原行高都从模板里读） */
function setItemNameCell(
  sheetXml: string,
  column: string,
  row: number,
  itemName: string,
  strings: SharedStringsEditor,
  fonts: TemplateFonts,
): string {
  const fontSize = cellFontSize(sheetXml, `${column}${row}`, fonts);
  // 大于 Normal 字体时同列容纳的字变少；小字号仍保留原来的保守宽度预算。
  const width = columnWidthOf(sheetXml, column) * Math.min(1, fonts.normalSize / fontSize);
  const height = wrapRowHeight(itemName ?? "", width, rowHeightOf(sheetXml, row), fontSize);
  const xml = setTextCell(sheetXml, `${column}${row}`, itemName, strings);
  return height == null ? xml : setRowHeight(xml, row, height);
}

/**
 * 自动换行的格子放得下这段文字：按格子宽度估行数，不够高就把这一行撑开（2026-12-04，电话一行一个号码、备注、签收人）。
 * 合并格的宽度按合并的几列加起来（Excel 不会替合并格自动调行高）。fontSize 由调用的地方在换样式之前量好。
 */
function fitWrappedRow(sheetXml: string, ref: string, text: string, fontSize: number, fonts: TemplateFonts): string {
  const at = parseRange(ref);
  if (!at) return sheetXml;
  // 包住这一格的合并区域：宽按合并的几列算（dsh 12-04 第 3 轮建议）。
  // 这一格必须是合并块的左上角 —— 不是的话写进去的字会被 Excel 盖住、看不见，宁可导不出也不出一张缺字的单子（第 4 轮建议）
  const merged = mergeRefsOf(sheetXml).map(parseRange).find((range): range is CellRange => range != null && rangeContains(range, at));
  if (merged && (merged.c1 !== at.c1 || merged.r1 !== at.r1)) {
    throw new Error(`模板格式不符：${ref} 在合并区域 ${columnName(merged.c1)}${merged.r1}:${columnName(merged.c2)}${merged.r2} 里，但不是左上角那一格，写进去的字会被盖住`);
  }
  const box = merged ?? at;
  let width = 0;
  for (let column = box.c1; column <= box.c2; column += 1) width += columnWidthOf(sheetXml, columnName(column));
  const height = wrapRowHeight(text, width * Math.min(1, fonts.normalSize / fontSize), rowHeightOf(sheetXml, box.r1), fontSize);
  return height == null ? sheetXml : setRowHeight(sheetXml, box.r1, height);
}

function columnName(index: number): string {
  let value = index;
  let output = "";
  while (value > 0) {
    value -= 1;
    output = String.fromCharCode(65 + (value % 26)) + output;
    value = Math.floor(value / 26);
  }
  return output;
}

function clearRange(sheetXml: string, startRow: number, endRow: number, startColumn: number, endColumn: number, strings: SharedStringsEditor): string {
  let output = sheetXml;
  for (let row = startRow; row <= endRow; row += 1) {
    for (let column = startColumn; column <= endColumn; column += 1) {
      output = setTextCell(output, `${columnName(column)}${row}`, "", strings);
    }
  }
  return output;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * 把一票的合计按占比分给它的各个产品行（2026-10-07 加，给 productLinesKeepTotals 用）。
 *
 * 累计取整：各行加起来**严格等于**合计，不会因为每行各自四舍五入多出或少掉 0.001。
 * preferred 是首选占比（方数用「件数×长×宽×高」、重量用「件数×单件重」），
 * 有一行缺了（null / 不大于 0）就整票退回按件数分 —— 两种口径混着用会把占比算歪。
 * 件数为 0 的行本来就分不到东西，不拿它去否决整票。
 */
function allocateTotal(total: number, preferred: Array<number | null>, pieces: number[], digits: number): number[] {
  const usable = (value: number | null): value is number => value != null && Number.isFinite(value) && value > 0;
  const preferredOk = preferred.every((value, index) => pieces[index] <= 0 || usable(value));
  const shares = preferred.map((value, index) => (pieces[index] <= 0 ? 0 : (preferredOk ? Number(value) : pieces[index])));
  const shareSum = shares.reduce((sum, share) => sum + share, 0);
  const factor = 10 ** digits;
  const totalUnits = Math.round(total * factor);
  let cumulative = 0;
  let allocated = 0;
  return shares.map((share, index) => {
    cumulative += share;
    const target = shareSum > 0
      ? Math.round((totalUnits * cumulative) / shareSum)
      : (index === shares.length - 1 ? totalUnits : 0);
    const units = target - allocated;
    allocated = target;
    return units / factor;
  });
}

/** 导出给自测脚本用（scripts/test-lastmile-export.ts）—— 这一层是纯计算，不碰网络不碰 DOM */
export function expandTemplateLines(data: LastmileExportData): TemplateLine[] {
  const lines: TemplateLine[] = [];
  let shipmentIndex = -1;
  for (const customer of data.customers) {
    for (const shipment of customer.shipments) {
      shipmentIndex += 1;
      /**
       * ⚠️ 2026-08-28 改：原来「只认数字」，后端遇到「一票多个不同尺寸」给的是
       * "60/50" 这种字符串，被整个丢成 null —— 多尺寸的单子长宽高三格全空白。
       * 现在原样留着，写单元格时再按类型分流（数字走数字格、字符串走文本格）。
       */
      const dimOrNull = (v: number | string | null | undefined): number | string | null => {
        if (typeof v === "number") return Number.isFinite(v) ? v : null;
        if (typeof v === "string") {
          const trimmed = v.trim();
          return trimmed ? trimmed : null;
        }
        return null;
      };
      /**
       * ⚠️ 这个标记很重要：下面算方数时，「有长宽高就按尺寸重算」这条路
       * **只能给真实产品行走**。装柜这一票的方数是后端按**实际装柜体积**给的，
       * 才是客户单上该出现的数；用尺寸重算出来的是另一个数，两边会对不上。
       * 所以补尺寸只是为了「让那三列有内容」，绝不能顺带把方数也改了。
       */
      const usingFallback = shipment.products.length === 0;
      const products = shipment.products.length > 0 ? shipment.products : [{
        itemName: shipment.itemName,
        packageCount: shipment.packageCount,
        lengthCm: dimOrNull(shipment.lengthCm),
        widthCm: dimOrNull(shipment.widthCm),
        heightCm: dimOrNull(shipment.heightCm),
        // 运单 weightKg 是整票总重；只有真实产品的 weightKg 才是单箱重。
        weightKg: null,
      }];
      const packageTotal = products.reduce((sum, product) => sum + Number(product.packageCount || 0), 0) || 1;
      /**
       * 分柜单展开的产品行（productLinesKeepTotals）：方数/重量**只分摊、不重算**（2026-10-07）。
       * 本票合计是后端算好的（整柜清单上是实际装柜体积），展开成几行后加起来必须还是它，
       * 否则同一票货在清单上和系统里是两个数。方数保留 3 位、重量 2 位，跟数据库存的位数一致。
       */
      const keepTotals = !usingFallback && shipment.productLinesKeepTotals === true;
      const pieces = products.map((product) => Number(product.packageCount || 0));
      const keptVolumes = keepTotals && shipment.volumeM3 != null
        ? allocateTotal(
          Number(shipment.volumeM3),
          products.map((product, index) => (
            typeof product.lengthCm === "number" && typeof product.widthCm === "number" && typeof product.heightCm === "number"
              ? pieces[index] * product.lengthCm * product.widthCm * product.heightCm
              : null
          )),
          pieces,
          3,
        )
        : null;
      const keptWeights = keepTotals && shipment.weightKg != null
        ? allocateTotal(
          Number(shipment.weightKg),
          products.map((product, index) => (product.weightKg == null ? null : pieces[index] * Number(product.weightKg))),
          pieces,
          2,
        )
        : null;
      products.forEach((product, index) => {
        const share = Number(product.packageCount || 0) / packageTotal;
        // ⚠️ shipment.volumeM3 可能是 null（这票货没填）。`null * share` 在 JS 里等于 0，
        // 直接算就会把「没填」变成「0 方」，所以必须先判空。重量同理。
        // 尺寸现在可能是「60/50」这种字符串，拿它做乘法会得到 NaN —— 只有三个都是数字才重算
        const dimsAreNumbers =
          typeof product.lengthCm === "number" &&
          typeof product.widthCm === "number" &&
          typeof product.heightCm === "number";
        const volume = keepTotals
          ? (keptVolumes ? keptVolumes[index] : null)
          : (!usingFallback && dimsAreNumbers && product.lengthCm && product.widthCm && product.heightCm
            ? Number(product.packageCount || 0) * Number(product.lengthCm) * Number(product.widthCm) * Number(product.heightCm) / 1_000_000
            : (shipment.volumeM3 == null ? null : Number(shipment.volumeM3) * share));
        const weight = keepTotals
          ? (keptWeights ? keptWeights[index] : null)
          : (product.weightKg == null
            ? (shipment.weightKg == null ? null : Number(shipment.weightKg) * share)
            : Number(product.weightKg) * Number(product.packageCount || 0));
        const receiverName = shipment.receiverName || customer.contactName;
        const phone = shipment.receiverPhone || customer.contactPhone;
        // 地址只粘进来看不见的字符（零宽空格之类）等于没填，退到客户的；不然会单独分出一张、印一个看不见的地址（dsh 12-04 第 3 轮建议）
        const address = hasVisibleText(shipment.receiverAddress) ? shipment.receiverAddress : customer.address;
        lines.push({
          shipmentIndex,
          clientId: customer.clientId,
          trackingNo: shipment.trackingNo,
          displayTrackingNo: shipment.displayTrackingNo || shipment.trackingNo,
          itemName: product.itemName || shipment.itemName,
          packageCount: Number(product.packageCount || 0),
          volumeM3: volume == null ? null : round(volume, 6),
          weightKg: weight == null ? null : round(weight, 2),
          lengthCm: product.lengthCm,
          widthCm: product.widthCm,
          heightCm: product.heightCm,
          receiverName,
          receiverPhone: phone,
          receiverAddress: address,
          remark: shipment.remark || "",
        });
      });
    }
  }
  return lines;
}

/** 把连续的、同一票（shipmentIndex 相同）的行分成一组 */
function groupByShipment(lines: TemplateLine[]): TemplateLine[][] {
  const groups: TemplateLine[][] = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    if (last && last[0].shipmentIndex === line.shipmentIndex) last.push(line);
    else groups.push([line]);
  }
  return groups;
}

/**
 * 客户签收单按收货地址分组：一个地址一张中文、一张泰文（2026-12-04 起不再按行数分页）。
 * 只按地址分（空白、全半角、大小写不算不同，见 addressKey）：同一个地址两票填的电话 / 收货人不一样，也是同一张单子，电话、收货人都写在这一张上
 * （dsh 12-04 第 1 轮必须改：原来连电话、收货人一起当分组的依据，同一个地址照样拆成「…-地址2」）。
 * 客户模板的表头只有一个地址栏，所以不同地址必须分开。每组保留第一次出现的顺序，组内保留原运单顺序。
 */
function groupCustomerLinesByStop(lines: TemplateLine[]): TemplateLine[][] {
  if (lines.length === 0) return [[]];
  const stops = new Map<string, TemplateLine[]>();
  for (const line of lines) {
    const key = addressKey(line.receiverAddress);
    const stopLines = stops.get(key);
    if (stopLines) stopLines.push(line);
    else stops.set(key, [line]);
  }
  return [...stops.values()];
}

/**
 * 看不见的字符：Unicode「格式字符」整类 —— 零宽空格、零宽连接 / 不连接、软连字符、左右方向标记、字节序标记……
 * （从 Word / PDF / 网页粘贴地址、号码时常被带进来 —— dsh 12-04 第 4 轮建议）。
 * 地址：只拿来比较和判断「空不空」，印出来的还是原文。电话：拆好的每一行会把它们删掉（看不见，删了号码不变）；
 * 两个号码中间只隔一个看不见的字符时当成一个号码、不拆（线上 125 个客户电话里没有这种写法，第 5 轮核过注释）。
 */
const INVISIBLE_CHARS = /\p{Cf}/gu;

/** 泰文数字 ๐-๙、阿拉伯-印度数字 ٠-٩ / ۰-۹ 换成 0-9：同一个号码、门牌换个输入法录，不能当成两个（dsh 12-04 第 4 轮建议） */
function asciiDigits(text: string): string {
  return text.replace(/[\u0E50-\u0E59\u0660-\u0669\u06F0-\u06F9]/g, (digit) => {
    const code = digit.charCodeAt(0);
    // 从大往小比：泰文 0x0E50 > 波斯 0x06F0 > 阿拉伯-印度 0x0660（第一版先比 0x06F0，泰文 ๑ 被换成了「1889」，第 40 项抓到的）
    const zero = code >= 0x0E50 ? 0x0E50 : code >= 0x06F0 ? 0x06F0 : 0x0660;
    return String(code - zero);
  });
}

/** 去掉看不见的字符和空白以后还有没有字（地址只粘进来一个零宽空格，等于没填） */
function hasVisibleText(text: string | null | undefined): boolean {
  return String(text ?? "").replace(INVISIBLE_CHARS, "").trim() !== "";
}

/**
 * 判断两票是不是同一个地址用（只拿来比，印出来的还是第一票的原文）：
 * 全角半角统一（NFKC）、去掉看不见的字符、泰文「ํ + 声调」和「声调 + ํ」两种录法统一（น้ำ / นํ้า）、英文字母不分大小写；
 * 空白去掉，但两个数字中间的空白留一个 ——「12 3」和「123」是两个门牌，不能并成一张（dsh 12-04 第 3 轮必须改）。
 * dsh 12-04 第 2 轮必须改：原来只把连续空白折成一个，「曼谷某路2号」和「曼谷  某路2号」、全角括号数字照样拆成「…-地址2」。
 * 线上 3596 张订单的泰国收货地址现在一张都没填（导出时都退到客户默认地址），这是防以后开始填了。
 */
function addressKey(address: string | null | undefined): string {
  return asciiDigits(String(address ?? "").normalize("NFKC"))
    .replace(INVISIBLE_CHARS, "")
    .replace(/\u0E4D([\u0E48-\u0E4B])/g, "$1\u0E4D")
    .replace(/\s+/g, (space: string, offset: number, whole: string) =>
      /\d/.test(whole[offset - 1] ?? "") && /\d/.test(whole[offset + space.length] ?? "") ? " " : "")
    .toLowerCase();
}

/** 号码至少几位数字才算「一个完整号码」：泰国手机 10 位、座机 9 位，带国家码更长；分机一般 1~4 位 */
const PHONE_MIN_DIGITS = 6;
const digitsOf = (text: string) => asciiDigits(text.normalize("NFKC")).replace(/\D/g, "");

/**
 * 一格电话拆成一行一个号码（2026-12-04）。只在括号外面的分隔符（中英文逗号、顿号、分号、中英文斜杠、换行）和「备用」前面切，
 * 而且**两边都像完整号码（至少 6 位数字）才分行**，不然原样粘回去 —— 分机「081-234-5678/9」、括号里的「(คุณสมชาย/คุณสมหญิง)」、
 * 只写了个名字的，都留在一行，不把号码拆碎（dsh 12-04 第 3 轮必须改：原来见「/」就拆，分机号被拆成「081-234-5678」和「9」两行）。
 * 空格不拆：泰国号码常写成「081 234 5678」「+66 81 234 5678」。
 */
function splitPhoneCell(text: string): string[] {
  // 括号只认配了对的（中英文括号混着配也算）：没配对的左括号不算，不然它后面的分隔符全失效、两个号码粘成一行（dsh 12-04 第 4 轮建议）
  const isOpen = (char: string) => char === "(" || char === "（";
  const isClose = (char: string) => char === ")" || char === "）";
  const paired = new Set<number>();
  const opens: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    if (isOpen(text[i])) opens.push(i);
    else if (isClose(text[i]) && opens.length > 0) {
      paired.add(opens.pop() as number);
      paired.add(i);
    }
  }
  // 先按括号外的分隔符切成「段、分隔符、段、分隔符……」
  const pieces: string[] = [];
  const separators: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (paired.has(i)) depth += isOpen(char) ? 1 : -1;
    if (depth === 0 && /[，,、;；/／\r\n]/.test(char)) {
      pieces.push(current);
      separators.push(char);
      current = "";
      continue;
    }
    if (depth === 0 && text.startsWith("备用", i) && current.trim()) {
      pieces.push(current);
      separators.push("");
      current = "";
    }
    current += char;
  }
  pieces.push(current);
  // 再合：前面攒的和这一段都至少 6 位数字才另起一行，不然用原来的分隔符粘回去
  const blank = (part: string) => !hasVisibleText(part);
  const lines: string[] = [];
  let buffer = pieces[0];
  for (let k = 1; k < pieces.length; k += 1) {
    const piece = pieces[k];
    // 空段（两个分隔符连着、开头结尾多一个分隔符）扔掉，不把孤零零的逗号留在号码上
    if (blank(piece)) continue;
    if (blank(buffer)) {
      buffer = piece;
    } else if (digitsOf(buffer).length >= PHONE_MIN_DIGITS && digitsOf(piece).length >= PHONE_MIN_DIGITS) {
      lines.push(buffer);
      buffer = piece;
    } else {
      buffer += separators[k - 1] + piece;
    }
  }
  lines.push(buffer);
  return lines.map((line) => line.replace(INVISIBLE_CHARS, "").trim()).filter(Boolean);
}

/**
 * 电话一行一个号码（2026-12-04）：每一格先用 splitPhoneCell 拆开；几票的电话合在一起时，同一个号码只印一次
 * （按数字比：「081-1111111」和「0811111111」算一个，印第一次出现的写法）。
 * 线上 125 个客户电话里 15 个一格不止一个号码：「，」10 个、「备用:」3 个、「,」1 个、「/」1 个（两边都是带国家码的完整号码）；
 * 原来整串挤在一格，格子窄就从号码中间断开，司机照着拨容易拨错。
 */
function phoneLines(values: Array<string | null | undefined>): string {
  const seen = new Set<string>();
  const phones: string[] = [];
  for (const value of values) {
    for (const phone of splitPhoneCell(String(value ?? ""))) {
      // 没有数字的（比如写了个人名）按原文比
      const key = digitsOf(phone) || phone;
      if (seen.has(key)) continue;
      seen.add(key);
      phones.push(phone);
    }
  }
  return phones.join("\n");
}

/**
 * 一个收货地址那张单子上印的收货人、电话、地址：这几票里出现过的都写上（去重、按出现先后），电话一行一个号码。
 * 都没有就留空，由调用的地方退到客户联系人。
 */
function stopContact(lines: TemplateLine[]): { receivers: string; phone: string; address: string } {
  const distinct = (values: Array<string | null | undefined>) => [...new Set(values.map((v) => String(v ?? "").trim()).filter(Boolean))];
  return {
    receivers: distinct(lines.map((line) => line.receiverName)).join("，"),
    phone: phoneLines(lines.map((line) => line.receiverPhone)),
    address: distinct(lines.map((line) => line.receiverAddress))[0] ?? "",
  };
}


/* ==========================================================================
   往表里加行（2026-12-04，老板：「东一个西一个」）
   --------------------------------------------------------------------------
   原来模板的明细行数写死（中文签收单 10 行、泰文 20 行、整柜清单 25 行），装满就把整张表复制一份接着写：
   一家客户拆成好几张签收单、中文泰文交替排、每张只合计自己那几行、客户要签好几次。
   现在货多了就在模板明细区里加行，下面的合计、签字栏、免责声明整块往下挪，一家客户 / 一个柜永远只有一张。
   挪的时候行号、格子位置、合并区域、公式引用、dimension 一起改；加出来的行照抄明细区里一行的格子样式和行高（不带值），
   那一行自己的横向合并（整柜清单每行的 J:K 电话、L:M 地址）也给新行抄一份。
   ========================================================================== */

/** 「E15」这种格子引用：行号 ≥ from 的往下挪 count 行 */
function shiftCellRef(ref: string, from: number, count: number): string {
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  if (!m) return ref;
  const row = Number(m[2]);
  return row >= from ? `${m[1]}${row + count}` : ref;
}

/** 合并区域 / 范围：整块在 from 及以下的整体下挪；上边在上面、下边在下面（跨过插入处）的把下边撑长 */
function shiftRangeRef(ref: string, from: number, count: number): string {
  const [start, end] = ref.split(":");
  if (end === undefined) return shiftCellRef(start, from, count);
  return `${shiftCellRef(start, from, count)}:${shiftCellRef(end, from, count)}`;
}

/** 公式里的格子引用跟着挪（模板里只有 SUM(E6:E15) 这种；函数名后面紧跟「(」，不会被当成格子） */
function shiftFormulaRows(formula: string, from: number, count: number): string {
  return formula.replace(/(^|[^A-Za-z0-9_$.'"])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\dA-Za-z_(])/g, (whole, lead: string, colAbs: string, col: string, rowAbs: string, row: string) => (
    Number(row) >= from ? `${lead}${colAbs}${col}${rowAbs}${Number(row) + count}` : whole
  ));
}

/**
 * 在第 before 行前面插 count 行空行（第 before 行和下面的整体往下挪）。新行照抄第 sourceRow 行（必须在 before 上面）的
 * 行属性和格子样式，值、公式、类型都去掉；超过第 lastColumn 列的格子不抄（整柜模板表格右边还散着几个没用的格子）。
 */
function insertRowsLike(sheetXml: string, before: number, count: number, sourceRow: number, lastColumn: number): string {
  if (count <= 0) return sheetXml;
  if (sourceRow >= before) throw new Error("加行时照抄的那一行必须在插入位置上面");
  const rowTag = `${xmlPrefix(sheetXml, "row")}row`;
  const cellTag = `${xmlPrefix(sheetXml, "c")}c`;
  const rowElement = new RegExp(`<${escapeRegExp(rowTag)}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${escapeRegExp(rowTag)}>)`, "g");
  const cellElement = new RegExp(`<${escapeRegExp(cellTag)}\\b([^>]*?)(?:\\/>|>[\\s\\S]*?<\\/${escapeRegExp(cellTag)}>)`, "g");
  const rowNumberOf = (attributes: string) => Number(/\br="(\d+)"/.exec(attributes)?.[1] ?? 0);
  const source = [...sheetXml.matchAll(rowElement)].find((m) => rowNumberOf(m[1]) === sourceRow);
  if (!source) throw new Error(`模板格式不符：找不到第 ${sourceRow} 行`);
  const blankRow = (row: number): string => {
    const cells = [...(source[2] ?? "").matchAll(cellElement)].flatMap((cell) => {
      const ref = /\br="([A-Z]+)\d+"/.exec(cell[1]);
      if (!ref || columnNumber(ref[1]) > lastColumn) return [];
      const style = /\bs="(\d+)"/.exec(cell[1])?.[1];
      return [`<${cellTag} r="${ref[1]}${row}"${style ? ` s="${style}"` : ""}/>`];
    });
    return `<${rowTag}${source[1].replace(/\br="\d+"/, `r="${row}"`)}>${cells.join("")}</${rowTag}>`;
  };
  const added = Array.from({ length: count }, (_, i) => blankRow(before + i)).join("");
  let inserted = false;
  let output = sheetXml.replace(rowElement, (whole, attributes: string, body: string | undefined) => {
    const row = rowNumberOf(attributes);
    if (row < before) return whole;
    const shiftedAttributes = attributes.replace(/\br="\d+"/, `r="${row + count}"`);
    const shiftedBody = (body ?? "").replace(/\br="([A-Z]+)(\d+)"/g, (_m, column: string, cellRow: string) => `r="${column}${Number(cellRow) + count}"`);
    const element = body === undefined ? `<${rowTag}${shiftedAttributes}/>` : `<${rowTag}${shiftedAttributes}>${shiftedBody}</${rowTag}>`;
    if (inserted) return element;
    inserted = true;
    return `${added}${element}`;
  });
  if (!inserted) throw new Error(`模板格式不符：第 ${before} 行以下没有行，没法往中间加行`);
  const fTag = `${xmlPrefix(output, "f")}f`;
  output = output.replace(new RegExp(`(<${escapeRegExp(fTag)}\\b[^>]*>)([^<]*)(<\\/${escapeRegExp(fTag)}>)`, "g"), (_m, open: string, formula: string, close: string) => (
    `${open}${escapeXml(shiftFormulaRows(unescapeXml(formula), before, count))}${close}`
  ));
  const dimensionTag = `${xmlPrefix(output, "dimension")}dimension`;
  output = output.replace(new RegExp(`(<${escapeRegExp(dimensionTag)}\\b[^>]*\\bref=")([^"]+)(")`), (_m, open: string, ref: string, close: string) => `${open}${shiftRangeRef(ref, before, count)}${close}`);
  // 合并区域：挪 / 撑长；照抄那一行自己的单行合并给每个新行抄一份
  const mergeTag = `${xmlPrefix(output, "mergeCells")}mergeCells`;
  const mergeCellTag = `${xmlPrefix(output, "mergeCell")}mergeCell`;
  const mergeBlock = new RegExp(`<${escapeRegExp(mergeTag)}\\b([^>]*)>([\\s\\S]*?)<\\/${escapeRegExp(mergeTag)}>`).exec(output);
  if (mergeBlock) {
    const refs = [...mergeBlock[2].matchAll(new RegExp(`<${escapeRegExp(mergeCellTag)}\\b[^>]*?\\bref="([^"]+)"[^>]*?\\/>`, "g"))].map((m) => m[1]);
    const copies: string[] = [];
    for (const ref of refs) {
      const range = parseRange(ref);
      if (!range || range.r1 !== sourceRow || range.r2 !== sourceRow) continue;
      for (let i = 0; i < count; i += 1) copies.push(`${columnName(range.c1)}${before + i}:${columnName(range.c2)}${before + i}`);
    }
    const items = [...refs.map((ref) => shiftRangeRef(ref, before, count)), ...copies].map((ref) => `<${mergeCellTag} ref="${ref}"/>`);
    const attributes = /\bcount="\d+"/.test(mergeBlock[1]) ? mergeBlock[1].replace(/\bcount="\d+"/, `count="${items.length}"`) : mergeBlock[1];
    output = output.replace(mergeBlock[0], `<${mergeTag}${attributes}>${items.join("")}</${mergeTag}>`);
  }
  return output;
}

/** 某一行每个格子的样式号（列名 → 样式），没写 s 的不算 */
function rowStyles(sheetXml: string, row: number): Map<string, number> {
  const styles = new Map<string, number>();
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  for (const m of sheetXml.matchAll(new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?\\br="([A-Z]+)${row}"[^>]*?)\\/?>`, "g"))) {
    const style = /\bs="(\d+)"/.exec(m[1])?.[1];
    if (style) styles.set(m[2], Number(style));
  }
  return styles;
}

/** 把第 row 行的格子样式换成 styles 里给的（只改已有的格子，给的列以外不动） */
function setRowStyles(sheetXml: string, row: number, styles: Map<string, number>): string {
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  return sheetXml.replace(new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?\\br="([A-Z]+)${row}"[^>]*?)(\\s*\\/?)>`, "g"), (whole, attributes: string, column: string, closing: string) => {
    const style = styles.get(column);
    if (style === undefined) return whole;
    return `<${tag}${attributes.replace(/\s+s="\d+"/, "")} s="${style}"${closing}>`;
  });
}

/** 把某一格的样式换成 style（格子必须存在） */
function setCellStyle(sheetXml: string, ref: string, style: number): string {
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  const pattern = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?\\br="${escapeRegExp(ref)}"[^>]*?)(\\s*\\/?)>`);
  if (!pattern.test(sheetXml)) throw new Error(`模板格式不符：找不到单元格 ${ref}`);
  return sheetXml.replace(pattern, (_m, attributes: string, closing: string) => `<${tag}${attributes.replace(/\s+s="\d+"/, "")} s="${style}"${closing}>`);
}

function cellStyleOf(sheetXml: string, ref: string): number {
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  const cell = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?\\br="${escapeRegExp(ref)}"[^>]*?)\\/?>`).exec(sheetXml);
  return Number(/\bs="(\d+)"/.exec(cell?.[1] ?? "")?.[1] ?? 0);
}

/** 有泰文的格子换成 Tahoma（原因见 CellStyleEditor.withFont）。模板自带的字和导出写进去的字都管；没有泰文的格子一个不动 */
const THAI_TEXT = /[\u0E00-\u0E7F]/;
const THAI_FONT = "Tahoma";

function applyThaiFont(sheetXml: string, strings: SharedStringsEditor, styles: CellStyleEditor): string {
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  const p = escapeRegExp(tag);
  // 第一种写法是自闭合的空格子（没有字），原样留着；第二种才有值
  return sheetXml.replace(new RegExp(`<${p}\\b[^>]*?\\/>|<${p}\\b([^>]*)>([\\s\\S]*?)<\\/${p}>`, "g"), (whole, attributes: string | undefined, inner: string | undefined) => {
    if (attributes === undefined || inner === undefined) return whole;
    let text = "";
    if (/\bt="s"/.test(attributes)) {
      const index = /<(?:[A-Za-z_][\w.-]*:)?v>(\d+)<\//.exec(inner)?.[1];
      if (index !== undefined) text = strings.textAt(Number(index));
    } else if (/\bt="(?:str|inlineStr)"/.test(attributes)) {
      text = unescapeXml(inner.replace(/<(?:[A-Za-z_][\w.-]*:)?f\b[\s\S]*?<\/(?:[A-Za-z_][\w.-]*:)?f>/g, "").replace(/<[^>]+>/g, ""));
    }
    if (!THAI_TEXT.test(text)) return whole;
    const style = Number(/\bs="(\d+)"/.exec(attributes)?.[1] ?? 0);
    const next = styles.withFont(style, THAI_FONT);
    if (next === style) return whole;
    return `<${tag}${attributes.replace(/\s+s="\d+"/, "")} s="${next}">${inner}</${tag}>`;
  });
}

/**
 * 合计，但**整列一个值都没有时返回 null**（留空），而不是合计成 0。
 * 跟 setOptionalNumberCell 是同一个道理：一行都没填，合计栏印个 0 更误导人。
 */
function optionalLineTotal(lines: TemplateLine[], key: "volumeM3" | "weightKg"): number | null {
  if (!lines.some((line) => line[key] != null)) return null;
  return lineTotal(lines, key);
}

/** ⚠️ 只用于会求和的列。长宽高**不在这里** —— 对尺寸求和是没意义的数，而且它可能是「60/50」这种字符串 */
function lineTotal(lines: TemplateLine[], key: "packageCount" | "volumeM3" | "weightKg"): number {
  return round(
    lines.reduce((sum, line) => sum + Number(line[key] || 0), 0),
    key === "volumeM3" ? 6 : 2,
  );
}

/**
 * 整柜清单里「属于这一票」的列（2026-10-07，老板：参考仓库装柜表）。
 * 仓库表里一票几个产品时，日期/唛头/运单号竖着合并成一格，产品各占一行；这里照做：
 * 唛头、运单号、电话、地址、备注是这一票的，合并；品名、件数、方数、重量、长宽高是产品的，每行各一格。
 */
const SHIPMENT_MERGE_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ["A", "A"], // 唛头
  ["B", "B"], // 运单号
  ["J", "K"], // 收件人电话（模板里每行本来就是 J:K 横向合并）
  ["L", "M"], // 收件人地址（模板里每行本来就是 L:M 横向合并）
  ["N", "N"], // 备注
];

/**
 * 客户签收单里「属于这一票」的列（2026-10-07，老板：客户签收单也「合并去线」）。
 * 中文页：B 序号、C 单号、H 备注（A 列唛头模板里本来就整列 A6:A15 合并）；
 * 泰文页：A 序号、B 客户（印唛头）、C 唛头、I 备注。
 * 品名/件数/体积/重量每个产品一格；泰文页 H「สภาพบรรจุ（包装状况）」和 J（5 个字宽的空列）是给收货人逐行手写/打勾的，也保留每行一格。
 */
const CUSTOMER_CN_SHIPMENT_COLUMNS: ReadonlyArray<readonly [string, string]> = [["B", "B"], ["C", "C"], ["H", "H"]];
const CUSTOMER_TH_SHIPMENT_COLUMNS: ReadonlyArray<readonly [string, string]> = [["A", "A"], ["B", "B"], ["C", "C"], ["I", "I"]];

/**
 * 这一格要不要写值（2026-10-07）：同一票合并的列（columns）只在这一票本页的第一行写，下面几行留给合并。
 * 规则从 columns 推出来，跟 mergeShipmentRows 用的是同一份清单。
 * 不写而不是写了再清：写过的字会留在共享字符串表里成为没人引用的垃圾。
 */
function shipmentCellWriter(lines: TemplateLine[], columns: ReadonlyArray<readonly [string, string]>): (column: string, index: number) => boolean {
  const merged = new Set(columns.flatMap(([from, to]) => {
    const names: string[] = [];
    for (let column = columnNumber(from); column <= columnNumber(to); column += 1) names.push(columnName(column));
    return names;
  }));
  return (column, index) => !merged.has(column) || index === 0 || lines[index - 1].shipmentIndex !== lines[index].shipmentIndex;
}

/** 本页每一票占哪几行（firstRow 是本页第一条明细所在的行） */
function shipmentBlocks(lines: TemplateLine[], firstRow: number): Array<{ firstRow: number; lastRow: number }> {
  let row = firstRow;
  return groupByShipment(lines).map((group) => {
    const block = { firstRow: row, lastRow: row + group.length - 1 };
    row += group.length;
    return block;
  });
}

type CellRange = { c1: number; r1: number; c2: number; r2: number };

function columnNumber(column: string): number {
  return column.split("").reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);
}

function parseRange(ref: string): CellRange | null {
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(ref);
  if (!m) return null;
  const c1 = columnNumber(m[1]);
  const r1 = Number(m[2]);
  const c2 = m[3] ? columnNumber(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) : r1;
  return { c1: Math.min(c1, c2), r1: Math.min(r1, r2), c2: Math.max(c1, c2), r2: Math.max(r1, r2) };
}

function rangesOverlap(a: CellRange, b: CellRange): boolean {
  return a.c1 <= b.c2 && b.c1 <= a.c2 && a.r1 <= b.r2 && b.r1 <= a.r2;
}

function rangeContains(outer: CellRange, inner: CellRange): boolean {
  return outer.c1 <= inner.c1 && inner.c2 <= outer.c2 && outer.r1 <= inner.r1 && inner.r2 <= outer.r2;
}

/** 工作表里现有的全部合并区域（ref 原文），按出现顺序 */
function mergeRefsOf(sheetXml: string): string[] {
  return [...sheetXml.matchAll(/<(?:[A-Za-z_][\w.-]*:)?mergeCell\b[^>]*?\bref="([^"]+)"/g)].map((match) => match[1]);
}

/**
 * 往工作表里加合并区域（2026-10-07）。
 *
 * 被新区域整个包住的旧合并（如明细行每行的 J:K、L:M）先删掉再加 —— 留着就是重叠合并，Excel 打开报「文件已损坏」。
 * 包不住以外的旧合并一个不动；跟新区域「交叉但没被包住」的直接报错，宁可导不出也不出一张错乱的表。
 * refs 为空时原样返回（mergeShipmentRows 遇到全是一行的票就是这样；整柜清单另外还会补表头 C3:C4、C5:C6，见 addMissingHeaderMerges）。
 */
function addMergeRanges(sheetXml: string, refs: string[]): string {
  if (refs.length === 0) return sheetXml;
  const tag = `${xmlPrefix(sheetXml, "mergeCells")}mergeCells`;
  const cellTag = `${xmlPrefix(sheetXml, "mergeCell")}mergeCell`;
  const pattern = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*)>([\\s\\S]*?)<\\/${escapeRegExp(tag)}>`);
  const found = pattern.exec(sheetXml);
  if (!found) throw new Error("模板格式不符：工作表缺少合并区域（mergeCells）");
  const addedRanges = refs.map((ref) => parseRange(ref) as CellRange);
  const existing = [...found[2].matchAll(new RegExp(`<${escapeRegExp(cellTag)}\\b[^>]*?\\bref="([^"]+)"[^>]*?\\/>`, "g"))];
  const declared = (found[2].match(new RegExp(`<${escapeRegExp(cellTag)}\\b`, "g")) ?? []).length;
  if (existing.length !== declared) throw new Error("模板格式不符：合并区域写法认不出来");
  const kept: string[] = [];
  for (const [element, ref] of existing) {
    const range = parseRange(ref);
    const covering = range ? addedRanges.find((candidate) => rangesOverlap(candidate, range)) : undefined;
    if (!covering) {
      kept.push(element);
      continue;
    }
    if (!rangeContains(covering, range as CellRange)) throw new Error(`模板格式不符：合并区域 ${ref} 跟同一票的合并交叉`);
  }
  const items = [...kept, ...refs.map((ref) => `<${cellTag} ref="${ref}"/>`)];
  const attributes = /\bcount="\d+"/.test(found[1])
    ? found[1].replace(/\bcount="\d+"/, `count="${items.length}"`)
    : `${found[1]} count="${items.length}"`;
  return sheetXml.replace(pattern, () => `<${tag}${attributes}>${items.join("")}</${tag}>`);
}

/**
 * 同一票占了 firstRow..lastRow 几行时，把这一票的列（columns）竖着合并（2026-10-07）；只有一行的票不合并。
 * 合并以后这几列只留这一票第一行的值 —— 写值时已经按 shipmentCellWriter 跳过了下面几行（同一份 columns），
 * 明细区写值前又整块清空过，所以被合并的格子里不会藏着重复值。
 */
function mergeShipmentRows(
  sheetXml: string,
  blocks: Array<{ firstRow: number; lastRow: number }>,
  columns: ReadonlyArray<readonly [string, string]>,
): string {
  const refs = blocks
    .filter((block) => block.lastRow > block.firstRow)
    .flatMap(({ firstRow, lastRow }) => columns.map(([from, to]) => `${from}${firstRow}:${to}${lastRow}`));
  return addMergeRanges(sheetXml, refs);
}

/**
 * 整柜清单表头漏合并的两格（2026-10-07，老板截图：柜号那一片「也还是不合并状态」）。
 * 模板第 3~4、5~6 行别的列都是上下两格合并（A3:A4 柜号、B3:B4 柜号值、D3:D4 起运地…），唯独 C 列是四个独立的空格子，
 * 每格四周都有边框 —— 柜号右边那格中间一条线，Excel 里也看得见。导出时补上，跟左右列一致。
 * 模板哪天自己合并了（或改成别的合并跟它交叉）就不动；格子里有字也不动（合并会把下半格的字藏起来）。
 */
const HEADER_MISSING_MERGES = ["C3:C4", "C5:C6"];

function addMissingHeaderMerges(sheetXml: string): string {
  const existing = mergeRefsOf(sheetXml).map(parseRange).filter((range): range is CellRange => range != null);
  // 只看这一个格子自己：自封闭的 <c r="C4" s="8"/> 就是空的；有 <v> / <is> / <f> 才算有字
  const cellHasValue = (ref: string): boolean => {
    const match = new RegExp(`<(?:[A-Za-z_][\\w.-]*:)?c\\b[^>]*?\\br="${ref}"[^>]*?(\\/>|>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?c>)`).exec(sheetXml);
    return Boolean(match && match[1] !== "/>" && /<(?:[A-Za-z_][\w.-]*:)?(?:v|is|f)\b/.test(match[2] ?? ""));
  };
  const refs = HEADER_MISSING_MERGES.filter((ref) => {
    const range = parseRange(ref) as CellRange;
    if (existing.some((other) => rangesOverlap(other, range))) return false;
    for (let row = range.r1 + 1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) if (cellHasValue(`${columnName(column)}${row}`)) return false;
    }
    return true;
  });
  return addMergeRanges(sheetXml, refs);
}

/**
 * 去掉工作表里**每一个**合并区域里面的边框，只留合并区域外面一圈（2026-10-07，原因见 CellStyleEditor）。
 *
 * 合并区域里每个格子：不在第一行的去上边框、不在最后一行的去下边框、不在第一列的去左边框、不在最后一列的去右边框；
 * 底色统一成左上角那一格的（泰文签收单明细是隔行浅蓝底色，合并块里不统一的话，逐格画的软件里会出现深浅横条，
 * 看着跟中间一条线差不多 —— 复核指出）。Excel 显示合并格本来就用左上角那格的底色，所以 Excel 里看不出变化。
 * 带底色的合并区域里模板缺的格子先补上（fillMissingMergedCells），不然整行横幅只涂得到 A 那一格。
 * 管的不只是这次新加的「同一票」合并块 —— 模板自带的合并（表头柜号/起运地/标题、签收单的标题/地址/签字栏…）在老板的看表软件里一样被线切开
 * （他截图指出表头「也还是不合并状态」）。Excel 本来就不画合并区域里面的边，所以 Excel 里合并格的样子不变；
 * 本来就没有内部边的合并（如明细行的 J:K）一个字不动。产品那几列不在合并区域里，行与行之间的线照旧。
 *
 * 整柜清单和客户签收单都用（客户签收单 2026-10-07 老板定的：「合并去线」）。
 * ⚠️ 少数看表软件只按合并区域左上角那一格画整块的框，这种软件里去掉左上格的右/下边后，
 *    合并区域靠右/靠下、外面又没有相邻格子补线的那条外框会看不到（如标题 A1:N2 的右边）。两类软件没法同时照顾，
 *    这里按老板实际在用的那类（每格各画各的）来。
 *
 * 一遍扫完整张表（不对每个格子各编一次正则、各扫一次全文 —— 50 页的单子会慢好几秒）。
 */
/**
 * 给「带底色的合并区域」补上模板里缺的格子（2026-10-07，复核指出）。
 * 客户签收单模板是稀疏写法：「重要声明」「签字即代表…」这种整行横幅（深红底白字）只有 A 列那一格，B..H 根本没有 <c>。
 * Excel 按左上角那格把整条横幅涂满；逐格画的软件只涂 A 那一格，后面白底、白字看不见。
 * 补的格子：底色跟左上角一样、不带任何边框（Excel 里那些位置本来就没有格子、没有边），值留空。
 * 左上角没有底色的合并不补（补了也是白格子，没区别）；那一行压根没有 <row> 的也不补（现有模板没有这种情况）。
 */
function fillMissingMergedCells(sheetXml: string, styles: CellStyleEditor): string {
  const cellTag = `${xmlPrefix(sheetXml, "c")}c`;
  const rowTag = `${xmlPrefix(sheetXml, "row")}row`;
  const styleByRef = new Map<string, number>();
  for (const match of sheetXml.matchAll(new RegExp(`<${escapeRegExp(cellTag)}\\b([^>]*?)\\s*\\/?>`, "g"))) {
    const ref = /\br="([A-Z]+\d+)"/.exec(match[1])?.[1];
    if (ref) styleByRef.set(ref, Number(/\bs="(\d+)"/.exec(match[1])?.[1] ?? 0));
  }
  const missingByRow = new Map<number, Array<{ column: number; style: number }>>();
  for (const ref of mergeRefsOf(sheetXml)) {
    const range = parseRange(ref);
    if (!range) continue;
    const topLeft = styleByRef.get(`${columnName(range.c1)}${range.r1}`);
    if (topLeft === undefined || styles.fillIdOf(topLeft) === 0) continue;
    const blank = styles.restyle(topLeft, new Set(BORDER_EDGES));
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        if (styleByRef.has(`${columnName(column)}${row}`)) continue;
        const list = missingByRow.get(row) ?? [];
        list.push({ column, style: blank });
        missingByRow.set(row, list);
      }
    }
  }
  if (missingByRow.size === 0) return sheetXml;
  const cellElement = new RegExp(`<${escapeRegExp(cellTag)}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/${escapeRegExp(cellTag)}>)`, "g");
  return sheetXml.replace(
    new RegExp(`<${escapeRegExp(rowTag)}\\b([^>]*?\\br="(\\d+)"[^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${escapeRegExp(rowTag)}>)`, "g"),
    (whole, attributes: string, rowNumber: string, body: string | undefined) => {
      const missing = missingByRow.get(Number(rowNumber));
      if (!missing) return whole;
      const cells = [...(body ?? "").matchAll(cellElement)].map((match) => ({
        column: columnNumber(/\br="([A-Z]+)\d+"/.exec(match[0])?.[1] ?? "A"),
        xml: match[0],
      }));
      for (const { column, style } of missing) cells.push({ column, xml: `<${cellTag} r="${columnName(column)}${rowNumber}" s="${style}"/>` });
      cells.sort((x, y) => x.column - y.column);
      // 行上写了 spans（这一行格子的列范围，优化提示）的，扩到覆盖补上的格子，免得跟实际格子对不上
      const widened = attributes.replace(/\bspans="(\d+):(\d+)"/, (_match, from: string, to: string) =>
        `spans="${Math.min(Number(from), cells[0].column)}:${Math.max(Number(to), cells[cells.length - 1].column)}"`);
      return `<${rowTag}${widened.replace(/\s+$/, "")}>${cells.map((cell) => cell.xml).join("")}</${rowTag}>`;
    },
  );
}

function clearMergedInteriorBorders(rawSheetXml: string, styles: CellStyleEditor): string {
  const sheetXml = fillMissingMergedCells(rawSheetXml, styles);
  const tag = `${xmlPrefix(sheetXml, "c")}c`;
  const cellPatternAll = new RegExp(`<${escapeRegExp(tag)}\\b([^>]*?)(\\s*\\/?)>`, "g");
  const styleByRef = new Map<string, number>();
  for (const match of sheetXml.matchAll(cellPatternAll)) {
    const ref = /\br="([A-Z]+\d+)"/.exec(match[1])?.[1];
    if (ref) styleByRef.set(ref, Number(/\bs="(\d+)"/.exec(match[1])?.[1] ?? 0));
  }
  const planByRef = new Map<string, { drop: Set<BorderEdge>; fillId: number }>();
  for (const ref of mergeRefsOf(sheetXml)) {
    const range = parseRange(ref);
    if (!range) continue;
    // 底色跟左上角那格走（Excel 显示合并格就是用左上角那格的样式）；左上角那格不存在就是没有底色
    const fillId = styles.fillIdOf(styleByRef.get(`${columnName(range.c1)}${range.r1}`) ?? 0);
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const drop = new Set<BorderEdge>();
        if (row > range.r1) drop.add("top");
        if (row < range.r2) drop.add("bottom");
        if (column > range.c1) drop.add("left");
        if (column < range.c2) drop.add("right");
        planByRef.set(`${columnName(column)}${row}`, { drop, fillId });
      }
    }
  }
  if (planByRef.size === 0) return sheetXml;
  return sheetXml.replace(cellPatternAll, (whole, attributes: string, closing: string) => {
    const ref = /\br="([A-Z]+\d+)"/.exec(attributes)?.[1];
    const plan = ref ? planByRef.get(ref) : undefined;
    if (!plan) return whole;
    const style = Number(/\bs="(\d+)"/.exec(attributes)?.[1] ?? 0);
    const next = styles.restyle(style, plan.drop, plan.fillId);
    if (next === style) return whole;
    return `<${tag}${attributes.replace(/\s+s="\d+"/, "")} s="${next}"${closing}>`;
  });
}

/** 整柜模板：表头第 1~9 行（打印时每张纸顶上都印），明细第 10~34 行（25 行，货多了往下加），下一行合计，到 N 列（备注）为止 */
const INTERNAL_TITLE_ROWS = 9;
const INTERNAL_FIRST_ROW = 10;
const INTERNAL_LAST_ROW = 34;
const INTERNAL_LAST_COLUMN = 14;

function patchInternalTemplate(
  sheetXml: string,
  strings: SharedStringsEditor,
  styles: CellStyleEditor,
  fonts: TemplateFonts,
  data: LastmileExportData,
  lines: TemplateLine[],
): string {
  // 一个柜只出一张表：25 行放不下就在第 34 行前面加行，合计那一行跟着往下挪（2026-12-04，原来是复制第二张表、两张各自合计）
  const extra = Math.max(0, lines.length - (INTERNAL_LAST_ROW - INTERNAL_FIRST_ROW + 1));
  const lastRow = INTERNAL_LAST_ROW + extra;
  const totalRow = INTERNAL_LAST_ROW + 1 + extra;
  /**
   * 明细每一行的格子样式统一成模板第 10 行的（2026-12-04）。模板是从一张旧表改来的，各行样式乱：
   * 第 19~22 行运单号是红字、第 16~18 行品名带底色、第 19~33 行备注是小号红字 —— 谁的货落到这几行谁就变红
   * （老板截图里 YW0001826-2、YW0001850-1 两个运单号是红的，跟货本身没关系）。方数列本来就整列红字，照旧。
   * 电话格开自动换行：两个号码挤不下会冒出格子压到地址上。
   */
  const canonical = rowStyles(sheetXml, INTERNAL_FIRST_ROW);
  for (const column of [...canonical.keys()]) if (columnNumber(column) > INTERNAL_LAST_COLUMN) canonical.delete(column);
  // 字号、列宽要在换样式之前量（换完是追加的新样式，量不到模板里的字号）
  const phoneSize = fonts.cellSizes[canonical.get("J") ?? 0] ?? fonts.normalSize;
  const remarkSize = fonts.cellSizes[canonical.get("N") ?? 0] ?? fonts.normalSize;
  // 电话格、备注格开自动换行（2026-12-04；备注那一条是 dsh 第 1 轮建议：模板第 22~34 行备注本来会换行，统一照第 10 行后不换了）
  for (const column of ["J", "N"]) {
    const style = canonical.get(column);
    if (style !== undefined) canonical.set(column, styles.withWrapText(style));
  }
  let xml = insertRowsLike(sheetXml, INTERNAL_LAST_ROW, extra, INTERNAL_LAST_ROW - 1, INTERNAL_LAST_COLUMN);
  for (let row = INTERNAL_FIRST_ROW; row <= lastRow; row += 1) xml = setRowStyles(xml, row, canonical);
  xml = clearRange(xml, INTERNAL_FIRST_ROW, lastRow, 1, INTERNAL_LAST_COLUMN, strings);
  xml = setTextCell(xml, "B3", data.containerNo, strings);
  // 当前系统没有提单号和封条号字段，模板对应业务值保持空白。
  xml = setTextCell(xml, "B5", "", strings);
  xml = setTextCell(xml, "E3", data.origin, strings);
  xml = setTextCell(xml, "E5", data.destination, strings);
  xml = setTextCell(xml, "I3", data.carrierInfo, strings);
  // 当前数据模型没有封条号，原模板的封条号值保持空白。
  xml = setTextCell(xml, "I5", "", strings);
  // “总票数 / 总件数”是整柜汇总。模板这两格是两位小数格式（总件数印成「2051.00」），改成整数（2026-12-04）
  xml = setNumberCell(xml, "L3", new Set(lines.map((line) => line.trackingNo)).size);
  xml = setNumberCell(xml, "L5", lineTotal(lines, "packageCount"));
  for (const ref of ["L3", "L5"]) xml = setCellStyle(xml, ref, styles.withNumberFormat(cellStyleOf(xml, ref), 1));
  // 唛头/运单号/电话/地址/备注只写在这一票的第一行，下面几行留给合并（SHIPMENT_MERGE_COLUMNS，2026-10-07）
  const writes = shipmentCellWriter(lines, SHIPMENT_MERGE_COLUMNS);
  lines.forEach((line, index) => {
    const row = INTERNAL_FIRST_ROW + index;
    // 「运单号」印对外显示的号（2026-12-30 没分柜不显示 -1 第二批）：没分柜的子单印原单号，跟箱子标签对得上；
    // 合并格子（shipmentIndex）、上面「总票数」照旧按真号算。老后端不下发就照旧印 trackingNo
    if (writes("B", index)) xml = setTextCell(xml, `B${row}`, line.displayTrackingNo, strings);
    // 同客户签收单：品名按实际换行行数撑开行高（2026-09-11）
    xml = setItemNameCell(xml, "C", row, line.itemName, strings, fonts);
    xml = setNumberCell(xml, `D${row}`, line.packageCount);
    xml = setOptionalNumberCell(xml, `E${row}`, line.volumeM3);
    xml = setOptionalNumberCell(xml, `F${row}`, line.weightKg);
    // 数字走数字格，「60/50」这种多尺寸走文本格（塞进数字格会把文件写坏）。
    // 多尺寸一种产品占一行（2026-12-04）：长、宽、高三格的第几行就是第几种产品，横着一对就知道是哪件货的；
    // 原来「35/26/51/38.5/…」挤在窄格子里只看得到前几个。行高按行数撑开。
    for (const [column, value] of [["G", line.lengthCm], ["H", line.widthCm], ["I", line.heightCm]] as const) {
      xml = setStackedDimensionCell(xml, column, row, value, strings, styles, fonts);
    }
    // 电话一行一个号码（2026-12-04）：「063-2125258，063-0026795」挤不下时原来从号码中间断开，司机照着拨容易拨错。
    // 电话格是 J:K 两列合并，按两列宽估行数撑行高
    if (writes("J", index)) {
      const phones = phoneLines([line.receiverPhone]);
      xml = fitWrappedRow(setTextCell(xml, `J${row}`, phones, strings), `J${row}`, phones, phoneSize, fonts);
    }
    if (writes("L", index)) xml = setTextCell(xml, `L${row}`, line.receiverAddress, strings);
    /**
     * ⚠️ 备注格只放**真备注**（2026-08-29 改，老板反馈）。
     *
     * 原来这里是 `[「唛头：XXX」, 备注].join("；")` —— 唛头被塞进备注格，
     * 于是备注这一列常年只看得到「唛头：XHH6651」，而司机真正要看的
     * 「周一不收货」这类交代要么被挤在唛头后面、要么整格读起来像系统信息。
     * 唛头已经挪到 A 列（原「序列号」那一格），这里就不该再重复一遍。
     */
    if (writes("N", index)) xml = fitWrappedRow(setTextCell(xml, `N${row}`, line.remark, strings), `N${row}`, line.remark || "", remarkSize, fonts);
  });
  /**
   * A 列放**唛头**，不再放序列号（2026-08-29 改，老板反馈）。
   *
   * 序列号只是 1、2、3…，看清单的人（司机、仓库）真正要认的是唛头 ——
   * 哪几票是同一个客户的、该一起卸给谁，全靠它。
   * 表头 A9 也要跟着从「序列号」改成「唛头」，否则列名和内容对不上。
   * ⚠️ A9 在模板里，clearRange 只清 10~34 行，所以必须显式写。
   */
  xml = setTextCell(xml, "A9", "唛头", strings);
  lines.forEach((line, index) => {
    if (writes("A", index)) xml = setTextCell(xml, `A${INTERNAL_FIRST_ROW + index}`, line.clientId && line.clientId !== "未关联客户" ? line.clientId : "", strings);
  });
  xml = setFormulaCell(xml, `E${totalRow}`, `SUM(E${INTERNAL_FIRST_ROW}:E${lastRow})`, lineTotal(lines, "volumeM3"));
  xml = setFormulaCell(xml, `F${totalRow}`, `SUM(F${INTERNAL_FIRST_ROW}:F${lastRow})`, lineTotal(lines, "weightKg"));
  /**
   * ⚠️ 长/宽/高**不做合计** —— 而且必须**动手把模板里那三个 SUM 清掉**（2026-08-28 修）。
   *
   * 把各行的长加起来（60+50+20=130cm）是个没有意义的数，
   * 会被当成「这一柜的总长」误读 —— 件数、方数、重量才该有合计。
   *
   * ⚠️ 上一版这里只写了这段注释、**代码一行没动**，模板自带的
   * `G35=SUM(G10:G34)` / `H35` / `I35` 原样留在导出文件里。
   * 复核用真模板生成、LibreOffice 打开，那三格显示的是 **0** ——
   * 多尺寸时长宽高是文本（"60/50"），SUM 对文本求和就是 0，
   * 等于在客户签收单上印了三个假数。「宁可留空，也不能报错的数」。
   * 现在显式清空这三格（clearRange 会把公式和值一起去掉）。
   */
  xml = clearRange(xml, totalRow, totalRow, 7, 9, strings); // 合计行的 G..I
  const merged = mergeShipmentRows(xml, shipmentBlocks(lines, INTERNAL_FIRST_ROW), SHIPMENT_MERGE_COLUMNS);
  return applyThaiFont(clearMergedInteriorBorders(addMissingHeaderMerges(merged), styles), strings, styles);
}

/** 客户签收单中文页：表头第 1~5 行（打印时每张纸顶上都印），明细第 6~15 行（货多了往下加），A~H 列 */
const CN_TITLE_ROWS = 5;
const CN_FIRST_ROW = 6;
const CN_LAST_ROW = 15;
const CN_LAST_COLUMN = 8;
/** 客户签收单泰文页：表头第 1~7 行，明细第 8~27 行，A~J 列 */
const TH_TITLE_ROWS = 7;
const TH_FIRST_ROW = 8;
const TH_LAST_ROW = 27;
const TH_LAST_COLUMN = 10;

/**
 * 客户签收单的序号按「票」编（2026-10-07）：一票展开成几行时这几行合并成一个序号，下一票接着往下数。
 * 按单子上出现的先后编号（多个收货地址时先按地址分组，顺序可能跟数据里不同；第二个地址那张接着往下数）。
 */
function shipmentNumbers(pages: TemplateLine[][]): Map<number, number> {
  const numbers = new Map<number, number>();
  for (const line of pages.flat()) if (!numbers.has(line.shipmentIndex)) numbers.set(line.shipmentIndex, numbers.size + 1);
  return numbers;
}

function patchCustomerChineseTemplate(
  sheetXml: string,
  strings: SharedStringsEditor,
  styles: CellStyleEditor,
  fonts: TemplateFonts,
  data: LastmileExportData,
  lines: TemplateLine[],
  numbers: Map<number, number>,
): string {
  const customer = data.customers[0];
  if (!customer) throw new Error("客户派送单没有客户数据");
  const contact = stopContact(lines);
  // 一个收货地址只出一张：10 行放不下就在第 15 行前面加行，合计、签字栏、免责声明整块往下挪（2026-12-04）
  const extra = Math.max(0, lines.length - (CN_LAST_ROW - CN_FIRST_ROW + 1));
  const lastRow = CN_LAST_ROW + extra;
  const below = (templateRow: number) => templateRow + extra;
  // 明细格子样式：第一行照模板第 6 行（唛头那一列合并块的顶），其余照第 7 行 —— 模板第 11~15 行的单号格带着日期格式，跟上面不一样
  const firstStyles = rowStyles(sheetXml, CN_FIRST_ROW);
  const bodyStyles = rowStyles(sheetXml, CN_FIRST_ROW + 1);
  let xml = insertRowsLike(sheetXml, CN_LAST_ROW, extra, CN_LAST_ROW - 1, CN_LAST_COLUMN);
  for (let row = CN_FIRST_ROW; row <= lastRow; row += 1) xml = setRowStyles(xml, row, row === CN_FIRST_ROW ? firstStyles : bodyStyles);
  xml = clearRange(xml, CN_FIRST_ROW, lastRow, 1, CN_LAST_COLUMN, strings);
  xml = setTextCell(xml, "C3", customer.clientId, strings);
  // 电话一行一个号码；模板这一格本来就自动换行（中文 H3、泰文 I3 / 签收栏电话都是），第 3 行原来 33 磅只放得下两行，号码多了撑高
  const phone = contact.phone || phoneLines([customer.contactPhone]);
  xml = fitWrappedRow(setTextCell(xml, "H3", phone, strings), "H3", phone, cellFontSize(xml, "H3", fonts), fonts);
  xml = setTextCell(xml, "C4", contact.address || customer.address, strings);
  xml = setTextCell(xml, `A${CN_FIRST_ROW}`, customer.clientId, strings);
  const writes = shipmentCellWriter(lines, CUSTOMER_CN_SHIPMENT_COLUMNS);
  lines.forEach((line, index) => {
    const row = CN_FIRST_ROW + index;
    // 序号、单号、备注是这一票的：只写在这一票的第一行，下面几行留给合并（CUSTOMER_CN_SHIPMENT_COLUMNS）
    if (writes("B", index)) xml = setNumberCell(xml, `B${row}`, numbers.get(line.shipmentIndex) ?? 0);
    // 单号印对外显示的号（2026-12-26）：没分柜的货印原单号，跟箱子标签一样
    if (writes("C", index)) xml = setTextCell(xml, `C${row}`, line.displayTrackingNo, strings);
    // 品名一行放不下就把行高撑开（2026-09-11：数据早就全了，是纸上被行高切掉）
    xml = setItemNameCell(xml, "D", row, line.itemName, strings, fonts);
    xml = setNumberCell(xml, `E${row}`, line.packageCount);
    xml = setOptionalNumberCell(xml, `F${row}`, line.volumeM3);
    xml = setOptionalNumberCell(xml, `G${row}`, line.weightKg);
    if (writes("H", index)) xml = setTextCell(xml, `H${row}`, line.remark, strings);
  });
  const totalRow = below(CN_LAST_ROW + 1);
  xml = setFormulaCell(xml, `E${totalRow}`, `SUM(E${CN_FIRST_ROW}:E${lastRow})`, lineTotal(lines, "packageCount"));
  /* 体积、重量合计（2026-08-31 排查报告第 49 条，改法收窄过一次）：
     整页一个值都没填时留空、不印 0——明细格空着、合计栏写 0 自相矛盾还误导客户。
     但有值时必须保留 SUM 活公式（test-lastmile-export 第 12 项盯着这个）：
     客户在 Excel 里改一行数字，合计要跟着变；写死的数就不会变了。 */
  xml = setOptionalTotalCell(xml, `F${totalRow}`, `SUM(F${CN_FIRST_ROW}:F${lastRow})`, optionalLineTotal(lines, "volumeM3"));
  xml = setOptionalTotalCell(xml, `G${totalRow}`, `SUM(G${CN_FIRST_ROW}:G${lastRow})`, optionalLineTotal(lines, "weightKg"));
  xml = setTextCell(xml, `H${totalRow}`, "", strings);
  xml = setTextCell(xml, `G${below(18)}`, data.deliveryDate, strings);
  xml = setTextCell(xml, `G${below(19)}`, [data.driverName, data.phoneNumber].filter(Boolean).join(" / "), strings);
  return applyThaiFont(clearMergedInteriorBorders(mergeShipmentRows(xml, shipmentBlocks(lines, CN_FIRST_ROW), CUSTOMER_CN_SHIPMENT_COLUMNS), styles), strings, styles);
}

/** 合计格：这一列一个值都没有时留空（不印 0），有值时写 SUM 活公式（客户在 Excel 里改一行，合计跟着变） */
function setOptionalTotalCell(sheetXml: string, ref: string, formula: string, total: number | null): string {
  return total === null ? setOptionalNumberCell(sheetXml, ref, null) : setFormulaCell(sheetXml, ref, formula, total);
}

function patchCustomerThaiTemplate(
  sheetXml: string,
  strings: SharedStringsEditor,
  styles: CellStyleEditor,
  fonts: TemplateFonts,
  data: LastmileExportData,
  lines: TemplateLine[],
  numbers: Map<number, number>,
): string {
  const customer = data.customers[0];
  if (!customer) throw new Error("客户派送单没有客户数据");
  const contact = stopContact(lines);
  // 跟中文页一样：20 行放不下就在第 27 行前面加行，合计、签收栏、免责声明往下挪（2026-12-04）
  const extra = Math.max(0, lines.length - (TH_LAST_ROW - TH_FIRST_ROW + 1));
  const lastRow = TH_LAST_ROW + extra;
  const below = (templateRow: number) => templateRow + extra;
  // 明细隔行浅蓝底色：加了行以后按「从第 8 行数起第几行」重新排一遍，单数行照模板第 8 行、双数行照第 9 行
  const evenStyles = rowStyles(sheetXml, TH_FIRST_ROW);
  const oddStyles = rowStyles(sheetXml, TH_FIRST_ROW + 1);
  let xml = insertRowsLike(sheetXml, TH_LAST_ROW, extra, TH_LAST_ROW - 1, TH_LAST_COLUMN);
  for (let row = TH_FIRST_ROW; row <= lastRow; row += 1) xml = setRowStyles(xml, row, (row - TH_FIRST_ROW) % 2 === 0 ? evenStyles : oddStyles);
  // 泰文模板 A8:A27 预置了 1..20。必须连序号列一起清空，否则空白明细行会残留假序号，看起来像还有未填内容的货物。
  xml = clearRange(xml, TH_FIRST_ROW, lastRow, 1, TH_LAST_COLUMN, strings);
  xml = setTextCell(xml, "C3", customer.clientId, strings);
  // 电话一行一个号码，号码多了把这一行撑高（表头 I3:J3、签收栏 H:J 都是合并格）
  const phone = contact.phone || phoneLines([customer.contactPhone]);
  xml = fitWrappedRow(setTextCell(xml, "I3", phone, strings), "I3", phone, cellFontSize(xml, "I3", fonts), fonts);
  xml = setTextCell(xml, "C4", contact.address || customer.address, strings);
  const writes = shipmentCellWriter(lines, CUSTOMER_TH_SHIPMENT_COLUMNS);
  lines.forEach((line, index) => {
    const row = TH_FIRST_ROW + index;
    // 序号、客户、唛头、备注是这一票的：只写在这一票的第一行，下面几行留给合并（CUSTOMER_TH_SHIPMENT_COLUMNS）
    if (writes("A", index)) xml = setNumberCell(xml, `A${row}`, numbers.get(line.shipmentIndex) ?? 0);
    // 「ลูกค้า（客户）」这一列原来印客户名字 —— 这张签收单要交给收货人签字，名字只给内部看，改印唛头
    //（2026-09-18 老板：「唛头=账号，客户名字是只有我们内部看的」）
    if (writes("B", index)) xml = setTextCell(xml, `B${row}`, line.clientId, strings);
    if (writes("C", index)) xml = setTextCell(xml, `C${row}`, line.clientId, strings);
    // 品名一行放不下就把行高撑开（2026-09-11：数据早就全了，是纸上被行高切掉）
    xml = setItemNameCell(xml, "D", row, line.itemName, strings, fonts);
    xml = setNumberCell(xml, `E${row}`, line.packageCount);
    xml = setOptionalNumberCell(xml, `F${row}`, line.volumeM3);
    xml = setOptionalNumberCell(xml, `G${row}`, line.weightKg);
    // H「สภาพบรรจุ（包装状况）」、J 留给收货人逐行写 / 打勾：上面 clearRange 已经清空，这里不写
    if (writes("I", index)) xml = setTextCell(xml, `I${row}`, line.remark, strings);
  });
  const totalRow = below(TH_LAST_ROW + 1);
  xml = setFormulaCell(xml, `E${totalRow}`, `SUM(E${TH_FIRST_ROW}:E${lastRow})`, lineTotal(lines, "packageCount"));
  // 体积、重量合计也写 SUM 活公式，跟中文页一样（2026-12-04；原来写死成数值，改了明细合计不变）
  xml = setOptionalTotalCell(xml, `F${totalRow}`, `SUM(F${TH_FIRST_ROW}:F${lastRow})`, optionalLineTotal(lines, "volumeM3"));
  xml = setOptionalTotalCell(xml, `G${totalRow}`, `SUM(G${TH_FIRST_ROW}:G${lastRow})`, optionalLineTotal(lines, "weightKg"));
  for (const column of ["D", "H", "I", "J"]) xml = setTextCell(xml, `${column}${totalRow}`, "", strings);
  const signRow = below(31);
  xml = setTextCell(xml, `B${signRow}`, data.deliveryDate, strings);
  const signer = contact.receivers || customer.contactName;
  xml = fitWrappedRow(setTextCell(xml, `E${signRow}`, signer, strings), `E${signRow}`, signer, cellFontSize(xml, `E${signRow}`, fonts), fonts);
  xml = fitWrappedRow(setTextCell(xml, `H${signRow}`, phone, strings), `H${signRow}`, phone, cellFontSize(xml, `H${signRow}`, fonts), fonts);
  return applyThaiFont(clearMergedInteriorBorders(mergeShipmentRows(xml, shipmentBlocks(lines, TH_FIRST_ROW), CUSTOMER_TH_SHIPMENT_COLUMNS), styles), strings, styles);
}

type WorksheetClone = {
  /** 表名（不叫 name：test-mark-display 把所有「.name」都当成可能在读客户名字） */
  sheetName: string;
  xml: string;
};

const WORKSHEET_RELATIONSHIP_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const WORKSHEET_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";

function decodeXmlAttribute(value: string): string {
  return value
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function workbookSheetNames(workbookXml: string): string[] {
  const prefix = xmlPrefix(workbookXml, "sheet");
  const tag = `${prefix}sheet`;
  return [...workbookXml.matchAll(new RegExp(`<${escapeRegExp(tag)}\\b([^>]*)\\/?>`, "g"))]
    .map((match) => /\bname="([^"]*)"/.exec(match[1])?.[1])
    .filter((name): name is string => name != null)
    .map(decodeXmlAttribute);
}

/** 同一客户第 n 个收货地址那张表的表名：「到货通知签收单(中文)-地址2」（Excel 表名最多 31 个字、不许重名） */
function stopWorksheetName(baseName: string, stopNumber: number, existingNames: Set<string>): string {
  const suffix = `-地址${stopNumber}`;
  // 方括号里的字符别改回「斜杠后面紧跟星号」的顺序：test-mark-display 的扫描器会把那两个字符当成注释开头，
  // 后面一百来行都看不见（线上版就这样，2026-12-04 发现）。这句注释里也不能写那两个字符本身
  const sanitizedBase = baseName.replace(/[\\/?*:[\]]/g, "_") || "Sheet";
  let candidate = `${sanitizedBase.slice(0, 31 - suffix.length)}${suffix}`;
  let duplicate = 2;
  while (existingNames.has(candidate)) {
    const duplicateSuffix = `${suffix}-${duplicate}`;
    candidate = `${sanitizedBase.slice(0, 31 - duplicateSuffix.length)}${duplicateSuffix}`;
    duplicate += 1;
  }
  existingNames.add(candidate);
  return candidate;
}

function insertBeforeClosingTag(xml: string, localName: string, addition: string): string {
  const tag = `${xmlPrefix(xml, localName)}${localName}`;
  const closingTag = `</${tag}>`;
  if (!xml.includes(closingTag)) throw new Error(`模板格式不符：缺少 ${localName}`);
  return xml.replace(closingTag, `${addition}${closingTag}`);
}

async function appendWorksheetClones(zip: JSZip, originalWorkbookXml: string, clones: WorksheetClone[]): Promise<void> {
  if (clones.length === 0) return;
  const relationshipsPath = "xl/_rels/workbook.xml.rels";
  const contentTypesPath = "[Content_Types].xml";
  const [originalRelationshipsXml, originalContentTypesXml] = await Promise.all([
    zip.file(relationshipsPath)?.async("string"),
    zip.file(contentTypesPath)?.async("string"),
  ]);
  if (!originalRelationshipsXml || !originalContentTypesXml) {
    throw new Error("模板格式不符：缺少工作簿关系或内容类型");
  }

  const existingWorksheetNumbers = Object.keys(zip.files)
    .map((path) => /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(path)?.[1])
    .filter((value): value is string => value != null)
    .map(Number);
  let nextWorksheetNumber = Math.max(0, ...existingWorksheetNumbers) + 1;
  const existingSheetIds = [...originalWorkbookXml.matchAll(/\bsheetId="(\d+)"/g)].map((match) => Number(match[1]));
  let nextSheetId = Math.max(0, ...existingSheetIds) + 1;
  const existingRelationshipIds = new Set(
    [...originalRelationshipsXml.matchAll(/\bId="([^"]+)"/g)].map((match) => match[1]),
  );
  let relationshipSequence = 1;
  let workbookXml = originalWorkbookXml;
  let relationshipsXml = originalRelationshipsXml;
  let contentTypesXml = originalContentTypesXml;
  const sheetTag = `${xmlPrefix(workbookXml, "sheet")}sheet`;
  const relationshipTag = `${xmlPrefix(relationshipsXml, "Relationship")}Relationship`;
  const overrideTag = `${xmlPrefix(contentTypesXml, "Override")}Override`;

  for (const clone of clones) {
    while (existingRelationshipIds.has(`rIdExport${relationshipSequence}`)) relationshipSequence += 1;
    const relationshipId = `rIdExport${relationshipSequence}`;
    relationshipSequence += 1;
    existingRelationshipIds.add(relationshipId);
    const worksheetPath = `xl/worksheets/sheet${nextWorksheetNumber}.xml`;
    const relationshipTarget = `worksheets/sheet${nextWorksheetNumber}.xml`;
    // 克隆页不能继续保持模板首页的“已选中”状态，否则 Excel 会把多页成组选择，
    // 用户在一页输入签收内容时会同步改到所有选中页。该状态不影响样式或打印结构。
    zip.file(worksheetPath, clone.xml.replace(/\s+tabSelected="1"/g, ""));
    workbookXml = insertBeforeClosingTag(
      workbookXml,
      "sheets",
      `<${sheetTag} name="${escapeXml(clone.sheetName)}" sheetId="${nextSheetId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${relationshipId}"/>`,
    );
    relationshipsXml = insertBeforeClosingTag(
      relationshipsXml,
      "Relationships",
      `<${relationshipTag} Id="${relationshipId}" Type="${WORKSHEET_RELATIONSHIP_TYPE}" Target="${relationshipTarget}"/>`,
    );
    contentTypesXml = insertBeforeClosingTag(
      contentTypesXml,
      "Types",
      `<${overrideTag} PartName="/${worksheetPath}" ContentType="${WORKSHEET_CONTENT_TYPE}"/>`,
    );
    nextWorksheetNumber += 1;
    nextSheetId += 1;
  }

  zip.file("xl/workbook.xml", workbookXml);
  zip.file(relationshipsPath, relationshipsXml);
  zip.file(contentTypesPath, contentTypesXml);

  // 部分模板带扩展属性中的工作表数量/标题清单。克隆后同步元数据，避免包内仍宣称只有首页。
  const appPropertiesPath = "docProps/app.xml";
  const appPropertiesXml = await zip.file(appPropertiesPath)?.async("string");
  if (appPropertiesXml) {
    const sheetNames = [...workbookSheetNames(originalWorkbookXml), ...clones.map((clone) => clone.sheetName)];
    const vectorPrefix = xmlPrefix(appPropertiesXml, "vector");
    const lpstrTag = `${xmlPrefix(appPropertiesXml, "lpstr")}lpstr`;
    const headingTag = `${xmlPrefix(appPropertiesXml, "HeadingPairs")}HeadingPairs`;
    const titlesTag = `${xmlPrefix(appPropertiesXml, "TitlesOfParts")}TitlesOfParts`;
    const vectorTag = `${vectorPrefix}vector`;
    const integerTag = `${xmlPrefix(appPropertiesXml, "i4")}i4`;
    let patched = appPropertiesXml;
    const headingPattern = new RegExp(`(<${escapeRegExp(headingTag)}\\b[^>]*>[\\s\\S]*?<${escapeRegExp(integerTag)}>)(?:-?\\d+)(<\\/${escapeRegExp(integerTag)}>[\\s\\S]*?<\\/${escapeRegExp(headingTag)}>)`);
    patched = patched.replace(headingPattern, `$1${sheetNames.length}$2`);
    const titlesPattern = new RegExp(`(<${escapeRegExp(titlesTag)}\\b[^>]*>\\s*<${escapeRegExp(vectorTag)}\\b)([^>]*)(>)[\\s\\S]*?(<\\/${escapeRegExp(vectorTag)}>\\s*<\\/${escapeRegExp(titlesTag)}>)`);
    const titleItems = sheetNames.map((name) => `<${lpstrTag}>${escapeXml(name)}</${lpstrTag}>`).join("");
    patched = patched.replace(titlesPattern, (_match, opening: string, attributes: string, close: string, ending: string) => {
      const sizedAttributes = /\bsize="\d+"/.test(attributes)
        ? attributes.replace(/\bsize="\d+"/, `size="${sheetNames.length}"`)
        : `${attributes} size="${sheetNames.length}"`;
      return `${opening}${sizedAttributes}${close}${titleItems}${ending}`;
    });
    zip.file(appPropertiesPath, patched);
  }
}

/**
 * 定下工作表的先后顺序，并给每张表设「打印标题」（2026-12-04）。
 * 顺序：同一客户好几个收货地址时，中文表全排在前、泰文表全排在后（老板：中文在前，泰文在后；原来中文泰文交替）。
 * 打印标题：一张表货多、一张纸印不下时，每张纸顶上都重复印表头（标题、唛头、地址、列名），签字栏只在最后。
 * 模板的 workbook.xml 里原来没有 definedNames；打印标题按 Excel 的写法 `_xlnm.Print_Titles`，localSheetId 是表在 <sheets> 里的位置。
 */
async function finishWorkbookSheets(zip: JSZip, order: string[], titleRowsByName: Map<string, number>): Promise<void> {
  const workbookPath = "xl/workbook.xml";
  let workbookXml = await zip.file(workbookPath)?.async("string");
  if (!workbookXml) throw new Error("模板格式不符：缺少 workbook.xml");
  const sheetTag = `${xmlPrefix(workbookXml, "sheet")}sheet`;
  const sheetsTag = `${xmlPrefix(workbookXml, "sheets")}sheets`;
  const sheetsBlock = new RegExp(`(<${escapeRegExp(sheetsTag)}\\b[^>]*>)([\\s\\S]*?)(<\\/${escapeRegExp(sheetsTag)}>)`).exec(workbookXml);
  if (!sheetsBlock) throw new Error("模板格式不符：workbook.xml 缺少 sheets");
  const elements = [...sheetsBlock[2].matchAll(new RegExp(`<${escapeRegExp(sheetTag)}\\b[^>]*?\\/>`, "g"))].map((m) => ({
    xml: m[0],
    sheetName: decodeXmlAttribute(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ""),
  }));
  const rank = (name: string) => {
    const index = order.indexOf(name);
    return index < 0 ? order.length : index;
  };
  const sorted = elements.map((element, index) => ({ ...element, index })).sort((a, b) => rank(a.sheetName) - rank(b.sheetName) || a.index - b.index);
  workbookXml = workbookXml.replace(sheetsBlock[0], `${sheetsBlock[1]}${sorted.map((element) => element.xml).join("")}${sheetsBlock[3]}`);
  const definedTag = `${xmlPrefix(workbookXml, "sheets")}definedName`;
  const definedNamesTag = `${xmlPrefix(workbookXml, "sheets")}definedNames`;
  const titles = sorted.flatMap((element, index) => {
    const rows = titleRowsByName.get(element.sheetName);
    if (!rows) return [];
    const target = `'${element.sheetName.replace(/'/g, "''")}'!$1:$${rows}`;
    return [`<${definedTag} name="_xlnm.Print_Titles" localSheetId="${index}">${escapeXml(target)}</${definedTag}>`];
  });
  if (titles.length > 0) {
    if (new RegExp(`<${escapeRegExp(definedNamesTag)}\\b`).test(workbookXml)) {
      workbookXml = insertBeforeClosingTag(workbookXml, "definedNames", titles.join(""));
    } else {
      workbookXml = workbookXml.replace(`</${sheetsTag}>`, `</${sheetsTag}><${definedNamesTag}>${titles.join("")}</${definedNamesTag}>`);
    }
  }
  zip.file(workbookPath, workbookXml);
}

/**
 * 只替换原始 XLSX 压缩包内的业务值。列宽、页边距和声明文案使用原模板；长品名明细行增高。另外：
 *   · 一票展开成几行时，这一票的格子竖着合并（mergeShipmentRows）；客户签收单的序号按票编（2026-10-07）；
 *   · 整柜清单表头补上漏合并的 C3:C4、C5:C6（2026-10-07）；
 *   · 每个合并区域里面的边框去掉、底色统一成左上角那格的，靠 styles.xml 末尾追加克隆样式（CellStyleEditor / clearMergedInteriorBorders，原有样式条目不动）；
 *   · 2026-12-04 起一个柜只出一张整柜清单、一个收货地址只出一张中文 + 一张泰文签收单：模板的明细行装不下就往下加行（insertRowsLike），
 *     不再复制第二张表；每张表设打印标题；有泰文的格子用 Tahoma（applyThaiFont）。
 */
export async function buildLastmileTemplateWorkbook(data: LastmileExportData, templateBytes: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(templateBytes);
  const sharedPath = "xl/sharedStrings.xml";
  const workbookPath = "xl/workbook.xml";
  const [sharedXml, originalWorkbookXml, stylesXml] = await Promise.all([
    zip.file(sharedPath)?.async("string"),
    zip.file(workbookPath)?.async("string"),
    zip.file("xl/styles.xml")?.async("string"),
  ]);
  if (!sharedXml || !originalWorkbookXml) throw new Error("模板格式不符：缺少 sharedStrings.xml 或 workbook.xml");
  const strings = new SharedStringsEditor(sharedXml);
  // 2026-09-15 老板：模板里写死的公司名「新泓瀚」改成「我司」—— 代理的客户也会拿到这张单，不能印我们的公司名。
  // 目前只出现在客户签收单泰文页标题（sheet2!A1，共享字符串第 42 条）。模板文件本身不动，导出时换；
  // 在任何 add() 之前做，只改模板自带的字。
  strings.replaceInOriginal("新泓瀚", "我司");
  const fonts = templateFonts(stylesXml ?? "");
  const sheetNames = workbookSheetNames(originalWorkbookXml);
  const existingSheetNames = new Set(sheetNames);
  const lines = expandTemplateLines(data);
  const clones: WorksheetClone[] = [];
  const order: string[] = [];
  const titleRowsByName = new Map<string, number>();
  // 合并区域里面去边框、统一底色要靠追加的克隆样式（见 CellStyleEditor）；两种单子共用一个，同一种样式只克隆一次
  const styles = new CellStyleEditor(stylesXml ?? "");
  if (data.scope === "container") {
    const path = "xl/worksheets/sheet1.xml";
    const xml = await zip.file(path)?.async("string");
    if (!xml) throw new Error("整柜模板缺少主工作表");
    // 一个柜只出一张表（2026-12-04）：货多了往下加行，不再复制第二张
    zip.file(path, patchInternalTemplate(xml, strings, styles, fonts, data, lines));
    if (sheetNames[0]) {
      order.push(sheetNames[0]);
      titleRowsByName.set(sheetNames[0], INTERNAL_TITLE_ROWS);
    }
  } else {
    const chinesePath = "xl/worksheets/sheet1.xml";
    const thaiPath = "xl/worksheets/sheet2.xml";
    const [rawChineseXml, rawThaiXml] = await Promise.all([zip.file(chinesePath)?.async("string"), zip.file(thaiPath)?.async("string")]);
    if (!rawChineseXml || !rawThaiXml) throw new Error("客户模板缺少中文或泰文工作表");
    // 2026-09-15：去掉底部「请签收后拍照/扫描回传…微信/Line」那句——共享字符串清空 + 引用它的格子删掉。
    // 在打补丁、克隆续页**之前**做，所以每一页中文页、泰文页都没有这句。
    const returnInstruction = strings.blankOriginal(isReturnInstructionText);
    const chineseXml = removeSharedStringCells(rawChineseXml, returnInstruction);
    const thaiXml = removeSharedStringCells(rawThaiXml, returnInstruction);
    // 一个收货地址一张中文 + 一张泰文（2026-12-04 起不按行数分页，货多了往下加行）。
    // 好几个地址时：第一个地址用模板原来那两张，后面的地址各复制一张中文、一张泰文，排的时候中文全在前、泰文全在后
    const stops = groupCustomerLinesByStop(lines);
    const numbers = shipmentNumbers(stops);
    const chineseName = sheetNames[0] || "客户签收单-中文";
    const thaiName = sheetNames[1] || "客户签收单-泰文";
    zip.file(chinesePath, patchCustomerChineseTemplate(chineseXml, strings, styles, fonts, data, stops[0], numbers));
    zip.file(thaiPath, patchCustomerThaiTemplate(thaiXml, strings, styles, fonts, data, stops[0], numbers));
    const chineseNames = [chineseName];
    const thaiNames = [thaiName];
    for (let stopIndex = 1; stopIndex < stops.length; stopIndex += 1) {
      const chineseCopy = stopWorksheetName(chineseName, stopIndex + 1, existingSheetNames);
      const thaiCopy = stopWorksheetName(thaiName, stopIndex + 1, existingSheetNames);
      clones.push(
        { sheetName: chineseCopy, xml: patchCustomerChineseTemplate(chineseXml, strings, styles, fonts, data, stops[stopIndex], numbers) },
        { sheetName: thaiCopy, xml: patchCustomerThaiTemplate(thaiXml, strings, styles, fonts, data, stops[stopIndex], numbers) },
      );
      chineseNames.push(chineseCopy);
      thaiNames.push(thaiCopy);
    }
    order.push(...chineseNames, ...thaiNames);
    for (const name of chineseNames) titleRowsByName.set(name, CN_TITLE_ROWS);
    for (const name of thaiNames) titleRowsByName.set(name, TH_TITLE_ROWS);
  }
  const finishedStyles = styles.finish();
  if (stylesXml && finishedStyles !== stylesXml) zip.file("xl/styles.xml", finishedStyles);
  await appendWorksheetClones(zip, originalWorkbookXml, clones);
  await finishWorkbookSheets(zip, order, titleRowsByName);
  zip.file(sharedPath, strings.finish());
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

function safeFilePart(value: string): string {
  return value.replace(/[\\/:*?"<>|]/g, "_").trim() || "未命名";
}

function downloadBytes(bytes: Uint8Array, filename: string): void {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const blob = new Blob([buffer], { type: XLSX_MIME });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

async function fetchTemplate(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const templateResponse = await fetch(path, { signal });
  if (!templateResponse.ok) throw new Error(`导出模板加载失败：${templateResponse.status}`);
  return templateResponse.arrayBuffer();
}

export async function downloadContainerDispatchWorkbook(containerId: string): Promise<void> {
  const data = await fetchContainerExportData(containerId);
  const bytes = await buildLastmileTemplateWorkbook(data, await fetchTemplate(TEMPLATE_PATHS.container));
  downloadBytes(bytes, `${safeFilePart(data.containerNo)}_整柜拆柜派送清单.xlsx`);
}

export async function downloadLastmileCustomerWorkbook(deliveryNo: string, clientId: string): Promise<void> {
  const data = await fetchLastmileCustomerExportData(deliveryNo, clientId);
  const bytes = await buildLastmileTemplateWorkbook(data, await fetchTemplate(TEMPLATE_PATHS.customer));
  downloadBytes(bytes, `${safeFilePart(deliveryNo)}_${safeFilePart(clientId)}_客户派送签收单.xlsx`);
}

/**
 * 装柜管理「按客户导出派送单」（2026-12-14 老板「要」）：跟尾端派送「导出该客户派送单」同一个模板，柜子什么状态都能导，
 * 不改货的状态、不写轨迹。这张单可能直接发给客户：文件名只带唛头和北京日期，不带柜号。
 * 后台给回来的不是「这个客户的客户单」（比如还没更新的老后台），就不导 —— 免得把带柜号的整柜内部数据印成客户单发出去。
 * 切柜或离开页面时取消请求，生成表格期间也可能切柜，下载前再查一次。
 */
export async function downloadContainerCustomerWorkbook(containerId: string, clientId: string, signal: AbortSignal): Promise<void> {
  const data = await fetchContainerCustomerExportData(containerId, clientId, signal);
  const customer = data.customers?.[0];
  if (data.scope !== "customer" || data.containerId || data.containerNo || data.containerNos?.length !== 0 ||
      data.customers?.length !== 1 || customer?.clientId !== clientId || !customer.shipments?.length ||
      customer.shipments.some((s) => s.containerNos?.length !== 0)) {
    throw new Error("后台给的不是这个客户的派送单数据，请刷新页面再试");
  }
  const bytes = await buildLastmileTemplateWorkbook(data, await fetchTemplate(TEMPLATE_PATHS.customer, signal));
  if (signal.aborted) return;
  downloadBytes(bytes, `${safeFilePart(clientId)}_客户派送签收单_${beijingToday()}.xlsx`);
}
