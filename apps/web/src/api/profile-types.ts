import {
  type CreateProfileInput,
  type Profile,
  ProfileSchema,
  type UpdateProfileInput,
} from "@hum/domain";
import { z } from "zod";

export interface ProfilesListResponse {
  readonly items: readonly Profile[];
  readonly activeProfileId: string;
}

const ProfilesListResponseSchema: z.ZodType<ProfilesListResponse> = z.strictObject({
  items: z.array(ProfileSchema),
  activeProfileId: z.string().trim().min(1).max(200),
});

const ProfileEnvelopeSchema = z.strictObject({
  profile: ProfileSchema,
});

export interface SelectProfileResponse {
  readonly profile: Profile;
  readonly activeProfileId: string;
}

const SelectProfileResponseSchema: z.ZodType<SelectProfileResponse> = z.strictObject({
  profile: ProfileSchema,
  activeProfileId: z.string().trim().min(1).max(200),
});

export interface ProfileApiClientMethods {
  listProfiles(signal?: AbortSignal): Promise<ProfilesListResponse>;
  createProfile(input: CreateProfileInput): Promise<Profile>;
  updateProfile(id: string, patch: UpdateProfileInput): Promise<Profile>;
  deleteProfile(id: string, currentPin?: string): Promise<void>;
  selectProfile(id: string, pin?: string): Promise<SelectProfileResponse>;
}

type RequestJsonFn = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) => Promise<T>;
type RequestVoidFn = (path: string, init: RequestInit) => Promise<void>;

export function createProfileApiMethods(
  requestJson: RequestJsonFn,
  requestVoid: RequestVoidFn,
): ProfileApiClientMethods {
  return {
    listProfiles(signal?: AbortSignal): Promise<ProfilesListResponse> {
      return requestJson("/api/profiles", ProfilesListResponseSchema, {
        method: "GET",
        ...(signal ? { signal } : {}),
      });
    },

    async createProfile(input: CreateProfileInput): Promise<Profile> {
      const result = await requestJson("/api/profiles", ProfileEnvelopeSchema, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return result.profile;
    },

    async updateProfile(id: string, patch: UpdateProfileInput): Promise<Profile> {
      const result = await requestJson(
        `/api/profiles/${encodeURIComponent(id)}`,
        ProfileEnvelopeSchema,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        },
      );
      return result.profile;
    },

    deleteProfile(id: string, currentPin?: string): Promise<void> {
      return requestVoid(`/api/profiles/${encodeURIComponent(id)}`, {
        method: "DELETE",
        ...(currentPin !== undefined
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ currentPin }),
            }
          : {}),
      });
    },

    selectProfile(id: string, pin?: string): Promise<SelectProfileResponse> {
      return requestJson(
        `/api/profiles/${encodeURIComponent(id)}/select`,
        SelectProfileResponseSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(pin !== undefined ? { pin } : {}),
        },
      );
    },
  };
}
