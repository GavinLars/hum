export interface ServiceWorkerRegistrationResult {
  readonly supported: boolean;
  readonly registered: boolean;
  readonly controlling: boolean;
}

/**
 * Registers `/sw.js` for PWA app-shell caching and Range-aware OfflineBundle audio playback.
 * Safe to call in environments without Service Workers (e.g., insecure HTTP origins or tests).
 */
export async function registerHumServiceWorker(): Promise<ServiceWorkerRegistrationResult> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return { supported: false, registered: false, controlling: false };
  }

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    await registration.update().catch(() => undefined);
    return {
      supported: true,
      registered: true,
      controlling: Boolean(navigator.serviceWorker.controller),
    };
  } catch {
    return {
      supported: true,
      registered: false,
      controlling: Boolean(navigator.serviceWorker.controller),
    };
  }
}
