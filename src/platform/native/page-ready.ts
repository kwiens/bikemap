import { postToShell } from './transport';

// Module state lives as long as the document, which is exactly the scope of
// the announcement: client-side navigation keeps it, a reload starts over.
let hasAnnounced = false;

/**
 * Tell the shell the first screen is drawn, so it can lift its splash
 * screen over a finished map instead of the grey loading placeholder.
 * Idempotent, and a no-op in a browser. The map page calls it once Mapbox
 * has rendered (or failed to); every other page once it has mounted.
 */
export function announcePageReady(): void {
  if (hasAnnounced) return;
  hasAnnounced = postToShell({ type: 'page/ready' });
}
