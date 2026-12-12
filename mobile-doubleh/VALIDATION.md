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

## 第 50 轮：外部链接、权限说明、旧式图标

本轮只改 `mobile-doubleh`。写代码的一方没有启动或操作任何虚拟手机，没有读取或使用正式签名钥匙，没有打正式包。

### 已在电脑上实际做过的

| 项目 | 实际结果 |
| --- | --- |
| 苹果权限说明 | `Info.plist`、`th.lproj`、`en.lproj` 三处改为新文字；源文件和编译产物 `App.app` 里用 `plutil -p` 读出的都是新文字，搜不到旧的两句。 |
| 安卓测试包 | `DH_APP_URL=http://10.0.2.2:3028/m DH_USE_EXISTING_DEBUG_KEY=1 npm run apk:debug`，BUILD SUCCESSFUL，产物 `android/app/build/outputs/apk/debug/app-debug.apk`，包名 `com.doubleh.logistics.dev`，权限仍只有联网。 |
| 苹果模拟器调试版 | `DH_APP_URL=http://127.0.0.1:3040/m npm run ios:sim`，BUILD SUCCEEDED，产物 `ios/build/Build/Products/Debug-iphonesimulator/App.app`。 |
| 旧式图标 | 改 `scripts-icons.mjs` 后 `npm run icons` 重新生成。五档方形/圆形图案宽占比由约 0.43 变为 0.597～0.604，左右、上下留边各自相差不超过 1 像素；五档新式前景、全部启动图、苹果图标重新生成后与原文件逐字节相同。测试包内的图标与源文件一致。 |
| 外壳自带检查 | `node verify-shell.mjs`、`node verify-offline.mjs` 通过；`node verify-release.mjs` 三种错误配置（错网址、明文、网页调试口）仍被安卓正式包闸门拦截；用测试网址试编苹果 Release 模拟器版，被 `verify-ios-release.py` 拦截（网址、明文两条）。以上都不读签名配置。 |

### 链接行为：读源码得出，尚未在手机上点

读的是 `@capacitor/android`、`@capacitor/ios` 8.5.2 的源码，结论和改动见 README“外部链接”一节。安卓没有改代码；苹果只补了“自己网站不在 /m 下的页面”和“自己网站的新窗口链接”留在 App 里。**下面的手机步骤由总控执行，执行前都算未验证。**

### 总控在虚拟手机上怎么验

现在网站页面上只有隐私页有发邮件链接和一个外部网址，其余几种链接还没有按钮。测试包允许网页调试，可以临时往当前页面里塞一排测试链接再用手指点（比在控制台里直接改地址更接近客户真实点击）：

- 安卓：电脑 Chrome 打开 `chrome://inspect`，选中 App 的页面，在 Console 粘贴下面的脚本。
- 苹果：Safari → 开发 → 模拟器 → 选中 App 的页面，在控制台粘贴同一段脚本。

```js
(function(){var l=[['tel','tel:+66812345678'],['mail','mailto:admin@doublehcargo.com'],['line.me','https://line.me/R/ti/p/@linecorp'],['lin.ee','https://lin.ee/abc'],['line:','line://ti/p/@linecorp'],['gmaps','https://maps.google.com/?q=18.79,98.98'],['geo','geo:18.79,98.98?q=18.79,98.98'],['ext','https://example.com/'],['own',location.origin+'/m/privacy'],['own-root',location.origin+'/'],['own-blank',location.origin+'/m/privacy',1],['bogus','dhnope://x']];var d=document.createElement('div');d.style.cssText='position:fixed;z-index:99999;left:0;right:0;bottom:0;background:#fff;padding:8px;display:flex;flex-wrap:wrap;gap:8px';l.forEach(function(i){var a=document.createElement('a');a.href=i[1];a.textContent=i[0];if(i[2])a.target='_blank';a.style.cssText='padding:10px;border:1px solid #333;color:#00f';d.appendChild(a)});document.body.appendChild(d)})()
```

先登录，停在一个容易认的页面（例如运单列表），粘贴脚本，页面底部出现一排链接。每点一个之后回到 App，都要看三件事：还在刚才那一页（那排测试链接还在，说明页面没有重新加载）、没有白屏或“连不上”提示页、仍然登录着。

1. `tel`：安卓出现拨号盘并带上号码。苹果模拟器没有电话功能，预期是什么都不发生、App 停在原页面（真机会弹出是否呼叫）。
2. `mail`：出现邮件程序或选择程序的面板。模拟器没配邮件账户时可能提示先设置邮箱，这也算交给了系统。
3. `line.me`、`lin.ee`：没装 LINE 时由浏览器打开；装了 LINE 则进 LINE。`lin.ee/abc` 是编的短链，只看是不是在 App 外面打开。
4. `line:`：没装 LINE 的虚拟手机上预期什么都不发生，App 不闪退、不白屏、停在原页面（这同时是“没有程序能处理”的反面检查）。
5. `gmaps`、`geo`：安卓进谷歌地图或浏览器；苹果的 `gmaps` 进 Safari 或谷歌地图，`geo` 在苹果上没有程序处理，预期什么都不发生。
6. `ext`：系统浏览器打开 example.com，App 里的页面不变。
7. 反面 `own`、`own-root`、`own-blank`：都在 App 里打开，不跳去外面的浏览器；用返回键/返回手势能回到原来的页面。苹果的 `own-root` 和 `own-blank` 是本轮补的两种情况，重点看。`own-root` 打开的是网站根路径的页面，内容是什么不重要，只看是不是在 App 里。
8. 反面 `bogus`：编的开头，两端都应什么都不发生，App 不闪退、不白屏、停在原页面。
9. 边界：对 `ext` 或 `tel` 连续快速点 5 次，App 不卡死；回到 App 仍在原页面（浏览器可能开出多个标签页，属于系统程序自己的行为）。
10. 边界：先粘贴脚本，再断网（安卓开飞行模式；苹果模拟器只能断开电脑网络或停掉本机网站），点 `tel`：安卓照样出现拨号盘，App 不显示“连不上”。
11. 页面重新加载后那排测试链接会消失，要重新粘贴脚本。

权限说明：苹果在页面里点上传图片，选“拍照”和“照片图库”，系统弹出的说明应是新文字；把模拟器语言分别切到泰语、英语各看一次。此前已经允许过的要先在设置里重置该 App 的权限或删掉重装才会再弹。

旧式图标：只有 Android 7.1 及更低版本的桌面会用到 `ic_launcher.png` / `ic_launcher_round.png`（Android 8 起用新式图标）。有 Android 7 虚拟手机时装测试包看桌面图标；没有的话直接看 `android/app/src/main/res/mipmap-*/ic_launcher*.png`，或用 `git diff` 里的图片对比。

## 第 55 轮：外壳接入推送

本轮只改 `mobile-doubleh`。写代码的一方没有启动或操作任何虚拟手机（没有用 adb、simctl 安装、启动或推送），没有读取或使用正式签名钥匙，没有打正式包。老板的谷歌配置文件还没给。

### 已在电脑上实际做过的

| 项目 | 实际结果 |
| --- | --- |
| 安卓测试包（没有谷歌配置） | `DH_APP_URL=http://10.0.2.2:3028/m DH_USE_EXISTING_DEBUG_KEY=1 npm run apk:debug`，BUILD SUCCESSFUL。aapt：`com.doubleh.logistics.dev`，versionName 1.1，versionCode 2。包内 `capacitor.config.json` 的标识是 `DoubleHApp/1.1`，`capacitor.plugins.json` 有 `PushNotificationsPlugin`。包内资源没有 `google_app_id`（`DhPush.isAvailable` 据此回答不能）。 |
| 安卓权限 | 包里的权限：联网、`POST_NOTIFICATIONS`，以及 Firebase 库自动合并的 `ACCESS_NETWORK_STATE`、`WAKE_LOCK`、`com.google.android.c2dm.permission.RECEIVE`，另有 androidx 自带的 `…DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`。都是安装时不询问的普通权限。**所以“只多了通知权限”这条不是字面成立**：外壳自己只多声明了通知权限，另外三项是官方推送部件依赖的库带来的。 |
| 通知小图标 | `npm run icons` 生成 24/36/48/72/96 像素五档 `ic_stat_doubleh.png`：所有像素都是白色，四角透明，包内五档齐全。重新生成后原有桌面图标、启动图、苹果图标与原文件逐字节相同。 |
| 假的谷歌配置 | 临时放一份明显是假的占位 `google-services.json`（两个包名都有）：测试包编译通过，包内出现 `google_app_id`。只含正式包名的假文件：测试包照样编译通过，跳过谷歌配置，包内没有 `google_app_id`。验完已删除假文件并重新打了不带谷歌配置的测试包。 |
| 苹果模拟器调试版 | `DH_APP_URL=http://127.0.0.1:3040/m npm run ios:sim`，BUILD SUCCEEDED（本机临时签名，没有登录账号）。产物版本 1.1 / 2，标识 `com.doubleh.logistics.dev`；构建生成的 `App.app-Simulated.xcent` 里 `aps-environment` 是 `development`；`Package.swift` 接入了 `CapacitorPushNotifications`。 |
| 苹果正式版 | 用测试网址编 Release 模拟器版，被 `verify-ios-release.py` 拦住（网址、明文两条）；那次构建生成的能力文件里 `aps-environment` 是 `production`。单独运行闸门脚本并故意指向测试能力文件，报“推送环境 aps-environment 必须是 production”。没有打正式包。 |
| 外壳自带检查 | `node verify-shell.mjs`（含上一轮的外部链接、权限说明、旧式图标和本轮推送各项）、`node verify-offline.mjs` 通过；`node verify-release.mjs` 三种错误配置仍被安卓正式包闸门拦截。 |

### 读源码得出、尚未在手机上验证的

- 没有谷歌配置的安卓上直接调 `PushNotifications.register()` 不闪退：官方部件此时会抛 `IllegalStateException`，Capacitor 8.5.2 的 `Bridge.callPluginMethod` 会把它重新抛出导致闪退，所以外壳在这种包里用 `DhSafePushNotificationsPlugin` 顶替同名部件，`register` / `unregister` 改为拒绝。编译通过，但**没有在手机上跑过**。
- 页面里能看到两个部件、`DhPush.isAvailable()` 的回答、苹果清桌面数字、前台横幅：都**没有在手机上跑过**。
- 真实的谷歌推送（安卓收到通知、小图标和分组的实际样子）要等老板给配置文件后才能验。

### 总控在虚拟手机上怎么验

测试包允许网页调试。安卓：电脑 Chrome 打开 `chrome://inspect` 选中 App 页面；苹果：Safari → 开发 → 模拟器 → 选中 App 页面。下面的脚本都在控制台里粘贴（先登录并停在任意 `/m` 页面）。

**两边都做**

1. 部件已装上：`Object.keys(Capacitor.Plugins).filter(n => /Push/.test(n))`，应有 `PushNotifications` 和 `DhPush`。
2. 标识：`navigator.userAgent` 里有 `DoubleHApp/1.1`。
3. 能不能用：`Capacitor.Plugins.DhPush.isAvailable().then(r => console.log(JSON.stringify(r)))`。苹果 `{"available":true,"platform":"ios"}`；没有谷歌配置的安卓 `{"available":false,"platform":"android","reason":"no-google-config"}`。
4. 版本：安卓在“应用信息”里看到 1.1；苹果 `xcrun simctl listapps IPHONE_UDID | grep -A12 com.doubleh.logistics.dev` 里 `CFBundleShortVersionString` 1.1、`CFBundleVersion` 2（或直接 `plutil -p ios/build/Build/Products/Debug-iphonesimulator/App.app/Info.plist`）。

**安卓（没有谷歌配置的测试包）**

5. 反面，直接登记不闪退：
   ```js
   Capacitor.Plugins.PushNotifications.register().then(() => console.log("resolved?!"), e => console.log("rejected", e.code, e.message))
   ```
   应输出 `rejected UNAVAILABLE no-google-config`，App 不闪退、页面还在。连点几次、再调 `unregister()` 同样。
6. 权限：`Capacitor.Plugins.PushNotifications.requestPermissions().then(r => console.log(JSON.stringify(r)))`，安卓 13 及以上弹出系统的通知权限询问，同意后 `{"receive":"granted"}`，拒绝后 `{"receive":"denied"}`；安卓 12 及以下不弹，直接 `granted`。
7. 通知分组：系统设置 → 应用 → Double H 测试 → 通知，有一个分组 `การแจ้งเตือน Double H`（启动过一次 App 就有）。也可以 `Capacitor.Plugins.PushNotifications.listChannels().then(r => console.log(JSON.stringify(r)))`，应有 `doubleh_default`、`importance` 4。
8. 权限清单：`aapt dump badging android/app/build/outputs/apk/debug/app-debug.apk | grep uses-permission`（电脑上看，结果见上表）。
9. 回归：返回键、上传图片（拍照/相册）、断网提示页、上一轮的外部链接照旧。

**苹果（虚拟 iPhone）**

先把监听挂上（页面重新加载后要重新粘贴）：

```js
(function(){var P=Capacitor.Plugins.PushNotifications;['registration','registrationError','pushNotificationReceived','pushNotificationActionPerformed'].forEach(function(n){P.addListener(n,function(d){console.log('[push]',n,JSON.stringify(d))})});P.requestPermissions().then(function(r){console.log('[push] permission',JSON.stringify(r));if(r.receive==='granted')P.register()})})()
```

10. 权限和令牌：弹出系统的通知权限询问，点允许后输出 `[push] permission {"receive":"granted"}`，随后 `[push] registration {"value":"…"}`（一串十六进制，这就是要交给后台的 APNs 设备令牌）。如果出现 `registrationError`，把原文记下来（旧款 Intel 电脑的模拟器拿不到令牌属于系统限制）。
11. 前台收到：App 开着，电脑上在 `mobile-doubleh` 里执行
    ```sh
    xcrun simctl push IPHONE_UDID com.doubleh.logistics.dev push-samples/ios-shipment-status.apns
    ```
    应出现横幅（标题 DHQAC10001），控制台输出 `[push] pushNotificationReceived`，`data` 里有 `"category":"shipmentStatus"`、`"path":"/m/orders/DHQAC10001"`。
12. 点开：点横幅，控制台输出 `[push] pushNotificationActionPerformed`，`actionId` 为 `tap`，`notification.data` 里有同样的 `category`、`path`。（页面跳转是后面轮次的事，这一轮只看内容交到了页面。）
13. 后台收到和桌面数字：回到桌面（不要划掉 App），再发一次上面的命令，通知出现在通知中心，桌面图标右上角数字 3；发 `push-samples/ios-chat-reply.apns` 数字变 1。
14. 切回前台清零：点桌面图标（不点通知）回到 App，再回桌面，图标上的数字没有了；通知中心里的通知还在。
15. 冷启动点开：划掉 App，发一条推送，点通知打开 App；重新挂监听后应补收到一条 `pushNotificationActionPerformed`（部件会留着这条等页面来取）。同时桌面数字清零。
16. 反面：在系统设置里关掉该 App 的通知后再发，不出横幅、App 不闪退；`checkPermissions()` 返回 `{"receive":"denied"}`。
17. 推送环境：`codesign -d --entitlements - ios/build/Build/Products/Debug-iphonesimulator/App.app`（电脑上看；模拟器版的能力写在可执行文件里，也可看 `ios/build/Build/Intermediates.noindex/App.build/Debug-iphonesimulator/App.build/App.app-Simulated.xcent`）里是 `development`。
18. 回归：上传图片的权限说明、外部链接、断网提示页照旧。

`simctl push` 不经过苹果服务器，验的是“外壳收到推送后的表现”；真正从后台发到真机要等苹果钥匙和开发者账号。
