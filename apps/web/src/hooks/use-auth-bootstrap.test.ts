import { type AccountAuthStatus, type AuthUser, DEFAULT_PROFILE_ID } from "@hum/domain";
import { describe, expect, it } from "vitest";
import {
  LAST_ACTIVE_PROFILE_STORAGE_KEY,
  clearStoredProfileId,
  readStoredProfileId,
  resolvePersistableProfileId,
  writeStoredProfileId,
} from "./use-auth-bootstrap";

function createMemoryStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
  };
}

const ADMIN_USER: AuthUser = {
  id: DEFAULT_PROFILE_ID,
  username: "gavin",
  name: "Gavin",
  avatarColor: "indigo",
  role: "admin",
  hasPassword: true,
  isDefault: true,
  disabledAt: null,
  createdAt: "2026-12-23T00:00:00.000Z",
  updatedAt: "2026-12-23T00:00:00.000Z",
};

const MEMBER_USER: AuthUser = {
  id: "member-alice",
  username: "alice",
  name: "Alice",
  avatarColor: "emerald",
  role: "member",
  hasPassword: true,
  isDefault: false,
  disabledAt: null,
  createdAt: "2026-12-23T00:00:00.000Z",
  updatedAt: "2026-12-23T00:00:00.000Z",
};

describe("useAuthBootstrap storage & impersonation isolation helpers", () => {
  it("never persists an impersonated member profileId into localStorage", () => {
    const normalAdmin: AccountAuthStatus = {
      state: "authenticated",
      actor: ADMIN_USER,
      effectiveProfile: ADMIN_USER,
      isImpersonating: false,
    };
    const impersonatingMember: AccountAuthStatus = {
      state: "authenticated",
      actor: ADMIN_USER,
      effectiveProfile: MEMBER_USER,
      isImpersonating: true,
    };
    const unauthenticated: AccountAuthStatus = {
      state: "unauthenticated",
      actor: null,
      effectiveProfile: null,
      isImpersonating: false,
    };

    expect(resolvePersistableProfileId(normalAdmin)).toBe(DEFAULT_PROFILE_ID);
    expect(resolvePersistableProfileId(impersonatingMember)).toBeNull();
    expect(resolvePersistableProfileId(unauthenticated)).toBeNull();
  });

  it("reads, writes, and cleanly clears LAST_ACTIVE_PROFILE_STORAGE_KEY on logout", () => {
    const storage = createMemoryStorage();
    expect(readStoredProfileId(storage)).toBe(DEFAULT_PROFILE_ID);

    writeStoredProfileId("member-alice", storage);
    expect(storage.getItem(LAST_ACTIVE_PROFILE_STORAGE_KEY)).toBe("member-alice");
    expect(readStoredProfileId(storage)).toBe("member-alice");

    clearStoredProfileId(storage);
    expect(storage.getItem(LAST_ACTIVE_PROFILE_STORAGE_KEY)).toBeNull();
    expect(readStoredProfileId(storage)).toBe(DEFAULT_PROFILE_ID);
  });
});
