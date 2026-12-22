import type { Profile } from "@hum/domain";
import { Check, Lock, Settings, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import type { ProfilesController } from "../hooks/use-profiles";
import { ProfileAvatar } from "./ProfileAvatar";
import { ProfilePinModal } from "./ProfilePinModal";

export interface ProfilePickerModalProps {
  readonly profilesController: ProfilesController;
  readonly isOnline: boolean;
  readonly onManageProfiles: () => void;
}

export function ProfilePickerModal({
  profilesController,
  isOnline,
  onManageProfiles,
}: ProfilePickerModalProps): React.JSX.Element | null {
  const {
    profiles,
    activeProfileId,
    pickerOpen,
    isInitialPickerPrompt,
    isSwitching,
    closePicker,
    selectProfile,
  } = profilesController;

  const [pinTarget, setPinTarget] = useState<Profile | null>(null);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEscapeLayer(pickerOpen, closePicker);
  useFocusTrap(dialogRef, pickerOpen && pinTarget === null);

  useEffect(() => {
    if (!pickerOpen) {
      setPinTarget(null);
      setPickerError(null);
    }
  }, [pickerOpen]);

  if (!pickerOpen) {
    return null;
  }

  const handleTileClick = async (profile: Profile): Promise<void> => {
    if (!isOnline || isSwitching) {
      return;
    }
    setPickerError(null);

    // If re-confirming the currently active profile without switching, let PIN-locked profiles still verify
    // when explicitly clicked on initial prompt, or switch directly when unlocked.
    if (profile.hasPin && (profile.id !== activeProfileId || isInitialPickerPrompt)) {
      setPinTarget(profile);
      return;
    }

    if (profile.id === activeProfileId) {
      closePicker();
      return;
    }

    try {
      await selectProfile(profile.id);
    } catch (err: unknown) {
      setPickerError(err instanceof Error ? err.message : "Unable to switch Profile");
    }
  };

  const handleSubmitPin = async (profile: Profile, pin: string): Promise<void> => {
    await selectProfile(profile.id, pin);
    setPinTarget(null);
  };

  return (
    <>
      <div className="profile-picker-backdrop" role="presentation">
        <button
          type="button"
          className="modal-scrim"
          aria-label="Close Profile Picker"
          onClick={closePicker}
        />
        <dialog
          ref={dialogRef}
          open
          className="profile-picker-modal"
          aria-modal="true"
          aria-labelledby="profile-picker-title"
        >
          <div className="profile-picker-header">
            <div>
              <h2 id="profile-picker-title" className="profile-picker-title">
                Who&apos;s listening?
              </h2>
              <p className="profile-picker-subtitle">
                Each profile keeps its own playlists, likes, recap, Family Mode, and equalizer
                settings.
              </p>
            </div>
            <button
              type="button"
              className="icon-btn profile-modal-close-btn"
              onClick={closePicker}
              aria-label="Close Profile Picker"
            >
              <X size={20} />
            </button>
          </div>

          {pickerError ? (
            <div className="profile-pin-error" role="alert">
              {pickerError}
            </div>
          ) : null}

          <ul className="profile-picker-grid" aria-label="Household Profiles">
            {profiles.map((profile) => {
              const isActive = profile.id === activeProfileId;
              return (
                <li key={profile.id} className="profile-picker-item">
                  <button
                    type="button"
                    className={`profile-picker-tile ${isActive ? "profile-picker-tile--active" : ""}`}
                    disabled={!isOnline || isSwitching}
                    onClick={() => void handleTileClick(profile)}
                  >
                    <ProfileAvatar
                      name={profile.name}
                      avatarColor={profile.avatarColor}
                      size="lg"
                      hasPin={profile.hasPin}
                      showPinBadge
                    />
                    <span className="profile-picker-name">{profile.name}</span>
                    <span className="profile-picker-meta">
                      {isActive ? (
                        <>
                          <Check size={12} />
                          <span>Active</span>
                        </>
                      ) : profile.hasPin ? (
                        <>
                          <Lock size={11} />
                          <span>PIN protected</span>
                        </>
                      ) : (
                        <span>Tap to switch</span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="profile-picker-footer">
            <button
              type="button"
              className="btn-secondary"
              disabled={!isOnline}
              onClick={() => {
                closePicker();
                onManageProfiles();
              }}
            >
              <Settings size={15} />
              <span>Manage Profiles</span>
            </button>
            <button type="button" className="btn-ghost" onClick={closePicker}>
              {isInitialPickerPrompt ? "Continue as current" : "Cancel"}
            </button>
          </div>
        </dialog>
      </div>

      <ProfilePinModal
        profile={pinTarget}
        isSubmitting={isSwitching}
        onSubmitPin={handleSubmitPin}
        onClose={() => setPinTarget(null)}
      />
    </>
  );
}
