import type { CapacitorConfig } from "@capacitor/cli";
const appUrl = process.env.DH_APP_URL || "https://xianlianth.com/m";
const config: CapacitorConfig = {
  appId: "com.doubleh.logistics",
  appName: "Double H",
  webDir: "www",
  backgroundColor: "#24394e",
  appendUserAgent: "DoubleHApp/1.0",
  server: { url: appUrl, cleartext: appUrl.startsWith("http://"), errorPath: "offline.html" },
  android: { minWebViewVersion: 111 },
  ios: { contentInset: "never", preferredContentMode: "mobile", webContentsDebuggingEnabled: false },
  // DARK 表示深色背景，状态栏和手势条使用白色图标。
  plugins: { SystemBars: { style: "DARK" } },
  // 调试口按构建类型开启/关闭；Gradle 会复查正式包配置。
};
export default config;
