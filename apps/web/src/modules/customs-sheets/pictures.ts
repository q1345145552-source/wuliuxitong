import type JSZip from "jszip";

export type Placement = { first: number; last: number; photo: string };
type Frame = { width: number; height: number; angle: number; flip: boolean };
export type PhotoLoader = (id: string, frame: Frame) => Promise<string>;

const drawing = "xl/drawings/drawing1.xml";
const rels = "xl/drawings/_rels/drawing1.xml.rels";
const pngPrefix = "data:image/png;base64,";

// 只解析校验过的固定模板。保留每个框的列、行内偏移、尺寸和旋转，不使用上一个柜的图。
function parseFrame(xml: string) {
  const rows = Array.from(xml.matchAll(/<xdr:row>(\d+)<\/xdr:row>/g), m => Number(m[1]) + 1);
  const ext = xml.match(/<a:ext cx="(\d+)" cy="(\d+)"/)!;
  const frame: Frame = {
    width: Number(ext[1]), height: Number(ext[2]),
    angle: Number(xml.match(/ rot="(\d+)"/)?.[1] ?? 0) / 60000,
    flip: xml.includes('flipH="1"'),
  };
  return { xml, first: rows[0], span: rows[1] - rows[0] + 1, frame };
}

export async function fillPictures(zip: JSZip, placements: Placement[], load: PhotoLoader, rowPoints: number) {
  const xml = await zip.file(drawing)!.async("string");
  const links = await zip.file(rels)!.async("string");
  const frames = xml.match(/<xdr:twoCellAnchor\b.*?<\/xdr:twoCellAnchor>/gs)!.map(parseFrame);
  const anchors: string[] = [];
  const references: string[] = [];
  const media = new Map<string, number>();
  zip.remove("xl/media/empty.png");
  for (const { first, last, photo } of placements) {
    if (!photo) continue;
    // 优先使用对应位置的原框。分组改变时平移相同跨度的原框；超三行居中放置，不拉伸。
    const span = Math.min(3, last - first + 1);
    const slot = frames.find(f => f.first === first && f.span === span) ?? frames.find(f => f.span === span)!;
    const shift = first + Math.floor((last - first + 1 - span) / 2) - slot.first;
    const key = JSON.stringify([photo, slot.frame]);
    let image = media.get(key);
    if (!image) {
      const data = await load(photo, slot.frame);
      if (!data.startsWith(pngPrefix) || data.length <= pngPrefix.length) throw Error("产品图处理失败，导出已停止");
      image = media.size + 1;
      media.set(key, image);
      const file = "image" + image + ".png";
      zip.file("xl/media/" + file, data.slice(pngPrefix.length), { base64: true, compression: "STORE" });
      references.push(`<Relationship Id="rId${image}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${file}"/>`);
    }
    const n = anchors.length + 1;
    anchors.push(slot.xml
      .replace(/<xdr:row>(\d+)<\/xdr:row>/g, (_, r) => `<xdr:row>${Number(r) + shift}</xdr:row>`)
      .replace(/(<a:off x="\d+" y=")(\d+)"/, (_, prefix, y) => prefix + (Number(y) + Math.round(shift * rowPoints * 12700)) + '"')
      .replace(/<xdr:cNvPr id="\d+" name="[^"]*"/, `<xdr:cNvPr id="${n + 1}" name="图片 ${n}"`)
      .replace('r:embed="rId1"', `r:embed="rId${image}"`));
  }
  zip.file(drawing, xml.slice(0, xml.indexOf("<xdr:twoCellAnchor")) + anchors.join("") + "</xdr:wsDr>");
  zip.file(rels, links.slice(0, links.indexOf("<Relationship ")) + references.join("") + "</Relationships>");
}

/** 原图框有旋转或镜像时，反向处理新图像素，让打开后的方向仍与员工所选原图一致。 */
export async function toSheetPhoto(src: string, frame: Frame) {
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { throw Error("产品图无法解码，请核对配图后重新导出"); }
  const canvas = document.createElement("canvas");
  const ratio = 448 / Math.max(frame.width, frame.height);
  canvas.width = Math.round(frame.width * ratio);
  canvas.height = Math.round(frame.height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("浏览器无法处理图片，请更换浏览器");
  const swap = frame.angle % 180 !== 0;
  const w = swap ? canvas.height : canvas.width;
  const h = swap ? canvas.width : canvas.height;
  const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (frame.flip) ctx.scale(-1, 1);
  ctx.rotate(-frame.angle * Math.PI / 180);
  const width = img.naturalWidth * scale, height = img.naturalHeight * scale;
  ctx.drawImage(img, -width / 2, -height / 2, width, height);
  return canvas.toDataURL("image/png");
}
