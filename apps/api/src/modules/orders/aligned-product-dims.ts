/**
 * 整柜清单上「一票不展开产品行」时的长 / 宽 / 高（2026-12-04）。
 *
 * 什么时候走到这里：货拆在几个柜里（比如 YW0001860 一共 46 件，-1 装 24 件在 OOCU7179239、-2 装 22 件在别的柜），
 * 系统不知道这个柜里装的是哪几样产品，没法一个产品一行展开，只能把整张订单的产品尺寸都列在这一票的一格里。
 *
 * 原来（orders/routes.ts 的 summarizeOrderProductDims）长、宽、高**各自去重**再拼成「35/26/51…」：
 * 一列去掉一个重复、另一列去掉两个，三列个数就对不上（老板 12-04 的真单子：长 9 个数、宽 8 个、高 7 个），
 * 看不出哪个尺寸是哪件货的。现在按产品一组一组对齐：第 k 个长、第 k 个宽、第 k 个高是同一种产品的；
 * 长宽高三样都一样的产品只列一次；某一样没填写「-」占位，位置不错开。所有产品尺寸都一样时就是三个数字。
 *
 * 只给整柜清单用；超管运单列表上的长宽高照旧（summarizeOrderProductDims，没动）。纯计算，不碰数据库。
 */
export type AlignedProductDims = {
  lengthCm?: number | string;
  widthCm?: number | string;
  heightCm?: number | string;
};

type ProductSize = {
  lengthCm: number | string | null | { toString(): string };
  widthCm: number | string | null | { toString(): string };
  heightCm: number | string | null | { toString(): string };
};

function sizeOf(value: ProductSize["lengthCm"]): number | null {
  if (value == null) return null;
  // 空字符串是「没填」，不是 0（Number("") 等于 0；dsh 12-04 第 1 轮建议）
  if (typeof value === "string" && value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function alignedProductDims(products: ReadonlyArray<ProductSize>): AlignedProductDims {
  const seen = new Set<string>();
  const triples: Array<[number | null, number | null, number | null]> = [];
  for (const product of products) {
    const triple: [number | null, number | null, number | null] = [sizeOf(product.lengthCm), sizeOf(product.widthCm), sizeOf(product.heightCm)];
    if (triple.every((value) => value == null)) continue;
    const key = triple.map((value) => (value == null ? "" : String(value))).join("x");
    if (seen.has(key)) continue;
    seen.add(key);
    triples.push(triple);
  }
  if (triples.length === 0) return {};
  const out: AlignedProductDims = {};
  const keys = ["lengthCm", "widthCm", "heightCm"] as const;
  keys.forEach((key, index) => {
    const column = triples.map((triple) => triple[index]);
    if (column.every((value) => value == null)) return;
    if (triples.length === 1) {
      out[key] = column[0] as number;
      return;
    }
    out[key] = column.map((value) => (value == null ? "-" : String(value))).join("/");
  });
  return out;
}
