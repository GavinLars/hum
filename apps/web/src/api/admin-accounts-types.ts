import {
  type AccountAuthStatus,
  AccountAuthStatusSchema,
  type AdminAccountSummary,
  AdminAccountSummarySchema,
  type AdminResetPasswordInput,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type AuthUser,
  AuthUserSchema,
  type ChangePasswordInput,
  type CreateInviteCodeInput,
  type CreateInviteCodeResponse,
  CreateInviteCodeResponseSchema,
  type InviteCodeSummary,
  InviteCodeSummarySchema,
  type RegisterAccountInput,
  type SetupAdminInput,
} from "@hum/domain";
import { z } from "zod";

export interface ChangePasswordResponse {
  readonly updated: true;
  readonly profile: AuthUser;
}

const ChangePasswordResponseSchema: z.ZodType<ChangePasswordResponse> = z.strictObject({
  updated: z.literal(true),
  profile: AuthUserSchema,
});

const AdminAccountsListResponseSchema = z.strictObject({
  items: z.array(AdminAccountSummarySchema),
});

const AdminAccountEnvelopeSchema = z.strictObject({
  account: AdminAccountSummarySchema,
});

const AdminInvitesListResponseSchema = z.strictObject({
  items: z.array(InviteCodeSummarySchema),
});

const AdminInviteEnvelopeSchema = z.strictObject({
  inviteCode: InviteCodeSummarySchema,
});

export interface RevokeAccountSessionsResponse {
  readonly revokedCount: number;
  readonly account: AdminAccountSummary;
}

const RevokeAccountSessionsResponseSchema: z.ZodType<RevokeAccountSessionsResponse> =
  z.strictObject({
    revokedCount: z.int().nonnegative(),
    account: AdminAccountSummarySchema,
  });

export interface AccountAndAdminApiClientMethods {
  getAuthMe(signal?: AbortSignal): Promise<AccountAuthStatus>;
  setupAdmin(input: SetupAdminInput): Promise<AuthSessionResponse>;
  registerAccount(input: RegisterAccountInput): Promise<AuthSessionResponse>;
  changePassword(input: ChangePasswordInput): Promise<ChangePasswordResponse>;
  listAdminAccounts(signal?: AbortSignal): Promise<readonly AdminAccountSummary[]>;
  listAdminInvites(signal?: AbortSignal): Promise<readonly InviteCodeSummary[]>;
  createAdminInvite(input?: CreateInviteCodeInput): Promise<CreateInviteCodeResponse>;
  revokeAdminInvite(id: string): Promise<InviteCodeSummary>;
  resetAdminAccountPassword(
    id: string,
    input: AdminResetPasswordInput,
  ): Promise<AdminAccountSummary>;
  disableAdminAccount(id: string): Promise<AdminAccountSummary>;
  enableAdminAccount(id: string): Promise<AdminAccountSummary>;
  revokeAdminAccountSessions(id: string): Promise<RevokeAccountSessionsResponse>;
  deleteAdminAccount(id: string): Promise<void>;
  impersonateProfile(profileId: string): Promise<AccountAuthStatus>;
  stopImpersonating(): Promise<AccountAuthStatus>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createAccountAndAdminApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): AccountAndAdminApiClientMethods {
  return {
    getAuthMe(signal?: AbortSignal): Promise<AccountAuthStatus> {
      return requestJson("/api/auth/me", AccountAuthStatusSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    setupAdmin(input: SetupAdminInput): Promise<AuthSessionResponse> {
      return requestJson("/api/auth/setup-admin", AuthSessionResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },

    registerAccount(input: RegisterAccountInput): Promise<AuthSessionResponse> {
      return requestJson("/api/auth/register", AuthSessionResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },

    changePassword(input: ChangePasswordInput): Promise<ChangePasswordResponse> {
      return requestJson("/api/auth/change-password", ChangePasswordResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },

    async listAdminAccounts(signal?: AbortSignal): Promise<readonly AdminAccountSummary[]> {
      const result = await requestJson("/api/admin/accounts", AdminAccountsListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    async listAdminInvites(signal?: AbortSignal): Promise<readonly InviteCodeSummary[]> {
      const result = await requestJson("/api/admin/invites", AdminInvitesListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
      return result.items;
    },

    createAdminInvite(input: CreateInviteCodeInput = {}): Promise<CreateInviteCodeResponse> {
      return requestJson("/api/admin/invites", CreateInviteCodeResponseSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    },

    async revokeAdminInvite(id: string): Promise<InviteCodeSummary> {
      const result = await requestJson(
        `/api/admin/invites/${encodeURIComponent(id)}`,
        AdminInviteEnvelopeSchema,
        {
          method: "DELETE",
        },
      );
      return result.inviteCode;
    },

    async resetAdminAccountPassword(
      id: string,
      input: AdminResetPasswordInput,
    ): Promise<AdminAccountSummary> {
      const result = await requestJson(
        `/api/admin/accounts/${encodeURIComponent(id)}/reset-password`,
        AdminAccountEnvelopeSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        },
      );
      return result.account;
    },

    async disableAdminAccount(id: string): Promise<AdminAccountSummary> {
      const result = await requestJson(
        `/api/admin/accounts/${encodeURIComponent(id)}/disable`,
        AdminAccountEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.account;
    },

    async enableAdminAccount(id: string): Promise<AdminAccountSummary> {
      const result = await requestJson(
        `/api/admin/accounts/${encodeURIComponent(id)}/enable`,
        AdminAccountEnvelopeSchema,
        {
          method: "POST",
        },
      );
      return result.account;
    },

    revokeAdminAccountSessions(id: string): Promise<RevokeAccountSessionsResponse> {
      return requestJson(
        `/api/admin/accounts/${encodeURIComponent(id)}/revoke-sessions`,
        RevokeAccountSessionsResponseSchema,
        {
          method: "POST",
        },
      );
    },

    deleteAdminAccount(id: string): Promise<void> {
      return requestVoid(`/api/admin/accounts/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    },

    impersonateProfile(profileId: string): Promise<AccountAuthStatus> {
      return requestJson("/api/admin/impersonate", AccountAuthStatusSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId }),
      });
    },

    stopImpersonating(): Promise<AccountAuthStatus> {
      return requestJson("/api/admin/impersonate/stop", AccountAuthStatusSchema, {
        method: "POST",
      });
    },
  };
}
