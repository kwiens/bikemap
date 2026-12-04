// What the app was opened to do: a home-screen shortcut opens the map with
// `?action=record` or `?action=trails-near-me` (native/src/links.ts). Each
// action runs once per page load, and only inside the app: a link on the web
// must not start a ride recording.

import { isInsideNativeShell } from '@/platform/native/transport';

export type LaunchAction = 'record' | 'trails-near-me';

const LAUNCH_ACTIONS: readonly LaunchAction[] = ['record', 'trails-near-me'];

let pending: Set<LaunchAction> | null = null;

/**
 * True once, for the action this page was opened with. The parameter is
 * removed from the address on first read, so a reload (or the WebView
 * coming back after its process was killed) does not run it again.
 */
export function takeLaunchAction(action: LaunchAction): boolean {
  return readLaunchActions().delete(action);
}

/** Whether the page was opened with `action` and nobody has taken it yet. */
export function peekLaunchAction(action: LaunchAction): boolean {
  return readLaunchActions().has(action);
}

function readLaunchActions(): Set<LaunchAction> {
  if (pending) return pending;
  pending = new Set();
  if (typeof window === 'undefined') return pending;
  const url = new URL(window.location.href);
  const action = url.searchParams.get('action');
  if (action === null) return pending;
  url.searchParams.delete('action');
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );
  if (
    isInsideNativeShell() &&
    LAUNCH_ACTIONS.includes(action as LaunchAction)
  ) {
    pending.add(action as LaunchAction);
  }
  return pending;
}

/** Tests only: forget what was read. */
export function resetLaunchActionsForTest(): void {
  pending = null;
}
