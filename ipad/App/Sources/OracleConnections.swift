import Foundation

// Oracle connections for the SQL workspace (src/sql/oracle.js): the app keeps
// them in the Keychain with their passwords (apart from /api/secure, which
// can't read them) and sends the page's SQL to the database's ORDS
// REST-Enabled SQL address. The page gets the connections without their
// passwords, and ORDS's answers.
//
// Requests go only to the address saved with the connection: https, or http
// on this iPad (127.0.0.1 / localhost).
final class OracleConnections {
    struct Connection: Codable {
        var id: String
        var name: String
        var url: String
        var user: String
        var password: String
    }

    private let store = SecureStore(service: "app.tandem.oracle", file: "oracle-values.json")
    private static let key = "connections"
    private static let testSQL = Data(#"{"statementText":"SELECT USER FROM dual","limit":1}"#.utf8)
    private let lock = NSLock()

    func all() -> [Connection] {
        guard let text = try? store.get(Self.key), let list = try? JSONDecoder().decode([Connection].self, from: Data(text.utf8)) else { return [] }
        return list
    }

    private func keep(_ list: [Connection]) throws {
        if list.isEmpty { return try store.set(Self.key, nil) }
        try store.set(Self.key, String(decoding: try JSONEncoder().encode(list), as: UTF8.self))
    }

    static func visible(_ c: Connection) -> [String: Any] { ["id": c.id, "name": c.name, "url": c.url, "user": c.user] }

    func list() -> [[String: Any]] { all().map(Self.visible) }

    static func check(url text: String) throws -> URL {
        guard let url = URL(string: text), let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else {
            throw APIError(status: 400, message: "That isn't a web address.")
        }
        let local = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host)
        guard scheme == "https" || (scheme == "http" && local) else { throw APIError(status: 400, message: "Use the https:// address.") }
        guard url.path.hasSuffix("/_/sql"), url.query == nil, url.fragment == nil, url.user == nil, url.password == nil else {
            throw APIError(status: 400, message: "That isn't a REST-Enabled SQL address (…/ords/<user>/_/sql).")
        }
        return url
    }

    private static func field(_ value: Any?, max: Int) throws -> String {
        let text = (value as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty || text.count > max { throw APIError(status: 400, message: "A field is empty or too long.") }
        return text
    }

    private func post(_ c: Connection, body: Data, timeout: TimeInterval, done: @escaping (Result<(Int, String), APIError>) -> Void) {
        guard let url = URL(string: c.url) else { return done(.failure(APIError(status: 400, message: "That isn't a web address."))) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("Basic " + Data("\(c.user):\(c.password)".utf8).base64EncodedString(), forHTTPHeaderField: "Authorization")
        URLSession.shared.dataTask(with: request) { data, response, err in
            guard let http = response as? HTTPURLResponse else {
                let why = err?.localizedDescription ?? "no answer"
                return done(.failure(APIError(status: 502, message: "Couldn't reach \(url.host ?? "the database") (\(why)).")))
            }
            let text = String(decoding: data ?? Data(), as: UTF8.self)
            if text.utf8.count > 32 * 1024 * 1024 { return done(.failure(APIError(status: 502, message: "Oracle's answer is too large: ask for fewer rows."))) }
            done(.success((http.statusCode, text)))
        }.resume()
    }

    /// Tries the connection; keeps it only when Oracle lets the user in.
    func save(_ fields: [String: Any], reply: @escaping (Result<[String: Any], APIError>) -> Void) {
        let connection: Connection
        do {
            let list = all()
            let id = fields["id"] as? String
            let old = id.flatMap { id in list.first { $0.id == id } }
            if id != nil && old == nil { throw APIError(status: 404, message: "That connection isn't on this iPad any more.") }
            let password = (fields["password"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? old?.password ?? ""
            if password.isEmpty { throw APIError(status: 400, message: "Enter the password.") }
            if password.count > 1024 { throw APIError(status: 400, message: "That password is too long.") }
            connection = Connection(id: old?.id ?? UUID().uuidString.lowercased(), name: try Self.field(fields["name"], max: 200),
                                    url: try Self.check(url: try Self.field(fields["url"], max: 2048)).absoluteString,
                                    user: try Self.field(fields["user"], max: 128), password: password)
        } catch let e as APIError {
            return reply(.failure(e))
        } catch {
            return reply(.failure(APIError(status: 400, message: error.localizedDescription)))
        }
        post(connection, body: Self.testSQL, timeout: 30) { result in
            switch result {
            case .failure(let e): reply(.failure(e))
            case .success(let (status, text)):
                let items = (try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])?["items"] as? [Any]
                guard status == 200, items != nil else { return reply(.success(["ok": false, "status": status, "text": String(text.prefix(4000))])) }
                do {
                    self.lock.lock()
                    defer { self.lock.unlock() }
                    try self.keep(self.all().filter { $0.id != connection.id } + [connection])
                    reply(.success(["ok": true, "connection": Self.visible(connection), "status": status, "text": text]))
                } catch let e as APIError {
                    reply(.failure(e))
                } catch {
                    reply(.failure(APIError(status: 500, message: error.localizedDescription)))
                }
            }
        }
    }

    func remove(_ id: String) throws {
        lock.lock()
        defer { lock.unlock() }
        try keep(all().filter { $0.id != id })
    }

    func run(_ id: String, body: String, reply: @escaping (Result<[String: Any], APIError>) -> Void) {
        guard let connection = all().first(where: { $0.id == id }) else {
            return reply(.failure(APIError(status: 404, message: "That Oracle connection isn't on this iPad any more.")))
        }
        if body.utf8.count > 4 * 1024 * 1024 { return reply(.failure(APIError(status: 400, message: "That SQL is too long."))) }
        post(connection, body: Data(body.utf8), timeout: 300) { result in
            switch result {
            case .failure(let e): reply(.failure(e))
            case .success(let (status, text)): reply(.success(["status": status, "text": text]))
            }
        }
    }
}
