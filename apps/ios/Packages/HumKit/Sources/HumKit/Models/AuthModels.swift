import Foundation

/// Authorization role on a Profile (`admin` or `member`).
public enum ProfileRole: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case admin
    case member
}

/// Canonical avatar color palette for Profile badges.
public enum ProfileAvatarColor: String, Codable, Equatable, Hashable, CaseIterable, Sendable {
    case indigo
    case emerald
    case rose
    case amber
    case sky
    case violet
    case teal
    case coral
}

/// Authenticated listener Profile returned by `/api/auth/*` and `/api/profiles`.
/// Strictly excludes secret hashes (`passwordHash`, `pinHash`, `tokenHash`).
public struct Profile: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let username: String?
    public let name: String
    public let avatarColor: ProfileAvatarColor
    public let role: ProfileRole
    public let hasPassword: Bool
    public let hasPin: Bool?
    public let isDefault: Bool
    public let disabledAt: String?
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        username: String?,
        name: String,
        avatarColor: ProfileAvatarColor,
        role: ProfileRole,
        hasPassword: Bool,
        hasPin: Bool? = nil,
        isDefault: Bool,
        disabledAt: String?,
        createdAt: String,
        updatedAt: String
    ) {
        self.id = id
        self.username = username
        self.name = name
        self.avatarColor = avatarColor
        self.role = role
        self.hasPassword = hasPassword
        self.hasPin = hasPin
        self.isDefault = isDefault
        self.disabledAt = disabledAt
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    /// 1-2 uppercase initials matching `getProfileInitials` in `@hum/domain`.
    public var initials: String {
        let words = name
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .split(whereSeparator: { $0.isWhitespace })
        guard let first = words.first else {
            return "?"
        }
        if words.count > 1 {
            let second = words[1]
            return "\(first.prefix(1))\(second.prefix(1))".uppercased()
        }
        return String(first.prefix(2)).uppercased()
    }
}

/// Safe public AccountSession metadata returned by `/api/auth/login`, `/api/auth/register`,
/// and `/api/auth/setup-admin` (strictly excludes `tokenHash`).
public struct AccountSessionSummary: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: String
    public let profileId: String
    public let deviceLabel: String
    public let createdAt: String
    public let lastUsedAt: String
    public let revokedAt: String?

    public init(
        id: String,
        profileId: String,
        deviceLabel: String,
        createdAt: String,
        lastUsedAt: String,
        revokedAt: String?
    ) {
        self.id = id
        self.profileId = profileId
        self.deviceLabel = deviceLabel
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
        self.revokedAt = revokedAt
    }
}

/// Discriminated auth state returned by `GET /api/auth/status`, `GET /api/auth/me`,
/// and `POST /api/auth/logout`.
public enum AccountAuthStatus: Equatable, Sendable {
    case needsAdminSetup
    case unauthenticated
    case authenticated(actor: Profile, effectiveProfile: Profile, isImpersonating: Bool)
}

extension AccountAuthStatus: Codable {
    private enum CodingKeys: String, CodingKey {
        case state
        case actor
        case effectiveProfile
        case isImpersonating
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let state = try container.decode(String.self, forKey: .state)
        switch state {
        case "needs_admin_setup":
            self = .needsAdminSetup
        case "unauthenticated":
            self = .unauthenticated
        case "authenticated":
            let actor = try container.decode(Profile.self, forKey: .actor)
            let effectiveProfile = try container.decode(Profile.self, forKey: .effectiveProfile)
            let isImpersonating = try container.decode(Bool.self, forKey: .isImpersonating)
            self = .authenticated(
                actor: actor,
                effectiveProfile: effectiveProfile,
                isImpersonating: isImpersonating
            )
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .state,
                in: container,
                debugDescription: "Unknown AccountAuthStatus state: \(state)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .needsAdminSetup:
            try container.encode("needs_admin_setup", forKey: .state)
            try container.encodeNil(forKey: .actor)
            try container.encodeNil(forKey: .effectiveProfile)
            try container.encode(false, forKey: .isImpersonating)
        case .unauthenticated:
            try container.encode("unauthenticated", forKey: .state)
            try container.encodeNil(forKey: .actor)
            try container.encodeNil(forKey: .effectiveProfile)
            try container.encode(false, forKey: .isImpersonating)
        case let .authenticated(actor, effectiveProfile, isImpersonating):
            try container.encode("authenticated", forKey: .state)
            try container.encode(actor, forKey: .actor)
            try container.encode(effectiveProfile, forKey: .effectiveProfile)
            try container.encode(isImpersonating, forKey: .isImpersonating)
        }
    }
}

/// Request payload for `POST /api/auth/login`.
public struct LoginInput: Codable, Equatable, Sendable {
    public let username: String
    public let password: String
    public let deviceLabel: String?
    public let includeToken: Bool?

    public init(
        username: String,
        password: String,
        deviceLabel: String? = nil,
        includeToken: Bool? = true
    ) {
        self.username = username
        self.password = password
        self.deviceLabel = deviceLabel
        self.includeToken = includeToken
    }
}

/// Request payload for invite-gated member self-registration (`POST /api/auth/register`).
public struct RegisterAccountInput: Codable, Equatable, Sendable {
    public let inviteCode: String
    public let username: String
    public let displayName: String
    public let password: String
    public let avatarColor: ProfileAvatarColor?
    public let deviceLabel: String?
    public let includeToken: Bool?

    public init(
        inviteCode: String,
        username: String,
        displayName: String,
        password: String,
        avatarColor: ProfileAvatarColor? = nil,
        deviceLabel: String? = nil,
        includeToken: Bool? = true
    ) {
        self.inviteCode = inviteCode
        self.username = username
        self.displayName = displayName
        self.password = password
        self.avatarColor = avatarColor
        self.deviceLabel = deviceLabel
        self.includeToken = includeToken
    }
}

/// Request payload for one-time initial admin account setup (`POST /api/auth/setup-admin`).
public struct SetupAdminInput: Codable, Equatable, Sendable {
    public let username: String
    public let displayName: String?
    public let password: String
    public let deviceLabel: String?
    public let includeToken: Bool?

    public init(
        username: String,
        displayName: String? = nil,
        password: String,
        deviceLabel: String? = nil,
        includeToken: Bool? = true
    ) {
        self.username = username
        self.displayName = displayName
        self.password = password
        self.deviceLabel = deviceLabel
        self.includeToken = includeToken
    }
}

/// Authenticated session response returned by `login`, `register`, and `setup-admin`.
/// Includes plaintext `token` when `includeToken: true` is requested by NativeClient.
public struct AuthSessionResponse: Codable, Equatable, Sendable {
    public let state: String
    public let actor: Profile
    public let effectiveProfile: Profile
    public let isImpersonating: Bool
    public let profile: Profile
    public let session: AccountSessionSummary
    public let token: String?

    public init(
        state: String = "authenticated",
        actor: Profile,
        effectiveProfile: Profile,
        isImpersonating: Bool = false,
        profile: Profile,
        session: AccountSessionSummary,
        token: String?
    ) {
        self.state = state
        self.actor = actor
        self.effectiveProfile = effectiveProfile
        self.isImpersonating = isImpersonating
        self.profile = profile
        self.session = session
        self.token = token
    }
}

/// Request payload for `POST /api/auth/change-password`.
public struct ChangePasswordInput: Codable, Equatable, Sendable {
    public let currentPassword: String
    public let newPassword: String

    public init(currentPassword: String, newPassword: String) {
        self.currentPassword = currentPassword
        self.newPassword = newPassword
    }
}

/// Response payload for `POST /api/auth/change-password`.
public struct ChangePasswordResponse: Codable, Equatable, Sendable {
    public let updated: Bool
    public let profile: Profile

    public init(updated: Bool, profile: Profile) {
        self.updated = updated
        self.profile = profile
    }
}

/// Persisted NativeClient AccountSession stored strictly in iOS Keychain.
public struct StoredAccountSession: Codable, Equatable, Sendable {
    public let serverURL: URL
    public let bearerToken: String
    public let profile: Profile

    public init(serverURL: URL, bearerToken: String, profile: Profile) {
        self.serverURL = serverURL
        self.bearerToken = bearerToken
        self.profile = profile
    }
}
