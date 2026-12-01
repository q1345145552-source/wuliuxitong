// 只验证错误配置被拒绝；不构建有效正式包、不读签名配置。
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
const path = new URL("./android/app/src/main/assets/capacitor.config.json", import.meta.url);
const saved = readFileSync(path, "utf8");
const base = JSON.parse(saved);
try {
  for (const [name, change, expected] of [
    ["wrong URL", c=>{c.server.url="https://example.invalid/m";c.server.cleartext=false;},"打开的网址"],
    ["cleartext", c=>{c.server.url="https://xianlianth.com/m";c.server.cleartext=true;},"开了明文"],
    ["web debugging", c=>{c.server.url="https://xianlianth.com/m";c.server.cleartext=false;c.android.webContentsDebuggingEnabled=true;},"开了网页调试口"]
  ]) {
    const config = structuredClone(base);
    change(config);
    writeFileSync(path, JSON.stringify(config));
    const result = spawnSync("./gradlew", ["assembleRelease", "--console=plain"], {
      cwd:new URL("./android/",import.meta.url), encoding:"utf8",
      env:{...process.env,DH_KEYSTORE_PROPS:"/nonexistent-doubleh-verification/keystore.properties"}
    });
    assert.notEqual(result.status,0,name);
    assert.match(result.stdout+result.stderr,new RegExp("正式包配置不对：.*"+expected),name);
    console.log(`${name}: blocked by release gate`);
  }
} finally { writeFileSync(path,saved); }
