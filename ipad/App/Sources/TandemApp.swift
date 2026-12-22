import SwiftUI

// Tandem for iPad. The app is a full-screen web view of the Tandem UI, served
// by a small HTTP server on 127.0.0.1 inside the app (LocalServer). Python
// runs in the page (Pyodide). Projects live in Files › On My iPad › Tandem;
// AI keys live in the iPad Keychain and never reach the page.
@main
struct TandemApp: App {
    @StateObject private var host = AppHost()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ZStack {
                Color(red: 0.067, green: 0.078, blue: 0.102).ignoresSafeArea()
                if let url = host.url {
                    // Edge to edge: the page keeps its controls clear of the status
                    // bar and window controls itself (CSS safe-area insets).
                    WebView(url: url, origin: host.origin, reloadToken: host.reloadToken) { type in
                        if type == "connect" { host.showConnect() } else { host.disconnect() }
                    }
                    .ignoresSafeArea()
                    if let text = host.reconnecting {
                        // The connection to the server dropped: restored by itself, the page waits.
                        VStack {
                            HStack(spacing: 10) {
                                ProgressView()
                                Text(text).font(.callout)
                                Button("Back to this iPad") { host.disconnect(stop: false) }
                                    .font(.callout.weight(.semibold))
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(.ultraThinMaterial, in: Capsule())
                            .padding(.top, 12)
                            Spacer()
                        }
                    }
                } else if let error = host.error {
                    VStack(spacing: 12) {
                        Text("Tandem couldn't start").font(.headline)
                        Text(error).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    }
                    .foregroundStyle(.white)
                    .padding(40)
                }
            }
            .preferredColorScheme(.dark)
            .sheet(item: $host.connect) { model in
                ConnectView(model: model) { host.connect = nil }
                    .interactiveDismissDisabled(model.busy)
            }
            .alert("Disconnected", isPresented: Binding(get: { host.lostMessage != nil }, set: { if !$0 { host.lostMessage = nil } })) {
                Button("OK", role: .cancel) { host.lostMessage = nil }
            } message: {
                Text(host.lostMessage ?? "")
            }
        }
        .commands { TandemCommands(host: host) }
        .onChange(of: scenePhase) { phase in
            if phase == .active {
                host.ensureRunning()
                // Back from the background: iPadOS may have closed the connection meanwhile.
                Task { await host.checkRemote() }
            }
        }
    }
}

// Menus and keyboard shortcuts for a hardware keyboard (a Magic Keyboard).
// Registered here so iPadOS lists them while ⌘ is held, and shows them in its
// menu bar; each one is the page's own action (App.jsx: tandem:command).
// Text editing keys (⌘C, ⌘V, ⌘Z, ⌘F, ⌘↩ to run a cell) stay with the page,
// and so do a notebook's keys (Escape or ⌘. to leave a cell, then ↑ ↓ A B D D,
// as in Jupyter) and ⌃Tab between tabs.
@MainActor
struct TandemCommands: Commands {
    @ObservedObject var host: AppHost

    private func send(_ name: String) { TandemWebView.current?.command(name) }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New File") { send("new-file") }
                .keyboardShortcut("n")
            Button("Open File…") { send("quick-open") }
                .keyboardShortcut("p")
            Button("Search in Files") { send("search") }
                .keyboardShortcut("f", modifiers: [.command, .shift])
            Button("Close Tab") { send("close-tab") }
                .keyboardShortcut("w")
            Divider()
            Button("Connect to SSH Server…") { host.showConnect() }
                .keyboardShortcut("k", modifiers: [.command, .shift])
            Button("Disconnect") { host.disconnect() }
                .disabled(!host.isRemote)
        }
        CommandMenu("Run") {
            Button("Run") { send("run") }
                .keyboardShortcut("r")
            Button("Step Through") { send("step") }
                .keyboardShortcut("r", modifiers: [.command, .shift])
            // Magic Keyboards often have no Esc key: ⌘. is Stop while
            // something runs, else Escape (in the Terminal, for the shell).
            Button("Stop / Escape") { send("escape") }
                .keyboardShortcut(".")
        }
        CommandGroup(before: .sidebar) {
            Button("Files") { send("toggle-files") }
                .keyboardShortcut("b")
            Button("Output") { send("toggle-results") }
                .keyboardShortcut("j")
            Button("Terminal") { send("terminal") }
                .keyboardShortcut("`", modifiers: .control)
            Button("Assistant") { send("toggle-assistant") }
                .keyboardShortcut("a", modifiers: [.command, .shift])
            Divider()
            Button("Next Tab") { send("next-tab") }
                .keyboardShortcut("]", modifiers: [.command, .shift])
            Button("Previous Tab") { send("previous-tab") }
                .keyboardShortcut("[", modifiers: [.command, .shift])
            Menu("Go to Tab") {
                ForEach(1..<10) { n in
                    Button(n == 9 ? "Last Tab" : "Tab \(n)") { send("tab-\(n)") }
                        .keyboardShortcut(KeyEquivalent(Character("\(n)")))
                }
            }
            Divider()
            Button("Bigger Text") { send("font-bigger") }
                .keyboardShortcut("=")
            Button("Smaller Text") { send("font-smaller") }
                .keyboardShortcut("-")
            Button("Actual Size") { send("font-reset") }
                .keyboardShortcut("0")
        }
    }
}

@MainActor
final class AppHost: ObservableObject {
    @Published var url: URL?
    @Published var error: String?
    @Published var reloadToken = 0
    @Published var connect: ConnectModel?
    @Published var lostMessage: String?
    @Published var reconnecting: String? // the connection to the server dropped and is being restored
    private var server: LocalServer?
    private var session: SSHSession? // a project on an SSH server, while connected
    var isRemote: Bool { session != nil }
    private var reconnectTask: Task<Void, Never>?
    private var heartbeat: Task<Void, Never>?
    var origin: String { url.map { "\($0.scheme!)://\($0.host!):\($0.port!)" } ?? "" }

    init() {
        ensureRunning()
        connectForTests()
    }

    // CI only (the simulator): connect to the test server named in
    // TANDEM_SSH_TEST (base64 JSON: host, port, user, folder, key, passphrase, fingerprint),
    // trusting only that host key, as if someone had used the sheet.
    private func connectForTests() {
        #if targetEnvironment(simulator)
        guard let encoded = ProcessInfo.processInfo.environment["TANDEM_SSH_TEST"],
              let data = Data(base64Encoded: encoded),
              let test = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let host = test["host"] as? String, let user = test["user"] as? String,
              let key = test["key"] as? String, let expected = test["fingerprint"] as? String else { return }
        let server = SSHServer(host: host, port: test["port"] as? Int ?? 22, username: user, folder: test["folder"] as? String ?? "~", auth: "key")
        Task {
            do {
                let session = try await SSHSession.connect(
                    server: server, auth: .key(text: key, passphrase: test["passphrase"] as? String), known: KnownHosts(),
                    confirm: { info in info.fingerprint == expected },
                    progress: { Self.testLog($0) }
                )
                Self.testLog("connected to \(server.label)")
                connected(session)
            } catch {
                Self.testLog("failed: \(error.localizedDescription)")
            }
        }
        #endif
    }

    // CI: progress to stderr, unbuffered (simctl launch --stderr keeps it).
    private nonisolated static func testLog(_ text: String) {
        FileHandle.standardError.write(Data("TANDEM-SSH \(text)\n".utf8))
    }

    // Projects on an SSH server: the sheet, then the page again with the server's runtime behind it.
    func showConnect() {
        guard connect == nil else { return }
        connect = ConnectModel(prefill: session?.server) { [weak self] session in
            Task { @MainActor in self?.connected(session) }
        }
    }

    private func connected(_ new: SSHSession) {
        session?.close()
        cancelReconnect()
        session = new
        server?.remote = new
        watch(new)
        connect = nil
        reloadToken += 1
    }

    // MARK: staying connected
    //
    // iPadOS suspends the app soon after it goes to the background, and its
    // connections with it; networks change. A dropped connection is restored
    // by itself: Tandem on the server waits for the app (lite.py keeps the
    // terminal and run going, and their output), so usually it's the same one
    // and the page carries on, its terminal and run attached again. The
    // connection is checked when the app comes back and every 30 s.

    private func watch(_ watched: SSHSession) {
        watched.onLost = { [weak self] in
            Task { @MainActor in self?.lost(watched) }
        }
        heartbeat?.cancel()
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 30_000_000_000)
                await self?.checkRemote(patient: true)
            }
        }
    }

    // patient (the regular check): reconnect only after two misses in a row,
    // so one slow moment on a slow network isn't taken for a lost connection.
    // Back from the background, one miss is enough.
    private var missedChecks = 0
    func checkRemote(patient: Bool = false) async {
        guard let session, reconnectTask == nil else { return }
        if await session.ping() {
            missedChecks = 0
            return
        }
        guard self.session === session, reconnectTask == nil else { return }
        missedChecks += 1
        if patient && missedChecks < 2 { return }
        missedChecks = 0
        reconnect(session)
    }

    private func lost(_ old: SSHSession) {
        guard session === old else { return }
        reconnect(old)
    }

    private func reconnect(_ old: SSHSession) {
        guard reconnectTask == nil else { return }
        guard let auth = old.auth else { return giveUp(old) }
        reconnecting = "Reconnecting to \(old.server.label)…"
        Self.testLog("connection lost; reconnecting")
        reconnectTask = Task { [weak self] in
            let delays: [Double] = [1, 2, 5, 10, 20, 30]
            let started = Date()
            var attempt = 0
            while Date().timeIntervalSince(started) < 600 {
                try? await Task.sleep(nanoseconds: UInt64(delays[min(attempt, delays.count - 1)] * 1_000_000_000))
                attempt += 1
                guard let self, !Task.isCancelled, self.session === old else { return }
                do {
                    // The same server: its host key must be the one seen before (nobody is asked).
                    let next = try await SSHSession.connect(
                        server: old.server, auth: auth, known: KnownHosts(),
                        confirm: { _ in false }, progress: { _ in }
                    )
                    guard self.session === old, !Task.isCancelled else {
                        next.close()
                        return
                    }
                    self.resume(old, with: next)
                    return
                } catch let failure as SSHFailure where failure.final {
                    break
                } catch {
                    continue
                }
            }
            guard let self, self.session === old else { return }
            self.reconnectTask = nil
            self.giveUp(old)
        }
    }

    private func resume(_ old: SSHSession, with next: SSHSession) {
        reconnectTask = nil
        reconnecting = nil
        let same = next.remotePort == old.remotePort && next.token == old.token
        Self.testLog("reconnected (\(same ? "the same" : "a new") Tandem on the server)")
        old.close()
        session = next
        server?.remote = next
        watch(next)
        if !same { reloadToken += 1 } // a new Tandem there: the page starts again
    }

    private func giveUp(_ old: SSHSession) {
        reconnecting = nil
        lostMessage = "The connection to \(old.server.label) closed and couldn't be restored. Tandem is back on this iPad's projects; connect again from ⋯ when the server is reachable."
        disconnect(stop: false)
    }

    private func cancelReconnect() {
        reconnectTask?.cancel()
        reconnectTask = nil
        reconnecting = nil
    }

    // stop: Tandem on the server stops too (it would otherwise wait for the app to come back).
    func disconnect(stop: Bool = true) {
        cancelReconnect()
        heartbeat?.cancel()
        heartbeat = nil
        guard let session else { return }
        server?.remote = nil
        self.session = nil
        if stop {
            Task {
                await session.stopServer()
                session.close()
            }
        } else {
            session.close()
        }
        reloadToken += 1
    }

    func ensureRunning() {
        if let server, server.isRunning { return }
        do {
            let store = try ProjectStore()
            let server = try LocalServer(store: store, ai: AISettingsStore(), selftest: ProcessInfo.processInfo.environment["TANDEM_SELFTEST"] == "1")
            try server.start()
            self.server = server
            self.url = URL(string: "http://127.0.0.1:\(server.port)/")
            self.error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
