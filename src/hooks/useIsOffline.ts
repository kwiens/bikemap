import { useSyncExternalStore } from 'react';

/**
 * Whether the browser says it has no network. In the app's WebView this
 * follows airplane mode and lost signal on both platforms; a connection
 * that is up but useless (one bar, a captive portal) still reads online.
 */
export function useIsOffline(): boolean {
  return useSyncExternalStore(subscribe, isOffline, isOnlineOnServer);
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

function isOffline(): boolean {
  return navigator.onLine === false;
}

function isOnlineOnServer(): boolean {
  return false;
}
