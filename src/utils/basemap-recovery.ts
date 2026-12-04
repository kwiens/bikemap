// Getting the basemap back after a launch without one.
//
// A launch with no signal either fails outright ("Map unavailable": the
// browser reported a network, so the configured style was tried and failed)
// or draws on the blank offline style. Neither fixes itself when signal
// returns, and `navigator.onLine` can stay true throughout, so no `online`
// event need ever fire. Map.tsx therefore retries on `online`, on returning
// to the app, and on a backing-off timer while either state lasts.

export type BasemapRecoveryStep =
  /** The map has its basemap. */
  | 'none'
  /** Degraded, but an attempt now could not succeed; an event will retry. */
  | 'wait'
  /** The first initialization failed: build the map again. */
  | 'reinitialize'
  /** The map draws on the offline style: swap the basemap back in. */
  | 'restore-style';

interface BasemapState {
  hasFailed: boolean;
  isShowingOfflineStyle: boolean;
  isOnline: boolean;
  isVisible: boolean;
}

/** First retry delay; each failed attempt doubles it. */
const BASEMAP_RETRY_FIRST_DELAY_MS = 5_000;
/** The longest wait between attempts while the app stays open. */
const BASEMAP_RETRY_MAX_DELAY_MS = 5 * 60_000;

/**
 * What to do about the basemap now. Nothing runs in the background (an
 * attempt there would be paid for and unseen). A failed map is rebuilt even
 * while the browser reports no network: the rebuild then draws the city's
 * own layers on the offline style, which beats "Map unavailable". The
 * offline style is only replaced with a network to fetch the basemap.
 */
export function basemapRecoveryStep({
  hasFailed,
  isShowingOfflineStyle,
  isOnline,
  isVisible,
}: BasemapState): BasemapRecoveryStep {
  if (!hasFailed && !isShowingOfflineStyle) return 'none';
  if (!isVisible) return 'wait';
  if (hasFailed) return 'reinitialize';
  return isOnline ? 'restore-style' : 'wait';
}

/** How long to wait before attempt `attempt` (counting from 0). */
export function basemapRetryDelayMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 0), 16);
  return Math.min(
    BASEMAP_RETRY_FIRST_DELAY_MS * 2 ** exponent,
    BASEMAP_RETRY_MAX_DELAY_MS,
  );
}
