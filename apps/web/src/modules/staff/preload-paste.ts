/**
 * 预装柜清单「粘贴放运单」（2026-12-20）：一行一票，运单号后面可以跟箱数（空格 / 逗号 / 中文逗号 / 制表符隔开）。
 * 同一个号出现两次以后面那次为准；看不懂的行原样列出来（不悄悄丢，教训 19）。页面和测试共用这一个函数。
 */
export function parsePasted(text: string): { items: Array<{ trackingNo: string; pieces?: number }>; bad: string[] } {
  const map = new Map<string, number | undefined>();
  const bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [no, count, ...rest] = line.split(/[\s,，]+/).filter(Boolean);
    if (rest.length || (count !== undefined && !/^[1-9]\d{0,5}$/.test(count))) { bad.push(line); continue; }
    map.delete(no); // 后面那次为准，顺序也按后面那次
    map.set(no, count === undefined ? undefined : Number(count));
  }
  return { items: [...map].map(([trackingNo, pieces]) => (pieces === undefined ? { trackingNo } : { trackingNo, pieces })), bad };
}
