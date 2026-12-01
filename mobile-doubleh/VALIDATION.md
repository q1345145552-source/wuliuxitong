# 第 26 轮实际验证记录

环境：指定 Java 21、Android SDK，构建地址 `http://10.0.2.2:3028/m`。本轮没有修改网站、后台或原 mobile，没有访问线上服务器，没有提交、推送或部署。

| 提示词验证项 | 实际结果 |
| --- | --- |
| 1. 测试包构建与身份 | `npm run apk:debug` 最终 BUILD SUCCESSFUL。aapt 检查包名 `com.doubleh.logistics.dev`、各语言名称 `Double H 测试`、版本 1.0 / 1、minSdk 24。产物 `android/app/build/outputs/apk/debug/app-debug-unsigned.apk`。按本轮禁止读取/生成钥匙的限制，产物未签名，不能直接安装。 |
| 2. 正式包拦截 | `verify-release.mjs` 分别用错误网址、正确网址但开明文、正确网址但开网页调试执行 assembleRelease，三次均由“正式包配置不对”闸门拦截。验证指向不存在的 DH 签名配置；没有构建有效正式包。 |
| 3. 包内浏览器标识 | 直接从 APK 解出 capacitor.config.json，确认 appendUserAgent 是 `DoubleHApp/1.0`，没有 `XiangtaiApp`，minWebViewVersion 为 111。未进行设备内运行时 UA 实测。 |
| 4. 断网页 | Orca 电脑浏览器打开生成页，模拟 Chrome 66 UA 后显示泰英 WebView 更新说明及两个 Google Play 链接；模拟 Chrome 131 显示泰英网络错误及重试，目标为测试 App URL。两种状态均检查页面文字并查看截图，无中文。Acorn ecmaVersion 5 成功解析全部页面脚本；66/110/111/131 分支及重试行为断言通过。没有真实旧 WebView 设备实测，没有点击 Google Play 访问外网。 |
| 5. 原目录未变 | `git diff --exit-code HEAD -- mobile apps` 通过；另将 mobile 已跟踪的 68 个文件逐字节与 HEAD 对比，全部相同。git status 仅新增 mobile-doubleh。 |
| 6. 模拟器安装 | adb 确认 emulator-5554 在线。未安装：未签名 APK 无法安装，而提示词禁止读取或生成签名钥匙。没有卸载、覆盖或修改任何已有湘泰包。 |

原生功能通过复制和源码检查保留：App/Filesystem/Share 插件、XtPrint 接口、图片相机/相册选择逻辑。原 manifest、FileProvider 目录、禁备份规则与原壳逐字节相同；未增加权限声明。原生返回、保存、分享、打印、相机/相册尚未在设备上进行完整功能验收，留第 27 轮完成。

首次沿用原壳默认调试签名时，Gradle 因 ~/.android 不可写而在 validateSigningDebug 失败，没有成功生成调试钥匙。随后改为默认不签名并成功构建。正式签名配置未读取，未生成任何正式签名钥匙或密码。只有负责人明确允许后才可使用 README 中的已有调试钥匙开关。

## 文件范围

整个 `mobile-doubleh` 是新增目录：从原壳复制源文件，未复制依赖、构建目录或 www；依赖和 www 均在本目录构建时重新生成并忽略入库。

主要差异：

- 配置和构建：`package.json`、`package-lock.json`、`capacitor.config.ts`、`android-env.sh`、`.gitignore`、`android/app/build.gradle`。
- 本地兜底页：`scripts-prepare.mjs`、`offline.template.html`。
- 安卓代码移到 `android/app/src/main/java/com/doubleh/logistics/`；MainActivity 增加实际 WebView 版本预检及旧引擎本地页，另两份 Java 保留插件接口并更新包路径/默认打印品牌。
- 安卓资源：`res/values/{strings,colors,styles,ic_launcher_background}.xml`、`res/drawable/ic_launcher_background.xml`、全部五档 mipmap 图标、全部 splash PNG；测试代码的包身份断言同步更新。
- 品牌素材：`assets` 的四份老板定稿 B 文件，`scripts-icons.mjs` 为重生成脚本；未保留旧湘泰 logo 和旧 Python 图标脚本。
- 文档和验证：`README.md`、本文件、`verify-offline.mjs`、`verify-release.mjs`。
- 其余 Gradle wrapper、项目骨架、安全 XML、原生插件等文件由原壳复制保留。
