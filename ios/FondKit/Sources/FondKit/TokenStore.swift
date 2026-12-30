import Foundation
import Security
import Synchronization

/// Where the session token lives.
public protocol TokenStore: Sendable {
    func read() -> String?
    /// nil removes it.
    func write(_ token: String?) throws
}

/// The Keychain, on this phone only: not in backups, and not on the person's other devices.
public struct KeychainTokenStore: TokenStore {
    struct Failed: Error { let status: OSStatus }

    private var query: [CFString: Any] { [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: "token"] }

    private let service: String

    /// - Parameter service: another name keeps another session next to the first.
    public init(service: String = "fond.session") { self.service = service }

    public func read() -> String? {
        var found: CFTypeRef?
        guard SecItemCopyMatching(query.merging([kSecReturnData: true]) { $1 } as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    public func write(_ token: String?) throws {
        let removed = SecItemDelete(query as CFDictionary)
        guard removed == errSecSuccess || removed == errSecItemNotFound else { throw Failed(status: removed) }
        guard let token else { return }
        let item: [CFString: Any] = [kSecValueData: Data(token.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        let added = SecItemAdd(query.merging(item) { $1 } as CFDictionary, nil)
        guard added == errSecSuccess else { throw Failed(status: added) }
    }
}

/// For tests and previews.
public final class MemoryTokenStore: TokenStore {
    private let token: Mutex<String?>

    public init(_ token: String? = nil) { self.token = Mutex(token) }
    public func read() -> String? { token.withLock { $0 } }
    public func write(_ new: String?) { token.withLock { $0 = new } }
}
