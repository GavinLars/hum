import type { Profile } from "@hum/domain";
import { Delete, Lock, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEscapeLayer, useFocusTrap } from "../hooks/use-overlay-dialog";
import { ProfileAvatar } from "./ProfileAvatar";

export interface ProfilePinModalProps {
  readonly profile: Profile | null;
  readonly isSubmitting: boolean;
  readonly onSubmitPin: (profile: Profile, pin: string) => Promise<void>;
  readonly onClose: () => void;
}

const KEYPAD_DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;
const PIN_SLOTS = [0, 1, 2, 3] as const;

export function ProfilePinModal({
  profile,
  isSubmitting,
  onSubmitPin,
  onClose,
}: ProfilePinModalProps): React.JSX.Element | null {
  const [pin, setPin] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const lastAutoSubmittedRef = useRef<string | null>(null);

  const open = profile !== null;
  useEscapeLayer(open, onClose);
  useFocusTrap(dialogRef, open);

  useEffect(() => {
    setPin("");
    setErrorMessage(null);
    lastAutoSubmittedRef.current = null;
    if (profile) {
      requestAnimationFrame(() => {
        inputRef.current?.focus({ preventScroll: true });
      });
    }
  }, [profile]);

  const submitPinValue = useCallback(
    async (candidate: string): Promise<void> => {
      if (!profile || candidate.length !== 4 || isSubmitting) {
        return;
      }
      setErrorMessage(null);
      try {
        await onSubmitPin(profile, candidate);
      } catch (err: unknown) {
        setPin("");
        lastAutoSubmittedRef.current = null;
        setErrorMessage(err instanceof Error ? err.message : "Incorrect PIN. Please try again.");
        requestAnimationFrame(() => {
          inputRef.current?.focus({ preventScroll: true });
        });
      }
    },
    [isSubmitting, onSubmitPin, profile],
  );

  const handlePinChange = (nextRaw: string): void => {
    const digitsOnly = nextRaw.replace(/\D/g, "").slice(0, 4);
    setPin(digitsOnly);
    setErrorMessage(null);
    if (digitsOnly.length === 4 && lastAutoSubmittedRef.current !== digitsOnly) {
      lastAutoSubmittedRef.current = digitsOnly;
      void submitPinValue(digitsOnly);
    }
  };

  const handleAppendDigit = (digit: string): void => {
    if (pin.length >= 4 || isSubmitting) {
      return;
    }
    handlePinChange(`${pin}${digit}`);
  };

  const handleBackspace = (): void => {
    if (isSubmitting) {
      return;
    }
    setPin((prev) => prev.slice(0, -1));
    setErrorMessage(null);
    lastAutoSubmittedRef.current = null;
  };

  if (!profile) {
    return null;
  }

  return (
    <div className="profile-pin-backdrop" role="presentation">
      <button
        type="button"
        className="modal-scrim"
        aria-label="Close PIN prompt"
        onClick={onClose}
      />
      <dialog
        ref={dialogRef}
        open
        className="profile-pin-modal"
        aria-modal="true"
        aria-labelledby="profile-pin-title"
      >
        <div className="profile-pin-header">
          <div className="profile-pin-identity">
            <ProfileAvatar name={profile.name} avatarColor={profile.avatarColor} size="md" />
            <div>
              <h2 id="profile-pin-title" className="profile-pin-title">
                Enter PIN for {profile.name}
              </h2>
              <p className="profile-pin-subtitle">
                <Lock size={12} />
                <span>4-digit profile PIN required</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-btn profile-modal-close-btn"
            onClick={onClose}
            aria-label="Cancel PIN entry"
          >
            <X size={18} />
          </button>
        </div>

        <form
          className="profile-pin-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPinValue(pin);
          }}
        >
          <div className="profile-pin-dots" aria-hidden="true">
            {PIN_SLOTS.map((slot) => (
              <span
                key={slot}
                className={`profile-pin-dot ${pin.length > slot ? "profile-pin-dot--filled" : ""}`}
              />
            ))}
          </div>

          <input
            ref={inputRef}
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="one-time-code"
            maxLength={4}
            className="profile-pin-input"
            aria-label={`4-digit PIN for ${profile.name}`}
            placeholder="••••"
            value={pin}
            disabled={isSubmitting}
            onChange={(event) => handlePinChange(event.target.value)}
          />

          {errorMessage ? (
            <div className="profile-pin-error" role="alert">
              {errorMessage}
            </div>
          ) : null}

          <fieldset className="profile-pin-keypad" aria-label="PIN keypad">
            {KEYPAD_DIGITS.map((digit) => (
              <button
                key={digit}
                type="button"
                className="profile-pin-key"
                disabled={isSubmitting || pin.length >= 4}
                onClick={() => handleAppendDigit(digit)}
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              className="profile-pin-key profile-pin-key--secondary"
              disabled={isSubmitting || pin.length === 0}
              onClick={() => {
                setPin("");
                setErrorMessage(null);
                lastAutoSubmittedRef.current = null;
              }}
            >
              Clear
            </button>
            <button
              type="button"
              className="profile-pin-key"
              disabled={isSubmitting || pin.length >= 4}
              onClick={() => handleAppendDigit("0")}
            >
              0
            </button>
            <button
              type="button"
              className="profile-pin-key profile-pin-key--secondary"
              aria-label="Backspace"
              disabled={isSubmitting || pin.length === 0}
              onClick={handleBackspace}
            >
              <Delete size={18} />
            </button>
          </fieldset>

          <div className="profile-pin-actions">
            <button type="button" className="btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={isSubmitting || pin.length !== 4}
            >
              {isSubmitting ? "Unlocking…" : "Unlock Profile"}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
