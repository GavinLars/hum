import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export type AuthBootstrapState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "offline-local"; readonly message: string }
  | {
      readonly status: "ready";
      readonly authEnabled: boolean;
      readonly authenticated: boolean;
    };

export interface UseAuthBootstrapOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly onLoggedOut?: (() => void) | undefined;
}

export interface AuthBootstrapController {
  readonly authState: AuthBootstrapState;
  readonly isAuthenticated: boolean;
  retry(): void;
  enterOfflineLocalMode(): void;
  login(passphrase: string): Promise<void>;
  logout(): void;
}

/**
 * Bootstraps server auth status on mount (failing closed on network/server errors),
 * manages passphrase login/logout, and supports explicit cold-start offline-local mode.
 */
export function useAuthBootstrap(options: UseAuthBootstrapOptions = {}): AuthBootstrapController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const [authState, setAuthState] = useState<AuthBootstrapState>({ status: "loading" });
  const [retryNonce, setRetryNonce] = useState(0);

  const onLoggedOutRef = useRef(options.onLoggedOut);
  onLoggedOutRef.current = options.onLoggedOut;

  // Check server auth status on mount and retry (fail closed on network/server errors).
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce intentionally retriggers auth bootstrap.
  useEffect(() => {
    const controller = new AbortController();
    setAuthState({ status: "loading" });
    void apiClient
      .getAuthStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) {
          setAuthState({
            status: "ready",
            authEnabled: status.authEnabled,
            authenticated: status.authenticated,
          });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setAuthState({
            status: "error",
            message: err instanceof Error ? err.message : "Unable to reach the hum server",
          });
        }
      });

    return () => {
      controller.abort();
    };
  }, [apiClient, retryNonce]);

  const retry = useCallback((): void => {
    setRetryNonce((prev) => prev + 1);
  }, []);

  const enterOfflineLocalMode = useCallback((): void => {
    setAuthState((prev) => ({
      status: "offline-local",
      message: prev.status === "error" ? prev.message : "Offline mode",
    }));
  }, []);

  const login = useCallback(
    async (passphrase: string): Promise<void> => {
      const status = await apiClient.login(passphrase);
      setAuthState({
        status: "ready",
        authEnabled: status.authEnabled,
        authenticated: status.authenticated,
      });
    },
    [apiClient],
  );

  const logout = useCallback((): void => {
    void apiClient.logout().then((status) => {
      onLoggedOutRef.current?.();
      setAuthState({
        status: "ready",
        authEnabled: status.authEnabled,
        authenticated: status.authenticated,
      });
    });
  }, [apiClient]);

  const isAuthenticated =
    authState.status === "ready" && (!authState.authEnabled || authState.authenticated);

  return useMemo(
    () => ({
      authState,
      isAuthenticated,
      retry,
      enterOfflineLocalMode,
      login,
      logout,
    }),
    [authState, enterOfflineLocalMode, isAuthenticated, login, logout, retry],
  );
}
