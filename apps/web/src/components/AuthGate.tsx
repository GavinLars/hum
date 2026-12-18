import { Lock } from "lucide-react";
import { type FormEvent, useState } from "react";

export interface AuthGateProps {
  readonly onLogin: (passphrase: string) => Promise<void>;
}

export function AuthGate({ onLogin }: AuthGateProps): React.JSX.Element {
  const [passphrase, setPassphrase] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setErrorMessage(null);
    if (passphrase.length === 0) {
      setErrorMessage("Enter your passphrase to unlock hum.");
      return;
    }

    setIsSubmitting(true);
    try {
      await onLogin(passphrase);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Invalid passphrase");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="auth-gate">
      <form className="auth-card" onSubmit={(event) => void handleSubmit(event)}>
        <div className="auth-icon" aria-hidden="true">
          <Lock size={22} />
        </div>
        <h1>hum</h1>
        <p>Enter your server passphrase to access your local music library.</p>
        <input
          type="password"
          className="text-input"
          placeholder="Passphrase"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          aria-label="Server passphrase"
        />
        {errorMessage ? <p className="field-error">{errorMessage}</p> : null}
        <button type="submit" className="btn-primary btn-full" disabled={isSubmitting}>
          {isSubmitting ? "Unlocking…" : "Unlock Library"}
        </button>
      </form>
    </main>
  );
}
