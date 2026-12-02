import UIKit
import Capacitor
import WebKit

final class DoubleHViewController: CAPBridgeViewController {
    // WKWebView keeps its navigation delegate weakly.
    private var navigationDelegate: DoubleHNavigationDelegate?

    override func capacitorDidLoad() {
        if let original = webView?.navigationDelegate {
            let delegate = DoubleHNavigationDelegate(original: original)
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

    init(original: WKNavigationDelegate) {
        self.original = original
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
