import {
  DEFAULT_PROFILE_AVATAR_COLOR,
  MAX_PROFILE_NAME_LENGTH,
  PROFILE_AVATAR_COLORS,
  type Profile,
  type ProfileAvatarColor,
  ProfilePinSchema,
} from "@hum/domain";
import { Lock, Pencil, Plus, Trash2, Users } from "lucide-react";
import { useState } from "react";
import type { ProfilesController } from "../hooks/use-profiles";
import { ProfileAvatar } from "./ProfileAvatar";

export interface ManageProfilesSectionProps {
  readonly profilesController: ProfilesController;
  readonly isOnline: boolean;
}

type EditorMode =
  | { readonly kind: "closed" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly profile: Profile };

export function ManageProfilesSection({
  profilesController,
  isOnline,
}: ManageProfilesSectionProps): React.JSX.Element {
  const {
    profiles,
    activeProfile,
    activeProfileId,
    isMutating,
    errorMessage,
    openPicker,
    createProfile,
    updateProfile,
    deleteProfile,
    clearError,
  } = profilesController;

  const [editorMode, setEditorMode] = useState<EditorMode>({ kind: "closed" });
  const [nameInput, setNameInput] = useState("");
  const [colorInput, setColorInput] = useState<ProfileAvatarColor>(DEFAULT_PROFILE_AVATAR_COLOR);
  const [pinInput, setPinInput] = useState("");
  const [currentPinInput, setCurrentPinInput] = useState("");
  const [removePin, setRemovePin] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletePinInput, setDeletePinInput] = useState("");

  const openCreateForm = (): void => {
    clearError();
    setFormError(null);
    setConfirmDeleteId(null);
    setDeletePinInput("");
    setNameInput("");
    setColorInput("emerald");
    setPinInput("");
    setCurrentPinInput("");
    setRemovePin(false);
    setEditorMode({ kind: "create" });
  };

  const openEditForm = (profile: Profile): void => {
    clearError();
    setFormError(null);
    setConfirmDeleteId(null);
    setDeletePinInput("");
    setNameInput(profile.name);
    setColorInput(profile.avatarColor);
    setPinInput("");
    setCurrentPinInput("");
    setRemovePin(false);
    setEditorMode({ kind: "edit", profile });
  };

  const closeForm = (): void => {
    setEditorMode({ kind: "closed" });
    setCurrentPinInput("");
    setFormError(null);
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const trimmedName = nameInput.trim();
    if (trimmedName.length === 0) {
      setFormError("Please enter a profile name.");
      return;
    }

    const trimmedPin = pinInput.trim();
    if (trimmedPin.length > 0 && !ProfilePinSchema.safeParse(trimmedPin).success) {
      setFormError("PIN must be exactly 4 digits (0–9).");
      return;
    }

    setFormError(null);
    try {
      if (editorMode.kind === "create") {
        await createProfile({
          name: trimmedName,
          avatarColor: colorInput,
          ...(trimmedPin.length === 4 ? { pin: trimmedPin } : {}),
        });
        closeForm();
        return;
      }

      if (editorMode.kind === "edit") {
        const requiresCurrentPin =
          editorMode.profile.hasPin && editorMode.profile.id !== activeProfileId;
        const trimmedCurrentPin = currentPinInput.trim();
        if (requiresCurrentPin && !ProfilePinSchema.safeParse(trimmedCurrentPin).success) {
          setFormError("Enter this profile's current 4-digit PIN to save changes.");
          return;
        }
        const patch: {
          name?: string;
          avatarColor?: ProfileAvatarColor;
          pin?: string | null;
          currentPin?: string;
        } = {};
        if (trimmedName !== editorMode.profile.name) {
          patch.name = trimmedName;
        }
        if (colorInput !== editorMode.profile.avatarColor) {
          patch.avatarColor = colorInput;
        }
        if (removePin && editorMode.profile.hasPin) {
          patch.pin = null;
        } else if (trimmedPin.length === 4) {
          patch.pin = trimmedPin;
        }
        if (Object.keys(patch).length === 0) {
          closeForm();
          return;
        }
        if (requiresCurrentPin) {
          patch.currentPin = trimmedCurrentPin;
        }
        await updateProfile(editorMode.profile.id, patch);
        closeForm();
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to save Profile");
    }
  };

  const handleDelete = async (profile: Profile): Promise<void> => {
    const requiresCurrentPin = profile.hasPin && profile.id !== activeProfileId;
    const trimmedDeletePin = deletePinInput.trim();
    if (requiresCurrentPin && !ProfilePinSchema.safeParse(trimmedDeletePin).success) {
      setFormError("Enter this profile's 4-digit PIN to confirm deletion.");
      return;
    }
    setFormError(null);
    try {
      await deleteProfile(profile.id, requiresCurrentPin ? trimmedDeletePin : undefined);
      setConfirmDeleteId(null);
      setDeletePinInput("");
      if (editorMode.kind === "edit" && editorMode.profile.id === profile.id) {
        closeForm();
      }
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to delete Profile");
    }
  };

  return (
    <section className="settings-group" aria-label="Household Profiles">
      <div className="settings-group-header">
        <div className="settings-group-title">
          <Users size={16} />
          <h2>Profiles</h2>
        </div>
        <div className="profile-settings-header-actions">
          <button
            type="button"
            className="btn-secondary btn-xs"
            disabled={!isOnline || profiles.length === 0}
            onClick={openPicker}
          >
            Switch Profile
          </button>
          <button
            type="button"
            className="btn-primary btn-xs"
            disabled={!isOnline || isMutating}
            onClick={openCreateForm}
          >
            <Plus size={13} />
            <span>Add Profile</span>
          </button>
        </div>
      </div>

      {errorMessage ? (
        <div className="profile-pin-error" role="alert">
          {errorMessage}
        </div>
      ) : null}

      <div className="settings-card-list">
        {activeProfile ? (
          <div className="settings-row">
            <div className="profile-settings-active-copy">
              <ProfileAvatar
                name={activeProfile.name}
                avatarColor={activeProfile.avatarColor}
                size="sm"
                hasPin={activeProfile.hasPin}
                showPinBadge
              />
              <div className="settings-row-copy">
                <div className="settings-row-title-line">
                  <span className="settings-row-title">{activeProfile.name}</span>
                  <span className="offline-pill offline-pill--ready">Active</span>
                  {activeProfile.hasPin ? (
                    <span className="offline-pill offline-pill--cached">
                      <Lock size={11} /> PIN
                    </span>
                  ) : null}
                </div>
                <div className="settings-row-sub">
                  Playlists, likes, listening history, Recap, Family Mode, and EQ settings are
                  scoped to this profile.
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {profiles.map((profile) => {
          const isCurrent = profile.id === activeProfileId;
          const isLastProfile = profiles.length <= 1;
          const isConfirmingDelete = confirmDeleteId === profile.id;
          return (
            <div key={profile.id} className="settings-row profile-manage-row">
              <div className="profile-settings-active-copy">
                <ProfileAvatar
                  name={profile.name}
                  avatarColor={profile.avatarColor}
                  size="sm"
                  hasPin={profile.hasPin}
                  showPinBadge
                />
                <div className="settings-row-copy">
                  <div className="settings-row-title-line">
                    <span className="settings-row-title">{profile.name}</span>
                    {profile.isDefault ? (
                      <span className="offline-pill offline-pill--cached">Default</span>
                    ) : null}
                    {isCurrent ? (
                      <span className="offline-pill offline-pill--ready">Current</span>
                    ) : null}
                    {profile.hasPin ? (
                      <span className="profile-manage-pin-label">
                        <Lock size={11} /> PIN protected
                      </span>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="settings-row-control settings-row-control--wrap">
                {isConfirmingDelete ? (
                  <>
                    {profile.hasPin && !isCurrent ? (
                      <input
                        type="password"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        maxLength={4}
                        autoComplete="off"
                        aria-label={`Current PIN for ${profile.name}`}
                        className="form-input profile-text-input"
                        placeholder="PIN"
                        value={deletePinInput}
                        disabled={isMutating}
                        onChange={(event) =>
                          setDeletePinInput(event.target.value.replace(/\D/g, "").slice(0, 4))
                        }
                      />
                    ) : null}
                    <button
                      type="button"
                      className="btn-danger btn-xs"
                      disabled={!isOnline || isMutating}
                      onClick={() => void handleDelete(profile)}
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-xs"
                      onClick={() => {
                        setConfirmDeleteId(null);
                        setDeletePinInput("");
                      }}
                    >
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn-secondary btn-xs"
                      disabled={!isOnline || isMutating}
                      onClick={() => openEditForm(profile)}
                    >
                      <Pencil size={12} />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-xs profile-delete-btn"
                      disabled={!isOnline || isMutating || isLastProfile}
                      title={
                        isLastProfile
                          ? "At least one Profile must remain"
                          : `Delete ${profile.name}`
                      }
                      aria-label={`Delete ${profile.name}`}
                      onClick={() => {
                        setConfirmDeleteId(profile.id);
                        setDeletePinInput("");
                        setFormError(null);
                      }}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {editorMode.kind !== "closed" ? (
        <form className="profile-editor-card" onSubmit={(event) => void handleSubmit(event)}>
          <div className="profile-editor-header">
            <ProfileAvatar name={nameInput || "?"} avatarColor={colorInput} size="md" />
            <div>
              <h3 className="profile-editor-title">
                {editorMode.kind === "create"
                  ? "New Household Profile"
                  : `Edit ${editorMode.profile.name}`}
              </h3>
              <p className="settings-row-sub">
                {editorMode.kind === "create"
                  ? "Shares your music library with separate playlists, likes, Recap, and settings."
                  : "Update display name, avatar color, or 4-digit PIN."}
              </p>
            </div>
          </div>

          <label className="form-field">
            <span className="form-label">Profile Name</span>
            <input
              type="text"
              className="form-input profile-text-input"
              maxLength={MAX_PROFILE_NAME_LENGTH}
              placeholder="e.g. Alex"
              value={nameInput}
              disabled={isMutating}
              onChange={(event) => setNameInput(event.target.value)}
            />
          </label>

          <div className="form-field">
            <span className="form-label">Avatar Color</span>
            <div className="profile-color-swatches" role="radiogroup" aria-label="Avatar color">
              {PROFILE_AVATAR_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  role="radio"
                  aria-checked={colorInput === color}
                  aria-label={`Avatar color ${color}`}
                  className={`profile-color-swatch profile-avatar--${color} ${
                    colorInput === color ? "profile-color-swatch--selected" : ""
                  }`}
                  onClick={() => setColorInput(color)}
                />
              ))}
            </div>
          </div>

          {editorMode.kind === "edit" &&
          editorMode.profile.hasPin &&
          editorMode.profile.id !== activeProfileId ? (
            <label className="form-field">
              <span className="form-label">Current 4-Digit PIN (required to edit)</span>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                autoComplete="current-password"
                className="form-input profile-text-input"
                placeholder="Current 4-digit PIN"
                value={currentPinInput}
                disabled={isMutating}
                onChange={(event) =>
                  setCurrentPinInput(event.target.value.replace(/\D/g, "").slice(0, 4))
                }
              />
            </label>
          ) : null}

          <label className="form-field">
            <span className="form-label">
              {editorMode.kind === "edit" && editorMode.profile.hasPin
                ? "New 4-Digit PIN (leave blank to keep current)"
                : "Optional 4-Digit PIN"}
            </span>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={4}
              autoComplete="new-password"
              className="form-input profile-text-input"
              placeholder="4 digits (optional)"
              value={pinInput}
              disabled={isMutating || removePin}
              onChange={(event) => setPinInput(event.target.value.replace(/\D/g, "").slice(0, 4))}
            />
          </label>

          {editorMode.kind === "edit" && editorMode.profile.hasPin ? (
            <label className="profile-remove-pin-toggle">
              <input
                type="checkbox"
                checked={removePin}
                disabled={isMutating}
                onChange={(event) => {
                  setRemovePin(event.target.checked);
                  if (event.target.checked) {
                    setPinInput("");
                  }
                }}
              />
              <span>Remove PIN protection from this profile</span>
            </label>
          ) : null}

          {formError ? (
            <div className="profile-pin-error" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="profile-editor-actions">
            <button type="button" className="btn-secondary" onClick={closeForm}>
              Cancel
            </button>
            <button type="submit" className="btn-primary" disabled={isMutating}>
              {isMutating
                ? "Saving…"
                : editorMode.kind === "create"
                  ? "Create Profile"
                  : "Save Changes"}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
