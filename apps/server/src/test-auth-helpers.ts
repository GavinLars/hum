import { DEFAULT_ADMIN_USERNAME, DEFAULT_PROFILE_ID } from "@hum/domain";
import { type AccountAuthService, SESSION_COOKIE_NAME } from "./account-auth.js";
import { generateSessionToken, hashPassword, hashSecretToken } from "./account-crypto.js";
import { type CreateServerAppOptions, type HumServerApp, createServerApp } from "./app.js";

export const TEST_ADMIN_USERNAME = DEFAULT_ADMIN_USERNAME;
export const TEST_ADMIN_PASSWORD = "test-admin-password-123";

let cachedAdminPasswordHash: string | null = null;

async function getTestAdminPasswordHash(): Promise<string> {
  if (!cachedAdminPasswordHash) {
    cachedAdminPasswordHash = await hashPassword(TEST_ADMIN_PASSWORD);
  }
  return cachedAdminPasswordHash;
}

export interface AuthenticatedServerApp extends HumServerApp {
  readonly rawApp: HumServerApp["app"];
  readonly adminToken: string;
  readonly adminCookie: string;
  readonly adminBearerHeader: string;
}

function mergeSessionCookie(existingCookie: string | null, sessionCookie: string): string {
  if (!existingCookie || existingCookie.trim().length === 0) {
    return sessionCookie;
  }
  if (existingCookie.includes(`${SESSION_COOKIE_NAME}=`)) {
    return existingCookie;
  }
  return `${sessionCookie}; ${existingCookie}`;
}

/**
 * Seeds the default admin account password (if not yet configured) and creates a real
 * SQLite-backed AccountSession so existing server tests exercise full authenticated middleware.
 */
export async function seedAdminSession(
  db: CreateServerAppOptions["db"],
  auth?: Pick<AccountAuthService, "nowMs">,
): Promise<{
  readonly adminToken: string;
  readonly adminCookie: string;
  readonly adminBearerHeader: string;
}> {
  if (!db.accounts.hasAnyAdminWithPassword()) {
    const passwordHash = await getTestAdminPasswordHash();
    db.accounts.setProfileCredentials(DEFAULT_PROFILE_ID, {
      username: TEST_ADMIN_USERNAME,
      passwordHash,
      role: "admin",
      now: auth ? new Date(auth.nowMs()) : undefined,
    });
  }
  const adminToken = generateSessionToken();
  db.accounts.createSession({
    profileId: DEFAULT_PROFILE_ID,
    tokenHash: hashSecretToken(adminToken),
    deviceLabel: "Vitest Admin Client",
    now: auth ? new Date(auth.nowMs()) : undefined,
  });
  return {
    adminToken,
    adminCookie: `${SESSION_COOKIE_NAME}=${adminToken}`,
    adminBearerHeader: `Bearer ${adminToken}`,
  };
}

/**
 * Creates a `HumServerApp` backed by a real admin `AccountSession` whose `.app.request()`
 * attaches the admin `hum_session` cookie by default (unless `Authorization` or `hum_session`
 * is already explicitly provided). Use `.rawApp` to send unauthenticated requests.
 */
export async function createAuthenticatedServerApp(
  options: CreateServerAppOptions,
): Promise<AuthenticatedServerApp> {
  const server = createServerApp(options);
  const { adminToken, adminCookie, adminBearerHeader } = await seedAdminSession(
    options.db,
    server.auth,
  );
  const rawApp = server.app;

  const authedApp = new Proxy(rawApp, {
    get(target, prop, receiver) {
      if (prop === "request") {
        return (input: Request | string | URL, requestInit?: RequestInit) => {
          if (input instanceof Request) {
            const headers = new Headers(input.headers);
            if (!headers.has("authorization")) {
              headers.set("cookie", mergeSessionCookie(headers.get("cookie"), adminCookie));
            }
            return rawApp.request(new Request(input, { headers }), requestInit);
          }
          const headers = new Headers(requestInit?.headers);
          if (!headers.has("authorization")) {
            headers.set("cookie", mergeSessionCookie(headers.get("cookie"), adminCookie));
          }
          return rawApp.request(input, { ...requestInit, headers });
        };
      }
      if (prop === "fetch") {
        return (...args: Parameters<typeof rawApp.fetch>) => {
          const [request, ...rest] = args;
          const headers = new Headers(request.headers);
          if (!headers.has("authorization")) {
            headers.set("cookie", mergeSessionCookie(headers.get("cookie"), adminCookie));
          }
          const authedRequest = new Request(request, { headers });
          return rawApp.fetch(authedRequest, ...rest);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  return {
    ...server,
    app: authedApp,
    rawApp,
    adminToken,
    adminCookie,
    adminBearerHeader,
  };
}
