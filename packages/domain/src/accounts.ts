import { z } from "zod";
import {
  DEFAULT_ADMIN_USERNAME,
  MAX_USERNAME_LENGTH,
  MIN_USERNAME_LENGTH,
  PROFILE_ROLES,
  type Profile,
  type ProfileAvatarColor,
  ProfileAvatarColorSchema,
  ProfileNameSchema,
  type ProfileRole,
  ProfileRoleSchema,
  UsernameSchema,
} from "./profile.js";

const IsoDateTimeSchema = z.iso.datetime({ offset: true });
const NonEmptyStringSchema = z.string().trim().min(1);

export {
  DEFAULT_ADMIN_USERNAME,
  MAX_USERNAME_LENGTH,
  MIN_USERNAME_LENGTH,
  PROFILE_ROLES,
  type ProfileRole,
  ProfileRoleSchema,
  UsernameSchema,
};

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MIN_INVITE_CODE_LENGTH = 6;
export const MAX_INVITE_CODE_LENGTH = 128;
export const MAX_INVITE_CODE_LABEL_LENGTH = 100;
export const MAX_INVITE_CODE_USES = 1000;
export const DEFAULT_SESSION_DEVICE_LABEL = "Unknown Device" as const;
export const MAX_SESSION_DEVICE_LABEL_LENGTH = 120;

/**
 * Account password policy (8–128 chars, never trimmed so passphrase spaces are preserved,
 * while rejecting all-whitespace inputs).
 */
export const PasswordSchema: z.ZodType<string> = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Password must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .max(MAX_PASSWORD_LENGTH, `Password must not exceed ${MAX_PASSWORD_LENGTH} characters`)
  .refine((value) => value.trim().length > 0, "Password cannot be blank");

/**
 * User-supplied InviteCode input during self-registration.
 */
export const InviteCodeInputSchema: z.ZodType<string> = z
  .string()
  .trim()
  .min(MIN_INVITE_CODE_LENGTH, `Invite code must be at least ${MIN_INVITE_CODE_LENGTH} characters`)
  .max(MAX_INVITE_CODE_LENGTH, `Invite code must not exceed ${MAX_INVITE_CODE_LENGTH} characters`);
export type InviteCodeInput = z.infer<typeof InviteCodeInputSchema>;

/**
 * Admin payload for generating a new InviteCode.
 */
export interface CreateInviteCodeInput {
  readonly label?: string | undefined;
  readonly maxUses?: number | undefined;
  readonly expiresAt?: string | null | undefined;
}

export const CreateInviteCodeInputSchema: z.ZodType<CreateInviteCodeInput> = z.strictObject({
  label: z.string().trim().max(MAX_INVITE_CODE_LABEL_LENGTH).optional(),
  maxUses: z
    .int()
    .min(1, "Invite code maxUses must be at least 1")
    .max(MAX_INVITE_CODE_USES, `Invite code maxUses must not exceed ${MAX_INVITE_CODE_USES}`)
    .optional(),
  expiresAt: IsoDateTimeSchema.nullable().optional(),
});

/**
 * Safe public/admin InviteCode summary (strictly excludes `codeHash`).
 */
export interface InviteCodeSummary {
  readonly id: string;
  readonly codePrefix: string;
  readonly label: string;
  readonly createdByProfileId: string;
  readonly maxUses: number;
  readonly usedCount: number;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
}

export const InviteCodeSummarySchema: z.ZodType<InviteCodeSummary> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  codePrefix: NonEmptyStringSchema.max(32),
  label: z.string().max(MAX_INVITE_CODE_LABEL_LENGTH),
  createdByProfileId: NonEmptyStringSchema.max(200),
  maxUses: z.int().min(1),
  usedCount: z.int().min(0),
  expiresAt: IsoDateTimeSchema.nullable(),
  revokedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
});

export const SessionDeviceLabelSchema: z.ZodType<string> = z
  .string()
  .trim()
  .min(1, "Device label must be non-empty")
  .max(
    MAX_SESSION_DEVICE_LABEL_LENGTH,
    `Device label must not exceed ${MAX_SESSION_DEVICE_LABEL_LENGTH} characters`,
  );

/**
 * Safe public/admin AccountSession summary (strictly excludes `tokenHash`).
 */
export interface AccountSessionSummary {
  readonly id: string;
  readonly profileId: string;
  readonly deviceLabel: string;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly revokedAt: string | null;
}

export const AccountSessionSummarySchema: z.ZodType<AccountSessionSummary> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  profileId: NonEmptyStringSchema.max(200),
  deviceLabel: SessionDeviceLabelSchema,
  createdAt: IsoDateTimeSchema,
  lastUsedAt: IsoDateTimeSchema,
  revokedAt: IsoDateTimeSchema.nullable(),
});

/**
 * Safe authenticated user summary (strictly excludes `passwordHash`, `pinHash`, and `tokenHash`).
 */
export interface AuthUser {
  readonly id: string;
  readonly username: string | null;
  readonly name: string;
  readonly avatarColor: ProfileAvatarColor;
  readonly role: ProfileRole;
  readonly hasPassword: boolean;
  readonly isDefault: boolean;
  readonly disabledAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const AuthUserSchema: z.ZodType<AuthUser> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  username: UsernameSchema.nullable(),
  name: ProfileNameSchema,
  avatarColor: ProfileAvatarColorSchema,
  role: ProfileRoleSchema,
  hasPassword: z.boolean(),
  isDefault: z.boolean(),
  disabledAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});

/**
 * Projects a Profile into a safe AuthUser payload with explicit field allowlisting.
 */
export function toAuthUser(profile: Profile): AuthUser {
  return AuthUserSchema.parse({
    id: profile.id,
    username: profile.username,
    name: profile.name,
    avatarColor: profile.avatarColor,
    role: profile.role,
    hasPassword: profile.hasPassword,
    isDefault: profile.isDefault,
    disabledAt: profile.disabledAt,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  });
}

/**
 * Discriminated auth state returned by `GET /api/auth/status`, `GET /api/auth/me`,
 * `POST /api/auth/logout`, and admin impersonation endpoints.
 */
export type AccountAuthStatus =
  | {
      readonly state: "needs_admin_setup";
      readonly actor: null;
      readonly effectiveProfile: null;
      readonly isImpersonating: false;
    }
  | {
      readonly state: "unauthenticated";
      readonly actor: null;
      readonly effectiveProfile: null;
      readonly isImpersonating: false;
    }
  | {
      readonly state: "authenticated";
      readonly actor: AuthUser;
      readonly effectiveProfile: AuthUser;
      readonly isImpersonating: boolean;
    };

export const AccountAuthStatusSchema: z.ZodType<AccountAuthStatus> = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("needs_admin_setup"),
    actor: z.null(),
    effectiveProfile: z.null(),
    isImpersonating: z.literal(false),
  }),
  z.strictObject({
    state: z.literal("unauthenticated"),
    actor: z.null(),
    effectiveProfile: z.null(),
    isImpersonating: z.literal(false),
  }),
  z.strictObject({
    state: z.literal("authenticated"),
    actor: AuthUserSchema,
    effectiveProfile: AuthUserSchema,
    isImpersonating: z.boolean(),
  }),
]);

/**
 * Payload for one-time initial admin account configuration (`POST /api/auth/setup-admin`).
 */
export interface SetupAdminInput {
  readonly username: string;
  readonly displayName?: string | undefined;
  readonly password: string;
  readonly deviceLabel?: string | undefined;
  readonly includeToken?: boolean | undefined;
}

export const SetupAdminInputSchema: z.ZodType<SetupAdminInput> = z.strictObject({
  username: UsernameSchema,
  displayName: ProfileNameSchema.optional(),
  password: PasswordSchema,
  deviceLabel: SessionDeviceLabelSchema.optional(),
  includeToken: z.boolean().optional(),
});

/**
 * Payload for invite-gated member self-registration (`POST /api/auth/register`).
 */
export interface RegisterAccountInput {
  readonly inviteCode: string;
  readonly username: string;
  readonly displayName: string;
  readonly password: string;
  readonly avatarColor?: ProfileAvatarColor | undefined;
  readonly deviceLabel?: string | undefined;
  readonly includeToken?: boolean | undefined;
}

export const RegisterAccountInputSchema: z.ZodType<RegisterAccountInput> = z.strictObject({
  inviteCode: InviteCodeInputSchema,
  username: UsernameSchema,
  displayName: ProfileNameSchema,
  password: PasswordSchema,
  avatarColor: ProfileAvatarColorSchema.optional(),
  deviceLabel: SessionDeviceLabelSchema.optional(),
  includeToken: z.boolean().optional(),
});

/**
 * Payload for username + password sign-in (`POST /api/auth/login`).
 */
export interface LoginInput {
  readonly username: string;
  readonly password: string;
  readonly deviceLabel?: string | undefined;
  readonly includeToken?: boolean | undefined;
}

export const LoginInputSchema: z.ZodType<LoginInput> = z.strictObject({
  username: UsernameSchema,
  password: z
    .string()
    .min(1, "Password is required")
    .max(MAX_PASSWORD_LENGTH, `Password must not exceed ${MAX_PASSWORD_LENGTH} characters`),
  deviceLabel: SessionDeviceLabelSchema.optional(),
  includeToken: z.boolean().optional(),
});

/**
 * Authenticated session response returned by `setup-admin`, `register`, and `login`.
 * Includes plaintext `token` strictly when the caller requests `includeToken: true` (`NativeClient`).
 */
export interface AuthSessionResponse {
  readonly state: "authenticated";
  readonly actor: AuthUser;
  readonly effectiveProfile: AuthUser;
  readonly isImpersonating: false;
  readonly profile: AuthUser;
  readonly session: AccountSessionSummary;
  readonly token?: string | undefined;
}

export const AuthSessionResponseSchema: z.ZodType<AuthSessionResponse> = z.strictObject({
  state: z.literal("authenticated"),
  actor: AuthUserSchema,
  effectiveProfile: AuthUserSchema,
  isImpersonating: z.literal(false),
  profile: AuthUserSchema,
  session: AccountSessionSummarySchema,
  token: NonEmptyStringSchema.max(512).optional(),
});

/**
 * Payload for authenticated self-service password change (`POST /api/auth/change-password`).
 */
export interface ChangePasswordInput {
  readonly currentPassword: string;
  readonly newPassword: string;
}

export const ChangePasswordInputSchema: z.ZodType<ChangePasswordInput> = z.strictObject({
  currentPassword: z
    .string()
    .min(1, "Current password is required")
    .max(MAX_PASSWORD_LENGTH, `Password must not exceed ${MAX_PASSWORD_LENGTH} characters`),
  newPassword: PasswordSchema,
});

/**
 * Safe admin account summary returned by `/api/admin/accounts` (strictly excludes secret hashes).
 */
export interface AdminAccountSummary extends AuthUser {
  readonly activeSessionCount: number;
}

export const AdminAccountSummarySchema: z.ZodType<AdminAccountSummary> = z.strictObject({
  id: NonEmptyStringSchema.max(200),
  username: UsernameSchema.nullable(),
  name: ProfileNameSchema,
  avatarColor: ProfileAvatarColorSchema,
  role: ProfileRoleSchema,
  hasPassword: z.boolean(),
  isDefault: z.boolean(),
  disabledAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  activeSessionCount: z.int().nonnegative(),
});

/**
 * Projects a Profile + active session count into an AdminAccountSummary with explicit allowlisting.
 */
export function toAdminAccountSummary(
  profile: Profile,
  activeSessionCount: number,
): AdminAccountSummary {
  return AdminAccountSummarySchema.parse({
    ...toAuthUser(profile),
    activeSessionCount,
  });
}

/**
 * Response from `POST /api/admin/invites` (returns plaintext `code` once alongside safe summary).
 */
export interface CreateInviteCodeResponse {
  readonly inviteCode: InviteCodeSummary;
  readonly code: string;
}

export const CreateInviteCodeResponseSchema: z.ZodType<CreateInviteCodeResponse> = z.strictObject({
  inviteCode: InviteCodeSummarySchema,
  code: InviteCodeInputSchema,
});

/**
 * Payload for `POST /api/admin/accounts/:id/reset-password`.
 */
export interface AdminResetPasswordInput {
  readonly newPassword: string;
}

export const AdminResetPasswordInputSchema: z.ZodType<AdminResetPasswordInput> = z.strictObject({
  newPassword: PasswordSchema,
});

/**
 * Payload for `POST /api/admin/impersonate`.
 */
export interface AdminImpersonateInput {
  readonly profileId: string;
}

export const AdminImpersonateInputSchema: z.ZodType<AdminImpersonateInput> = z.strictObject({
  profileId: NonEmptyStringSchema.max(200),
});
