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

包名 `com.doubleh.logistics.dev`，所有系统语言的桌面名字均为 `Double H 测试`，版本 1.0 / 1。与正式包及湘泰包可共存。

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

`assets` 保留老板定稿 B 的四份 SVG/PNG 原素材。重新生成：在仓库完成既有 web 依赖安装后，进入本目录运行 `npm run icons`。脚本借用仓库已有 sharp，不新增依赖；使用完整 PNG 生成五档普通/圆形图标，透明前景生成五档自适应前景，背景 `#24394e`。Android 12 及旧系统启动图均使用深海蓝和双 H。

## 发新版改哪里

- `android/app/build.gradle`：增加 `versionCode`，调整 `versionName`；已发布的包名和签名保持一致。
- `capacitor.config.ts`：同步 `DoubleHApp/版本` 的标识。
- 图标变化：替换 `assets` 定稿并运行 `npm run icons`。
- 离线文字：改 `offline.template.html`，仅用 ES5 脚本和旧 CSS；`npm run sync` 自动重建 www，不能直接改生成文件。
- 正式网址若将来批准更改：同步配置、生成脚本默认值和 Gradle 正式包闸门。

保留 App 返回键、Filesystem/Share、XtPrint 原生插件接口（网站仍按该名字调用）、相机与相册选择；权限、禁备份、FileProvider 目录范围沿用原壳。

## 本地检查

`npm run sync` 后运行 `node verify-offline.mjs`，检查 ES5、无中文、66/110/111/131 版本分支和重试目标。在设置好的 Java/SDK 环境中，`. ./android-env.sh` 后运行 `node verify-release.mjs`，分别验证错误网址、明文、网页调试配置的正式包拦截；脚本使用不存在的签名配置路径并恢复原配置，不会生成正式包。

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

`ios:sim` 先同步，再用 Debug、模拟器 SDK、`CODE_SIGNING_ALLOWED=NO` 构建。DerivedData、SPM 下载、缓存都放在忽略的 `ios/build` 中；构建脚本为受限环境关闭 SPM 的嵌套 manifest 沙盒，依赖仍固定版本，不改变 App 运行权限。原有 `npm run sync` 仍只同步安卓。

Debug：`com.doubleh.logistics.dev` / `Double H 测试`，可用 `DH_APP_URL` 设置测试站，仅用 `NSAllowsLocalNetworking` 允许本机 HTTP，允许 Safari 网页检查。Release：`com.doubleh.logistics` / `Double H`，仅接受 `https://xianlianth.com/m`，无 ATS 例外，原生代码关闭网页检查。同步不会悄悄改回错误的测试网址：Release 的最后一个构建阶段会检查**产物内**的 `capacitor.config.json` 和处理后的 `Info.plist`，网址错误、明文、ATS 例外、网页调试任一项均失败。调试过后先 `unset DH_APP_URL`，再 `npm run ios:sync`。

本轮不签名、不设置 Team。开发者账号开通并在 Xcode 登录公司 Apple ID 后，由负责人打开 `ios/App/App.xcodeproj`，设置公司的开发团队，选择真机目标与 Release，再通过 Product → Archive、Organizer → Distribute App 上传 App Store Connect。版本 1.0 / 构建号 1；将来发新版在 Xcode 的版本设置中递增。支持 iPhone、竖屏、iOS 16.4 起。

`npm run icons` 同时生成两端图标及启动素材；iOS 使用 1024×1024 无透明通道图标。相机与相册用途说明位于 `th.lproj/InfoPlist.strings` 和 `en.lproj/InfoPlist.strings`，默认语言泰语。应用隐私清单不追踪、无追踪域名；Filesystem 读取应用容器内文件的创建/修改时间，声明 FileTimestamp / C617.1。Capacitor、Cordova 自带的隐私清单由 SPM 打包，不在应用清单重复添加。网页服务本身的数据收集情况仍需由负责人在上架表单中按实际业务填写。
