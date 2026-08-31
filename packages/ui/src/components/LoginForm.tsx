import { type SyntheticEvent, useState } from "react";
import { signInWithEmail } from "../auth.js";

type LoginFormProps = {
  onSignedIn: () => Promise<void> | void;
};

export function LoginForm({ onSignedIn }: LoginFormProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setError(null);

    try {
      await signInWithEmail(email.trim(), password);
      await onSignedIn();
    } catch (caught) {
      if (caught instanceof Error) {
        setError(caught.message);
        return;
      }
      setError("Sign-in failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="card login-card">
      <h1>Operator Sign In</h1>
      <form onSubmit={(event) => void onSubmit(event)}>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          aria-label="Email"
          type="email"
          value={email}
          autoComplete="email"
          onChange={(event) => setEmail(event.target.value)}
          required
        />
        <label htmlFor="password">Password</label>
        <input
          id="password"
          aria-label="Password"
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(event) => setPassword(event.target.value)}
          required
        />
        <button type="submit" aria-label="Sign in" disabled={loading}>
          {loading ? "Signing in..." : "Sign in"}
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
