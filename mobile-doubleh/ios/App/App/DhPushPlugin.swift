import Capacitor

// 页面用它问外壳“这台手机现在能不能用推送”，安卓有同名部件（DhPushPlugin.java）。
// 苹果走系统自带的 APNs，不依赖谷歌配置，所以总是能。
@objc(DhPushPlugin)
final class DhPushPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "DhPushPlugin"
    let jsName = "DhPush"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "isAvailable", returnType: CAPPluginReturnPromise)
    ]

    @objc func isAvailable(_ call: CAPPluginCall) {
        call.resolve(["available": true, "platform": "ios"])
    }
}
