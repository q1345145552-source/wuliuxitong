import type { CapacitorConfig } from "@capacitor/cli";
const appUrl = process.env.DH_APP_URL || "https://xianlianth.com/m";
const config: CapacitorConfig = {
  appId: "com.doubleh.logistics",
  appName: "Double H",
  webDir: "www",
  backgroundColor: "#24394e",
  appendUserAgent: "DoubleHApp/1.1",
  server: { url: appUrl, cleartext: appUrl.startsWith("http://"), errorPath: "offline.html" },
  android: { minWebViewVersion: 111 },
  ios: { contentInset: "never", preferredContentMode: "mobile", webContentsDebuggingEnabled: false },
  // DARK 表示深色背景，状态栏和手势条使用白色图标。
  plugins: {
    SystemBars: { style: "DARK" },
    // App 在前台收到推送也照样显示：苹果出横幅、进通知中心、响声、更新桌面数字；
    // 安卓只看有没有 banner/list/alert 来决定是否显示（桌面数字跟着通知栏走）。
    PushNotifications: { presentationOptions: ["badge", "sound", "banner", "list"] },
  },
  // 调试口按构建类型开启/关闭；Gradle 会复查正式包配置。
};
export default config;
