/**
 * app 里「存文件 + 分享」的文件夹名和提示文字（native-app.ts 的 shareTextsFor）：
 *   S1 Double H Cargo app（页面在 /m 下）：文件夹 DoubleHCargo，提示跟 /m 页面同一个语言来源（double-h.language），默认泰语、"en" 是英文
 *   S2 出错也用小提示，不弹浏览器自带的 alert / confirm
 *   S3 湘泰 app（不在 /m 下）：文件夹「湘泰物流」和中文提示一字不改，出错照旧弹窗
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { shareTextsFor } from "../apps/web/src/modules/app-shell/native-app";

const ROOT = path.resolve(__dirname, "..");
const src = fs.readFileSync(path.join(ROOT, "apps/web/src/modules/app-shell/native-app.ts"), "utf8");
const i18n = fs.readFileSync(path.join(ROOT, "apps/web/src/app/m/i18n.ts"), "utf8");

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`✓ ${name}`);
}

const FILE = "DHC-20261214-009.png";
const hasHan = /[一-鿿]/;
const hasThai = /[฀-๿]/;

check("S1 /m 下文件夹是 DoubleHCargo，泰语（默认）和英文跟着 /m 的语言走", () => {
  const key = i18n.match(/LANGUAGE_STORAGE_KEY = "([^"]+)"/)?.[1];
  assert.equal(key, "double-h.language");
  assert.match(src, new RegExp(`DOUBLEH_LANGUAGE_KEY = "${key!.replace(".", "\\.")}"`), "语言要跟 /m 页面读同一个 localStorage 键");
  for (const pathname of ["/m", "/m/clearance/bills/abc", "/m/home"]) {
    for (const stored of [null, "th", "zh", ""]) {
      const t = shareTextsFor(pathname, stored);
      assert.equal(t.folder, "DoubleHCargo");
      for (const text of [t.dialogTitle, t.saved(FILE), t.notSaved(FILE), t.failed("x")]) {
        assert.match(text, hasThai, `${pathname} ${stored} 应是泰语：${text}`);
        assert.doesNotMatch(text, hasHan, `Double H 里不能出中文：${text}`);
      }
      assert.match(t.saved(FILE), /Documents → DoubleHCargo → DHC-20261214-009\.png/);
    }
    const en = shareTextsFor(pathname, "en");
    assert.equal(en.folder, "DoubleHCargo");
    assert.equal(en.dialogTitle, "Send or open with another app");
    assert.equal(en.saved(FILE), "Saved to your phone: Files → Documents → DoubleHCargo → DHC-20261214-009.png");
    for (const text of [en.dialogTitle, en.saved(FILE), en.notSaved(FILE), en.failed("x")]) {
      assert.doesNotMatch(text, hasHan);
      assert.doesNotMatch(text, hasThai);
    }
  }
  // 只是前缀像的不算 /m
  assert.equal(shareTextsFor("/media/x", null).folder, "湘泰物流");
  assert.equal(shareTextsFor("/mobile", "en").folder, "湘泰物流");
});

check("S2 Double H 出错用小提示，不用浏览器自带弹窗", () => {
  assert.equal(shareTextsFor("/m/clearance/bills/a", null).failedAsToast, true);
  assert.equal(shareTextsFor("/m/clearance/bills/a", "en").failedAsToast, true);
  const share = src.slice(src.indexOf("async function shareFile("), src.indexOf("/**\n * 页面造出来的文件"));
  assert.match(share, /if \(texts\.failedAsToast\) showToast\(texts\.failed\(message\)/);
  assert.match(share, /texts\.folder\}\/\$\{name\}`, "DOCUMENTS"/);
  assert.match(share, /dialogTitle: texts\.dialogTitle/);
  assert.doesNotMatch(share, /confirm\(/);
});

check("S3 湘泰 app（非 /m）文件夹和中文提示照旧", () => {
  for (const pathname of ["/", "/agent/workbench", "/admin/orders", "/login"]) {
    for (const stored of [null, "en", "th"]) {
      const t = shareTextsFor(pathname, stored);
      assert.equal(t.folder, "湘泰物流");
      assert.equal(t.dialogTitle, "发送或用别的软件打开");
      assert.equal(t.saved("a.xlsx"), "已存到手机：文件管理 → Documents → 湘泰物流 → a.xlsx");
      assert.equal(t.notSaved("a.xlsx"), "这台手机存不进文件夹，《a.xlsx》只能用刚才的分享菜单发到微信，或用 WPS 打开后另存");
      assert.equal(t.failed("boom"), "文件没存成：boom");
      assert.equal(t.failedAsToast, false);
    }
  }
});

console.log(`\nnative-app share texts: ${passed} passed`);
