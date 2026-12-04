'use client';

import { useEffect, useState } from 'react';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { faWifi } from '@fortawesome/free-solid-svg-icons';
import { useIsOffline } from '@/hooks/useIsOffline';
import { formatSavedAge } from '@/utils/format';

/** How often the age in the banner is brought up to date. */
const AGE_REFRESH_MS = 60_000;

/**
 * Tells a rider with no signal that the map is working from saved copies,
 * and how old they are. The basemap needs a connection, so offline it is
 * usually blank and only the city's own trails and routes draw.
 *
 * `contentReadAtMs` is when the server read the page's trails and routes
 * (`CityContent.readAtMs`). A page that loaded online and lost its signal
 * since shows the age of that load; one the service worker served offline
 * shows the age of the last online launch.
 */
export function OfflineBanner({
  contentReadAtMs,
}: {
  contentReadAtMs?: number;
}) {
  const isOffline = useIsOffline();
  const nowMs = useMinuteClock(isOffline);
  if (!isOffline) return null;

  const age =
    contentReadAtMs === undefined
      ? null
      : formatSavedAge(Math.max(0, nowMs - contentReadAtMs));

  return (
    <div
      role="status"
      className="fixed left-1/2 -translate-x-1/2 z-900 top-[calc(4.5rem+env(safe-area-inset-top))] flex items-center gap-2.5 max-w-[calc(100vw-2rem)] bg-black/65 text-white px-4 py-2 rounded-lg shadow-[0_4px_12px_rgba(0,0,0,0.3)] pointer-events-none"
    >
      <FontAwesomeIcon icon={faWifi} className="opacity-60" aria-hidden />
      <span className="text-sm leading-snug">
        <span className="font-semibold">You’re offline.</span>{' '}
        {age
          ? `Trails and routes saved ${age}.`
          : 'Showing saved trails and routes.'}
      </span>
    </div>
  );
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
