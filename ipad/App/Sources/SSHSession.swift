import Citadel
import Crypto
import Foundation
import NIOCore
import NIOSSH

// Tandem on an SSH server, from the iPad (the same as the desktop app's
// desktop/ssh/session.js): sign in with a password or a private key, check
// the server's host key (confirmed the first time, refused if it changes),
// install Tandem's runtime on the server the first time (the bundled
// runtime/remote/bootstrap.sh and the runtime, sent through shell commands,
// so the server needs no SFTP), start it for one folder, and
// open tunnels to it for LocalServer, which shows the app's own UI and passes
// the API and WebSocket through. The runtime on the server listens on its
// 127.0.0.1 only and stops when this connection closes.

struct SSHServer: Codable, Identifiable, Equatable {
    var host: String
    var port: Int
    var username: String
    var folder: String
    var auth: String // "password" or "key"

    var id: String { "\(username)@\(host.lowercased()):\(port)" }
    var label: String { "\(username)@\(host)\(port == 22 ? "" : ":\(port)")" }
}

enum SSHAuthInput {
    case password(String)
    case key(text: String, passphrase: String?)
}

struct SSHFailure: LocalizedError {
    // Not worth trying again (the server's identity changed or wasn't confirmed).
    // (Declared first: SSHFailure(final: true, message: …), and SSHFailure(message: …).)
    var final = false
    let message: String
    var errorDescription: String? { message }
}

struct HostKeyInfo: Identifiable {
    let host: String
    let port: Int
    let type: String
    let fingerprint: String
    var id: String { fingerprint }
}

// Servers' host keys seen before (like known_hosts), in Application Support.
final class KnownHosts {
    private let file: URL

    init() {
        let dir = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        file = dir.appendingPathComponent("ssh-known-hosts.json")
    }

    private func read() -> [String: [String: String]] {
        guard let data = try? Data(contentsOf: file),
              let all = try? JSONSerialization.jsonObject(with: data) as? [String: [String: String]] else { return [:] }
        return all
    }

    private func key(_ host: String, _ port: Int) -> String { "\(host.lowercased()):\(port)" }

    func lookup(_ host: String, _ port: Int) -> String? { read()[key(host, port)]?["fingerprint"] }

    func remember(_ info: HostKeyInfo) {
        var all = read()
        all[key(info.host, info.port)] = ["type": info.type, "fingerprint": info.fingerprint]
        if let data = try? JSONSerialization.data(withJSONObject: all) { try? data.write(to: file, options: .atomic) }
    }

    func forget(_ host: String, _ port: Int) {
        var all = read()
        all.removeValue(forKey: key(host, port))
        if let data = try? JSONSerialization.data(withJSONObject: all) { try? data.write(to: file, options: .atomic) }
    }
}

// SHA256:<base64>, as OpenSSH shows a host key.
func sshFingerprint(_ key: NIOSSHPublicKey) -> (type: String, fingerprint: String) {
    let text = String(openSSHPublicKey: key)
    let parts = text.split(separator: " ")
    let type = parts.first.map(String.init) ?? "unknown"
    let blob = parts.count > 1 ? (Data(base64Encoded: String(parts[1])) ?? Data()) : Data()
    let digest = Data(SHA256.hash(data: blob)).base64EncodedString().replacingOccurrences(of: "=", with: "")
    return (type, "SHA256:\(digest)")
}

final class HostKeyCheck: NIOSSHClientServerAuthenticationDelegate, @unchecked Sendable {
    let host: String
    let port: Int
    let known: KnownHosts
    let confirm: (HostKeyInfo) async -> Bool
    var refusal: SSHFailure?
    // The question about a new server's key, while it is asked: a sign-in that
    // ran out of time meanwhile waits for the answer before trying again.
    var answer: Task<Bool, Never>?

    init(host: String, port: Int, known: KnownHosts, confirm: @escaping (HostKeyInfo) async -> Bool) {
        self.host = host
        self.port = port
        self.known = known
        self.confirm = confirm
    }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        let (type, fingerprint) = sshFingerprint(hostKey)
        let info = HostKeyInfo(host: host, port: port, type: type, fingerprint: fingerprint)
        if let previous = known.lookup(host, port) {
            if previous == fingerprint { return validationCompletePromise.succeed(()) }
            refusal = SSHFailure(final: true, message: "The server's identity changed. \(host) now shows the key \(fingerprint), not the \(previous) Tandem saw before. That can mean someone is intercepting the connection. Tandem didn't connect. If the server was reinstalled, ask its admin to confirm the new key, then forget the server in Tandem and connect again.")
            return validationCompletePromise.fail(refusal!)
        }
        let known = known
        let confirm = confirm
        let asking = Task { () -> Bool in
            let yes = await confirm(info)
            if yes { known.remember(info) }
            return yes
        }
        answer = asking
        Task {
            if await asking.value {
                validationCompletePromise.succeed(())
            } else {
                refusal = SSHFailure(final: true, message: "Not connected: the server's identity wasn't confirmed.")
                validationCompletePromise.fail(refusal!)
            }
        }
    }
}

// Resumes a continuation exactly once.
private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

// One tunnel to the runtime on the server (an HTTP request or the WebSocket).
final class SSHTunnel {
    private let channel: Channel

    init(channel: Channel) { self.channel = channel }

    func write(_ data: Data) {
        channel.writeAndFlush(NIOAny(ByteBuffer(bytes: data)), promise: nil)
    }

    func close() { channel.close(promise: nil) }
}

private final class TunnelInbound: ChannelInboundHandler {
    typealias InboundIn = ByteBuffer
    let onData: (Data) -> Void
    let onClose: () -> Void

    init(onData: @escaping (Data) -> Void, onClose: @escaping () -> Void) {
        self.onData = onData
        self.onClose = onClose
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let buffer = unwrapInboundIn(data)
        onData(Data(buffer.readableBytesView))
    }

    func channelInactive(context: ChannelHandlerContext) {
        onClose()
        context.fireChannelInactive()
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        context.close(promise: nil)
    }
}

final class SSHSession: @unchecked Sendable {
    let server: SSHServer
    let remotePort: Int
    let token: String
    private let client: SSHClient
    private var serveTask: Task<Void, Never>?
    private var closed = false
    var onLost: (() -> Void)?
    // How it signed in, kept in memory only, to reconnect after the
    // connection drops (the iPad put away, a network that changed).
    var auth: SSHAuthInput?

    private init(server: SSHServer, client: SSHClient, remotePort: Int, token: String) {
        self.server = server
        self.client = client
        self.remotePort = remotePort
        self.token = token
    }

    // The files Tandem installs on servers, bundled with the app.
    private struct RemoteFiles {
        let bootstrap: Data
        let constraints: Data
        let lite: Data
        let wheel: Data
        let wheelName: String
        let id: String
    }

    private static func remoteFiles() throws -> RemoteFiles {
        guard let dir = Bundle.main.url(forResource: "remote", withExtension: nil),
              let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path),
              let wheelName = names.first(where: { $0.hasPrefix("tandem_runtime-") && $0.hasSuffix(".whl") }),
              let bootstrap = try? Data(contentsOf: dir.appendingPathComponent("bootstrap.sh")),
              let constraints = try? Data(contentsOf: dir.appendingPathComponent("constraints.txt")),
              let lite = try? Data(contentsOf: dir.appendingPathComponent("lite.py")),
              let wheel = try? Data(contentsOf: dir.appendingPathComponent(wheelName)) else {
            throw SSHFailure(message: "This copy of Tandem is missing the files it installs on servers.")
        }
        var hash = SHA256()
        hash.update(data: wheel)
        hash.update(data: constraints)
        hash.update(data: bootstrap)
        hash.update(data: lite)
        let id = hash.finalize().map { String(format: "%02x", $0) }.joined().prefix(16)
        return RemoteFiles(bootstrap: bootstrap, constraints: constraints, lite: lite, wheel: wheel, wheelName: wheelName, id: String(id))
    }

    // Keys: SSHKeys.swift (OpenSSH and PEM files; ed25519, ECDSA, RSA with SHA-256).
    private static func authentication(_ auth: SSHAuthInput, username: String) throws -> SSHKeys.Prepared {
        switch auth {
        case .password(let password):
            return SSHKeys.Prepared(method: .passwordBased(username: username, password: password), refusalHint: nil)
        case .key(let text, let passphrase):
            return try SSHKeys.prepare(text: text, passphrase: passphrase, username: username)
        }
    }

    // stdout of a command and whether it exited with 0. timeout: give up (with
    // a message) after that many seconds rather than wait for ever.
    private func run(_ command: String, timeout: Double? = nil, onLine: ((String) -> Void)? = nil) async throws -> (out: String, ok: Bool) {
        guard let timeout else { return try await stream(command, onLine: onLine) }
        let once = Once()
        return try await withCheckedThrowingContinuation { continuation in
            let work = Task {
                do {
                    let result = try await self.stream(command, onLine: onLine)
                    if once.claim() { continuation.resume(returning: result) }
                } catch {
                    if once.claim() { continuation.resume(throwing: error) }
                }
            }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                if once.claim() {
                    work.cancel()
                    continuation.resume(throwing: SSHFailure(message: "The server didn't answer within \(Int(timeout)) seconds."))
                }
            }
        }
    }

    private func stream(_ command: String, onLine: ((String) -> Void)?) async throws -> (out: String, ok: Bool) {
        var out = ""
        var partial = ""
        var ok = true
        do {
            for try await chunk in try await client.executeCommandStream(command) {
                if case .stdout(let buffer) = chunk {
                    let text = String(buffer: buffer)
                    out += text
                    if let onLine {
                        let lines = (partial + text).components(separatedBy: "\n")
                        partial = lines.last ?? ""
                        lines.dropLast().forEach(onLine)
                    }
                }
            }
        } catch is SSHClient.CommandFailed {
            ok = false
        }
        return (out, ok)
    }

    // Writes a file in the home folder on the server through shell commands
    // (not SFTP, which some servers don't offer): base64 in chunks well under
    // the servers' command-length limits, decoded there, then its size checked.
    // path: relative to the home folder, letters, digits and . _ / - only.
    private func upload(_ data: Data, to path: String) async throws {
        let target = "\"$HOME/\(path)\""
        let staged = "\"$HOME/\(path).b64\""
        let text = data.base64EncodedString()
        let chunk = 48 * 1024
        var start = text.startIndex
        var first = true
        repeat {
            let end = text.index(start, offsetBy: chunk, limitedBy: text.endIndex) ?? text.endIndex
            // The base64 alphabet has no quotes, so the chunk is safe inside '…'.
            let written = try await run("printf '%s' '\(text[start..<end])' \(first ? ">" : ">>") \(staged)")
            guard written.ok else { throw SSHFailure(message: "Tandem couldn't write to ~/.tandem on the server (is the disk full?).") }
            first = false
            start = end
        } while start < text.endIndex
        let decoded = try await run("{ base64 -d < \(staged) > \(target) 2>/dev/null || base64 -D < \(staged) > \(target); } && rm -f \(staged) && wc -c < \(target)")
        guard decoded.ok, Int(decoded.out.trimmingCharacters(in: .whitespacesAndNewlines)) == data.count else {
            throw SSHFailure(message: "Tandem couldn't copy its files to the server (\(path.split(separator: "/").last ?? "")).")
        }
    }

    static func connect(server: SSHServer, auth: SSHAuthInput, known: KnownHosts,
                        confirm: @escaping (HostKeyInfo) async -> Bool,
                        progress: @escaping (String) -> Void,
                        fullTools: Bool = false,
                        onClient: @escaping (SSHClient) -> Void = { _ in }) async throws -> SSHSession {
        let files = try remoteFiles()
        progress("Connecting to \(server.label)…")
        let signIn = try authentication(auth, username: server.username)
        // Citadel gives the whole sign-in 10 seconds (ChannelError.connectTimeout),
        // the question about a new server's key included: too short on a slow
        // network (a VPN), or for someone reading the fingerprint. A key once
        // trusted is remembered at once, so connecting again asks nothing and
        // usually gets through: up to 3 tries.
        func open(attempt: Int) async throws -> SSHClient {
            let check = HostKeyCheck(host: server.host, port: server.port, known: known, confirm: confirm)
            do {
                return try await SSHClient.connect(
                    host: server.host,
                    port: server.port,
                    authenticationMethod: signIn.method,
                    hostKeyValidator: .custom(check),
                    reconnect: .never
                )
            } catch let failure as SSHFailure {
                throw failure
            } catch {
                if let refusal = check.refusal { throw refusal }
                let timedOut: Bool = {
                    if let channelError = error as? ChannelError, case .connectTimeout = channelError { return true }
                    return false
                }()
                if timedOut, attempt < 3 {
                    // Still asked about the server's key: its answer first (trusted, it is
                    // remembered, so the next try asks nothing).
                    if let answer = check.answer, !(await answer.value) {
                        throw SSHFailure(final: true, message: "Not connected: the server's identity wasn't confirmed.")
                    }
                    try Task.checkCancellation()
                    progress("Connecting to \(server.label) again…")
                    return try await open(attempt: attempt + 1)
                }
                let text = String(describing: error)
                if text.contains("authentication") || text.contains("Authentication") || text.contains("allAuthenticationOptionsFailed") {
                    throw SSHFailure(message: "The server refused the sign-in. Check the username and the password or key." + (signIn.refusalHint.map { " " + $0 } ?? ""))
                }
                if timedOut {
                    throw SSHFailure(message: "\(server.host) didn't finish signing in, three times (10 seconds each). The network may be very slow: try without a VPN, or again later.")
                }
                throw SSHFailure(message: "Couldn't connect to \(server.host) on port \(server.port) (\(error.localizedDescription)).")
            }
        }
        let client = try await open(attempt: 1)

        // Cancel closes this connection while Tandem is set up on the server.
        onClient(client)
        let session = SSHSession(server: server, client: client, remotePort: 0, token: "")
        do {
            try Task.checkCancellation()
            let running = try await session.start(files: files, fullTools: fullTools, progress: progress)
            running.auth = auth
            return running
        } catch {
            try? await client.close()
            throw error
        }
    }

    // fullTools: install Tandem's full runtime if it isn't there (notebooks, the
    // debugger). Otherwise, unless it's already installed, the server's own
    // python3 runs lite.py (files, the Terminal and Run): nothing is installed.
    private func start(files: RemoteFiles, fullTools: Bool, progress: @escaping (String) -> Void) async throws -> SSHSession {
        let dir = ".tandem/remote/\(files.id)"
        progress("Checking the server…")
        _ = try await run("mkdir -p ~/\(dir)")
        try await upload(files.bootstrap, to: "\(dir)/bootstrap.sh")
        try await upload(files.lite, to: "\(dir)/lite.py")
        let check = try await run("sh ~/\(dir)/bootstrap.sh check \(files.id)", timeout: 60)
        guard let line = check.out.components(separatedBy: "\n").first(where: { $0.hasPrefix("tandem-check ") }) else {
            throw SSHFailure(message: "The server didn't answer as expected. Is it Linux or macOS with a POSIX shell?")
        }
        var facts: [String: String] = [:]
        for pair in line.dropFirst("tandem-check ".count).split(separator: " ") {
            let kv = pair.split(separator: "=", maxSplits: 1).map(String.init)
            if kv.count == 2 { facts[kv[0]] = kv[1] }
        }
        guard ["Linux", "Darwin"].contains(facts["os"] ?? "") else {
            throw SSHFailure(message: "Tandem runs projects on Linux and macOS servers (this one is \(facts["os"] ?? "unknown")).")
        }
        if facts["installed"] != "1" && fullTools {
            progress("Installing Tandem on the server (the first time takes a minute)…")
            try Task.checkCancellation()
            try await upload(files.wheel, to: "\(dir)/\(files.wheelName)")
            try await upload(files.constraints, to: "\(dir)/constraints.txt")
            try Task.checkCancellation()
            // The server says what it's doing every couple of seconds (what's
            // downloaded, how long it has taken), e.g. "Downloading uv (3.2 of 17.2 MB)".
            let install = try await run("sh ~/\(dir)/bootstrap.sh install \(files.id)") { line in
                guard line.hasPrefix("tandem-step ") else { return }
                let step = String(line.dropFirst("tandem-step ".count))
                progress(step.hasSuffix(")") ? step : step + "…")
            }
            let lines = install.out.components(separatedBy: "\n")
            if let problem = lines.first(where: { $0.hasPrefix("tandem-error ") }) {
                throw SSHFailure(message: String(problem.dropFirst("tandem-error ".count)))
            }
            guard lines.contains("tandem-installed") else { throw SSHFailure(message: "Installing Tandem on the server failed.") }
        }
        try Task.checkCancellation()
        progress("Starting Tandem on the server…")
        let (port, token) = try await serve(id: files.id)
        progress("Connected.")
        let running = SSHSession(server: server, client: client, remotePort: port, token: token)
        running.serveTask = serveTask
        serveTask = nil
        client.onDisconnect { [weak running] in
            guard let running, !running.closed else { return }
            running.onLost?()
        }
        return running
    }

    // Starts the runtime on the server; it runs while this connection is open.
    private func serve(id: String) async throws -> (Int, String) {
        let folder = Data(server.folder.isEmpty ? "~".utf8 : server.folder.utf8).base64EncodedString()
        let stream = try await client.executeCommandStream("sh ~/.tandem/remote/\(id)/bootstrap.sh serve \(id) \(folder)")
        return try await withCheckedThrowingContinuation { continuation in
            let once = Once()
            // As on desktop: a runtime that doesn't start says so instead of waiting.
            Task {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                if once.claim() {
                    continuation.resume(throwing: SSHFailure(message: "Tandem didn't start on the server within 60 seconds."))
                }
            }
            serveTask = Task {
                var out = ""
                do {
                    for try await chunk in stream {
                        guard case .stdout(let buffer) = chunk else { continue }
                        out += String(buffer: buffer)
                        if let problem = out.components(separatedBy: "\n").first(where: { $0.hasPrefix("tandem-error ") }), once.claim() {
                            continuation.resume(throwing: SSHFailure(message: String(problem.dropFirst("tandem-error ".count))))
                        }
                        if !once.done,
                           let url = out.range(of: #"http://127\.0\.0\.1:(\d+)/"#, options: .regularExpression),
                           let tokenLine = out.components(separatedBy: "\n").first(where: { $0.hasPrefix("token=") && $0.count > 10 }) {
                            let portText = out[url].replacingOccurrences(of: "http://127.0.0.1:", with: "").replacingOccurrences(of: "/", with: "")
                            if let port = Int(portText), once.claim() {
                                continuation.resume(returning: (port, String(tokenLine.dropFirst("token=".count)).trimmingCharacters(in: .whitespacesAndNewlines)))
                            }
                        }
                    }
                } catch {}
                if once.claim() {
                    continuation.resume(throwing: SSHFailure(message: "Tandem stopped on the server before it was ready."))
                }
            }
        }
    }

    // Whether the connection still works: a channel to Tandem on the server
    // opens (one round trip; no shell, so a slow ~/.bashrc doesn't count), within `timeout`.
    func ping(timeout: Double = 15) async -> Bool {
        guard !closed else { return false }
        let once = Once()
        return await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            Task {
                do {
                    let tunnel = try await self.tunnel(onData: { _ in }, onClose: {})
                    tunnel.close()
                    if once.claim() { continuation.resume(returning: true) }
                } catch {
                    if once.claim() { continuation.resume(returning: false) }
                }
            }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
                if once.claim() { continuation.resume(returning: false) }
            }
        }
    }

    // The app disconnects on purpose: Tandem on the server stops now, rather
    // than wait for the app to come back (the full runtime stops anyway when
    // the connection closes).
    func stopServer() async {
        guard !closed else { return }
        let request = "POST /api/session/stop HTTP/1.1\r\nHost: 127.0.0.1:\(remotePort)\r\nx-tandem-token: \(token)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        let once = Once()
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            Task {
                do {
                    let tunnel = try await self.tunnel(onData: { _ in }, onClose: { if once.claim() { continuation.resume() } })
                    tunnel.write(Data(request.utf8))
                } catch {
                    if once.claim() { continuation.resume() }
                }
            }
            Task {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                if once.claim() { continuation.resume() }
            }
        }
    }

    func tunnel(onData: @escaping (Data) -> Void, onClose: @escaping () -> Void) async throws -> SSHTunnel {
        let channel = try await client.createDirectTCPIPChannel(
            using: SSHChannelType.DirectTCPIP(
                targetHost: "127.0.0.1",
                targetPort: remotePort,
                originatorAddress: try SocketAddress(ipAddress: "127.0.0.1", port: 0)
            )
        ) { channel in
            channel.pipeline.addHandler(TunnelInbound(onData: onData, onClose: onClose))
        }
        return SSHTunnel(channel: channel)
    }

    func close() {
        guard !closed else { return }
        closed = true
        serveTask?.cancel()
        let client = client
        Task { try? await client.close() } // the runtime on the server stops with the connection
    }
}
