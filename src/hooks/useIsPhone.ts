import { useSyncExternalStore } from 'react';
import { isMobileViewport } from './useLayout';

/**
 * Whether the viewport is phone-width, re-rendering when that changes. Phones
 * lay the map chrome out as bottom sheets; wider viewports keep the side
 * panels. Same breakpoint as `isMobileViewport` (Tailwind's `md`).
 *
 * The map is client-only, so the server snapshot is never shown; it says
 * "not a phone" to match the desktop markup the server would have rendered.
 */
export function useIsPhone(): boolean {
  return useSyncExternalStore(subscribeViewport, isMobileViewport, () => false);
}

function subscribeViewport(onChange: () => void): () => void {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}
