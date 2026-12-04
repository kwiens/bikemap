import { useSyncExternalStore } from 'react';
import { isMobileViewport, mobileViewportQuery } from './useLayout';

/**
 * Whether the viewport is phone-width (`isMobileViewport`), re-rendering
 * when that changes. Phones lay the map chrome out as bottom sheets; wider
 * viewports keep the side panels.
 *
 * The map is client-only, so the server snapshot is never shown; it says
 * "not a phone" to match the desktop markup the server would have rendered.
 */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribeViewport, isMobileViewport, () => false);
}

function subscribeViewport(onChange: () => void): () => void {
  const query = mobileViewportQuery();
  if (query) {
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}
