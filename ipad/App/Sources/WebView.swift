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
        // A text field got focus: WebKit may have put the Shortcuts bar back.
        config.userContentController.add(context.coordinator, name: "tandemFocus")
        config.userContentController.addUserScript(WKUserScript(source: """
            document.addEventListener('focusin', (e) => {
              const t = e.target;
              if (t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA'))
                window.webkit.messageHandlers.tandemFocus.postMessage(1);
            }, true);
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // The page never zooms: a pinch changes the text size instead (TandemWebView.pinched).
        // Zoomed, it couldn't be moved around (its place is pinned, below).
        config.userContentController.addUserScript(WKUserScript(source: """
            (() => {
              let m = document.querySelector('meta[name="viewport"]');
              if (!m) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
              // viewport-fit=cover: iPadOS then reports the room the status bar takes (CSS
              // env(safe-area-inset-top)), and the page keeps its top bar below it; without it
              // the bar sat under the status bar, where taps go to iPadOS (ipadShell.js).
              m.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
            })();
            """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        config.ignoresViewportScaleLimits = false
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
        let downloads = DownloadSaver()
        init(origin: String, onSSH: @escaping (String) -> Void) {
            self.origin = origin
            self.onSSH = onSSH
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            // Only from Tandem's own page.
            guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.absoluteString.hasPrefix(origin) == true else { return }
            if message.name == "tandemFocus" {
                // After WebKit has set the field up (it can add the bar's buttons as it does).
                let view = message.webView as? TandemWebView
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: 150_000_000)
                    view?.hideShortcutsBar(reload: true)
                }
                return
            }
            guard message.name == "tandemSSH",
                  let body = message.body as? [String: Any], let type = body["type"] as? String,
                  ["connect", "disconnect"].contains(type) else { return }
            onSSH(type)
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            guard let url = action.request.url else { return decisionHandler(.cancel) }
            // A download from the page (a file's Download in the Files list): kept, then saved where the person chooses.
            if action.shouldPerformDownload && (url.scheme == "blob" || url.absoluteString.hasPrefix(origin + "/")) {
                return decisionHandler(.download)
            }
            if url.absoluteString.hasPrefix(origin + "/") || url.absoluteString == origin || url.scheme == "blob" || url.scheme == "data" || url.scheme == "about" {
                decisionHandler(.allow)
            } else {
                if url.scheme == "http" || url.scheme == "https" { UIApplication.shared.open(url) }
                decisionHandler(.cancel)
            }
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = downloads
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = downloads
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

// A file downloaded from the page (Download in the Files list): kept in a
// temporary folder, then the person picks where to save a copy (Save to Files:
// On My iPad, iCloud Drive, …). The page hears how it went (tandem:download):
// the name and size, or why not. In CI's self-test nothing is shown.
final class DownloadSaver: NSObject, WKDownloadDelegate, UIDocumentPickerDelegate {
    private var files: [ObjectIdentifier: URL] = [:] // download or picker → its file

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("Downloads", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        guard (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)) != nil else {
            return completionHandler(nil)
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        let file = folder.appendingPathComponent(["", ".", ".."].contains(name) ? "Download" : name)
        files[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let file = files.removeValue(forKey: ObjectIdentifier(download)) else { return }
        let web = download.webView ?? TandemWebView.current
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        tell(web, ["name": file.lastPathComponent, "size": size])
        if ProcessInfo.processInfo.environment["TANDEM_SELFTEST"] == "1" { return remove(file) }
        var top = web?.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        guard let top else { return remove(file) }
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self
        files[ObjectIdentifier(picker)] = file
        top.present(picker, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        if let file = files.removeValue(forKey: ObjectIdentifier(download)) { remove(file) }
        tell(download.webView ?? TandemWebView.current, ["error": error.localizedDescription])
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { done(controller) }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { done(controller) }

    private func done(_ picker: UIDocumentPickerViewController) {
        if let file = files.removeValue(forKey: ObjectIdentifier(picker)) { remove(file) }
    }

    private func remove(_ file: URL) {
        try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }

    private func tell(_ web: WKWebView?, _ detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail), let json = String(data: data, encoding: .utf8) else { return }
        web?.evaluateJavaScript("window.dispatchEvent(new CustomEvent('tandem:download', { detail: \(json) }))")
    }
}

// Reports the window's place on the screen to the page whenever it changes
// (rotation, resizing, moving the window), in points, which are CSS pixels here.
final class TandemWebView: WKWebView {
    // The one page the app shows, for its menu and keyboard commands.
    static weak var current: TandemWebView?

    // A command from the app's menus or keyboard shortcuts, for the page (App.jsx: tandem:command).
    func command(_ name: String) {
        guard name.range(of: #"^[a-z0-9-]+$"#, options: .regularExpression) != nil else { return }
        evaluateJavaScript("window.dispatchEvent(new CustomEvent('tandem:command', { detail: '\(name)' }))")
    }

    private var lastGeometry = ""
    private var timer: Timer?
    private var pinned: NSKeyValueObservation?

    private var keyboardObserver: NSObjectProtocol?
    private var keyboardShownObserver: NSObjectProtocol?

    // A pinch, on the screen or on a Magic Keyboard's trackpad, makes the text
    // bigger or smaller (as ⌘+ and ⌘− do): one size for every 15% or so. The
    // page still gets its touches; the web view's own pinch can't zoom.
    private var pinch: UIPinchGestureRecognizer?
    private var pinchDelegate: AlongsideGestures? // (a recognizer's delegate isn't kept by it)
    private var pinchScale: CGFloat = 1

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        switch gesture.state {
        case .began:
            pinchScale = 1
        case .changed:
            if gesture.scale / pinchScale >= 1.15 {
                pinchScale = gesture.scale
                command("font-bigger")
            } else if gesture.scale / pinchScale <= 1 / 1.15 {
                pinchScale = gesture.scale
                command("font-smaller")
            }
        default:
            break
        }
    }

    // iPadOS's Shortcuts bar (undo, redo, paste; with a hardware keyboard, the
    // floating keyboard button by the text cursor and the input-mode pill in
    // the corner) covers the code being edited. Tandem has its own undo and
    // shortcuts, so its text fields show none: with no button groups, iPadOS
    // shows no bar. The text field that has focus is WebKit's content view,
    // so its groups are emptied too. iPadOS reads them when the field gets
    // focus, so for the field that has it now, it is told to read them again:
    // without that, the bar (or, with a Magic Keyboard, its floating button)
    // stays until the next field.
    func hideShortcutsBar(reload: Bool = false) {
        var views: [UIView] = [self]
        views += scrollView.subviews.filter { String(describing: type(of: $0)).hasPrefix("WKContent") }
        for view in views {
            let item = view.inputAssistantItem
            let had = !item.leadingBarButtonGroups.isEmpty || !item.trailingBarButtonGroups.isEmpty
            item.leadingBarButtonGroups = []
            item.trailingBarButtonGroups = []
            if (had || reload) && view.isFirstResponder { view.reloadInputViews() }
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        timer?.invalidate()
        timer = nil
        guard window != nil else { return }
        hideShortcutsBar()
        if pinch == nil {
            let recognizer = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
            recognizer.cancelsTouchesInView = false
            recognizer.delaysTouchesEnded = false
            let alongside = AlongsideGestures()
            recognizer.delegate = alongside
            pinchDelegate = alongside
            addGestureRecognizer(recognizer)
            pinch = recognizer
        }
        if keyboardObserver == nil {
            // WebKit may set the bar up again when a field gets focus.
            keyboardObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main
            ) { [weak self] _ in self?.hideShortcutsBar() }
            keyboardShownObserver = NotificationCenter.default.addObserver(
                forName: UIResponder.keyboardDidShowNotification, object: nil, queue: .main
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

// Lets a gesture recognizer work alongside the web view's own (the page keeps
// its touches and scrolling while a pinch is followed).
@MainActor
final class AlongsideGestures: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}
