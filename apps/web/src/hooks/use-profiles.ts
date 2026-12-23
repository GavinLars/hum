import {
  type CreateProfileInput,
  DEFAULT_PROFILE_ID,
  type Profile,
  type UpdateProfileInput,
} from "@hum/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type HumApiClient, defaultApiClient } from "../api/client";

const LAST_ACTIVE_PROFILE_STORAGE_KEY = "hum:profile:last-active-v1";
const PROFILE_PICKER_CONFIRMED_KEY = "hum:profile:picked-v1";

function readStoredString(key: string): string | null {
  if (typeof globalThis.localStorage === "undefined") {
    return null;
  }
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStoredString(key: string, value: string): void {
  if (typeof globalThis.localStorage === "undefined") {
    return;
  }
  try {
    globalThis.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / private-browsing errors.
  }
}

export interface UseProfilesOptions {
  readonly apiClient?: HumApiClient | undefined;
  readonly isAuthenticated: boolean;
  readonly isOnline: boolean;
  readonly onBeforeProfileSwitch?: (() => void) | undefined;
  readonly onProfileSwitched?: ((nextProfileId: string) => void) | undefined;
}

export interface ProfilesController {
  readonly profiles: readonly Profile[];
  readonly activeProfileId: string;
  readonly activeProfile: Profile | null;
  readonly isLoading: boolean;
  readonly isSwitching: boolean;
  readonly isMutating: boolean;
  readonly errorMessage: string | null;
  readonly pickerOpen: boolean;
  readonly isInitialPickerPrompt: boolean;
  openPicker(): void;
  closePicker(): void;
  selectProfile(profileId: string, pin?: string): Promise<Profile>;
  createProfile(input: CreateProfileInput): Promise<Profile>;
  updateProfile(id: string, patch: UpdateProfileInput): Promise<Profile>;
  deleteProfile(id: string, currentPin?: string): Promise<void>;
  refresh(): Promise<void>;
  clearError(): void;
}

export function useProfiles(options: UseProfilesOptions): ProfilesController {
  const apiClient = options.apiClient ?? defaultApiClient;
  const { isAuthenticated, isOnline } = options;

  const onBeforeProfileSwitchRef = useRef(options.onBeforeProfileSwitch);
  onBeforeProfileSwitchRef.current = options.onBeforeProfileSwitch;
  const onProfileSwitchedRef = useRef(options.onProfileSwitched);
  onProfileSwitchedRef.current = options.onProfileSwitched;

  const [profiles, setProfiles] = useState<readonly Profile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>(
    () => readStoredString(LAST_ACTIVE_PROFILE_STORAGE_KEY) || DEFAULT_PROFILE_ID,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [isSwitching, setIsSwitching] = useState(false);
  const [isMutating, setIsMutating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [isInitialPickerPrompt, setIsInitialPickerPrompt] = useState(false);

  const activeProfileIdRef = useRef(activeProfileId);
  activeProfileIdRef.current = activeProfileId;
  const initialPromptCheckedRef = useRef(false);

  const applyServerProfiles = useCallback(
    (items: readonly Profile[], serverActiveId: string): void => {
      setProfiles(items);
      const prevActiveId = activeProfileIdRef.current;
      writeStoredString(LAST_ACTIVE_PROFILE_STORAGE_KEY, serverActiveId);
      if (serverActiveId !== prevActiveId) {
        activeProfileIdRef.current = serverActiveId;
        setActiveProfileId(serverActiveId);
        onProfileSwitchedRef.current?.(serverActiveId);
      }

      if (!initialPromptCheckedRef.current) {
        initialPromptCheckedRef.current = true;
        const alreadyConfirmed = readStoredString(PROFILE_PICKER_CONFIRMED_KEY) === "1";
        if (items.length > 1 && !alreadyConfirmed) {
          setIsInitialPickerPrompt(true);
          setPickerOpen(true);
        }
      }
    },
    [],
  );

  const refresh = useCallback(async (): Promise<void> => {
    if (!isAuthenticated || !isOnline) {
      return;
    }
    setIsLoading(true);
    try {
      const response = await apiClient.listProfiles();
      applyServerProfiles(response.items, response.activeProfileId);
      setErrorMessage(null);
    } catch (err: unknown) {
      setErrorMessage(err instanceof Error ? err.message : "Failed to load Profiles");
    } finally {
      setIsLoading(false);
    }
  }, [apiClient, applyServerProfiles, isAuthenticated, isOnline]);

  useEffect(() => {
    if (!isAuthenticated || !isOnline) {
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setIsLoading(true);

    void apiClient
      .listProfiles(controller.signal)
      .then((response) => {
        if (cancelled) {
          return;
        }
        applyServerProfiles(response.items, response.activeProfileId);
        setErrorMessage(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || cancelled) {
          return;
        }
        setErrorMessage(err instanceof Error ? err.message : "Failed to load Profiles");
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [apiClient, applyServerProfiles, isAuthenticated, isOnline]);

  const openPicker = useCallback((): void => {
    setIsInitialPickerPrompt(false);
    setPickerOpen(true);
  }, []);

  const closePicker = useCallback((): void => {
    writeStoredString(PROFILE_PICKER_CONFIRMED_KEY, "1");
    setIsInitialPickerPrompt(false);
    setPickerOpen(false);
  }, []);

  const selectProfile = useCallback(
    async (profileId: string, pin?: string): Promise<Profile> => {
      const isChangingProfile = profileId !== activeProfileIdRef.current;
      setIsSwitching(true);
      setErrorMessage(null);
      try {
        if (isChangingProfile) {
          onBeforeProfileSwitchRef.current?.();
        }
        const response = await apiClient.selectProfile(profileId, pin);
        writeStoredString(PROFILE_PICKER_CONFIRMED_KEY, "1");
        writeStoredString(LAST_ACTIVE_PROFILE_STORAGE_KEY, response.activeProfileId);
        activeProfileIdRef.current = response.activeProfileId;
        setActiveProfileId(response.activeProfileId);
        setProfiles((prev) =>
          prev.some((item) => item.id === response.profile.id)
            ? prev.map((item) => (item.id === response.profile.id ? response.profile : item))
            : [...prev, response.profile],
        );
        setIsInitialPickerPrompt(false);
        setPickerOpen(false);
        if (isChangingProfile) {
          onProfileSwitchedRef.current?.(response.activeProfileId);
        }
        return response.profile;
      } finally {
        setIsSwitching(false);
      }
    },
    [apiClient],
  );

  const createProfile = useCallback(
    async (input: CreateProfileInput): Promise<Profile> => {
      setIsMutating(true);
      setErrorMessage(null);
      try {
        const created = await apiClient.createProfile(input);
        setProfiles((prev) => [...prev, created]);
        return created;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to create Profile";
        setErrorMessage(message);
        throw err;
      } finally {
        setIsMutating(false);
      }
    },
    [apiClient],
  );

  const updateProfile = useCallback(
    async (id: string, patch: UpdateProfileInput): Promise<Profile> => {
      setIsMutating(true);
      setErrorMessage(null);
      try {
        const updated = await apiClient.updateProfile(id, patch);
        setProfiles((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
        return updated;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to update Profile";
        setErrorMessage(message);
        throw err;
      } finally {
        setIsMutating(false);
      }
    },
    [apiClient],
  );

  const deleteProfile = useCallback(
    async (id: string, currentPin?: string): Promise<void> => {
      const deletingActive = id === activeProfileIdRef.current;
      setIsMutating(true);
      setErrorMessage(null);
      try {
        if (deletingActive) {
          onBeforeProfileSwitchRef.current?.();
        }
        await apiClient.deleteProfile(id, currentPin);
        const response = await apiClient.listProfiles();
        applyServerProfiles(response.items, response.activeProfileId);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : "Failed to delete Profile";
        setErrorMessage(message);
        throw err;
      } finally {
        setIsMutating(false);
      }
    },
    [apiClient, applyServerProfiles],
  );

  const clearError = useCallback((): void => {
    setErrorMessage(null);
  }, []);

  const activeProfile = useMemo(
    () => profiles.find((item) => item.id === activeProfileId) ?? profiles[0] ?? null,
    [activeProfileId, profiles],
  );

  return useMemo(
    (): ProfilesController => ({
      profiles,
      activeProfileId,
      activeProfile,
      isLoading,
      isSwitching,
      isMutating,
      errorMessage,
      pickerOpen,
      isInitialPickerPrompt,
      openPicker,
      closePicker,
      selectProfile,
      createProfile,
      updateProfile,
      deleteProfile,
      refresh,
      clearError,
    }),
    [
      activeProfile,
      activeProfileId,
      clearError,
      closePicker,
      createProfile,
      deleteProfile,
      errorMessage,
      isInitialPickerPrompt,
      isLoading,
      isMutating,
      isSwitching,
      openPicker,
      pickerOpen,
      profiles,
      refresh,
      selectProfile,
      updateProfile,
    ],
  );
}
