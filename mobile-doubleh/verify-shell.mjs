// 外壳静态检查：苹果权限说明、旧式桌面图标、外部链接交给系统的前提、推送的配置。
// 只读文件，不联网、不构建、不碰签名。运行：node verify-shell.mjs（先 npm ci）
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const sharp = createRequire(new URL("../apps/web/package.json", import.meta.url))("sharp");
const read = file => readFileSync(new URL(file, import.meta.url), "utf8");

// 1. 苹果相机、相册权限说明：泰语、英文和总的那一份一致。
const text = {
  NSCameraUsageDescription: {
    th: "ใช้กล้องเพื่อถ่ายรูปสินค้าหรือเอกสารส่งให้ Double H",
    en: "Take photos of goods or documents to send to Double H.",
  },
  NSPhotoLibraryUsageDescription: {
    th: "เลือกรูปภาพสินค้าหรือเอกสารเพื่อส่งให้ Double H",
    en: "Select photos of goods or documents to send to Double H.",
  },
};
const ios = "./ios/App/App/";
const plist = read(ios + "Info.plist");
const strings = { th: read(ios + "th.lproj/InfoPlist.strings"), en: read(ios + "en.lproj/InfoPlist.strings") };
for (const [key, { th, en }] of Object.entries(text)) {
  assert(plist.includes(`<key>${key}</key>\n\t<string>${th} / ${en}</string>`), `Info.plist ${key}`);
  assert(strings.th.includes(`"${key}" = "${th}";`), `th.lproj ${key}`);
  assert(strings.en.includes(`"${key}" = "${en}";`), `en.lproj ${key}`);
}
for (const [name, content] of [["Info.plist", plist], ["th.lproj", strings.th], ["en.lproj", strings.en]]) {
  assert(!/ข้อความถึงฝ่ายบริการลูกค้า|customer service messages/.test(content), `${name} 还有旧的权限说明`);
}
console.log("iOS permission text: th / en / Info.plist consistent");

// 2. 图标：量出偏离背景色 #24394e 的图案外接框。
async function mark(file) {
  const { data, info } = await sharp(new URL(file, import.meta.url).pathname).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 128) continue;
    if (Math.abs(data[i] - 0x24) + Math.abs(data[i + 1] - 0x39) + Math.abs(data[i + 2] - 0x4e) <= 60) continue;
    if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
  }
  return { width, height, alpha: (x, y) => data[(y * width + x) * 4 + 3],
    ratio: (right - left + 1) / width, dx: left - (width - 1 - right), dy: top - (height - 1 - bottom) };
}
const res = "./android/app/src/main/res/";
for (const [density, px] of Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 })) {
  const report = [];
  for (const name of ["ic_launcher", "ic_launcher_round"]) {
    const icon = await mark(`${res}mipmap-${density}/${name}.png`);
    assert.equal(icon.width, px, `${density} ${name} 宽`);
    assert.equal(icon.height, px, `${density} ${name} 高`);
    // 旧式图标整张可见：图案宽约占六成，上下、左右留边各自相差不超过 1 像素。
    assert(icon.ratio >= 0.57 && icon.ratio <= 0.63, `${density} ${name} 图案宽占比 ${icon.ratio.toFixed(3)}`);
    assert(Math.abs(icon.dx) <= 1 && Math.abs(icon.dy) <= 1, `${density} ${name} 没有居中`);
    assert.equal(icon.alpha(0, 0), name === "ic_launcher" ? 255 : 0, `${density} ${name} 角`);
    report.push(icon.ratio.toFixed(3));
  }
  // 新式（自适应）前景：108dp 画布里桌面只显示中间 72dp，图案占画布约 42.5%，即可见区域的约 64%。
  const foreground = await mark(`${res}mipmap-${density}/ic_launcher_foreground.png`);
  assert.equal(foreground.width, px * 108 / 48, `${density} 前景尺寸`);
  assert(foreground.ratio >= 0.41 && foreground.ratio <= 0.44, `${density} 前景图案占比 ${foreground.ratio.toFixed(3)}`);
  assert(Math.abs(foreground.dx) <= 1 && Math.abs(foreground.dy) <= 1, `${density} 前景没有居中`);
  console.log(`${density}: legacy ${report.join(" / ")}; adaptive visible ${(foreground.ratio * 108 / 72).toFixed(3)}`);
}

// 3. 外部链接交给系统：依赖 Capacitor 自带的处理。这里只是绊线——升级 Capacitor 或改配置后
//    下面任何一条不成立，都要重新确认链接行为并在手机上重验（步骤见 VALIDATION.md）。
const config = read("./capacitor.config.ts");
assert(!config.includes("allowNavigation"), "不要配 allowNavigation：配进去的网站会在 App 里打开");
const cap = "./node_modules/@capacitor/";
const client = read(cap + "android/capacitor/src/main/java/com/getcapacitor/BridgeWebViewClient.java");
assert(client.includes("return bridge.launchIntent(url);"), "Capacitor 安卓：链接不再经过 Bridge.launchIntent");
const launch = read(cap + "android/capacitor/src/main/java/com/getcapacitor/Bridge.java")
  .match(/public boolean launchIntent\(Uri url\) \{[\s\S]*?\n    \}\n/)?.[0] ?? "";
for (const piece of [
  "appUri.getHost().equals(url.getHost()) && url.getScheme().equals(appUri.getScheme())",
  "new Intent(Intent.ACTION_VIEW, url)",
  "catch (ActivityNotFoundException e)",
]) assert(launch.includes(piece), `Capacitor 安卓 launchIntent 变了：${piece}`);
const handler = read(cap + "ios/Capacitor/Capacitor/WebViewDelegationHandler.swift");
for (const piece of [
  "if !isApplicationNavigation, toplevelNavigation {",
  "UIApplication.shared.open(navURL, options: [:], completionHandler: nil)",
]) assert(handler.includes(piece), `Capacitor 苹果 decidePolicyFor 变了：${piece}`);
const shell = read(ios + "DoubleHViewController.swift");
for (const piece of [
  "decidePolicyFor navigationAction: WKNavigationAction",
  "original.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler)",
  'error.domain == "WebKitErrorDomain" && error.code == 102',
]) assert(shell.includes(piece), `DoubleHViewController.swift 缺少：${piece}`);
const main = read("./android/app/src/main/java/com/doubleh/logistics/MainActivity.java");
assert(!/setWebViewClient\((?!new WebViewClient\(\) \{)/.test(main), "MainActivity 不要替换 Capacitor 的 WebViewClient");
console.log("External links: Capacitor system handoff still in place");

// 4. 推送（第55轮）：版本号、权限、能力、小图标、没有谷歌配置时的保护。
const gradle = read("./android/app/build.gradle");
const pbx = read("./ios/App/App.xcodeproj/project.pbxproj");
// 第 80b 轮安卓外壳单独升到 1.2 / 3（键盘跟随动画）；苹果外壳没改，仍是 1.1 / 2。
assert(/versionCode 3\n/.test(gradle) && gradle.includes('versionName "1.2"'), "安卓版本应为 1.2 / 3");
assert.equal(pbx.match(/MARKETING_VERSION = 1\.1;/g)?.length, 2, "苹果版本应为 1.1（两种构建）");
assert.equal(pbx.match(/CURRENT_PROJECT_VERSION = 2;/g)?.length, 2, "苹果构建号应为 2（两种构建）");
assert(config.includes('appendUserAgent: "DoubleHApp/1.1"'), "访问网站的标识应为 DoubleHApp/1.1");
assert(/PushNotifications: \{ presentationOptions: \[[^\]]*"badge"[^\]]*"banner"[^\]]*\] \}/.test(config), "前台推送要显示横幅并更新桌面数字");
const pkg = JSON.parse(read("./package.json"));
assert(/^\^?8\./.test(pkg.dependencies["@capacitor/push-notifications"] ?? ""), "推送部件要和 Capacitor 同为 8.x");
assert(read("./ios/App/CapApp-SPM/Package.swift").includes('"CapacitorPushNotifications"'), "苹果 SPM 没有接入推送部件，先 npm run ios:sync");

const manifest = read(res + "../AndroidManifest.xml");
assert.deepEqual([...manifest.matchAll(/<uses-permission android:name="([^"]+)"/g)].map(m => m[1]),
  ["android.permission.INTERNET", "android.permission.POST_NOTIFICATIONS"], "安卓清单里自己声明的权限只应有联网和通知");
for (const [name, value] of [
  ["default_notification_icon", 'android:resource="@drawable/ic_stat_doubleh"'],
  ["default_notification_color", 'android:resource="@color/dh_notification"'],
  ["default_notification_channel_id", 'android:value="@string/default_notification_channel_id"'],
]) assert(new RegExp(`com\\.google\\.firebase\\.messaging\\.${name}"\\s+${value}`).test(manifest), `安卓清单缺 ${name}`);
assert(read(res + "values/strings.xml").includes('<string name="default_notification_channel_name">การแจ้งเตือน Double H</string>'), "通知分组的泰语名字");
for (const [density, px] of Object.entries({ mdpi: 24, hdpi: 36, xhdpi: 48, xxhdpi: 72, xxxhdpi: 96 })) {
  const file = new URL(`${res}drawable-${density}/ic_stat_doubleh.png`, import.meta.url).pathname;
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert(info.width === px && info.height === px, `${density} 通知小图标尺寸`);
  let solid = 0;
  for (let i = 0; i < data.length; i += 4) {
    assert(data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255, `${density} 通知小图标必须全白`);
    if (data[i + 3] > 200) solid++;
  }
  for (const corner of [0, px - 1, px * (px - 1), px * px - 1]) assert.equal(data[corner * 4 + 3], 0, `${density} 通知小图标底要透明`);
  assert(solid > px * px * 0.15 && solid < px * px * 0.6, `${density} 通知小图标不像剪影`);
}

// 没有谷歌配置：官方部件的 register / unregister 会抛异常并让 App 闪退，所以外壳要换上自己的保护。
const official = read(cap + "push-notifications/android/src/main/java/com/capacitorjs/plugins/pushnotifications/PushNotificationsPlugin.java");
assert(official.includes('name = "PushNotifications"') && official.includes('alias = PushNotificationsPlugin.PUSH_NOTIFICATIONS')
  && official.includes('PUSH_NOTIFICATIONS = "receive"'), "官方推送部件的名字或权限别名变了，DhSafePushNotificationsPlugin 要跟着改");
const java = "./android/app/src/main/java/com/doubleh/logistics/";
const safe = read(java + "DhSafePushNotificationsPlugin.java");
assert(safe.includes('name = "PushNotifications"') && safe.includes('alias = "receive"')
  && safe.includes("extends PushNotificationsPlugin") && safe.match(/call\.unavailable\(/g)?.length === 2, "DhSafePushNotificationsPlugin 不完整");
assert(read(java + "DhPushPlugin.java").includes('getIdentifier("google_app_id", "string"'), "DhPush.isAvailable 要按 google_app_id 判断");
assert(/if \(!DhPushPlugin\.isAvailable\(this\)\) registerPlugin\(DhSafePushNotificationsPlugin\.class\);\s+super\.load\(\);/.test(main)
  && main.includes("registerPlugin(DhPushPlugin.class);") && main.includes("IMPORTANCE_HIGH"), "MainActivity 的推送登记或通知分组不见了");
assert(/try \{\s+def servicesJSON = file\('google-services\.json'\)/.test(gradle), "没有谷歌配置也要能编译");
assert(/^google-services\.json$/m.test(read("./.gitignore")), "google-services.json 不能进版本管理");

// 苹果：两个转交方法、能力文件按构建类型区分、回到前台清桌面数字、自己的部件已登记。
const delegate = read(ios + "AppDelegate.swift");
for (const piece of [
  "didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data",
  "NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)",
  "didFailToRegisterForRemoteNotificationsWithError error: Error",
  "NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)",
]) assert(delegate.includes(piece), `AppDelegate.swift 缺少：${piece}`);
const aps = file => read(ios + file).match(/<key>aps-environment<\/key>\s*<string>(\w+)<\/string>/)?.[1];
assert.equal(aps("AppDebug.entitlements"), "development", "测试版要用苹果的测试推送环境");
assert.equal(aps("AppRelease.entitlements"), "production", "正式版要用苹果的正式推送环境");
assert(/CODE_SIGN_ENTITLEMENTS = App\/AppDebug\.entitlements;\s+PRODUCT_BUNDLE_IDENTIFIER = com\.doubleh\.logistics\.dev;/.test(pbx)
  && /CODE_SIGN_ENTITLEMENTS = App\/AppRelease\.entitlements;\s+PRODUCT_BUNDLE_IDENTIFIER = com\.doubleh\.logistics;/.test(pbx), "推送环境和构建类型对不上");
assert(read("./ios/verify-ios-release.py").includes("aps-environment"), "正式版闸门要检查推送环境");
assert(read(ios + "SceneDelegate.swift").includes("func sceneDidBecomeActive") && read(ios + "SceneDelegate.swift").includes("setBadgeCount(0)"), "回到前台要清桌面数字");
assert(shell.includes("registerPluginInstance(DhPushPlugin())") && read(ios + "DhPushPlugin.swift").includes('jsName = "DhPush"'), "苹果的 DhPush 没有登记");
console.log("Push: versions Android 1.2 / 3, iOS 1.1 / 2, permission, icon, channel, entitlements, no-google-config guard in place");
