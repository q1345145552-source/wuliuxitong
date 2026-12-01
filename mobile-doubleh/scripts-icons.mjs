// 使用仓库现有 sharp，不增加依赖。运行：npm run icons
import { createRequire } from "node:module";
const sharp = createRequire(new URL("../apps/web/package.json", import.meta.url))("sharp");
import { readdir, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
process.chdir(path.dirname(fileURLToPath(import.meta.url)));
const res = "android/app/src/main/res";
const full = "assets/定稿_B_完整图标_1024.png";
const foreground = "assets/定稿_B_前景_1024_透明底.png";
const bg = "#24394e";
// 以画布中心缩至定稿的 85%，所有图标和启动图保持一致的额外留边。
const markScale = 0.85;
for (const [density, px] of Object.entries({mdpi:48, hdpi:72, xhdpi:96, xxhdpi:144, xxxhdpi:192})) {
  const dir = `${res}/mipmap-${density}`;
  await mkdir(dir, {recursive:true});
  const fullMark = await sharp(full).resize(Math.round(px * markScale)).toBuffer();
  const square = await sharp({create:{width:px,height:px,channels:4,background:bg}})
    .composite([{input:fullMark,gravity:"centre"}]).png().toBuffer();
  await writeFile(`${dir}/ic_launcher.png`, square);
  const circle = Buffer.from(`<svg width="${px}" height="${px}"><circle cx="${px/2}" cy="${px/2}" r="${px/2}" fill="white"/></svg>`);
  await sharp(square).composite([{input:circle,blend:"dest-in"}]).png().toFile(`${dir}/ic_launcher_round.png`);
  const size = px * 108 / 48;
  // 保持自适应图标 108dp 画布，只缩小前景。
  const mark = await sharp(foreground).resize(Math.round(size * markScale)).toBuffer();
  await sharp({create:{width:size,height:size,channels:4,background:"#00000000"}}).composite([{input:mark,gravity:"centre"}]).png().toFile(`${dir}/ic_launcher_foreground.png`);
}
for (const dir of await readdir(res)) {
  if (!dir.startsWith("drawable")) continue;
  const target = `${res}/${dir}/splash.png`;
  let info;
  try { info = await sharp(target).metadata(); } catch { continue; }
  const {width,height} = info;
  const mark = await sharp(foreground).trim().resize(Math.round(Math.min(width,height)*0.28*markScale)).toBuffer();
  const png = await sharp({create:{width,height,channels:4,background:bg}}).composite([{input:mark,gravity:"centre"}]).png().toBuffer();
  await writeFile(target,png);
}
console.log("Double H icons and splash generated");
