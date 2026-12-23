import Foundation
import Security
import XCTest
@testable import HumKit

private final class MockProtocolState: @unchecked Sendable {
    typealias RequestHandler = @Sendable (URLRequest) throws -> (HTTPURLResponse, Data)

    static let shared = MockProtocolState()

    private let lock = NSLock()
    private var handler: RequestHandler?
    private var capturedRequests: [URLRequest] = []

    func reset(handler: RequestHandler?) {
        lock.lock()
        defer { lock.unlock() }
        self.handler = handler
        self.capturedRequests = []
    }

    func recordAndFetchHandler(for request: URLRequest) -> RequestHandler? {
        lock.lock()
        defer { lock.unlock() }
        capturedRequests.append(request)
        return handler
    }

    func recordedRequests() -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return capturedRequests
    }
}

private final class MockURLProtocol: URLProtocol {
    static func reset(handler: MockProtocolState.RequestHandler?) {
        MockProtocolState.shared.reset(handler: handler)
    }

    static func recordedRequests() -> [URLRequest] {
        MockProtocolState.shared.recordedRequests()
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let currentHandler = MockProtocolState.shared.recordAndFetchHandler(for: request) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }

        do {
            let (response, data) = try currentHandler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private actor FlagBox {
    private(set) var triggered = false

    func mark() {
        triggered = true
    }
}

final class SessionStoreAndAuthTests: XCTestCase {
    private var session: URLSession!
    private var baseURL: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockURLProtocol.self]
        session = URLSession(configuration: config)
        baseURL = try ServerURLValidator.normalize("https://gavins-pc.tail892ada.ts.net:4173")
        MockURLProtocol.reset(handler: nil)
    }

    override func tearDownWithError() throws {
        MockURLProtocol.reset(handler: nil)
        session.invalidateAndCancel()
        try super.tearDownWithError()
    }

    func testKeychainSessionStoreSecurityAttributes() {
        let store = KeychainSessionStore()
        let writeAttrs = store.buildWriteAttributes(data: Data("{}".utf8))

        XCTAssertEqual(writeAttrs[kSecClass as String] as? String, kSecClassGenericPassword as String)
        XCTAssertEqual(writeAttrs[kSecAttrService as String] as? String, KeychainSessionStore.defaultService)
        XCTAssertEqual(writeAttrs[kSecAttrAccount as String] as? String, KeychainSessionStore.defaultAccount)
        XCTAssertEqual(
            writeAttrs[kSecAttrAccessible as String] as? String,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String
        )
    }

    func testInMemorySessionStoreRoundTrip() throws {
        let profile = try JSONDecoder().decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        ).profile
        let stored = StoredAccountSession(
            serverURL: baseURL,
            bearerToken: "tok-123",
            profile: profile
        )

        let store = InMemorySessionStore()
        XCTAssertNil(try store.load())

        try store.save(stored)
        XCTAssertEqual(try store.load(), stored)

        try store.clear()
        XCTAssertNil(try store.load())
    }

    func testLoginRequestsBearerTokenAndAttachesAuthorizationHeader() async throws {
        MockURLProtocol.reset { request in
            let url = request.url!
            if url.path == "/api/auth/login" {
                let response = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: nil,
                    headerFields: ["Content-Type": "application/json"]
                )!
                return (response, Data(ContractFixtures.authSessionResponseJSON.utf8))
            }
            if url.path == "/api/settings" {
                let response = HTTPURLResponse(
                    url: url,
                    statusCode: 200,
                    httpVersion: nil,
                    headerFields: ["Content-Type": "application/json"]
                )!
                return (response, Data(ContractFixtures.librarySettingsStatusJSON.utf8))
            }
            XCTFail("Unexpected path: \(url.path)")
            throw URLError(.badURL)
        }

        let client = HumAPIClient(baseURL: baseURL, urlSession: session)
        let loginResponse = try await client.login(
            LoginInput(username: "alex", password: "correct-horse-battery", deviceLabel: "iPhone Air")
        )
        XCTAssertEqual(loginResponse.token, "hum_opaque_bearer_token_32bytes_hex")

        let settings = try await client.getSettings()
        XCTAssertTrue(settings.hideLiveRecordings)

        let requests = MockURLProtocol.recordedRequests()
        XCTAssertEqual(requests.count, 2)
        XCTAssertFalse(requests[0].httpShouldHandleCookies)
        XCTAssertNil(requests[0].value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(
            requests[1].value(forHTTPHeaderField: "Authorization"),
            "Bearer hum_opaque_bearer_token_32bytes_hex"
        )

        let headers = await client.authorizedHTTPHeaders()
        XCTAssertEqual(headers["Authorization"], "Bearer hum_opaque_bearer_token_32bytes_hex")
    }

    func test401OnProtectedEndpointWipesSessionAndNotifiesHandler() async throws {
        let profile = try JSONDecoder().decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        ).profile
        let store = InMemorySessionStore(
            initialSession: StoredAccountSession(
                serverURL: baseURL,
                bearerToken: "revoked-token",
                profile: profile
            )
        )
        let revokedFlag = FlagBox()

        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 401,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            let body = #"{"error":{"code":"UNAUTHORIZED","message":"Session has been revoked"}}"#
            return (response, Data(body.utf8))
        }

        let client = HumAPIClient(
            baseURL: baseURL,
            bearerToken: "revoked-token",
            urlSession: session,
            sessionStore: store,
            onSessionRevoked: {
                await revokedFlag.mark()
            }
        )

        do {
            _ = try await client.getHomeFeed()
            XCTFail("Expected .sessionRevoked error")
        } catch let error as HumAPIError {
            guard case .sessionRevoked = error else {
                return XCTFail("Expected .sessionRevoked, got \(error)")
            }
            XCTAssertTrue(error.requiresReauthentication)
            XCTAssertFalse(error.isOfflineOrTransient)
        }

        XCTAssertNil(try store.load())
        let remainingToken = await client.currentBearerToken()
        XCTAssertNil(remainingToken)
        let wasNotified = await revokedFlag.triggered
        XCTAssertTrue(wasNotified)
    }

    func test401InvalidCredentialsOnLoginDoesNotTriggerRevocation() async throws {
        let revokedFlag = FlagBox()

        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 401,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            let body = #"{"error":{"code":"INVALID_CREDENTIALS","message":"Invalid username or password"}}"#
            return (response, Data(body.utf8))
        }

        let client = HumAPIClient(
            baseURL: baseURL,
            urlSession: session,
            onSessionRevoked: {
                await revokedFlag.mark()
            }
        )

        do {
            _ = try await client.login(LoginInput(username: "gavin", password: "wrong-password"))
            XCTFail("Expected .invalidCredentials")
        } catch let error as HumAPIError {
            XCTAssertEqual(error, .invalidCredentials(message: "Invalid username or password"))
        }

        let wasNotified = await revokedFlag.triggered
        XCTAssertFalse(wasNotified)
    }

    func test403And429AndOfflinePreserveSession() async throws {
        let profile = try JSONDecoder().decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        ).profile
        let initial = StoredAccountSession(
            serverURL: baseURL,
            bearerToken: "valid-token",
            profile: profile
        )
        let store = InMemorySessionStore(initialSession: initial)

        // 429 Rate Limited with Retry-After
        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 429,
                httpVersion: nil,
                headerFields: [
                    "Content-Type": "application/json",
                    "Retry-After": "45",
                ]
            )!
            let body = #"{"error":{"code":"RATE_LIMITED","message":"Too many login attempts. Try again in 45s."}}"#
            return (response, Data(body.utf8))
        }

        let client = HumAPIClient(
            baseURL: baseURL,
            bearerToken: "valid-token",
            urlSession: session,
            sessionStore: store
        )

        do {
            _ = try await client.listTracks()
            XCTFail("Expected .rateLimited")
        } catch let error as HumAPIError {
            XCTAssertEqual(
                error,
                .rateLimited(
                    retryAfterSeconds: 45,
                    message: "Too many login attempts. Try again in 45s."
                )
            )
        }
        XCTAssertEqual(try store.load(), initial)

        // 403 Forbidden
        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 403,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            let body = #"{"error":{"code":"FORBIDDEN","message":"Admin privileges required"}}"#
            return (response, Data(body.utf8))
        }

        do {
            _ = try await client.listTracks()
            XCTFail("Expected .forbidden")
        } catch let error as HumAPIError {
            XCTAssertEqual(
                error,
                .forbidden(code: "FORBIDDEN", message: "Admin privileges required")
            )
        }
        XCTAssertEqual(try store.load(), initial)

        // Offline URLError must preserve stored Keychain session
        MockURLProtocol.reset { _ in
            throw URLError(.notConnectedToInternet)
        }

        do {
            _ = try await client.getHomeFeed()
            XCTFail("Expected .offline")
        } catch let error as HumAPIError {
            guard case .offline = error else {
                return XCTFail("Expected .offline, got \(error)")
            }
            XCTAssertTrue(error.isOfflineOrTransient)
            XCTAssertFalse(error.requiresReauthentication)
        }
        XCTAssertEqual(try store.load(), initial)
    }

    func testChangePasswordUnauthorizedTriggersSessionRevocationAndOfflineLogoutClearsLocalStore() async throws {
        let profile = try JSONDecoder().decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        ).profile
        let initial = StoredAccountSession(
            serverURL: baseURL,
            bearerToken: "active-token",
            profile: profile
        )
        let store = InMemorySessionStore(initialSession: initial)
        let revokedFlag = FlagBox()

        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 401,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            let body = #"{"error":{"code":"UNAUTHORIZED","message":"Authentication required"}}"#
            return (response, Data(body.utf8))
        }

        let client = HumAPIClient(
            baseURL: baseURL,
            bearerToken: "active-token",
            urlSession: session,
            sessionStore: store,
            onSessionRevoked: {
                await revokedFlag.mark()
            }
        )

        do {
            _ = try await client.changePassword(
                ChangePasswordInput(currentPassword: "old-password", newPassword: "new-password-123")
            )
            XCTFail("Expected .sessionRevoked on 401 UNAUTHORIZED")
        } catch let error as HumAPIError {
            guard case .sessionRevoked = error else {
                return XCTFail("Expected .sessionRevoked, got \(error)")
            }
        }
        XCTAssertNil(try store.load())
        let wasRevoked = await revokedFlag.triggered
        XCTAssertTrue(wasRevoked)

        // Offline logout must still clear local session store and client token.
        try store.save(initial)
        await client.setBearerToken("active-token")
        MockURLProtocol.reset { _ in
            throw URLError(.notConnectedToInternet)
        }
        do {
            _ = try await client.logout()
            XCTFail("Expected .offline on offline logout")
        } catch let error as HumAPIError {
            guard case .offline = error else {
                return XCTFail("Expected .offline, got \(error)")
            }
        }
        XCTAssertNil(try store.load())
        let tokenAfterLogout = await client.currentBearerToken()
        XCTAssertNil(tokenAfterLogout)
    }

    func test403AccountDisabledRevokesActiveSessionButNotUnauthenticatedLogin() async throws {
        let profile = try JSONDecoder().decode(
            AuthSessionResponse.self,
            from: Data(ContractFixtures.authSessionResponseJSON.utf8)
        ).profile
        let initial = StoredAccountSession(
            serverURL: baseURL,
            bearerToken: "active-token-disabled",
            profile: profile
        )
        let store = InMemorySessionStore(initialSession: initial)
        let revokedFlag = FlagBox()

        MockURLProtocol.reset { request in
            let response = HTTPURLResponse(
                url: request.url!,
                statusCode: 403,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            let body = #"{"error":{"code":"ACCOUNT_DISABLED","message":"This account has been disabled"}}"#
            return (response, Data(body.utf8))
        }

        let client = HumAPIClient(
            baseURL: baseURL,
            bearerToken: "active-token-disabled",
            urlSession: session,
            sessionStore: store,
            onSessionRevoked: {
                await revokedFlag.mark()
            }
        )

        do {
            _ = try await client.getHomeFeed()
            XCTFail("Expected .accountDisabled")
        } catch let error as HumAPIError {
            XCTAssertEqual(error, .accountDisabled(message: "This account has been disabled"))
            XCTAssertTrue(error.requiresReauthentication)
        }
        XCTAssertNil(try store.load())
        let remainingToken = await client.currentBearerToken()
        XCTAssertNil(remainingToken)
        let revokedTriggered = await revokedFlag.triggered
        XCTAssertTrue(revokedTriggered)

        // Unauthenticated login receiving 403 ACCOUNT_DISABLED must NOT fire onSessionRevoked.
        let loginRevokedFlag = FlagBox()
        let anonClient = HumAPIClient(
            baseURL: baseURL,
            urlSession: session,
            onSessionRevoked: {
                await loginRevokedFlag.mark()
            }
        )
        do {
            _ = try await anonClient.login(LoginInput(username: "disabled", password: "password123"))
            XCTFail("Expected .accountDisabled")
        } catch let error as HumAPIError {
            XCTAssertEqual(error, .accountDisabled(message: "This account has been disabled"))
        }
        let loginRevoked = await loginRevokedFlag.triggered
        XCTAssertFalse(loginRevoked)
    }
}
