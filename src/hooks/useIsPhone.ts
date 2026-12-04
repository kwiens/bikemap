import { useSyncExternalStore } from 'react';
import { isMobileViewport } from './useLayout';

/** Tailwind's `md` breakpoint, as `isMobileViewport` draws it. */
const PHONE_QUERY = '(max-width: 767px)';

/**
 * Whether the viewport is phone-width, re-rendering when that changes. Phones
 * lay the map chrome out as bottom sheets; wider viewports keep the side
 * panels.
 *
 * Read through `matchMedia` where there is one: `innerWidth` forces a style
 * and layout flush when the page has pending style changes, which is exactly
 * when a sheet has just been moved and React renders in response.
 *
 * The map is client-only, so the server snapshot is never shown; it says
 * "not a phone" to match the desktop markup the server would have rendered.
 */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribeViewport, isPhone, () => false);
}

let query: MediaQueryList | null | undefined;

function phoneQuery(): MediaQueryList | null {
  if (query === undefined) {
    query =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(PHONE_QUERY)
        : null;
  }
  return query;
}

function isPhone(): boolean {
  return phoneQuery()?.matches ?? isMobileViewport();
}

function subscribeViewport(onChange: () => void): () => void {
  const mediaQuery = phoneQuery();
  if (mediaQuery) {
    mediaQuery.addEventListener('change', onChange);
    return () => mediaQuery.removeEventListener('change', onChange);
  }
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}
