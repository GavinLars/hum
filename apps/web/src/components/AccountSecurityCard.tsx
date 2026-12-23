import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@hum/domain";
import { KeyRound, LogOut, ShieldCheck, User } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { AuthBootstrapController } from "../hooks/use-auth-bootstrap";
import { ProfileAvatar } from "./ProfileAvatar";

export interface AccountSecurityCardProps {
  readonly auth: AuthBootstrapController;
  readonly isOnline: boolean;
}

export function AccountSecurityCard({
  auth,
  isOnline,
}: AccountSecurityCardProps): React.JSX.Element {
  const { actor, effectiveProfile, isImpersonating, isSwitchingImpersonation } = auth;
  const [passwordFormOpen, setPasswordFormOpen] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handlePasswordSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (currentPassword.length === 0) {
      setErrorMessage("Enter your current password.");
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setErrorMessage(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMessage("New passwords do not match.");
      return;
    }

    setIsSaving(true);
    try {
      await auth.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordFormOpen(false);
      setSuccessMessage("Password updated. Other devices have been signed out.");
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to update password");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <section className="settings-group" aria-label="Account and Security">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <User size={16} />
          <h2>Account</h2>
        </div>
        <div className="profile-settings-header-actions">
          {isImpersonating ? (
            <button
              type="button"
              className="btn-secondary btn-xs"
              disabled={!isOnline || isSwitchingImpersonation}
              onClick={() => void auth.stopImpersonation()}
            >
              {isSwitchingImpersonation ? "Returning…" : "Return to Admin"}
            </button>
          ) : null}
          <button
            type="button"
            className="btn-secondary btn-xs"
            disabled={!isOnline}
            onClick={() => {
              setPasswordFormOpen((prev) => !prev);
              setErrorMessage(null);
              setSuccessMessage(null);
            }}
          >
            <KeyRound size={12} />
            <span>{passwordFormOpen ? "Cancel" : "Change Password"}</span>
          </button>
          <button type="button" className="btn-ghost btn-xs" onClick={auth.logout}>
            <LogOut size={12} />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {successMessage ? <output className="account-success-banner">{successMessage}</output> : null}

      <div className="settings-card-list">
        {effectiveProfile ? (
          <div className="settings-row">
            <div className="profile-settings-active-copy">
              <ProfileAvatar
                name={effectiveProfile.name}
                avatarColor={effectiveProfile.avatarColor}
                size="sm"
              />
              <div className="settings-row-copy">
                <div className="settings-row-title-line">
                  <span className="settings-row-title">{effectiveProfile.name}</span>
                  {effectiveProfile.username ? (
                    <span className="settings-row-sub">@{effectiveProfile.username}</span>
                  ) : null}
                  <span
                    className={`offline-pill ${
                      effectiveProfile.role === "admin"
                        ? "offline-pill--ready"
                        : "offline-pill--cached"
                    }`}
                  >
                    {effectiveProfile.role === "admin" ? (
                      <>
                        <ShieldCheck size={11} /> Admin
                      </>
                    ) : (
                      "Member"
                    )}
                  </span>
                  {isImpersonating && actor ? (
                    <span className="offline-pill offline-pill--warning">
                      Viewing as member (Admin: {actor.name})
                    </span>
                  ) : null}
                </div>
                <div className="settings-row-sub">
                  Playlists, likes, listening history, Recap, Family Mode, and EQ settings are
                  scoped to this account.
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {passwordFormOpen ? (
        <form
          className="profile-editor-card"
          onSubmit={(event) => void handlePasswordSubmit(event)}
        >
          <h3 className="profile-editor-title">Change Password</h3>
          <p className="settings-row-sub">
            Updating your password keeps this browser signed in and signs out your other devices.
          </p>

          <label className="form-field">
            <span className="form-label">Current Password</span>
            <input
              type="password"
              className="form-input profile-text-input"
              autoComplete="current-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={currentPassword}
              disabled={isSaving}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </label>

          <label className="form-field">
            <span className="form-label">New Password</span>
            <input
              type="password"
              className="form-input profile-text-input"
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={newPassword}
              disabled={isSaving}
              placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>

          <label className="form-field">
            <span className="form-label">Confirm New Password</span>
            <input
              type="password"
              className="form-input profile-text-input"
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={confirmPassword}
              disabled={isSaving}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </label>

          {errorMessage ? (
            <div className="profile-pin-error" role="alert">
              {errorMessage}
            </div>
          ) : null}

          <div className="profile-editor-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setPasswordFormOpen(false)}
            >
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={isSaving}>
              {isSaving ? "Updating…" : "Update Password"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
