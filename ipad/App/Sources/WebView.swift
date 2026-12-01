import SwiftUI
import WebKit

// The Tandem UI. Only the app's own local address may load in it; other links
// open in Safari. If iPadOS ends the web content (memory pressure), it reloads.
//
// iPadOS never shows the Home Screen wallpaper behind an app. To get the same
// look anyway, the person picks their wallpaper photo and the page draws it
// lined up with the screen; for that the page needs to know where this window
// is on the screen, which TandemWebView reports (window.__tandemScreen).
struct WebView: UIViewRepresentable {
    let url: URL
    let origin: String
    // Changing it loads the page again (connecting to or leaving an SSH server).
    var reloadToken: Int = 0
    // "Connect to SSH server…" / "Disconnect" from the page's ⋯ menu.
    var onSSH: (String) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(origin: origin, onSSH: onSSH) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // The page asks; the app shows its own sheet. Nothing secret goes to the page.
        config.userContentController.add(context.coordinator, name: "tandemSSH")
        context.coordinator.lastReload = reloadToken
        config.allowsInlineMediaPlayback = true
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let view = TandemWebView(frame: .zero, configuration: config)
        TandemWebView.current = view
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.bounces = false
        view.scrollView.isScrollEnabled = false
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        if #available(iOS 16.4, *) { view.isInspectable = true }
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.origin = origin
        context.coordinator.onSSH = onSSH
        if context.coordinator.lastReload != reloadToken {
            context.coordinator.lastReload = reloadToken
            view.load(URLRequest(url: url))
        } else if view.url == nil || !(view.url!.absoluteString.hasPrefix(origin)) {
            view.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
        var origin: String
        var onSSH: (String) -> Void
        var lastReload = 0
        init(origin: String, onSSH: @escaping (String) -> Void) {
            self.origin = origin
            self.onSSH = onSSH
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            // Only from Tandem's own page.
            guard message.name == "tandemSSH", message.frameInfo.isMainFrame,
                  message.frameInfo.request.url?.absoluteString.hasPrefix(origin) == true,
                  let body = message.body as? [String: Any], let type = body["type"] as? String,
                  ["connect", "disconnect"].contains(type) else { return }
            onSSH(type)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.cancel) }
            if url.absoluteString.hasPrefix(origin + "/") || url.absoluteString == origin || url.scheme == "blob" || url.scheme == "data" || url.scheme == "about" {
                decisionHandler(.allow)
            } else {
                if url.scheme == "http" || url.scheme == "https" { UIApplication.shared.open(url) }
                decisionHandler(.cancel)
            }
        }

        // window.open → Safari.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = action.request.url, url.scheme == "http" || url.scheme == "https" { UIApplication.shared.open(url) }
            return nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            (webView as? TandemWebView)?.sendGeometry(force: true)
            (webView as? TandemWebView)?.hideShortcutsBar()
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.reload()
        }
    }
}

// Reports the window's place on the screen to the page whenever it changes
// (rotation, resizing, moving the window), in points, which are CSS pixels here.
final class TandemWebView: WKWebView {
    // The one page the app shows, for its menu and keyboard commands.
    static weak var current: TandemWebView?

    // A command from the app's menus or keyboard shortcuts, for the page (App.jsx: tandem:command).
    func command(_ name: String) {
        guard name.range(of: #"^[a-z-]+$"#, options: .regularExpression) != nil else { return }
        evaluateJavaScript("window.dispatchEvent(new CustomEvent('tandem:command', { detail: '\(name)' }))")
    }

    private var lastGeometry = ""
    private var timer: Timer?
    private var pinned: NSKeyValueObservation?

    private var keyboardObserver: NSObjectProtocol?

    // iPadOS's Shortcuts bar (undo, redo, paste; with a hardware keyboard, the
    // floating keyboard button by the text cursor and the input-mode pill in
    // the corner) covers the code being edited. Tandem has its own undo and
    // shortcuts, so its text fields show none: with no button groups, iPadOS
    // shows no bar. The text field that has focus is WebKit's content view,
    // so its groups are emptied too.
    func hideShortcutsBar() {
        var views: [UIView] = [self]
        views += scrollView.subviews.filter { String(describing: type(of: $0)).hasPrefix("WKContent") }
        for view in views {
            view.inputAssistantItem.leadingBarButtonGroups = []
            view.inputAssistantItem.trailingBarButtonGroups = []
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        timer?.invalidate()
        timer = nil
        guard window != nil else { return }
        hideShortcutsBar()
        if keyboardObserver == nil {
            // WebKit may set the bar up again when a field gets focus.
            keyboardObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main
            ) { [weak self] _ in self?.hideShortcutsBar() }
        }
        // The page fits itself to the window (and above the keyboard), so the
        // web view never scrolls it out of place.
        if pinned == nil {
            pinned = scrollView.observe(\.contentOffset, options: [.new]) { view, _ in
                if view.contentOffset != .zero { view.contentOffset = .zero }
            }
        }
        // Moving a window doesn't lay out its content, so also check twice a second.
        timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.sendGeometry() }
        sendGeometry(force: true)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        sendGeometry()
    }

    func sendGeometry(force: Bool = false) {
        guard let scene = window?.windowScene else { return }
        let screen = scene.screen
        let frame = convert(bounds, to: screen.coordinateSpace)
        let size = screen.bounds.size
        let g = String(format: "{\"sw\":%.1f,\"sh\":%.1f,\"x\":%.1f,\"y\":%.1f,\"w\":%.1f,\"h\":%.1f}",
                       size.width, size.height, frame.minX, frame.minY, frame.width, frame.height)
        if g == lastGeometry && !force { return }
        lastGeometry = g
        evaluateJavaScript("window.__tandemScreen=\(g);window.dispatchEvent(new Event('tandem-screen'))", completionHandler: nil)
    }
}
