import Foundation

/// Validates and normalizes user-entered `hum` server base URLs.
/// - Requires `https://` for all remote hosts so Bearer tokens never travel over plaintext HTTP.
/// - Permits `http://` strictly for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) during local dev/tests.
/// - Rejects embedded URL credentials (`user:pass@host`), query strings, and fragments.
/// - Strips trailing slashes and accidental `/api` suffix so callers can paste either
///   `https://gavins-pc.tail892ada.ts.net:4173` or `https://gavins-pc.tail892ada.ts.net:4173/`.
public enum ServerURLValidator {
    public static let defaultTailscaleHint = "https://gavins-pc.tail892ada.ts.net:4173"

    public static func normalize(_ rawInput: String) throws -> URL {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw HumAPIError.invalidServerURL("Enter your hum server URL.")
        }

        let candidateString: String
        if trimmed.contains("://") {
            candidateString = trimmed
        } else {
            candidateString = "https://\(trimmed)"
        }

        guard var components = URLComponents(string: candidateString),
              let rawScheme = components.scheme?.lowercased(),
              let rawHost = components.host?.lowercased(),
              !rawHost.isEmpty
        else {
            throw HumAPIError.invalidServerURL("Server URL is not a valid address.")
        }

        if components.user != nil || components.password != nil {
            throw HumAPIError.invalidServerURL("Server URL must not include embedded credentials.")
        }
        if components.query != nil || components.fragment != nil {
            throw HumAPIError.invalidServerURL("Server URL must not include a query string or fragment.")
        }

        let isLoopback = rawHost == "localhost" || rawHost == "127.0.0.1" || rawHost == "::1"
        switch rawScheme {
        case "https":
            break
        case "http":
            guard isLoopback else {
                throw HumAPIError.invalidServerURL("Remote hum servers must use HTTPS.")
            }
        default:
            throw HumAPIError.invalidServerURL("Server URL must start with https://.")
        }

        components.scheme = rawScheme
        components.host = rawHost

        // Strip trailing slashes and an accidental `/api` suffix.
        var normalizedPath = components.path
        while normalizedPath.hasSuffix("/") {
            normalizedPath.removeLast()
        }
        if normalizedPath.lowercased() == "/api" {
            normalizedPath = ""
        }
        components.path = normalizedPath

        guard let normalizedURL = components.url else {
            throw HumAPIError.invalidServerURL("Server URL could not be normalized.")
        }
        return normalizedURL
    }
}
