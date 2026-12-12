# Double H 安卓外壳

只打开网站 `/m`，与现有 `mobile` 湘泰外壳独立。Android 7（API 24）起可安装；实际网页组件须为 Chrome/WebView 111 或更新，旧组件直接显示本地泰英更新页。网站发布后无需重装外壳；包名、原生功能、图标或启动图变化才需发新 APK。

## 准备环境

在 `mobile-doubleh` 内运行 `npm ci`。需要 Node、Java 21、Android SDK（compile SDK 36）。不复制其他外壳的 node_modules、构建目录或 www。

```sh
export DH_JAVA_HOME=/path/to/jdk21/Contents/Home
export ANDROID_HOME=$HOME/Library/Android/sdk
```

其他电脑可设置自己的 `DH_JAVA_HOME` 或 `JAVA_HOME`、`ANDROID_HOME`，不用 XT 系列环境变量。

## 测试包

```sh
DH_APP_URL=http://10.0.2.2:3028/m npm run apk:debug
```

包名 `com.doubleh.logistics.dev`，所有系统语言的桌面名字均为 `Double H 测试`，版本 1.1 / 2。与正式包及湘泰包可共存。

默认遵守本轮不读、不生成钥匙的约束，生成 `android/app/build/outputs/apk/debug/app-debug-unsigned.apk`，该未签名包不能直接安装。明确允许使用本机已有的标准 Android 调试钥匙后，可设置 `DH_USE_EXISTING_DEBUG_KEY=1` 再运行同一构建命令，得到 `app-debug.apk`；不存在该钥匙时失败，不自动生成。调试签名仅用于测试，与正式签名无关。

## 正式包

Google Play 上传用 AAB：`npm run aab:release`（先 sync，再 bundleRelease，沿用全部正式包检查）；自己发给手机安装用 APK：`npm run apk:release`。

```sh
DH_APP_URL=https://xianlianth.com/m npm run apk:release
```

也可以先 `unset DH_APP_URL`，默认就是正式网址。正式包名 `com.doubleh.logistics`，桌面名字 `Double H`。Gradle 检查最终打包的配置：网址必须完全等于 `https://xianlianth.com/m`、不能开启明文网络、不能开启网页调试口；任何一项不符都会失败。脚本不会悄悄覆盖错误的 `DH_APP_URL`。

正式签名配置默认位于 `~/.doubleh-app/keystore.properties`，可用 `DH_KEYSTORE_PROPS` 指向另一位置。只认 Double H 配置，不回退到湘泰目录。配置字段为 `storeFile`、`storePassword`、`keyAlias`、`keyPassword`；相对 `storeFile` 按 properties 所在目录解析。由负责人另行提供已准备好的钥匙及配置，脚本不生成钥匙。缺配置则输出 `app-release-unsigned.apk`，不签名，不可直接安装。

**正式钥匙、签名配置及密码必须在仓库之外另行安全备份。** 丢失原钥匙将无法给已安装的正式 App 发兼容更新。不要提交这些文件。debug 构建不会读取正式签名配置。

## 图标与启动图

`assets` 保留老板定稿 B 的四份 SVG/PNG 原素材。重新生成：在仓库完成既有 web 依赖安装后，进入本目录运行 `npm run icons`。脚本借用仓库已有 sharp，不新增依赖；透明前景生成五档自适应（新式）前景，图案缩到定稿的 85%，桌面只显示 108dp 画布中间的 72dp，看到的图案宽约占 64%；五档旧式方形/圆形图标（Android 7 等不支持自适应图标的桌面使用）整张可见，用同一份透明前景裁掉空白后按图标宽度的六成居中摆放，两种图标看起来大小相当。背景 `#24394e`。要调旧式图标的图案大小只改脚本里的 `legacyMarkWidth`，不要手工改 PNG。Android 12 及旧系统启动图均使用深海蓝和双 H。

## 发新版改哪里

- `android/app/build.gradle`：增加 `versionCode`，调整 `versionName`；已发布的包名和签名保持一致。
- `ios/App/App.xcodeproj/project.pbxproj`：`MARKETING_VERSION`、`CURRENT_PROJECT_VERSION`，Debug 和 Release 两处都要改。
- `capacitor.config.ts`：同步 `DoubleHApp/版本` 的标识。
- `verify-shell.mjs` 里写死了当前版本（1.1 / 2 / `DoubleHApp/1.1`），一起改。
- 图标变化：替换 `assets` 定稿并运行 `npm run icons`。
- 离线文字：改 `offline.template.html`，仅用 ES5 脚本和旧 CSS；`npm run sync` 自动重建 www，不能直接改生成文件。
- 正式网址若将来批准更改：同步配置、生成脚本默认值和 Gradle 正式包闸门。

保留 App 返回键、Filesystem/Share、XtPrint 原生插件接口（网站仍按该名字调用）、相机与相册选择；禁备份、FileProvider 目录范围沿用原壳。权限：外壳自己声明联网和通知（`POST_NOTIFICATIONS`）两项，见“推送”一节。

## 本地检查

`npm run sync` 后运行 `node verify-offline.mjs`，检查 ES5、无中文、66/110/111/131 版本分支和重试目标。`node verify-shell.mjs` 只读文件：检查苹果相机/相册权限说明三处一致且没有旧文字、旧式图标图案约占六成并居中、新式前景占比没变，下面“外部链接”一节所依赖的 Capacitor 源码和外壳代码仍在（升级 Capacitor 后这项不过，就要重新确认链接行为并上手机重验），以及“推送”一节的版本号、权限、通知小图标、通知分组、苹果推送环境、没有谷歌配置时的保护。在设置好的 Java/SDK 环境中，`. ./android-env.sh` 后运行 `node verify-release.mjs`，分别验证错误网址、明文、网页调试配置的正式包拦截；脚本使用不存在的签名配置路径并恢复原配置，不会生成正式包。

## 外部链接

没有配 `allowNavigation`，也不要配：配进去的网站会在 App 里打开。两端都是“自己网站留在 App 里，其余交给系统，App 停在原页面”：

- 安卓：全部走 Capacitor 自带的 `BridgeWebViewClient.shouldOverrideUrlLoading` → `Bridge.launchIntent`。协议和主机都与 `server.url` 相同的地址留在 App 里；其余（`tel:`、`mailto:`、`line:`、`geo:`、line.me、lin.ee、谷歌地图、别的网站）用 `ACTION_VIEW` 交给系统并取消页面跳转，没有程序能处理时吞掉 `ActivityNotFoundException`。外壳没有为此加代码，也不需要在清单里加 `<queries>`（直接 `startActivity` 不受安卓 11 包可见性限制）。
- 苹果：Capacitor 自带的 `WebViewDelegationHandler.decidePolicyFor` 把不是以 `server.url` 开头的顶层跳转交给 `UIApplication.shared.open` 并取消跳转，没有程序能处理时系统什么都不做；取消产生的 -999 / WebKit 102 由 `DoubleHViewController.swift` 忽略，不显示断网页。外壳只补了它对自己网站的两处判断：同一网站（协议、主机、端口相同）但不在 `/m` 下的页面，以及自己网站的新窗口链接（`target="_blank"`、`window.open`），原本会被送去 Safari，现在留在 App 里。`UIApplication.open` 不需要 `LSApplicationQueriesSchemes`。

旧 WebView 提示页（安卓）只放行 Google Play 链接，与上面无关。

## 推送

用 Capacitor 官方部件 `@capacitor/push-notifications`（8.x）。安卓拿到的是 FCM 注册令牌，苹果拿到的是 APNs 设备令牌（十六进制，苹果这边没有接 Firebase）。

**页面怎么用**（远程页面通过 `window.Capacitor.Plugins`）：

1. 先问能不能用：`await Capacitor.Plugins.DhPush.isAvailable()`。苹果返回 `{ available: true, platform: "ios" }`；安卓有谷歌配置返回 `{ available: true, platform: "android" }`，没有则返回 `{ available: false, platform: "android", reason: "no-google-config" }`。1.0 的旧外壳没有 `DhPush`（`Capacitor.Plugins.DhPush` 是 undefined），页面按“不能”处理。
2. 能用再调 `Capacitor.Plugins.PushNotifications`：`checkPermissions()` / `requestPermissions()` 返回 `{ receive: "granted" | "denied" | "prompt" }`；先 `addListener("registration", t => t.value)`、`addListener("registrationError", e => e.error)` 再 `register()`；`pushNotificationReceived`（前台收到）和 `pushNotificationActionPerformed`（客户点开，`notification.data` 里有后台带的 `category`、`path`）交给页面。
3. 没有谷歌配置的安卓上直接调 `register()` / `unregister()` 不会闪退：外壳换上了 `DhSafePushNotificationsPlugin`，这两个方法被拒绝，错误 `code` 为 `UNAVAILABLE`、`message` 为 `no-google-config`；其余方法照常。

**谷歌配置文件**：放在 `mobile-doubleh/android/app/google-services.json`，然后重新打包（`npm run apk:debug` / `apk:release` / `aab:release`）即可，不用改代码。这个文件已被 `.gitignore` 忽略，不要提交。Firebase 项目里要登记两个安卓应用：正式包 `com.doubleh.logistics` 和测试包 `com.doubleh.logistics.dev`；文件里只有正式包时，测试包照样能编但不带推送（构建时有一行提示），正式包正常。没有这个文件时包照样能编、能装、能用，只是没有推送。

**安卓**：清单里声明 `POST_NOTIFICATIONS`（安卓 13 起页面调用 `requestPermissions()` 时系统才问客户）；Firebase 的库另外自动合并进 `ACCESS_NETWORK_STATE`、`WAKE_LOCK`、`com.google.android.c2dm.permission.RECEIVE` 三项普通权限（装的时候不问客户，收推送必需，不要去掉）。通知小图标 `drawable-*/ic_stat_doubleh.png`（白色剪影、透明底，`npm run icons` 生成），品牌色 `@color/dh_notification`，默认通知分组 `doubleh_default`（名字 `การแจ้งเตือน Double H`，重要程度“高”，`MainActivity` 每次启动时建；后台发推送不指定分组就进这一个）。桌面数字跟着通知栏走，没有另外处理。

**苹果**：`AppDelegate.swift` 按官方做法把设备令牌和失败原因转交给部件；`SceneDelegate.swift` 在 App 打开或切回前台时把桌面数字清零。推送环境按构建类型分两份能力文件：Debug 用 `App/AppDebug.entitlements`（`development`，对应测试包 `com.doubleh.logistics.dev`），Release 用 `App/AppRelease.entitlements`（`production`）；Release 的构建闸门 `verify-ios-release.py` 会核对正式版用的是 `production`。

**前台**：`capacitor.config.ts` 的 `PushNotifications.presentationOptions` 为 `badge`、`sound`、`banner`、`list`，App 开着时收到推送照样出横幅并更新桌面数字。

**虚拟 iPhone 上模拟一条推送**（系统自带命令，不需要苹果钥匙；步骤和要看什么见 VALIDATION.md 第 55 轮）：

```sh
xcrun simctl push IPHONE_UDID com.doubleh.logistics.dev push-samples/ios-shipment-status.apns
```

`push-samples/` 里另有客服回复和把桌面数字清零的示例，内容和后台真实发出的格式一致（`category`、`path` 在 `aps` 旁边）。

## 苹果版

需要 Xcode、iOS SDK 和已安装的 iPhone Simulator 系统包。只新增 `@capacitor/ios@8.5.2`，工程由 `npx cap add ios --packagemanager SPM` 生成；不需要 CocoaPods。App、Filesystem、Share 由 `cap sync ios` 自动接入 SPM。

在 `mobile-doubleh` 中操作：

```sh
npm run ios:sync
DH_APP_URL=http://127.0.0.1:3028/m npm run ios:sim
xcrun simctl list devices available
# 用上一步列出的 iPhone UDID 替换下面的 IPHONE_UDID
xcrun simctl boot IPHONE_UDID
xcrun simctl install IPHONE_UDID ios/build/Build/Products/Debug-iphonesimulator/App.app
xcrun simctl launch IPHONE_UDID com.doubleh.logistics.dev
xcrun simctl io IPHONE_UDID screenshot /private/tmp/doubleh-ios.png
# 验收完成后，仅关闭自己启动的设备，不删除设备
xcrun simctl shutdown IPHONE_UDID
```

`ios:sim` 先同步，再用 Debug、模拟器 SDK 构建，只做本机临时签名（`CODE_SIGN_IDENTITY=-`，Xcode 的 Sign to Run Locally：不用钥匙、不用登录苹果账号）。必须签这一下，推送能力（`aps-environment`）才会写进模拟器版，否则虚拟 iPhone 上登记推送会失败。DerivedData、SPM 下载、缓存都放在忽略的 `ios/build` 中；构建脚本为受限环境关闭 SPM 的嵌套 manifest 沙盒，依赖仍固定版本，不改变 App 运行权限。原有 `npm run sync` 仍只同步安卓。

Debug：`com.doubleh.logistics.dev` / `Double H 测试`，可用 `DH_APP_URL` 设置测试站，仅用 `NSAllowsLocalNetworking` 允许本机 HTTP，允许 Safari 网页检查。Release：`com.doubleh.logistics` / `Double H`，仅接受 `https://xianlianth.com/m`，无 ATS 例外，原生代码关闭网页检查。同步不会悄悄改回错误的测试网址：Release 的最后一个构建阶段会检查**产物内**的 `capacitor.config.json` 和处理后的 `Info.plist`，网址错误、明文、ATS 例外、网页调试任一项均失败。调试过后先 `unset DH_APP_URL`，再 `npm run ios:sync`。

本轮不签名、不设置 Team。开发者账号开通并在 Xcode 登录公司 Apple ID 后，由负责人打开 `ios/App/App.xcodeproj`，设置公司的开发团队，选择真机目标与 Release，再通过 Product → Archive、Organizer → Distribute App 上传 App Store Connect。版本 1.1 / 构建号 2；将来发新版在 Xcode 的版本设置中递增（Debug、Release 都改）。工程已带“推送通知”能力：第一次用公司账号自动签名时，Xcode 会给两个应用标识开通 Push Notifications，描述文件里没有这项能力就签不过。支持 iPhone、竖屏、iOS 16.4 起。

`npm run icons` 同时生成两端图标及启动素材；iOS 使用 1024×1024 无透明通道图标。相机与相册用途说明（拍摄/选择货物或单据照片发给 Double H，不限于客服消息）位于 `th.lproj/InfoPlist.strings`、`en.lproj/InfoPlist.strings` 和 `Info.plist`（泰英合并的总说明），默认语言泰语；三处要一起改，`verify-shell.mjs` 会核对。应用隐私清单不追踪、无追踪域名；Filesystem 读取应用容器内文件的创建/修改时间，声明 FileTimestamp / C617.1。Capacitor、Cordova 自带的隐私清单由 SPM 打包，不在应用清单重复添加。网页服务本身的数据收集情况仍需由负责人在上架表单中按实际业务填写。
