import UIKit
import Capacitor
import WebKit

final class DoubleHViewController: CAPBridgeViewController {
    // WKWebView keeps its navigation delegate weakly.
    private var navigationDelegate: DoubleHNavigationDelegate?

    override func capacitorDidLoad() {
        // 外壳自己写的部件不在 SPM 包里，要在这里登记，页面才能用 Capacitor.Plugins.DhPush。
        bridge?.registerPluginInstance(DhPushPlugin())
        if let original = webView?.navigationDelegate {
            let delegate = DoubleHNavigationDelegate(original: original, siteURL: bridge?.config.serverURL)
            navigationDelegate = delegate
            webView?.navigationDelegate = delegate
        }
        webView?.allowsBackForwardNavigationGestures = true
        webView?.backgroundColor = UIColor(red: 36/255, green: 57/255, blue: 78/255, alpha: 1)
        webView?.scrollView.backgroundColor = webView?.backgroundColor
        // Only Debug binaries expose Safari's web inspector, regardless of synced JSON.
        #if DEBUG
        webView?.isInspectable = true
        #else
        webView?.isInspectable = false
        #endif
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}

// Keep Capacitor's existing handler (and its initial-load state). Creating a new
// WebViewDelegationHandler would lose its bridge and loading-state association.
private final class DoubleHNavigationDelegate: NSObject, WKNavigationDelegate {
    private let original: WKNavigationDelegate
    // capacitor.config.json 的 server.url（…/m）。
    private let siteURL: URL?

    init(original: WKNavigationDelegate, siteURL: URL?) {
        self.original = original
        self.siteURL = siteURL
        super.init()
    }

    // Forward every other optional callback, including future Capacitor handlers.
    // WebKit checks responds(to:) before sending optional delegate messages.
    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || original.responds(to: selector)
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        original.responds(to: selector) ? original : super.forwardingTarget(for: selector)
    }

    private func origin(_ url: URL) -> String? {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host?.lowercased() else { return nil }
        return "\(scheme)://\(host):\(url.port ?? (scheme == "https" ? 443 : 80))"
    }

    // 电话、邮件、LINE、地图和别的网站：Capacitor 自带的处理已经交给系统（UIApplication.open）并取消
    // 页面跳转，这里原样转交，不重复实现。只补它对“自己网站”的两处判断：它只认以 server.url（…/m）
    // 开头的地址，同一网站的其他路径会被送去 Safari；新窗口链接（target="_blank"、window.open）即使是
    // 自己网站也会被送去 Safari。同一网站（协议、主机、端口都相同）的页面一律留在 App 里。
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, let site = siteURL,
           let target = origin(url), target == origin(site),
           !url.path.hasPrefix(CapacitorBridge.httpInterceptorStartIdentifier) {
            guard let frame = navigationAction.targetFrame else {
                // 没有可用的新窗口：取消后在当前页面打开。
                decisionHandler(.cancel)
                webView.load(navigationAction.request)
                return
            }
            if frame.isMainFrame, !url.absoluteString.hasPrefix(site.absoluteString) {
                decisionHandler(.allow)
                return
            }
        }
        if original.webView?(webView, decidePolicyFor: navigationAction, decisionHandler: decisionHandler) == nil {
            decisionHandler(.allow)
        }
    }

    private func shouldIgnore(_ error: Error) -> Bool {
        let error = error as NSError
        return (error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled)
            || (error.domain == "WebKitErrorDomain" && error.code == 102)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        // A replacement navigation or an external-link handoff is not offline.
        guard !shouldIgnore(error) else { return }
        original.webView?(webView, didFail: navigation, withError: error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard !shouldIgnore(error) else { return }
        original.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
    }
}
