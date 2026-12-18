import { type SwCacheStorageLike, createServiceWorkerHandlers } from "./offline/sw-handler";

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

const sw = getServiceWorkerScope();
const handlers = createServiceWorkerHandlers({
  caches: sw.caches,
  fetchImpl: (request) => sw.fetch(request),
  origin: sw.location.origin,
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
