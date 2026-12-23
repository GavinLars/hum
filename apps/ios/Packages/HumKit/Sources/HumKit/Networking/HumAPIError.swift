import Foundation

/// Wire-format error envelope emitted by `apps/server/src/errors.ts`.
public struct APIErrorEnvelope: Codable, Equatable, Sendable {
    public struct Detail: Codable, Equatable, Sendable {
        public let code: String
        public let message: String

        public init(code: String, message: String) {
            self.code = code
            self.message = message
        }
    }

    public let error: Detail

    public init(error: Detail) {
        self.error = error
    }
}

/// Strict error classification for `HumAPIClient`.
/// Distinguishes permanent auth revocation (`sessionRevoked`) from invalid login credentials,
/// forbidden/disabled states, rate limits, offline/transient transport errors, and server errors
/// so callers never mistakenly wipe a valid Keychain session when the user enters a dead zone.
public enum HumAPIError: Error, Equatable, Sendable, LocalizedError {
    case invalidServerURL(String)
    case missingSessionToken
    case sessionRevoked(message: String)
    case invalidCredentials(message: String)
    case invalidInviteCode(message: String)
    case accountDisabled(message: String)
    case forbidden(code: String, message: String)
    case rateLimited(retryAfterSeconds: Int?, message: String)
    case validation(message: String)
    case notFound(message: String)
    case conflict(message: String)
    case serverError(statusCode: Int, code: String, message: String)
    case offline(message: String)
    case transientNetwork(message: String)
    case decodingError(endpoint: String, message: String)
    case unexpectedResponse(statusCode: Int, message: String)

    /// True when the error indicates the server is unreachable or hit a transient transport failure.
    /// Keychain sessions MUST be preserved when this is true so offline playback keeps working.
    public var isOfflineOrTransient: Bool {
        switch self {
        case .offline, .transientNetwork, .serverError:
            return true
        default:
            return false
        }
    }

    /// True when the stored Bearer token is no longer accepted and the user must sign in again.
    public var requiresReauthentication: Bool {
        switch self {
        case .sessionRevoked, .accountDisabled, .missingSessionToken:
            return true
        default:
            return false
        }
    }

    public var errorDescription: String? {
        switch self {
        case let .invalidServerURL(message),
             let .sessionRevoked(message),
             let .invalidCredentials(message),
             let .invalidInviteCode(message),
             let .accountDisabled(message),
             let .forbidden(_, message),
             let .validation(message),
             let .notFound(message),
             let .conflict(message),
             let .offline(message),
             let .transientNetwork(message),
             let .unexpectedResponse(_, message):
            return message
        case .missingSessionToken:
            return "You are not signed in. Please sign in to continue."
        case let .rateLimited(retryAfterSeconds, message):
            if !message.isEmpty {
                return message
            }
            if let retryAfterSeconds {
                return "Too many attempts. Try again in \(retryAfterSeconds)s."
            }
            return "Too many attempts. Please wait a moment and try again."
        case let .serverError(_, _, message):
            return message
        case let .decodingError(endpoint, message):
            return "Unexpected response from \(endpoint): \(message)"
        }
    }

    /// Maps an HTTP status code, parsed server error envelope, and response headers into a strict `HumAPIError`.
    public static func fromHTTPResponse(
        statusCode: Int,
        data: Data,
        headers: [AnyHashable: Any],
        isCredentialSubmission: Bool
    ) -> HumAPIError {
        let envelope = try? JSONDecoder().decode(APIErrorEnvelope.self, from: data)
        let code = envelope?.error.code ?? defaultCode(for: statusCode)
        let message = envelope?.error.message ?? defaultMessage(for: statusCode)

        switch statusCode {
        case 400, 422:
            return .validation(message: message)
        case 401:
            if code == "INVALID_CREDENTIALS" || (isCredentialSubmission && code != "UNAUTHORIZED") {
                return .invalidCredentials(message: message)
            }
            return .sessionRevoked(message: message)
        case 403:
            switch code {
            case "INVALID_INVITE_CODE":
                return .invalidInviteCode(message: message)
            case "ACCOUNT_DISABLED":
                return .accountDisabled(message: message)
            default:
                return .forbidden(code: code, message: message)
            }
        case 404:
            return .notFound(message: message)
        case 409:
            return .conflict(message: message)
        case 429:
            let retryAfter = parseRetryAfterSeconds(from: headers)
            return .rateLimited(retryAfterSeconds: retryAfter, message: message)
        case 500 ... 599:
            return .serverError(statusCode: statusCode, code: code, message: message)
        default:
            return .unexpectedResponse(statusCode: statusCode, message: message)
        }
    }

    /// Maps a `URLError` into `.offline` or `.transientNetwork`.
    public static func fromURLError(_ error: URLError) -> HumAPIError {
        switch error.code {
        case .notConnectedToInternet,
             .dataNotAllowed,
             .internationalRoamingOff,
             .cannotFindHost,
             .cannotConnectToHost,
             .dnsLookupFailed,
             .networkConnectionLost:
            return .offline(message: "Unable to reach your hum server. Check your network or Tailscale connection.")
        case .timedOut:
            return .transientNetwork(message: "The request to your hum server timed out. Please try again.")
        case .serverCertificateUntrusted,
             .serverCertificateHasBadDate,
             .serverCertificateNotYetValid,
             .serverCertificateHasUnknownRoot,
             .secureConnectionFailed:
            return .transientNetwork(message: "Could not establish a secure HTTPS connection to your hum server.")
        default:
            return .transientNetwork(message: error.localizedDescription)
        }
    }

    private static func parseRetryAfterSeconds(from headers: [AnyHashable: Any]) -> Int? {
        for (rawKey, rawValue) in headers {
            if String(describing: rawKey).lowercased() == "retry-after" {
                let text = String(describing: rawValue).trimmingCharacters(in: .whitespacesAndNewlines)
                if let seconds = Int(text), seconds >= 0 {
                    return seconds
                }
            }
        }
        return nil
    }

    private static func defaultCode(for statusCode: Int) -> String {
        switch statusCode {
        case 400, 422: return "VALIDATION_ERROR"
        case 401: return "UNAUTHORIZED"
        case 403: return "FORBIDDEN"
        case 404: return "NOT_FOUND"
        case 409: return "CONFLICT"
        case 429: return "RATE_LIMITED"
        case 500 ... 599: return "INTERNAL_ERROR"
        default: return "HTTP_ERROR"
        }
    }

    private static func defaultMessage(for statusCode: Int) -> String {
        switch statusCode {
        case 401: return "Your session has expired. Please sign in again."
        case 403: return "You do not have permission to perform this action."
        case 404: return "The requested resource was not found."
        case 429: return "Too many requests. Please try again shortly."
        case 500 ... 599: return "The hum server encountered an error (\(statusCode))."
        default: return "Request failed with HTTP status \(statusCode)."
        }
    }
}
