import Citadel
import Crypto
import _CryptoExtras
import Foundation
import NIOCore
import NIOSSH

// Private keys for signing in to SSH servers from the iPad.
//
// Formats: OpenSSH (-----BEGIN OPENSSH PRIVATE KEY-----, what ssh-keygen
// writes) and PEM (-----BEGIN RSA PRIVATE KEY----- / PRIVATE KEY / EC PRIVATE
// KEY, what cloud consoles such as Alibaba Cloud and Tencent Cloud hand out).
// Types: ed25519, ECDSA (P-256, P-384, P-521) and RSA.
//
// RSA keys sign with SHA-256 (rsa-sha2-256), which every OpenSSH since 7.2
// (2016) accepts: OpenSSH 8.8 and newer refuse the old SHA-1 signatures
// (ssh-rsa), which are all Citadel makes. Only an RSA key with a passphrase
// still signs with SHA-1 (Citadel decrypts it, its numbers stay inside).
// SwiftNIO SSH writes one name for the sign-in algorithm and the key's type,
// so the key's type reads rsa-sha2-256 too; OpenSSH reads that as an RSA key
// (checked against OpenSSH 9.6).

enum SSHKeys {
    struct Prepared {
        let method: SSHAuthenticationMethod
        // Said with a refused sign-in: why this key may be the reason.
        let refusalHint: String?
    }

    static func prepare(text: String, passphrase: String?, username: String) throws -> Prepared {
        if text.contains("PuTTY-User-Key-File") {
            throw SSHFailure(message: "That's a PuTTY key (.ppk). Convert it in PuTTYgen (Conversions → Export OpenSSH key), then use that file.")
        }
        guard let pem = KeyPEM(text) else { throw unreadable }
        let secret = passphrase.flatMap { $0.isEmpty ? nil : Data($0.utf8) }
        switch pem.label {
        case "OPENSSH PRIVATE KEY":
            return try openSSH(pem, secret: secret, username: username)
        case "RSA PRIVATE KEY", "PRIVATE KEY", "EC PRIVATE KEY":
            if pem.encrypted { throw encryptedPEM }
            return try pemKey(pem, username: username)
        case "ENCRYPTED PRIVATE KEY":
            throw encryptedPEM
        default:
            throw unreadable
        }
    }

    static let unreadable = SSHFailure(message: "Tandem couldn't read that private key. It takes ed25519, ECDSA and RSA keys, in OpenSSH format (-----BEGIN OPENSSH PRIVATE KEY-----) or PEM (-----BEGIN RSA PRIVATE KEY-----).")
    static let wrongPassphrase = SSHFailure(message: "Tandem couldn't open that key: check its passphrase.")
    static let encryptedPEM = SSHFailure(message: "This PEM key has a passphrase, which Tandem on iPad can't open. Convert it to OpenSSH format with ssh-keygen -p -f <key> (keeping the passphrase or not), then use it again.")

    // MARK: OpenSSH format

    private static func openSSH(_ pem: KeyPEM, secret: Data?, username: String) throws -> Prepared {
        let key = try OpenSSHKey(pem.body)
        switch key.type {
        case "ssh-ed25519":
            guard let ed = try? Curve25519.Signing.PrivateKey(sshEd25519: pem.canonical, decryptionKey: secret) else {
                throw key.encrypted ? wrongPassphrase : unreadable
            }
            return Prepared(method: .ed25519(username: username, privateKey: ed), refusalHint: nil)

        case "ssh-rsa":
            if !key.encrypted, let rsa = try key.rsa() {
                return Prepared(method: .custom(OneKey(username: username, key: NIOSSHPrivateKey(custom: rsa))), refusalHint: nil)
            }
            // With a passphrase: Citadel decrypts it, and signs with SHA-1 (ssh-rsa) only.
            guard let sha1 = try? Insecure.RSA.PrivateKey(sshRsa: pem.canonical, decryptionKey: secret) else {
                throw key.encrypted ? wrongPassphrase : unreadable
            }
            return Prepared(
                method: .rsa(username: username, privateKey: sha1),
                refusalHint: "On iPad, an RSA key with a passphrase can only sign with SHA-1, which newer servers refuse. Remove its passphrase (ssh-keygen -p -f <key>) or use an ed25519 key."
            )

        case "ecdsa-sha2-nistp256", "ecdsa-sha2-nistp384", "ecdsa-sha2-nistp521":
            guard !key.encrypted else {
                throw SSHFailure(message: "Tandem on iPad can't open ECDSA keys that have a passphrase. Remove it (ssh-keygen -p -f <key>) or use an ed25519 key.")
            }
            let d = try key.ecdsaScalar()
            switch key.type {
            case "ecdsa-sha2-nistp256":
                return Prepared(method: .p256(username: username, privateKey: try P256.Signing.PrivateKey(rawRepresentation: d.leftPadded(to: 32))), refusalHint: nil)
            case "ecdsa-sha2-nistp384":
                return Prepared(method: .p384(username: username, privateKey: try P384.Signing.PrivateKey(rawRepresentation: d.leftPadded(to: 48))), refusalHint: nil)
            default:
                return Prepared(method: .p521(username: username, privateKey: try P521.Signing.PrivateKey(rawRepresentation: d.leftPadded(to: 66))), refusalHint: nil)
            }

        default:
            throw SSHFailure(message: "Tandem on iPad can't use \(key.type) keys. It takes ed25519, ECDSA and RSA keys.")
        }
    }

    // MARK: PEM

    private static func pemKey(_ pem: KeyPEM, username: String) throws -> Prepared {
        let text = pem.canonical
        if pem.label != "EC PRIVATE KEY", let rsa = try? _RSA.Signing.PrivateKey(unsafePEMRepresentation: text) {
            let (n, e) = try RSAPublicDER.numbers(rsa.publicKey.pkcs1DERRepresentation)
            let key = RSASHA256PrivateKey(key: rsa, publicKey: RSASHA256PublicKey(e: e, n: n))
            return Prepared(method: .custom(OneKey(username: username, key: NIOSSHPrivateKey(custom: key))), refusalHint: nil)
        }
        if let key = try? P256.Signing.PrivateKey(pemRepresentation: text) {
            return Prepared(method: .p256(username: username, privateKey: key), refusalHint: nil)
        }
        if let key = try? P384.Signing.PrivateKey(pemRepresentation: text) {
            return Prepared(method: .p384(username: username, privateKey: key), refusalHint: nil)
        }
        if let key = try? P521.Signing.PrivateKey(pemRepresentation: text) {
            return Prepared(method: .p521(username: username, privateKey: key), refusalHint: nil)
        }
        throw unreadable
    }
}

// MARK: - Offering a key of a type Citadel doesn't know

// Citadel asks a custom sign-in once; after that it reports the sign-in failed.
final class OneKey: NIOSSHClientUserAuthenticationDelegate {
    private let username: String
    private var key: NIOSSHPrivateKey?

    init(username: String, key: NIOSSHPrivateKey) {
        self.username = username
        self.key = key
    }

    func nextAuthenticationType(
        availableMethods: NIOSSHAvailableUserAuthenticationMethods,
        nextChallengePromise: EventLoopPromise<NIOSSHUserAuthenticationOffer?>
    ) {
        guard availableMethods.contains(.publicKey), let key else {
            nextChallengePromise.succeed(nil)
            return
        }
        self.key = nil
        nextChallengePromise.succeed(NIOSSHUserAuthenticationOffer(username: username, serviceName: "", offer: .privateKey(.init(privateKey: key))))
    }
}

// MARK: - RSA with SHA-256 (rsa-sha2-256)

struct RSASHA256PublicKey: NIOSSHPublicKeyProtocol {
    static let publicKeyPrefix = "rsa-sha2-256"
    // Big-endian magnitudes.
    let e: Data
    let n: Data

    var rawRepresentation: Data {
        var buffer = ByteBuffer()
        _ = write(to: &buffer)
        return Data(buffer.readableBytesView)
    }

    func isValidSignature<D: DataProtocol>(_ signature: NIOSSHSignatureProtocol, for data: D) -> Bool {
        guard let signature = signature as? RSASHA256Signature,
              let key = try? _RSA.Signing.PublicKey(n: n, e: e) else { return false }
        return key.isValidSignature(
            _RSA.Signing.RSASignature(rawRepresentation: signature.rawRepresentation),
            for: SHA256.hash(data: Data(data)),
            padding: .insecurePKCS1v1_5
        )
    }

    // As ssh-rsa: e, then n (SwiftNIO SSH writes the type name before it).
    func write(to buffer: inout ByteBuffer) -> Int {
        let written = SSHWire.writeMPInt(e, to: &buffer)
        return written + SSHWire.writeMPInt(n, to: &buffer)
    }

    static func read(from buffer: inout ByteBuffer) throws -> RSASHA256PublicKey {
        guard let e = SSHWire.readString(&buffer), let n = SSHWire.readString(&buffer) else { throw SSHKeys.unreadable }
        return RSASHA256PublicKey(e: e.strippingLeadingZeros, n: n.strippingLeadingZeros)
    }
}

struct RSASHA256Signature: NIOSSHSignatureProtocol {
    static let signaturePrefix = "rsa-sha2-256"
    let rawRepresentation: Data

    func write(to buffer: inout ByteBuffer) -> Int {
        SSHWire.writeString(rawRepresentation, to: &buffer)
    }

    static func read(from buffer: inout ByteBuffer) throws -> RSASHA256Signature {
        guard let data = SSHWire.readString(&buffer) else { throw SSHKeys.unreadable }
        return RSASHA256Signature(rawRepresentation: data)
    }
}

final class RSASHA256PrivateKey: NIOSSHPrivateKeyProtocol {
    static let keyPrefix = "rsa-sha2-256"
    private let key: _RSA.Signing.PrivateKey
    private let rsaPublicKey: RSASHA256PublicKey

    init(key: _RSA.Signing.PrivateKey, publicKey: RSASHA256PublicKey) {
        self.key = key
        self.rsaPublicKey = publicKey
    }

    var publicKey: NIOSSHPublicKeyProtocol { rsaPublicKey }

    func signature<D: DataProtocol>(for data: D) throws -> NIOSSHSignatureProtocol {
        let signature = try key.signature(for: SHA256.hash(data: Data(data)), padding: .insecurePKCS1v1_5)
        return RSASHA256Signature(rawRepresentation: signature.rawRepresentation)
    }
}

// MARK: - Reading the key files

// A PEM block, forgiving about what pasting does to it (\r\n, spaces, lines
// joined, dashes turned into en or em dashes).
struct KeyPEM {
    let label: String
    let encrypted: Bool
    let body: Data

    init?(_ text: String) {
        let text = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let dashes = "[-\u{2013}\u{2014}]{2,}"
        guard let begin = try? NSRegularExpression(pattern: "\(dashes)\\s*BEGIN ([A-Z0-9 ]+?)\\s*\(dashes)"),
              let match = begin.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let labelRange = Range(match.range(at: 1), in: text),
              let afterBegin = Range(match.range, in: text)?.upperBound else { return nil }
        let label = String(text[labelRange])
        guard let end = try? NSRegularExpression(pattern: "\(dashes)\\s*END \(NSRegularExpression.escapedPattern(for: label))\\s*\(dashes)"),
              let endMatch = end.firstMatch(in: text, range: NSRange(afterBegin..., in: text)),
              let beforeEnd = Range(endMatch.range, in: text)?.lowerBound else { return nil }
        var encrypted = false
        var base64 = ""
        for line in text[afterBegin..<beforeEnd].components(separatedBy: "\n") {
            if line.contains(":") {  // PEM headers (Proc-Type: 4,ENCRYPTED; DEK-Info: …)
                if line.uppercased().contains("ENCRYPTED") { encrypted = true }
                continue
            }
            base64 += line.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "+" || $0 == "/" || $0 == "=") }
        }
        guard let body = Data(base64Encoded: base64), !body.isEmpty else { return nil }
        self.label = label
        self.encrypted = encrypted
        self.body = body
    }

    // The same key written out cleanly, for the parsers that take text.
    var canonical: String {
        let base64 = body.base64EncodedString(options: [.lineLength64Characters, .endLineWithLineFeed])
        return "-----BEGIN \(label)-----\n\(base64)\n-----END \(label)-----\n"
    }
}

// openssh-key-v1, as ssh-keygen writes it (PROTOCOL.key in OpenSSH).
struct OpenSSHKey {
    let type: String
    let encrypted: Bool
    private let privateSection: Data

    init(_ body: Data) throws {
        var r = SSHReader(body)
        guard r.bytes(15) == Data("openssh-key-v1\0".utf8),
              let cipher = r.string(), r.string() != nil, r.string() != nil,
              let count = r.uint32(), count == 1,
              let publicBlob = r.string(), let privateSection = r.string() else { throw SSHKeys.unreadable }
        var p = SSHReader(publicBlob)
        guard let type = p.string().flatMap({ String(data: $0, encoding: .utf8) }) else { throw SSHKeys.unreadable }
        self.type = type
        self.encrypted = String(data: cipher, encoding: .utf8) != "none"
        self.privateSection = privateSection
    }

    // After the two check numbers and the key's type, unencrypted keys only.
    private func fields() throws -> SSHReader {
        var r = SSHReader(privateSection)
        guard let a = r.uint32(), let b = r.uint32(), a == b, r.string() != nil else { throw SSHKeys.unreadable }
        return r
    }

    // ssh-rsa: n, e, d, iqmp, p, q.
    func rsa() throws -> RSASHA256PrivateKey? {
        var r = try fields()
        guard let n = r.string(), let e = r.string(), let d = r.string(), r.string() != nil,
              let p = r.string(), let q = r.string() else { throw SSHKeys.unreadable }
        let (nn, ee) = (n.strippingLeadingZeros, e.strippingLeadingZeros)
        guard let key = try? _RSA.Signing.PrivateKey(
            n: nn, e: ee, d: d.strippingLeadingZeros, p: p.strippingLeadingZeros, q: q.strippingLeadingZeros
        ) else { return nil }
        return RSASHA256PrivateKey(key: key, publicKey: RSASHA256PublicKey(e: ee, n: nn))
    }

    // ecdsa-sha2-*: the curve's name, the public point, then the private scalar d.
    func ecdsaScalar() throws -> Data {
        var r = try fields()
        guard r.string() != nil, r.string() != nil, let d = r.string() else { throw SSHKeys.unreadable }
        return d.strippingLeadingZeros
    }
}

// RSAPublicKey ::= SEQUENCE { n INTEGER, e INTEGER } (PKCS #1, DER).
enum RSAPublicDER {
    static func numbers(_ der: Data) throws -> (n: Data, e: Data) {
        var r = Array(der)[...]
        guard let sequence = element(&r, tag: 0x30) else { throw SSHKeys.unreadable }
        var inner = sequence
        guard let n = element(&inner, tag: 0x02), let e = element(&inner, tag: 0x02) else { throw SSHKeys.unreadable }
        return (Data(n).strippingLeadingZeros, Data(e).strippingLeadingZeros)
    }

    private static func element(_ r: inout ArraySlice<UInt8>, tag: UInt8) -> ArraySlice<UInt8>? {
        guard r.count >= 2, r.first == tag else { return nil }
        r = r.dropFirst()
        var length = Int(r.removeFirst())
        if length & 0x80 != 0 {
            let bytes = length & 0x7F
            guard bytes > 0, bytes <= 4, r.count >= bytes else { return nil }
            length = r.prefix(bytes).reduce(0) { $0 << 8 | Int($1) }
            r = r.dropFirst(bytes)
        }
        guard r.count >= length else { return nil }
        let value = r.prefix(length)
        r = r.dropFirst(length)
        return value
    }
}

// SSH wire encoding (RFC 4251): uint32, string, mpint.
struct SSHReader {
    private let data: Data
    private var index: Int

    init(_ data: Data) {
        self.data = Data(data)
        self.index = 0
    }

    mutating func bytes(_ count: Int) -> Data? {
        guard count >= 0, index + count <= data.count else { return nil }
        defer { index += count }
        return data.subdata(in: index..<(index + count))
    }

    mutating func uint32() -> UInt32? {
        bytes(4).map { $0.reduce(0) { $0 << 8 | UInt32($1) } }
    }

    mutating func string() -> Data? {
        guard let length = uint32() else { return nil }
        return bytes(Int(length))
    }
}

enum SSHWire {
    static func writeString(_ data: Data, to buffer: inout ByteBuffer) -> Int {
        let length = buffer.writeInteger(UInt32(data.count))
        return length + buffer.writeBytes(data)
    }

    // A non-negative mpint: no leading zeros, and a zero byte first if the top bit is set.
    static func writeMPInt(_ magnitude: Data, to buffer: inout ByteBuffer) -> Int {
        var bytes = magnitude.strippingLeadingZeros
        if let first = bytes.first, first & 0x80 != 0 { bytes.insert(0, at: 0) }
        return writeString(bytes, to: &buffer)
    }

    static func readString(_ buffer: inout ByteBuffer) -> Data? {
        guard let length = buffer.readInteger(as: UInt32.self), let bytes = buffer.readBytes(length: Int(length)) else { return nil }
        return Data(bytes)
    }
}

extension Data {
    var strippingLeadingZeros: Data {
        Data(drop(while: { $0 == 0 }))
    }

    func leftPadded(to size: Int) -> Data {
        count >= size ? self : Data(repeating: 0, count: size - count) + self
    }
}
