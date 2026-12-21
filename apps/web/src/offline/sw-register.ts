import {
  APP_SHELL_CACHE_NAME,
  PRECACHE_URLS,
  extractAppShellAssetUrlsFromHtml,
} from "./sw-constants";

export interface ServiceWorkerRegistrationResult {
  readonly supported: boolean;
  readonly registered: boolean;
  readonly controlling: boolean;
  readonly activated: boolean;
}

export interface OfflineAppShellReadinessResult {
  readonly swActivated: boolean;
  readonly shellReady: boolean;
  readonly cachedAssetCount: number;
}

const DEFAULT_SW_READY_TIMEOUT_MS = 5_000;

function waitWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    void promise
      .then((value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      });
  });
}

function isRegistrationActivated(registration: ServiceWorkerRegistration): boolean {
  return registration.active?.state === "activated";
}

async function waitForServiceWorkerActivated(
  registration: ServiceWorkerRegistration,
  timeoutMs: number,
): Promise<boolean> {
  if (isRegistrationActivated(registration)) {
    return true;
  }
  const pendingWorker = registration.installing ?? registration.waiting ?? registration.active;
  if (!pendingWorker) {
    return false;
  }
  const activatedPromise = new Promise<boolean>((resolve) => {
    if (pendingWorker.state === "activated") {
      resolve(true);
      return;
    }
    if (pendingWorker.state === "redundant") {
      resolve(isRegistrationActivated(registration));
      return;
    }
    const onStateChange = (): void => {
      if (pendingWorker.state === "activated") {
        pendingWorker.removeEventListener("statechange", onStateChange);
        resolve(true);
      } else if (pendingWorker.state === "redundant") {
        pendingWorker.removeEventListener("statechange", onStateChange);
        resolve(isRegistrationActivated(registration));
      }
    };
    pendingWorker.addEventListener("statechange", onStateChange);
  });
  const result = await waitWithTimeout(activatedPromise, timeoutMs);
  return result === true || isRegistrationActivated(registration);
}

function collectDocumentShellAssets(origin: string): readonly string[] {
  if (typeof document === "undefined") {
    return [];
  }
  const urls = new Set<string>();
  for (const script of document.querySelectorAll<HTMLScriptElement>("script[src]")) {
    const src = script.getAttribute("src");
    if (src) {
      try {
        const parsed = new URL(src, origin);
        if (parsed.origin === origin && !parsed.pathname.startsWith("/api/")) {
          urls.add(`${parsed.pathname}${parsed.search}`);
        }
      } catch {
        // Ignore malformed URLs.
      }
    }
  }
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[href]")) {
    const rel = (link.getAttribute("rel") ?? "").toLowerCase();
    const href = link.getAttribute("href");
    if (
      href &&
      (rel.includes("stylesheet") ||
        rel.includes("modulepreload") ||
        rel.includes("manifest") ||
        rel.includes("icon"))
    ) {
      try {
        const parsed = new URL(href, origin);
        if (parsed.origin === origin && !parsed.pathname.startsWith("/api/")) {
          urls.add(`${parsed.pathname}${parsed.search}`);
        }
      } catch {
        // Ignore malformed URLs.
      }
    }
  }
  return Array.from(urls);
}

/**
 * Registers `/sw.js` for PWA app-shell caching and Range-aware OfflineBundle audio playback.
 * Safe to call in environments without Service Workers (e.g., insecure HTTP origins or tests).
 */
export async function registerHumServiceWorker(): Promise<ServiceWorkerRegistrationResult> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false, registered: false, controlling: false, activated: false };
  }

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await registration.update().catch(() => undefined);
    const activated = await waitForServiceWorkerActivated(
      registration,
      DEFAULT_SW_READY_TIMEOUT_MS,
    );
    return {
      supported: true,
      registered: true,
      controlling: Boolean(navigator.serviceWorker.controller),
      activated,
    };
  } catch {
    return {
      supported: true,
      registered: false,
      controlling: Boolean(navigator.serviceWorker.controller),
      activated: false,
    };
  }
}

/**
 * Verifies the Service Worker has reached `activated` state and that the app shell
 * (`index.html`, eager JS/CSS bundles, manifest) is cached in `APP_SHELL_CACHE_NAME`
 * before an `OfflineBundle` reports `"ready"`.
 */
export async function ensureOfflineAppShellReady(options?: {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<OfflineAppShellReadinessResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SW_READY_TIMEOUT_MS;
  let swActivated = false;

  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    try {
      const existing =
        (await navigator.serviceWorker.getRegistration("/")) ??
        (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
      swActivated = await waitForServiceWorkerActivated(existing, timeoutMs);
      if (!swActivated) {
        const readyReg = await waitWithTimeout(navigator.serviceWorker.ready, timeoutMs);
        swActivated = readyReg?.active?.state === "activated";
      }
    } catch {
      swActivated = false;
    }
  }

  if (typeof caches === "undefined" || typeof location === "undefined") {
    return { swActivated, shellReady: swActivated, cachedAssetCount: 0 };
  }

  const origin = location.origin;
  try {
    const cache = await caches.open(APP_SHELL_CACHE_NAME);
    const requiredAssets = new Set<string>([
      ...PRECACHE_URLS,
      ...collectDocumentShellAssets(origin),
    ]);

    let rootCached = (await cache.match("/")) ?? (await cache.match("/index.html"));
    if (!rootCached) {
      const rootResponse = await fetch("/", {
        method: "GET",
        cache: "no-cache",
        credentials: "same-origin",
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      if (rootResponse.ok) {
        await cache.put("/", rootResponse.clone());
        await cache.put("/index.html", rootResponse.clone());
        rootCached = rootResponse;
      }
    }

    if (rootCached) {
      const html = await rootCached.clone().text();
      for (const assetUrl of extractAppShellAssetUrlsFromHtml(html, origin)) {
        requiredAssets.add(assetUrl);
      }
    }

    let cachedAssetCount = 0;
    let missingCriticalAsset = rootCached === undefined;

    for (const assetUrl of requiredAssets) {
      if (options?.signal?.aborted) {
        break;
      }
      const existingMatch = await cache.match(assetUrl);
      if (existingMatch) {
        cachedAssetCount += 1;
        continue;
      }
      try {
        const response = await fetch(assetUrl, {
          method: "GET",
          credentials: "same-origin",
          ...(options?.signal ? { signal: options.signal } : {}),
        });
        if (response.ok) {
          await cache.put(assetUrl, response.clone());
          cachedAssetCount += 1;
        } else if (
          assetUrl.startsWith("/assets/") ||
          assetUrl === "/" ||
          assetUrl === "/index.html"
        ) {
          missingCriticalAsset = true;
        }
      } catch {
        if (assetUrl.startsWith("/assets/") || assetUrl === "/" || assetUrl === "/index.html") {
          missingCriticalAsset = true;
        }
      }
    }

    return {
      swActivated,
      shellReady: !missingCriticalAsset && cachedAssetCount > 0,
      cachedAssetCount,
    };
  } catch {
    return { swActivated, shellReady: false, cachedAssetCount: 0 };
  }
}
