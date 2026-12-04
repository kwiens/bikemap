'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faWifi } from '@fortawesome/free-solid-svg-icons';
import { useIsOffline } from '@/hooks/useIsOffline';
import { formatSavedAge } from '@/utils/format';
import {
  getOldestSavedContentMs,
  subscribeSavedContent,
} from '@/utils/offline-copies';

/** How often the age in the banner is brought up to date. */
const AGE_REFRESH_MS = 60_000;

/**
 * Tells a rider with no signal that the map is working from saved copies,
 * and how old they are. The basemap needs a connection, so offline it is
 * usually blank and only the city's own trails and routes draw.
 *
 * It also shows with a connection the browser calls online when the map's
 * trails or routes still came from saved copies: the network failed or
 * stalled (one bar, a captive portal). It goes once fresh data arrives.
 *
 * The age is the older of `contentReadAtMs`, when the server read the page's
 * trails and routes (`CityContent.readAtMs`), and the saved copies the map
 * drew. A page that loaded online and lost its signal since shows the age
 * of that load; one the service worker served offline, the age of the last
 * online launch.
 */
export function OfflineBanner({
  contentReadAtMs,
}: {
  contentReadAtMs?: number;
}) {
  const isOffline = useIsOffline();
  const savedContentMs = useSyncExternalStore(
    subscribeSavedContent,
    getOldestSavedContentMs,
    noSavedContentOnServer,
  );
  const isShowing = isOffline || savedContentMs !== null;
  const nowMs = useMinuteClock(isShowing);
  if (!isShowing) return null;

  const contentAtMs = Math.min(
    contentReadAtMs ?? Infinity,
    savedContentMs ?? Infinity,
  );
  const age = Number.isFinite(contentAtMs)
    ? formatSavedAge(Math.max(0, nowMs - contentAtMs))
    : null;

  return (
    <div
      role="status"
      className="fixed left-1/2 -translate-x-1/2 z-900 top-[calc(4.5rem+env(safe-area-inset-top))] flex items-center gap-2.5 max-w-[calc(100vw-2rem)] bg-black/65 text-white px-4 py-2 rounded-lg shadow-[0_4px_12px_rgba(0,0,0,0.3)] pointer-events-none"
    >
      <FontAwesomeIcon icon={faWifi} className="opacity-60" aria-hidden />
      <span className="text-sm leading-snug">
        <span className="font-semibold">
          {isOffline ? 'You’re offline.' : 'Weak signal.'}
        </span>{' '}
        {age
          ? `Trails and routes saved ${age}.`
          : 'Showing saved trails and routes.'}
      </span>
    </div>
  );
}

function noSavedContentOnServer(): null {
  return null;
}

/** The current time, refreshed every minute while `isRunning`. */
function useMinuteClock(isRunning: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!isRunning) return;
    setNowMs(Date.now());
    const timer = setInterval(() => setNowMs(Date.now()), AGE_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isRunning]);
  return nowMs;
}
