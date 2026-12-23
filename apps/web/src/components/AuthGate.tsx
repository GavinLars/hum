import {
  DEFAULT_ADMIN_USERNAME,
  type LoginInput,
  MAX_PASSWORD_LENGTH,
  MAX_PROFILE_NAME_LENGTH,
  MAX_USERNAME_LENGTH,
  MIN_PASSWORD_LENGTH,
  type RegisterAccountInput,
  type SetupAdminInput,
} from "@hum/domain";
import { KeyRound, Lock, ShieldCheck, UserPlus } from "lucide-react";
import { type FormEvent, useState } from "react";

export interface AuthGateProps {
  readonly mode: "needs_admin_setup" | "unauthenticated";
  readonly onSetupAdmin: (input: SetupAdminInput) => Promise<void>;
  readonly onLogin: (input: LoginInput) => Promise<void>;
  readonly onRegister: (input: RegisterAccountInput) => Promise<void>;
}

type AuthTab = "login" | "register";

export function AuthGate({
  mode,
  onSetupAdmin,
  onLogin,
  onRegister,
}: AuthGateProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<AuthTab>("login");

  // Sign In fields
  const [loginUsername, setLoginUsername] = useState("");
  const [loginPassword, setLoginPassword] = useState("");

  // First-Run Admin Setup fields
  const [adminUsername, setAdminUsername] = useState<string>(DEFAULT_ADMIN_USERNAME);
  const [adminDisplayName, setAdminDisplayName] = useState("Gavin");
  const [adminPassword, setAdminPassword] = useState("");
  const [adminConfirmPassword, setAdminConfirmPassword] = useState("");

  // Invite Registration fields
  const [inviteCode, setInviteCode] = useState("");
  const [registerUsername, setRegisterUsername] = useState("");
  const [registerDisplayName, setRegisterDisplayName] = useState("");
  const [registerPassword, setRegisterPassword] = useState("");
  const [registerConfirmPassword, setRegisterConfirmPassword] = useState("");

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSetupAdminSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);

    const trimmedUsername = adminUsername.trim().toLowerCase();
    const trimmedDisplayName = adminDisplayName.trim();
    if (trimmedUsername.length < 3) {
      setErrorMessage("Username must be at least 3 characters.");
      return;
    }
    if (adminPassword.length < MIN_PASSWORD_LENGTH) {
      setErrorMessage(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (adminPassword !== adminConfirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      await onSetupAdmin({
        username: trimmedUsername,
        ...(trimmedDisplayName.length > 0 ? { displayName: trimmedDisplayName } : {}),
        password: adminPassword,
      });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Unable to configure admin account");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLoginSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);

    const trimmedUsername = loginUsername.trim().toLowerCase();
    if (trimmedUsername.length === 0 || loginPassword.length === 0) {
      setErrorMessage("Enter your username and password to sign in.");
      return;
    }

    setIsSubmitting(true);
    try {
      await onLogin({
        username: trimmedUsername,
        password: loginPassword,
      });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Invalid username or password");
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRegisterSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);

    const trimmedCode = inviteCode.trim();
    const trimmedUsername = registerUsername.trim().toLowerCase();
    const trimmedDisplayName = registerDisplayName.trim();

    if (trimmedCode.length < 6) {
      setErrorMessage("Enter a valid invite code.");
      return;
    }
    if (trimmedUsername.length < 3) {
      setErrorMessage("Username must be at least 3 characters.");
      return;
    }
    if (trimmedDisplayName.length === 0) {
      setErrorMessage("Enter a display name.");
      return;
    }
    if (registerPassword.length < MIN_PASSWORD_LENGTH) {
      setErrorMessage(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (registerPassword !== registerConfirmPassword) {
      setErrorMessage("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    try {
      await onRegister({
        inviteCode: trimmedCode,
        username: trimmedUsername,
        displayName: trimmedDisplayName,
        password: registerPassword,
      });
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Unable to create account");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (mode === "needs_admin_setup") {
    return (
      <main className="auth-gate">
        <form
          className="auth-card auth-card--wide"
          onSubmit={(event) => void handleSetupAdminSubmit(event)}
        >
          <div className="auth-icon" aria-hidden="true">
            <ShieldCheck size={22} />
          </div>
          <h1>Welcome to hum</h1>
          <p>
            Set up your admin username and password once to protect your music library and invite
            others.
          </p>

          <label className="auth-field">
            <span className="auth-field-label">Username</span>
            <input
              type="text"
              className="text-input"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={MAX_USERNAME_LENGTH}
              value={adminUsername}
              disabled={isSubmitting}
              onChange={(event) => setAdminUsername(event.target.value)}
              placeholder="gavin"
            />
          </label>

          <label className="auth-field">
            <span className="auth-field-label">Display Name</span>
            <input
              type="text"
              className="text-input"
              autoComplete="name"
              maxLength={MAX_PROFILE_NAME_LENGTH}
              value={adminDisplayName}
              disabled={isSubmitting}
              onChange={(event) => setAdminDisplayName(event.target.value)}
              placeholder="Gavin"
            />
          </label>

          <label className="auth-field">
            <span className="auth-field-label">Password</span>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={adminPassword}
              disabled={isSubmitting}
              onChange={(event) => setAdminPassword(event.target.value)}
              placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
            />
          </label>

          <label className="auth-field">
            <span className="auth-field-label">Confirm Password</span>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              maxLength={MAX_PASSWORD_LENGTH}
              value={adminConfirmPassword}
              disabled={isSubmitting}
              onChange={(event) => setAdminConfirmPassword(event.target.value)}
              placeholder="Repeat password"
            />
          </label>

          {errorMessage ? (
            <p className="field-error" role="alert">
              {errorMessage}
            </p>
          ) : null}

          <button type="submit" className="btn-primary btn-full" disabled={isSubmitting}>
            {isSubmitting ? "Creating Admin Account…" : "Create Admin Account"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <main className="auth-gate">
      <div className="auth-card auth-card--wide">
        <div className="auth-icon" aria-hidden="true">
          {activeTab === "login" ? <Lock size={22} /> : <UserPlus size={22} />}
        </div>
        <h1>hum</h1>
        <p>
          {activeTab === "login"
            ? "Sign in once to stay connected to your music library."
            : "Have an invite code? Create your own personal listening account."}
        </p>

        <div className="segmented-control auth-tabs" role="tablist" aria-label="Account access">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "login"}
            className={`segmented-tab ${activeTab === "login" ? "segmented-tab--active" : ""}`}
            onClick={() => {
              setActiveTab("login");
              setErrorMessage(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "register"}
            className={`segmented-tab ${activeTab === "register" ? "segmented-tab--active" : ""}`}
            onClick={() => {
              setActiveTab("register");
              setErrorMessage(null);
            }}
          >
            Create Account
          </button>
        </div>

        {activeTab === "login" ? (
          <form className="auth-form" onSubmit={(event) => void handleLoginSubmit(event)}>
            <label className="auth-field">
              <span className="auth-field-label">Username</span>
              <input
                type="text"
                className="text-input"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_USERNAME_LENGTH}
                value={loginUsername}
                disabled={isSubmitting}
                onChange={(event) => setLoginUsername(event.target.value)}
                placeholder="Username"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-label">Password</span>
              <input
                type="password"
                className="text-input"
                autoComplete="current-password"
                maxLength={MAX_PASSWORD_LENGTH}
                value={loginPassword}
                disabled={isSubmitting}
                onChange={(event) => setLoginPassword(event.target.value)}
                placeholder="Password"
              />
            </label>

            {errorMessage ? (
              <p className="field-error" role="alert">
                {errorMessage}
              </p>
            ) : null}

            <button type="submit" className="btn-primary btn-full" disabled={isSubmitting}>
              {isSubmitting ? "Signing In…" : "Sign In"}
            </button>
          </form>
        ) : (
          <form className="auth-form" onSubmit={(event) => void handleRegisterSubmit(event)}>
            <label className="auth-field">
              <span className="auth-field-label">
                <KeyRound size={12} /> Invite Code
              </span>
              <input
                type="text"
                className="text-input"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                value={inviteCode}
                disabled={isSubmitting}
                onChange={(event) => setInviteCode(event.target.value)}
                placeholder="HUM-XXXX-XXXX"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-label">Username</span>
              <input
                type="text"
                className="text-input"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={MAX_USERNAME_LENGTH}
                value={registerUsername}
                disabled={isSubmitting}
                onChange={(event) => setRegisterUsername(event.target.value)}
                placeholder="lowercase letters, numbers, _"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-label">Display Name</span>
              <input
                type="text"
                className="text-input"
                autoComplete="name"
                maxLength={MAX_PROFILE_NAME_LENGTH}
                value={registerDisplayName}
                disabled={isSubmitting}
                onChange={(event) => setRegisterDisplayName(event.target.value)}
                placeholder="Your name"
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-label">Password</span>
              <input
                type="password"
                className="text-input"
                autoComplete="new-password"
                maxLength={MAX_PASSWORD_LENGTH}
                value={registerPassword}
                disabled={isSubmitting}
                onChange={(event) => setRegisterPassword(event.target.value)}
                placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
              />
            </label>

            <label className="auth-field">
              <span className="auth-field-label">Confirm Password</span>
              <input
                type="password"
                className="text-input"
                autoComplete="new-password"
                maxLength={MAX_PASSWORD_LENGTH}
                value={registerConfirmPassword}
                disabled={isSubmitting}
                onChange={(event) => setRegisterConfirmPassword(event.target.value)}
                placeholder="Repeat password"
              />
            </label>

            {errorMessage ? (
              <p className="field-error" role="alert">
                {errorMessage}
              </p>
            ) : null}

            <button type="submit" className="btn-primary btn-full" disabled={isSubmitting}>
              {isSubmitting ? "Creating Account…" : "Create Account"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
