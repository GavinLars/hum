import {
  type AccountAuthStatus,
  type AuthUser,
  type ChangePasswordInput,
  DEFAULT_PROFILE_ID,
  type LoginInput,
  type RegisterAccountInput,
  type SetupAdminInput,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

export const LAST_ACTIVE_PROFILE_STORAGE_KEY = "hum:profile:last-active-v1";

export function readStoredProfileId(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): string {
  if (typeof storage === "undefined") {
    return DEFAULT_PROFILE_ID;
  }
  try {
    const raw = storage.getItem(LAST_ACTIVE_PROFILE_STORAGE_KEY);
    return raw && raw.trim().length > 0 ? raw.trim() : DEFAULT_PROFILE_ID;
  } catch {
    return DEFAULT_PROFILE_ID;
  }
}

export function writeStoredProfileId(
  profileId: string,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void {
  if (typeof storage === "undefined") {
    return;
  }
  try {
    storage.setItem(LAST_ACTIVE_PROFILE_STORAGE_KEY, profileId);
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

export function clearStoredProfileId(
  storage: Pick<Storage, "removeItem"> | undefined = globalThis.localStorage,
): void {
  if (typeof storage === "undefined") {
    return;
  }
  try {
    storage.removeItem(LAST_ACTIVE_PROFILE_STORAGE_KEY);
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

/**
 * Resolves which Profile ID (if any) may be persisted for cold-start offline-local recovery.
 * Never persists an impersonated member's Profile ID onto the admin's device storage.
 */
export function resolvePersistableProfileId(status: AccountAuthStatus): string | null {
  if (status.state !== "authenticated") {
    return null;
  }
  return status.isImpersonating ? null : status.actor.id;
}

function deriveBrowserDeviceLabel(): string {
  if (typeof globalThis.navigator === "undefined") {
    return "Web Browser";
  }
  const ua = globalThis.navigator.userAgent;
  if (/iPhone/i.test(ua)) {
    return "iPhone Web";
  }
  if (/iPad/i.test(ua)) {
    return "iPad Web";
  }
  if (/Windows/i.test(ua)) {
    return "Windows Browser";
  }
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return "macOS Browser";
  }
  if (/Linux/i.test(ua)) {
    return "Linux Browser";
  }
  return "Web Browser";
}

export type AuthBootstrapState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "offline-local"; readonly message: string }
  | { readonly status: "needs_admin_setup" }
  | { readonly status: "unauthenticated" }
  | {
      readonly status: "authenticated";
      readonly actor: AuthUser;
      readonly effectiveProfile: AuthUser;
      readonly isImpersonating: boolean;
    };

function mapAccountStatusToState(status: AccountAuthStatus): AuthBootstrapState {
  if (status.state === "needs_admin_setup") {
    return { status: "needs_admin_setup" };
  }
  if (status.state === "unauthenticated") {
    return { status: "unauthenticated" };
  }
  return {
    status: "authenticated",
    actor: status.actor,
    effectiveProfile: status.effectiveProfile,
    isImpersonating: status.isImpersonating,
  };
}

export interface UseAuthBootstrapOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly onLoggedOut?: (() => void) | undefined;
  readonly onBeforeProfileSwitch?: (() => void) | undefined;
  readonly onEffectiveProfileChanged?: ((profileId: string) => void) | undefined;
}

export interface AuthBootstrapController {
  readonly authState: AuthBootstrapState;
  readonly isAuthenticated: boolean;
  readonly isAdmin: boolean;
  readonly actor: AuthUser | null;
  readonly effectiveProfile: AuthUser | null;
  readonly activeProfileId: string;
  readonly isImpersonating: boolean;
  readonly isSwitchingImpersonation: boolean;
  retry(): void;
  enterOfflineLocalMode(): void;
  setupAdmin(input: SetupAdminInput): Promise<void>;
  register(input: RegisterAccountInput): Promise<void>;
  login(input: LoginInput): Promise<void>;
  logout(): void;
  changePassword(input: ChangePasswordInput): Promise<void>;
  startImpersonation(profileId: string): Promise<void>;
  stopImpersonation(): Promise<void>;
  refreshAuthStatus(): Promise<void>;
}

/**
 * Bootstraps server account auth status on mount (failing closed on network/server errors),
 * manages persistent cookie login/registration/admin-setup/logout, tracks Admin Impersonation,
 * and keeps cold-start `"offline-local"` strictly separate from `"authenticated"`.
 */
export function useAuthBootstrap(options: UseAuthBootstrapOptions = {}): AuthBootstrapController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const [authState, setAuthState] = useState<AuthBootstrapState>({ status: "loading" });
  const [storedProfileId, setStoredProfileId] = useState<string>(() => readStoredProfileId());
  const [retryNonce, setRetryNonce] = useState(0);
  const [isSwitchingImpersonation, setIsSwitchingImpersonation] = useState(false);

  const onLoggedOutRef = useRef(options.onLoggedOut);
  onLoggedOutRef.current = options.onLoggedOut;
  const onBeforeProfileSwitchRef = useRef(options.onBeforeProfileSwitch);
  onBeforeProfileSwitchRef.current = options.onBeforeProfileSwitch;
  const onEffectiveProfileChangedRef = useRef(options.onEffectiveProfileChanged);
  onEffectiveProfileChangedRef.current = options.onEffectiveProfileChanged;
  const lastEffectiveProfileIdRef = useRef<string>(storedProfileId);

  const applyAuthenticatedStatus = useCallback(
    (status: AccountAuthStatus, notifySwitch: boolean): void => {
      const nextState = mapAccountStatusToState(status);
      setAuthState(nextState);
      if (nextState.status === "authenticated") {
        const nextProfileId = nextState.effectiveProfile.id;
        const persistableId = resolvePersistableProfileId(status);
        if (persistableId !== null) {
          writeStoredProfileId(persistableId);
          setStoredProfileId(persistableId);
        }
        const changed = nextProfileId !== lastEffectiveProfileIdRef.current;
        lastEffectiveProfileIdRef.current = nextProfileId;
        if (notifySwitch && changed) {
          onEffectiveProfileChangedRef.current?.(nextProfileId);
        }
      }
    },
    [],
  );

  // Check server auth status on mount and retry (fail closed on network/server errors).
  // biome-ignore lint/correctness/useExhaustiveDependencies: retryNonce intentionally retriggers auth bootstrap.
  useEffect(() => {
    const controller = new AbortController();
    setAuthState({ status: "loading" });
    void apiClient
      .getAuthStatus(controller.signal)
      .then((status) => {
        if (!controller.signal.aborted) {
          applyAuthenticatedStatus(status, false);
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
  }, [apiClient, applyAuthenticatedStatus, retryNonce]);

  const retry = useCallback((): void => {
    setRetryNonce((prev) => prev + 1);
  }, []);

  const enterOfflineLocalMode = useCallback((): void => {
    setAuthState((prev) => ({
      status: "offline-local",
      message: prev.status === "error" ? prev.message : "Offline mode",
    }));
  }, []);

  const setupAdmin = useCallback(
    async (input: SetupAdminInput): Promise<void> => {
      const response = await apiClient.setupAdmin({
        ...input,
        deviceLabel: input.deviceLabel ?? deriveBrowserDeviceLabel(),
      });
      applyAuthenticatedStatus(response, true);
    },
    [apiClient, applyAuthenticatedStatus],
  );

  const register = useCallback(
    async (input: RegisterAccountInput): Promise<void> => {
      const response = await apiClient.registerAccount({
        ...input,
        deviceLabel: input.deviceLabel ?? deriveBrowserDeviceLabel(),
      });
      applyAuthenticatedStatus(response, true);
    },
    [apiClient, applyAuthenticatedStatus],
  );

  const login = useCallback(
    async (input: LoginInput): Promise<void> => {
      const response = await apiClient.login({
        ...input,
        deviceLabel: input.deviceLabel ?? deriveBrowserDeviceLabel(),
      });
      applyAuthenticatedStatus(response, true);
    },
    [apiClient, applyAuthenticatedStatus],
  );

  const logout = useCallback((): void => {
    onBeforeProfileSwitchRef.current?.();
    clearStoredProfileId();
    setStoredProfileId(DEFAULT_PROFILE_ID);
    lastEffectiveProfileIdRef.current = DEFAULT_PROFILE_ID;
    void apiClient
      .logout()
      .then((status) => {
        onLoggedOutRef.current?.();
        setAuthState(mapAccountStatusToState(status));
      })
      .catch(() => {
        onLoggedOutRef.current?.();
        setAuthState({ status: "unauthenticated" });
      });
  }, [apiClient]);

  const changePassword = useCallback(
    async (input: ChangePasswordInput): Promise<void> => {
      await apiClient.changePassword(input);
    },
    [apiClient],
  );

  const startImpersonation = useCallback(
    async (profileId: string): Promise<void> => {
      setIsSwitchingImpersonation(true);
      try {
        onBeforeProfileSwitchRef.current?.();
        const status = await apiClient.impersonateProfile(profileId);
        applyAuthenticatedStatus(status, true);
      } finally {
        setIsSwitchingImpersonation(false);
      }
    },
    [apiClient, applyAuthenticatedStatus],
  );

  const stopImpersonation = useCallback(async (): Promise<void> => {
    setIsSwitchingImpersonation(true);
    try {
      onBeforeProfileSwitchRef.current?.();
      const status = await apiClient.stopImpersonating();
      applyAuthenticatedStatus(status, true);
    } finally {
      setIsSwitchingImpersonation(false);
    }
  }, [apiClient, applyAuthenticatedStatus]);

  const refreshAuthStatus = useCallback(async (): Promise<void> => {
    const status = await apiClient.getAuthMe();
    applyAuthenticatedStatus(status, true);
  }, [apiClient, applyAuthenticatedStatus]);

  const isAuthenticated = authState.status === "authenticated";
  const actor = authState.status === "authenticated" ? authState.actor : null;
  const effectiveProfile = authState.status === "authenticated" ? authState.effectiveProfile : null;
  const isAdmin = actor !== null && actor.role === "admin";
  const isImpersonating = authState.status === "authenticated" && authState.isImpersonating;
  const activeProfileId = effectiveProfile?.id ?? storedProfileId;

  return useMemo(
    () => ({
      authState,
      isAuthenticated,
      isAdmin,
      actor,
      effectiveProfile,
      activeProfileId,
      isImpersonating,
      isSwitchingImpersonation,
      retry,
      enterOfflineLocalMode,
      setupAdmin,
      register,
      login,
      logout,
      changePassword,
      startImpersonation,
      stopImpersonation,
      refreshAuthStatus,
    }),
    [
      activeProfileId,
      actor,
      authState,
      changePassword,
      effectiveProfile,
      enterOfflineLocalMode,
      isAdmin,
      isAuthenticated,
      isImpersonating,
      isSwitchingImpersonation,
      login,
      logout,
      refreshAuthStatus,
      register,
      retry,
      setupAdmin,
      startImpersonation,
      stopImpersonation,
    ],
  );
}
