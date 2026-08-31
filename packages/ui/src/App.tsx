import { useEffect, useState } from "react";
import { LoginForm } from "./components/LoginForm.js";
import { OperatorDashboard } from "./components/OperatorDashboard.js";
import { apiRequest, isApiError } from "./api.js";
import type { Operator } from "./types.js";

type SessionResponse = {
  user: Operator;
};

export default function App() {
  const [operator, setOperator] = useState<Operator | null>(null);
  const [loadingSession, setLoadingSession] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const loadSession = async () => {
    setLoadingSession(true);
    setSessionError(null);

    try {
      const response = await apiRequest<SessionResponse>("/api/session");
      setOperator(response.user);
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        setOperator(null);
        return;
      }
      if (isApiError(error)) {
        setSessionError(error.message);
        return;
      }
      setSessionError("Unable to verify session.");
      return;
    } finally {
      setLoadingSession(false);
    }
  };

  useEffect(() => {
    void loadSession();
  }, []);

  if (loadingSession) {
    return <p role="status">Loading operator session...</p>;
  }

  if (sessionError) {
    return <p role="alert">{sessionError}</p>;
  }

  if (!operator) {
    return <LoginForm onSignedIn={loadSession} />;
  }

  return (
    <OperatorDashboard
      operator={operator}
      onSignedOut={() => setOperator(null)}
    />
  );
}
