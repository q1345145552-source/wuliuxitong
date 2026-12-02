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
