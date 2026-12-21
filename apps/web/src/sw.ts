import { type SwCacheStorageLike, createServiceWorkerHandlers } from "./offline/sw-handler";

declare const __HUM_BUILD_SHELL_ASSETS__: readonly string[] | undefined;

interface SwExtendableEventLike {
  waitUntil(promise: Promise<unknown>): void;
}

interface SwFetchEventLike {
  readonly request: Request;
  respondWith(response: Promise<Response> | Response): void;
}

interface ServiceWorkerGlobalScopeLike {
  readonly caches: SwCacheStorageLike;
  readonly location: { readonly origin: string };
  readonly clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  fetch(request: Request): Promise<Response>;
  addEventListener(type: "install", listener: (event: SwExtendableEventLike) => void): void;
  addEventListener(type: "activate", listener: (event: SwExtendableEventLike) => void): void;
  addEventListener(type: "fetch", listener: (event: SwFetchEventLike) => void): void;
}

function getServiceWorkerScope(): ServiceWorkerGlobalScopeLike {
  // Narrow globalThis without pulling conflicting WebWorker globals into the DOM tsconfig.
  return globalThis as unknown as ServiceWorkerGlobalScopeLike;
}

const buildShellAssets: readonly string[] =
  typeof __HUM_BUILD_SHELL_ASSETS__ !== "undefined" && Array.isArray(__HUM_BUILD_SHELL_ASSETS__)
    ? __HUM_BUILD_SHELL_ASSETS__
    : [];

const sw = getServiceWorkerScope();
const handlers = createServiceWorkerHandlers({
  caches: sw.caches,
  fetchImpl: (request) => sw.fetch(request),
  origin: sw.location.origin,
  extraPrecacheUrls: buildShellAssets,
});

sw.addEventListener("install", (event) => {
  event.waitUntil(handlers.handleInstall().then(() => sw.skipWaiting()));
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(handlers.handleActivate().then(() => sw.clients.claim()));
});

sw.addEventListener("fetch", (event) => {
  const response = handlers.handleFetch(event.request);
  if (response) {
    event.respondWith(response);
  }
});
