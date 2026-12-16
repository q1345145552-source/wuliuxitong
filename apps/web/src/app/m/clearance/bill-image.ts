import { dictionary, type MessageKey } from "../i18n";
import { clearanceUnitKey, formatBaht, formatQty } from "../clearance-data";
import { bangkokDateTime, billStatusKey, type BillDetail } from "../clearance-orders-data";

/**
 * "Save image" on a bill (round 76): the bill drawn on the browser's own canvas as one tall PNG, 1080 px wide, all in Thai
 * whatever the App's language (the boss's rule: the picture goes to Thai customers and their colleagues). No screenshot
 * library: every line is drawn here. The page grows with the products and long names wrap, so nothing is ever cut off.
 * Voided and expired bills can be saved too; their status is printed large across the picture.
 *
 * In the Double H App the download is taken over by the shell's existing handler (modules/app-shell/native-app.ts:
 * an <a download> click on a blob: address is saved and handed to the phone's Share sheet, where the customer can save it
 * to the gallery or send it on). In a normal browser the same click simply downloads "<bill no>.png".
 */

export const BILL_IMAGE_WIDTH = 1080;
export const BILL_IMAGE_LOGO = "/brand/doubleh-app-icon.svg";
const PAD = 64;
const FONT = '"Noto Sans Thai", "Sukhumvit Set", Tahoma, "Leelawadee UI", "Thonburi", sans-serif';
const NAVY = "#24394e", GOLD = "#a2622a", INK = "#24394e", GREY = "#607786", LINE = "#dfe5ea", CREAM = "#f6ecdf";
const th = (key: MessageKey) => dictionary.th[key];

/* ─────────── Pure helpers (scripts/test-mobile-clearance-orders.ts runs them) ─────────── */

/**
 * Pieces a line may break between. Thai has no spaces between words, so the browser's word segmenter splits it;
 * without one (never expected on supported phones), fall back to characters, keeping Thai vowel and tone marks
 * on their letter so no syllable is ever torn apart.
 */
export function breakPieces(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: string }) => { segment(input: string): Iterable<{ segment: string }> } }).Segmenter;
  const pieces = Segmenter ? [...new Segmenter("th", { granularity: "word" }).segment(text)].map(part => part.segment)
    : text.match(/[^ัิ-ฺ็-๎][ัิ-ฺ็-๎]*/g) ?? [];
  // An opening bracket or quote stays with the word after it, never alone at the end of a line.
  const joined: string[] = [];
  for (const piece of pieces) {
    const last = joined.at(-1);
    if (last !== undefined && /[(\[{"“'‘]$/.test(last)) joined[joined.length - 1] = last + piece;
    else joined.push(piece);
  }
  return joined;
}

/** Greedy wrapping into lines no wider than maxWidth; a single piece wider than a line is split by characters. */
export function wrapText(text: string, maxWidth: number, measure: (value: string) => number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n/g, "\n").split("\n")) {
    let line = "";
    for (const piece of breakPieces(paragraph)) {
      if (measure(line + piece) <= maxWidth) { line += piece; continue; }
      if (line.trim()) lines.push(line.trimEnd());
      line = piece.trimStart();
      // One very long word: cut it where it no longer fits.
      while (measure(line) > maxWidth && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && measure(line.slice(0, cut)) > maxWidth) cut--;
        // Never leave a Thai mark at the start of the next line.
        while (cut > 1 && /[ัิ-ฺ็-๎]/.test(line[cut])) cut--;
        lines.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines.length ? lines : [""];
}

export const billImageFileName = (billNo: string) => `${billNo.replace(/[\\/:*?"<>|\s]/g, "_") || "bill"}.png`;

/** Every word the picture shows, in Thai. */
export function billImageText(bill: BillDetail, customerCode: string) {
  return {
    brand: "Double H Cargo",
    title: th("clearanceImgTitle"),
    rows: [
      [th("clearanceBillNo"), bill.billNo],
      [th("clearanceBillDate"), bangkokDateTime(bill.createdAt, "th")],
      [th("customerCode"), customerCode],
    ] as Array<[string, string]>,
    status: th(billStatusKey(bill.status)),
    statusLabel: th("clearanceBillStatus"),
    deadline: bill.status === "pending" ? `${th("clearanceBillDeadline")} ${bangkokDateTime(bill.confirmDeadline, "th")}` : null,
    head: [th("clearanceBillPicture"), th("clearanceBillProduct"), th("clearanceBillQty"), th("clearanceBillUnitPrice"), th("clearanceBillSubtotal")],
    lines: bill.items.map(line => ({
      title: line.productName, image: line.mainImageUrl,
      qty: `${formatQty(line.qty)} ${th(clearanceUnitKey(line.unit, line.qty))}`,
      price: formatBaht(line.unitPriceSatang), subtotal: formatBaht(line.subtotalSatang),
    })),
    totalLabel: th("clearanceBillTotal"), total: formatBaht(bill.totalSatang),
    shipping: th("clearanceImgNoShipping"),
    accountTitle: th("clearanceBillAccount"),
    account: [
      [th("clearanceBillBank"), bill.paymentAccount.bankName],
      [th("clearanceBillAccountName"), bill.paymentAccount.accountName],
      [th("clearanceBillAccountNo"), bill.paymentAccount.accountNo],
    ] as Array<[string, string]>,
    noImage: th("clearanceNoImage"),
    /** Big diagonal word for bills that no longer count. */
    stamp: bill.status === "voided" || bill.status === "expired" ? th(billStatusKey(bill.status)) : null,
  };
}

/* ─────────── Drawing ─────────── */

function loadImage(src: string, timeout = 10_000): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const img = new Image();
    const timer = setTimeout(() => resolve(null), timeout);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.decoding = "async";
    img.src = src;
  });
}

/** Wait until the Thai font is really usable: drawing earlier can show empty boxes instead of letters. */
async function fontsReady(): Promise<void> {
  const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return;
  try {
    await Promise.race([
      Promise.all([`700 40px ${FONT}`, `400 28px ${FONT}`].map(font => fonts.load(font, "ใบสั่งซื้อ ภาษาไทย ฿0123456789"))).then(() => fonts.ready),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
  } catch { /* System fonts need no loading; drawing still works. */ }
}

type Ctx = CanvasRenderingContext2D;
const font = (ctx: Ctx, size: number, weight = 400) => { ctx.font = `${weight} ${size}px ${FONT}`; };

/** Shrinks the font until the text fits (numbers in narrow columns). */
function fitText(ctx: Ctx, text: string, maxWidth: number, size: number, weight: number) {
  let current = size;
  font(ctx, current, weight);
  while (current > 16 && ctx.measureText(text).width > maxWidth) { current -= 1; font(ctx, current, weight); }
}

function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCover(ctx: Ctx, img: HTMLImageElement, x: number, y: number, size: number) {
  const scale = Math.max(size / img.naturalWidth, size / img.naturalHeight);
  const w = size / scale, h = size / scale;
  ctx.drawImage(img, (img.naturalWidth - w) / 2, (img.naturalHeight - h) / 2, w, h, x, y, size, size);
}

/**
 * Draws the whole bill. Runs twice: once on a scratch canvas only to measure the height, then for real.
 * Returns the height used.
 */
function paint(ctx: Ctx, text: ReturnType<typeof billImageText>, images: Array<HTMLImageElement | null>, logo: HTMLImageElement | null, draw: boolean): number {
  const W = BILL_IMAGE_WIDTH, inner = W - PAD * 2;
  ctx.textBaseline = "top";
  // Header band: logo, name, "ใบสั่งซื้อ"
  const headH = 220;
  if (draw) {
    ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, ctx.canvas.height);
    ctx.fillStyle = NAVY; ctx.fillRect(0, 0, W, headH);
    if (logo) { ctx.save(); roundRect(ctx, PAD, 50, 120, 120, 24); ctx.clip(); ctx.drawImage(logo, PAD, 50, 120, 120); ctx.restore(); }
    else { ctx.fillStyle = "#c8874a"; roundRect(ctx, PAD, 50, 120, 120, 24); ctx.fill(); }
    font(ctx, 54, 700); ctx.fillStyle = "#ffffff"; ctx.fillText(text.brand, PAD + 150, 52);
    font(ctx, 40, 700); ctx.fillStyle = "#e0b27f"; ctx.fillText(text.title, PAD + 150, 122);
  }
  let y = headH + 44;

  // Status pill (top right) and the bill facts
  font(ctx, 30, 700);
  const statusText = `${text.statusLabel}: ${text.status}`;
  const pillW = ctx.measureText(statusText).width + 44;
  if (draw) {
    const tone = text.stamp ? "#c2412d" : text.status === th("clearanceBillConfirmed") ? "#2f6a4c" : GOLD;
    ctx.fillStyle = tone; roundRect(ctx, W - PAD - pillW, y - 6, pillW, 58, 29); ctx.fill();
    ctx.fillStyle = "#ffffff"; ctx.fillText(statusText, W - PAD - pillW + 22, y + 6);
  }
  for (const [label, value] of text.rows) {
    if (draw) {
      font(ctx, 28, 400); ctx.fillStyle = GREY; ctx.fillText(label, PAD, y + 4);
      font(ctx, 32, 700); ctx.fillStyle = INK; ctx.fillText(value, PAD + 250, y);
    }
    y += 56;
  }
  if (text.deadline) {
    if (draw) { font(ctx, 26, 400); ctx.fillStyle = GOLD; ctx.fillText(text.deadline, PAD, y + 4); }
    y += 50;
  }
  y += 16;

  // Table: picture | product | qty | unit price | subtotal
  const col = { img: PAD, product: PAD + 136, productW: 330, qtyRight: PAD + 610, priceRight: PAD + 780, subRight: W - PAD };
  const headRowH = 60;
  if (draw) {
    ctx.fillStyle = CREAM; ctx.fillRect(PAD, y, inner, headRowH);
    font(ctx, 24, 700); ctx.fillStyle = "#6a4a2b";
    ctx.textAlign = "left"; ctx.fillText(text.head[0], col.img + 14, y + 16); ctx.fillText(text.head[1], col.product, y + 16);
    ctx.textAlign = "right"; ctx.fillText(text.head[2], col.qtyRight, y + 16); ctx.fillText(text.head[3], col.priceRight, y + 16); ctx.fillText(text.head[4], col.subRight - 10, y + 16);
    ctx.textAlign = "left";
  }
  y += headRowH;
  text.lines.forEach((line, n) => {
    font(ctx, 28, 600);
    const productLines = wrapText(line.title, col.productW, value => ctx.measureText(value).width);
    const rowH = Math.max(120, productLines.length * 40) + 36;
    if (draw) {
      const top = y + 18;
      const img = images[n];
      ctx.save(); roundRect(ctx, col.img, top, 120, 120, 12); ctx.clip();
      if (img) drawCover(ctx, img, col.img, top, 120);
      else { ctx.fillStyle = "#edf2f5"; ctx.fillRect(col.img, top, 120, 120); font(ctx, 18, 400); ctx.fillStyle = "#8395a3"; ctx.textAlign = "center"; wrapText(text.noImage, 104, v => ctx.measureText(v).width).forEach((part, i) => ctx.fillText(part, col.img + 60, top + 40 + i * 24)); ctx.textAlign = "left"; }
      ctx.restore();
      font(ctx, 28, 600); ctx.fillStyle = INK;
      productLines.forEach((part, i) => ctx.fillText(part, col.product, top + i * 40));
      ctx.textAlign = "right";
      fitText(ctx, line.qty, 140, 26, 400); ctx.fillStyle = INK; ctx.fillText(line.qty, col.qtyRight, top + 4);
      fitText(ctx, line.price, 150, 26, 400); ctx.fillText(line.price, col.priceRight, top + 4);
      fitText(ctx, line.subtotal, 170, 26, 700); ctx.fillStyle = INK; ctx.fillText(line.subtotal, col.subRight - 10, top + 4);
      ctx.textAlign = "left";
      ctx.fillStyle = LINE; ctx.fillRect(PAD, y + rowH - 2, inner, 2);
    }
    y += rowH;
  });

  // Total and "shipping not included"
  y += 28;
  if (draw) {
    font(ctx, 32, 700); ctx.fillStyle = INK; ctx.fillText(text.totalLabel, PAD, y + 10);
    ctx.textAlign = "right"; fitText(ctx, text.total, 560, 52, 700); ctx.fillStyle = GOLD; ctx.fillText(text.total, W - PAD, y);
    font(ctx, 28, 600); ctx.fillStyle = "#8a5525"; ctx.fillText(text.shipping, W - PAD, y + 74); ctx.textAlign = "left";
  }
  y += 136;

  // Payment account box
  font(ctx, 30, 600);
  const accountLines = text.account.map(([label, value]) => ({ label, lines: wrapText(value, inner - 300, v => ctx.measureText(v).width) }));
  const boxH = 80 + accountLines.reduce((sum, row) => sum + row.lines.length * 44 + 12, 0) + 16;
  if (draw) {
    ctx.fillStyle = "#f4f7f9"; roundRect(ctx, PAD, y, inner, boxH, 18); ctx.fill();
    ctx.strokeStyle = LINE; ctx.lineWidth = 2; ctx.stroke();
    font(ctx, 30, 700); ctx.fillStyle = INK; ctx.fillText(text.accountTitle, PAD + 28, y + 26);
    let ay = y + 84;
    for (const row of accountLines) {
      font(ctx, 26, 400); ctx.fillStyle = GREY; ctx.fillText(row.label, PAD + 28, ay + 4);
      font(ctx, 30, 700); ctx.fillStyle = INK; row.lines.forEach((part, i) => ctx.fillText(part, PAD + 270, ay + i * 44));
      ay += row.lines.length * 44 + 12;
    }
  }
  y += boxH + 40;

  // Footer
  if (draw) { font(ctx, 22, 400); ctx.fillStyle = "#8a9aa6"; ctx.textAlign = "center"; ctx.fillText(`${text.brand} · ${text.rows[0][1]}`, W / 2, y); ctx.textAlign = "left"; }
  y += 60;

  // Voided / expired: the status across the whole picture, so an old bill can never pass for a valid one.
  if (draw && text.stamp) {
    ctx.save();
    ctx.translate(W / 2, ctx.canvas.height / 2); ctx.rotate(-Math.PI / 7);
    font(ctx, 150, 800); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(194, 65, 45, 0.16)"; ctx.fillText(text.stamp, 0, 0);
    ctx.lineWidth = 4; ctx.strokeStyle = "rgba(194, 65, 45, 0.45)"; ctx.strokeText(text.stamp, 0, 0);
    ctx.restore();
  }
  return Math.ceil(y);
}

/** The bill as a PNG. Waits for the font, the logo and every product picture first (a picture that fails shows "no image"). */
export async function renderBillImage(bill: BillDetail, customerCode: string): Promise<Blob> {
  return renderDocumentImage(billImageText(bill, customerCode));
}

// Quotes use the same two-pass Thai table, with payment terms in the footer box.
export async function renderDocumentImage(text: ReturnType<typeof billImageText>): Promise<Blob> {
  const [, logo, ...images] = await Promise.all([fontsReady(), loadImage(BILL_IMAGE_LOGO), ...text.lines.map(line => line.image ? loadImage(line.image) : Promise.resolve(null))]);
  const scratch = document.createElement("canvas");
  scratch.width = BILL_IMAGE_WIDTH; scratch.height = 10;
  const measureCtx = scratch.getContext("2d");
  if (!measureCtx) throw new Error("canvas");
  const height = paint(measureCtx, text, images, logo, false);
  const canvas = document.createElement("canvas");
  canvas.width = BILL_IMAGE_WIDTH; canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  paint(ctx, text, images, logo, true);
  return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("png")), "image/png"));
}

/**
 * Hands the PNG over: an <a download> click on a blob: address. In the App the shell's download handler saves it and opens
 * the Share sheet; in a browser it downloads. The address is released a minute later (the shell keeps its own copy).
 */
export async function saveBillImage(bill: BillDetail, customerCode: string): Promise<void> {
  const blob = await renderBillImage(bill, customerCode);
  downloadDocumentImage(blob, bill);
}

export function downloadDocumentImage(blob: Blob, bill: { billNo: string }) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = billImageFileName(bill.billNo); link.rel = "noopener"; link.style.display = "none";
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 60_000); }
}
