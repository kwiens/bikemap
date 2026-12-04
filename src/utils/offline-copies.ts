// What the page knows about the offline service worker's saved copies
// (public/sw.js, docs/guides/offline.md): which of the map's trails and
// routes came from one, asking it to save every elevation chart, and when to
// fetch the map's data again.

import type { CityId } from '@/data/cities/types';

/** Stamped by the service worker on every response it saved (epoch ms). */
export const SAVED_AT_HEADER = 'X-Bikemap-Saved-At';

/**
 * How stale the map's trails and routes may get before returning to the app
 * or regaining signal fetches them again.
 */
const MAP_CONTENT_REFRESH_MS = 30 * 60 * 1000;

const savedAtByUrl = new Map<string, number>();
const listeners = new Set<() => void>();
let oldestSavedAtMs: number | null = null;

/**
 * Records where a trail or route response came from. A saved copy while the
 * browser reports a connection means the network failed or stalled (one
 * bar, a captive portal), which `navigator.onLine` cannot tell; the banner
 * shows it. A fresh response for the same URL clears it.
 */
export function noteContentResponse(
  url: string,
  response: Pick<Response, 'headers'>,
): void {
  // Optional: test doubles for `fetch` often answer without headers, and
  // this bookkeeping must never turn a good response into a failure.
  const savedAtMs = Number(response.headers?.get(SAVED_AT_HEADER));
  if (savedAtMs > 0) {
    savedAtByUrl.set(url, savedAtMs);
  } else {
    savedAtByUrl.delete(url);
  }
  const next =
    savedAtByUrl.size > 0 ? Math.min(...savedAtByUrl.values()) : null;
  if (next === oldestSavedAtMs) return;
  oldestSavedAtMs = next;
  for (const notify of listeners) notify();
}

/** When the oldest saved copy on the map was saved, or null for none. */
export function getOldestSavedContentMs(): number | null {
  return oldestSavedAtMs;
}

export function subscribeSavedContent(notify: () => void): () => void {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

/** The two places a trail's elevation chart loads from, in order. */
export function elevationProfileUrls(
  slug: string,
  city: CityId,
): { database: string; file: string } {
  const encodedSlug = encodeURIComponent(slug);
  return {
    database: `/api/map/elevation/${encodedSlug}?city=${encodeURIComponent(city)}`,
    file: `/data/elevation/${city}/${encodedSlug}.json`,
  };
}

/**
 * Asks the service worker to save what the rider may need offline but has
 * not loaded yet: every trail's elevation chart (about 5 MB a city, skipped
 * by the worker when saved in the last week), and the code that corrects a
 * finished ride's elevation, which otherwise loads only when a ride ends.
 *
 * Waits for the worker to take control on a first launch. Skipped offline
 * and when the browser asks to save data.
 */
export function saveOfflineCopies(city: CityId, trailSlugs: string[]): void {
  const container = navigator.serviceWorker;
  if (!container) return;
  const send = () => {
    const controller = container.controller;
    if (!controller || navigator.onLine === false || prefersSavingData()) {
      return;
    }
    controller.postMessage({
      type: 'bikemap:save-profiles',
      profiles: trailSlugs.map((slug) => elevationProfileUrls(slug, city)),
    });
    void import('./dem').catch(() => {});
  };
  if (container.controller) {
    send();
  } else {
    container.addEventListener('controllerchange', send, { once: true });
  }
}

interface MapContentState {
  isOnline: boolean;
  isVisible: boolean;
  lastLoadedAtMs: number;
  nowMs: number;
  isShowingSavedCopies: boolean;
  /** The map draws runtime routes but has no route source yet. */
  isMissingRoutes?: boolean;
}

/**
 * Whether to fetch the map's trails and routes again: on regaining signal or
 * returning to the app, when what it shows came from saved copies, is older
 * than half an hour, or lacks its routes because their first request failed
 * with no saved copy. Online fetches go through the worker's network-first
 * rule, so this is how a content edit reaches a page that has stayed open.
 */
export function shouldRefreshMapContent({
  isOnline,
  isVisible,
  lastLoadedAtMs,
  nowMs,
  isShowingSavedCopies,
  isMissingRoutes = false,
}: MapContentState): boolean {
  if (!isOnline || !isVisible) return false;
  return (
    isShowingSavedCopies ||
    isMissingRoutes ||
    nowMs - lastLoadedAtMs >= MAP_CONTENT_REFRESH_MS
  );
}

function prefersSavingData(): boolean {
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean };
    }
  ).connection;
  return connection?.saveData === true;
}
