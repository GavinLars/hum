import {
  type AdminAccountSummary,
  type InviteCodeSummary,
  MAX_INVITE_CODE_LABEL_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
} from "@hum/domain";
import {
  Check,
  Copy,
  Eye,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ShieldBan,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { defaultApiClient } from "../api/client";
import type { AuthBootstrapController } from "../hooks/use-auth-bootstrap";
import { ProfileAvatar } from "./ProfileAvatar";

export interface AdminAccountsPanelProps {
  readonly auth: AuthBootstrapController;
  readonly isOnline: boolean;
}

type InviteExpiryPreset = "never" | "24h" | "7d" | "30d";

function computeExpiryIso(preset: InviteExpiryPreset): string | null {
  if (preset === "never") {
    return null;
  }
  const now = Date.now();
  const hours = preset === "24h" ? 24 : preset === "7d" ? 24 * 7 : 24 * 30;
  return new Date(now + hours * 60 * 60 * 1000).toISOString();
}

function formatShortDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

function isInviteExpired(invite: InviteCodeSummary): boolean {
  if (!invite.expiresAt) {
    return false;
  }
  const ms = Date.parse(invite.expiresAt);
  return !Number.isNaN(ms) && ms <= Date.now();
}

export function AdminAccountsPanel({ auth, isOnline }: AdminAccountsPanelProps): React.JSX.Element {
  const [accounts, setAccounts] = useState<readonly AdminAccountSummary[]>([]);
  const [invites, setInvites] = useState<readonly InviteCodeSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Invite creation state
  const [inviteLabel, setInviteLabel] = useState("");
  const [inviteMaxUses, setInviteMaxUses] = useState(1);
  const [inviteExpiry, setInviteExpiry] = useState<InviteExpiryPreset>("7d");
  const [generatedCode, setGeneratedCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Per-account inline action state
  const [resetPasswordTargetId, setResetPasswordTargetId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const loadData = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!isOnline) {
        return;
      }
      setIsLoading(true);
      try {
        const [loadedAccounts, loadedInvites] = await Promise.all([
          defaultApiClient.listAdminAccounts(signal),
          defaultApiClient.listAdminInvites(signal),
        ]);
        if (!signal?.aborted) {
          setAccounts(loadedAccounts);
          setInvites(loadedInvites);
          setErrorMessage(null);
        }
      } catch (err: unknown) {
        if (!signal?.aborted) {
          setErrorMessage(err instanceof Error ? err.message : "Failed to load accounts & invites");
        }
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [isOnline],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadData]);

  const handleGenerateInvite = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    setCopiedCode(false);
    setIsMutating(true);
    try {
      const created = await defaultApiClient.createAdminInvite({
        ...(inviteLabel.trim().length > 0 ? { label: inviteLabel.trim() } : {}),
        maxUses: Math.max(1, Math.min(100, inviteMaxUses)),
        expiresAt: computeExpiryIso(inviteExpiry),
      });
      setGeneratedCode(created.code);
      setInvites((prev) => [created.inviteCode, ...prev]);
      setInviteLabel("");
      setStatusMessage("Invite code generated. Copy and share it — it is only shown once.");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to generate invite code");
    } finally {
      setIsMutating(false);
    }
  };

  const handleCopyCode = async (): Promise<void> => {
    if (!generatedCode || typeof navigator === "undefined" || !navigator.clipboard) {
      return;
    }
    try {
      await navigator.clipboard.writeText(generatedCode);
      setCopiedCode(true);
    } catch {
      setErrorMessage("Could not copy to clipboard — please select and copy the code manually.");
    }
  };

  const handleRevokeInvite = async (inviteId: string): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const revoked = await defaultApiClient.revokeAdminInvite(inviteId);
      setInvites((prev) => prev.map((item) => (item.id === revoked.id ? revoked : item)));
      setStatusMessage("Invite code revoked.");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to revoke invite code");
    } finally {
      setIsMutating(false);
    }
  };

  const handleResetPassword = async (account: AdminAccountSummary): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (resetPasswordValue.length < MIN_PASSWORD_LENGTH) {
      setErrorMessage(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    setIsMutating(true);
    try {
      const updated = await defaultApiClient.resetAdminAccountPassword(account.id, {
        newPassword: resetPasswordValue,
      });
      setAccounts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setResetPasswordTargetId(null);
      setResetPasswordValue("");
      setStatusMessage(`Password reset for ${account.name} and active sessions signed out.`);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to reset password");
    } finally {
      setIsMutating(false);
    }
  };

  const handleToggleDisabled = async (account: AdminAccountSummary): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const updated =
        account.disabledAt === null
          ? await defaultApiClient.disableAdminAccount(account.id)
          : await defaultApiClient.enableAdminAccount(account.id);
      setAccounts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setStatusMessage(
        updated.disabledAt !== null
          ? `${account.name} has been disabled and signed out.`
          : `${account.name} has been re-enabled.`,
      );
      if (updated.disabledAt !== null && auth.effectiveProfile?.id === account.id) {
        await auth.refreshAuthStatus();
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to update account status");
    } finally {
      setIsMutating(false);
    }
  };

  const handleRevokeSessions = async (account: AdminAccountSummary): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      const result = await defaultApiClient.revokeAdminAccountSessions(account.id);
      setAccounts((prev) =>
        prev.map((item) => (item.id === result.account.id ? result.account : item)),
      );
      setStatusMessage(
        `Revoked ${result.revokedCount} active ${
          result.revokedCount === 1 ? "session" : "sessions"
        } for ${account.name}.`,
      );
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to revoke sessions");
    } finally {
      setIsMutating(false);
    }
  };

  const handleDeleteAccount = async (account: AdminAccountSummary): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    setIsMutating(true);
    try {
      await defaultApiClient.deleteAdminAccount(account.id);
      setAccounts((prev) => prev.filter((item) => item.id !== account.id));
      setConfirmDeleteId(null);
      setStatusMessage(`Deleted account ${account.name}.`);
      if (auth.effectiveProfile?.id === account.id) {
        await auth.refreshAuthStatus();
      }
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to delete account");
    } finally {
      setIsMutating(false);
    }
  };

  const handleImpersonate = async (account: AdminAccountSummary): Promise<void> => {
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await auth.startImpersonation(account.id);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to switch view");
    }
  };

  return (
    <section className="settings-group" aria-label="Accounts and Invites">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <Users size={16} />
          <h2>Accounts &amp; Invites</h2>
        </div>
        <button
          type="button"
          className="btn-secondary btn-xs"
          disabled={!isOnline || isLoading}
          onClick={() => void loadData()}
        >
          <RefreshCw size={12} className={isLoading ? "spin" : ""} />
          <span>Refresh</span>
        </button>
      </div>

      {errorMessage ? (
        <div className="profile-pin-error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      {statusMessage ? <output className="account-success-banner">{statusMessage}</output> : null}

      {/* Invite Codes */}
      <div className="admin-subpanel">
        <div className="admin-subpanel-header">
          <KeyRound size={14} />
          <h3>Invite Codes</h3>
        </div>

        <form className="admin-invite-form" onSubmit={(event) => void handleGenerateInvite(event)}>
          <input
            type="text"
            className="form-input profile-text-input admin-invite-label-input"
            maxLength={MAX_INVITE_CODE_LABEL_LENGTH}
            placeholder="Label (e.g. Alex's iPhone)"
            aria-label="Invite label"
            value={inviteLabel}
            disabled={!isOnline || isMutating}
            onChange={(event) => setInviteLabel(event.target.value)}
          />
          <label className="admin-invite-inline-field">
            <span>Max uses</span>
            <input
              type="number"
              className="form-input admin-invite-uses-input"
              min={1}
              max={100}
              value={inviteMaxUses}
              disabled={!isOnline || isMutating}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10);
                setInviteMaxUses(Number.isNaN(parsed) ? 1 : Math.max(1, Math.min(100, parsed)));
              }}
            />
          </label>
          <select
            className="rule-control settings-select"
            aria-label="Invite expiration"
            value={inviteExpiry}
            disabled={!isOnline || isMutating}
            onChange={(event) => {
              const val = event.target.value;
              if (val === "never" || val === "24h" || val === "7d" || val === "30d") {
                setInviteExpiry(val);
              }
            }}
          >
            <option value="24h">Expires in 24h</option>
            <option value="7d">Expires in 7 days</option>
            <option value="30d">Expires in 30 days</option>
            <option value="never">No expiration</option>
          </select>
          <button type="submit" className="btn-primary btn-xs" disabled={!isOnline || isMutating}>
            <Plus size={13} />
            <span>Generate Invite</span>
          </button>
        </form>

        {generatedCode ? (
          <output className="admin-generated-code-box">
            <div className="admin-generated-code-copy">
              <span className="admin-generated-code-label">New Invite Code</span>
              <code className="admin-generated-code-value">{generatedCode}</code>
            </div>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => void handleCopyCode()}
            >
              {copiedCode ? <Check size={13} /> : <Copy size={13} />}
              <span>{copiedCode ? "Copied" : "Copy"}</span>
            </button>
          </output>
        ) : null}

        <div className="settings-card-list">
          {invites.length === 0 ? (
            <div className="settings-row">
              <div className="settings-row-sub">
                No invite codes yet. Generate one above to let someone create their own account.
              </div>
            </div>
          ) : (
            invites.map((invite) => {
              const expired = isInviteExpired(invite);
              const exhausted = invite.usedCount >= invite.maxUses;
              const inactive = invite.revokedAt !== null || expired || exhausted;
              return (
                <div key={invite.id} className="settings-row">
                  <div className="settings-row-copy">
                    <div className="settings-row-title-line">
                      <code className="admin-code-prefix">{invite.codePrefix}…</code>
                      {invite.label ? (
                        <span className="settings-row-title">{invite.label}</span>
                      ) : null}
                      <span
                        className={`offline-pill ${
                          inactive ? "offline-pill--cached" : "offline-pill--ready"
                        }`}
                      >
                        {invite.revokedAt !== null
                          ? "Revoked"
                          : expired
                            ? "Expired"
                            : exhausted
                              ? "Used"
                              : "Active"}
                      </span>
                    </div>
                    <div className="settings-row-sub">
                      {invite.usedCount}/{invite.maxUses} used
                      {invite.expiresAt
                        ? ` · Expires ${formatShortDate(invite.expiresAt)}`
                        : " · No expiration"}
                    </div>
                  </div>
                  <div className="settings-row-control">
                    {invite.revokedAt === null ? (
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        disabled={!isOnline || isMutating}
                        onClick={() => void handleRevokeInvite(invite.id)}
                      >
                        Revoke
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Member & Admin Accounts */}
      <div className="admin-subpanel">
        <div className="admin-subpanel-header">
          <Users size={14} />
          <h3>User Accounts ({accounts.length})</h3>
        </div>

        <div className="settings-card-list">
          {accounts.map((account) => {
            const isActorSelf = auth.actor?.id === account.id;
            const isCurrentlyViewing = auth.effectiveProfile?.id === account.id;
            const isDisabled = account.disabledAt !== null;
            const isResetting = resetPasswordTargetId === account.id;
            const isConfirmingDelete = confirmDeleteId === account.id;

            return (
              <div key={account.id} className="settings-row settings-row--column">
                <div className="settings-row-top-split">
                  <div className="profile-settings-active-copy">
                    <ProfileAvatar
                      name={account.name}
                      avatarColor={account.avatarColor}
                      size="sm"
                    />
                    <div className="settings-row-copy">
                      <div className="settings-row-title-line">
                        <span className="settings-row-title">{account.name}</span>
                        {account.username ? (
                          <span className="settings-row-sub">@{account.username}</span>
                        ) : null}
                        <span
                          className={`offline-pill ${
                            account.role === "admin"
                              ? "offline-pill--ready"
                              : "offline-pill--cached"
                          }`}
                        >
                          {account.role === "admin" ? (
                            <>
                              <ShieldCheck size={11} /> Admin
                            </>
                          ) : (
                            "Member"
                          )}
                        </span>
                        {isDisabled ? (
                          <span className="offline-pill offline-pill--warning">Disabled</span>
                        ) : null}
                        {isCurrentlyViewing && auth.isImpersonating ? (
                          <span className="offline-pill offline-pill--ready">Viewing</span>
                        ) : null}
                      </div>
                      <div className="settings-row-sub">
                        {account.activeSessionCount} active{" "}
                        {account.activeSessionCount === 1 ? "session" : "sessions"}
                      </div>
                    </div>
                  </div>

                  <div className="settings-row-control settings-row-control--wrap">
                    {!isActorSelf && !isDisabled ? (
                      isCurrentlyViewing ? (
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!isOnline || auth.isSwitchingImpersonation}
                          onClick={() => void auth.stopImpersonation()}
                        >
                          Return to Admin
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn-secondary btn-xs"
                          disabled={!isOnline || auth.isSwitchingImpersonation}
                          onClick={() => void handleImpersonate(account)}
                        >
                          <Eye size={12} />
                          <span>View as {account.name}</span>
                        </button>
                      )
                    ) : null}

                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!isOnline || isMutating}
                      onClick={() => {
                        setResetPasswordTargetId(isResetting ? null : account.id);
                        setResetPasswordValue("");
                        setConfirmDeleteId(null);
                      }}
                    >
                      <KeyRound size={12} />
                      <span>Reset Password</span>
                    </button>

                    {account.activeSessionCount > 0 ? (
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        disabled={!isOnline || isMutating}
                        onClick={() => void handleRevokeSessions(account)}
                        title="Sign out active sessions"
                      >
                        <LogOut size={12} />
                        <span>Revoke Sessions</span>
                      </button>
                    ) : null}

                    {!isActorSelf ? (
                      <button
                        type="button"
                        className="btn-ghost btn-xs"
                        disabled={!isOnline || isMutating}
                        onClick={() => void handleToggleDisabled(account)}
                      >
                        <ShieldBan size={12} />
                        <span>{isDisabled ? "Enable" : "Disable"}</span>
                      </button>
                    ) : null}

                    {!isActorSelf ? (
                      isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            className="btn-danger btn-xs"
                            disabled={!isOnline || isMutating}
                            onClick={() => void handleDeleteAccount(account)}
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            className="btn-ghost btn-xs"
                            onClick={() => setConfirmDeleteId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn-ghost btn-xs profile-delete-btn"
                          disabled={!isOnline || isMutating}
                          aria-label={`Delete ${account.name}`}
                          title={`Delete ${account.name}`}
                          onClick={() => {
                            setConfirmDeleteId(account.id);
                            setResetPasswordTargetId(null);
                          }}
                        >
                          <Trash2 size={13} />
                        </button>
                      )
                    ) : null}
                  </div>
                </div>

                {isResetting ? (
                  <div className="admin-inline-reset">
                    <input
                      type="password"
                      className="form-input profile-text-input"
                      autoComplete="new-password"
                      maxLength={MAX_PASSWORD_LENGTH}
                      placeholder={`New password (min ${MIN_PASSWORD_LENGTH} chars)`}
                      aria-label={`New password for ${account.name}`}
                      value={resetPasswordValue}
                      disabled={isMutating}
                      onChange={(event) => setResetPasswordValue(event.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-primary btn-xs"
                      disabled={!isOnline || isMutating}
                      onClick={() => void handleResetPassword(account)}
                    >
                      Save Password
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => {
                        setResetPasswordTargetId(null);
                        setResetPasswordValue("");
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
