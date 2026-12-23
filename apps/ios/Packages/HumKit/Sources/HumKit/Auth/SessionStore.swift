import Foundation
import Security

/// Errors thrown while persisting or loading the NativeClient AccountSession in Keychain.
public enum SessionStoreError: Error, Equatable, Sendable, LocalizedError {
    case encodingFailed
    case decodingFailed
    case keychainFailure(status: OSStatus)

    public var errorDescription: String? {
        switch self {
        case .encodingFailed:
            return "Could not encode account session for secure storage."
        case .decodingFailed:
            return "Saved account session could not be read. Please sign in again."
        case .keychainFailure:
            return "Could not access secure storage on this device. Please try again."
        }
    }
}

/// Abstraction over persistent AccountSession storage so HumKit tests can run deterministically
/// without OS Keychain entitlements while the iOS app stores tokens strictly in Keychain.
public protocol AccountSessionStore: Sendable {
    func load() throws -> StoredAccountSession?
    func save(_ session: StoredAccountSession) throws
    func clear() throws
}

/// Keychain-backed persistent AccountSession store for NativeClient ("Sign In Once").
/// Uses `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (the device-bound variant of
/// `kSecAttrAccessibleAfterFirstUnlock`) so background audio, offline downloads, and CarPlay
/// cold launches authenticate cleanly while never exporting opaque Bearer tokens into backups.
public final class KeychainSessionStore: AccountSessionStore, @unchecked Sendable {
    public static let defaultService = "com.hum.ios.account-session"
    public static let defaultAccount = "active-account-session"

    public let service: String
    public let account: String
    public let accessibility: CFString

    private let lock = NSLock()
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    public init(
        service: String = KeychainSessionStore.defaultService,
        account: String = KeychainSessionStore.defaultAccount,
        accessibility: CFString = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    ) {
        self.service = service
        self.account = account
        self.accessibility = accessibility
        self.encoder = JSONEncoder()
        self.decoder = JSONDecoder()
    }

    /// Pure helper exposed for deterministic unit testing of Keychain security attributes.
    public func buildBaseQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    /// Pure helper exposed for deterministic unit testing of Keychain write attributes.
    public func buildWriteAttributes(data: Data) -> [String: Any] {
        var query = buildBaseQuery()
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = accessibility
        return query
    }

    public func load() throws -> StoredAccountSession? {
        lock.lock()
        defer { lock.unlock() }

        var query = buildBaseQuery()
        query[kSecReturnData as String] = kCFBooleanTrue
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        switch status {
        case errSecItemNotFound:
            return nil
        case errSecSuccess:
            guard let data = result as? Data else {
                throw SessionStoreError.decodingFailed
            }
            do {
                return try decoder.decode(StoredAccountSession.self, from: data)
            } catch {
                throw SessionStoreError.decodingFailed
            }
        default:
            throw SessionStoreError.keychainFailure(status: status)
        }
    }

    public func save(_ session: StoredAccountSession) throws {
        lock.lock()
        defer { lock.unlock() }

        let encodedData: Data
        do {
            encodedData = try encoder.encode(session)
        } catch {
            throw SessionStoreError.encodingFailed
        }

        // Delete any existing entry first so accessibility attribute upgrades take effect cleanly.
        let deleteStatus = SecItemDelete(buildBaseQuery() as CFDictionary)
        if deleteStatus != errSecSuccess && deleteStatus != errSecItemNotFound {
            throw SessionStoreError.keychainFailure(status: deleteStatus)
        }

        let addStatus = SecItemAdd(buildWriteAttributes(data: encodedData) as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            throw SessionStoreError.keychainFailure(status: addStatus)
        }
    }

    public func clear() throws {
        lock.lock()
        defer { lock.unlock() }

        let status = SecItemDelete(buildBaseQuery() as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SessionStoreError.keychainFailure(status: status)
        }
    }
}

/// Thread-safe in-memory AccountSessionStore used in SwiftPM unit tests and SwiftUI Previews.
public final class InMemorySessionStore: AccountSessionStore, @unchecked Sendable {
    private let lock = NSLock()
    private var storedSession: StoredAccountSession?

    public init(initialSession: StoredAccountSession? = nil) {
        self.storedSession = initialSession
    }

    public func load() throws -> StoredAccountSession? {
        lock.lock()
        defer { lock.unlock() }
        return storedSession
    }

    public func save(_ session: StoredAccountSession) throws {
        lock.lock()
        defer { lock.unlock() }
        storedSession = session
    }

    public func clear() throws {
        lock.lock()
        defer { lock.unlock() }
        storedSession = nil
    }
}
