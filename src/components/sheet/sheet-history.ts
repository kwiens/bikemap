import { useEffect, useRef } from 'react';

/**
 * The back button closes an open phone sheet, as it does in native apps.
 *
 * Opening a sheet pushes one history entry; pressing back pops it and the
 * sheet closes. The Expo shell's Android back button calls the WebView's
 * `goBack()`, so the same entry serves both. Closing the sheet any other way
 * (a drag, a tap, a selection) pops the entry itself, so the history never
 * fills with stale entries the rider has to back through.
 *
 * There is one entry, shared by every sheet: switching straight from one
 * sheet to another hands it over rather than popping and pushing, which would
 * race (`history.back()` completes asynchronously, after the push).
 *
 * The URL is part of the entry: the trail page writes `?trail=` while a
 * sheet's entry is current (choosing a trail in the menu closes the menu in
 * the same tap). Popping the entry carries its URL over to the entry below,
 * and anything that rewrites the URL goes through `replaceUrl`, so a write
 * between our `back()` and its `popstate` lands there too.
 */
const STATE_KEY = '__bikemapSheet';

let activeKey: string | null = null;
let hasEntry = false;
// Each push gets its own id: an older entry (from before a reload, say) may
// carry the same sheet key, and backing onto it must still close the sheet.
let entryId = '';
let entryCount = 0;
let isBackPending = false;
// The URL our entry carries, to hand on to the entry below when it pops.
let entryUrl: string | null = null;
let isListening = false;
const backHandlers = new Map<string, () => void>();

function handlePopState(): void {
  if (isBackPending) {
    isBackPending = false;
    carryEntryUrl();
    // A sheet opened while our pop was in flight gets its entry now.
    if (activeKey !== null && !hasEntry) openEntry();
    return;
  }
  const state = window.history.state as Record<string, unknown> | null;
  if (!hasEntry || state?.[STATE_KEY] === entryId) return;
  // The rider went back past our entry: close whichever sheet owned it.
  const key = activeKey;
  hasEntry = false;
  activeKey = null;
  carryEntryUrl();
  if (key) backHandlers.get(key)?.();
}

function carryEntryUrl(): void {
  if (entryUrl !== null && entryUrl !== currentUrl()) {
    window.history.replaceState(window.history.state, '', entryUrl);
  }
  entryUrl = null;
}

function ensureListening(): void {
  if (isListening) return;
  isListening = true;
  window.addEventListener('popstate', handlePopState);
}

function activate(key: string): void {
  ensureListening();
  activeKey = key;
  // The entry below is not settled until our own pop lands (handlePopState
  // opens one then).
  if (hasEntry || isBackPending) return;
  openEntry();
}

function openEntry(): void {
  // A page that reloads on its own sheet entry (a reload, or back from
  // another page) adopts it: pushing a second one would leave the old one
  // as a dead back press.
  const current = (window.history.state as Record<string, unknown> | null)?.[
    STATE_KEY
  ];
  if (typeof current === 'string') {
    entryId = current;
    hasEntry = true;
    entryUrl = currentUrl();
    return;
  }
  entryCount += 1;
  entryId = `${Date.now().toString(36)}-${entryCount}`;
  const state = {
    ...(window.history.state as Record<string, unknown> | null),
    [STATE_KEY]: entryId,
  };
  window.history.pushState(state, '');
  hasEntry = true;
  entryUrl = currentUrl();
}

function deactivate(key: string): void {
  if (activeKey !== key) return;
  activeKey = null;
  // Another sheet opening in the same update takes the entry over instead.
  queueMicrotask(() => {
    if (activeKey !== null || !hasEntry) return;
    hasEntry = false;
    isBackPending = true;
    window.history.back();
  });
}

function currentUrl(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

/** `history.replaceState` for the current URL that survives a pending pop. */
export function replaceUrl(url: string): void {
  if (hasEntry || isBackPending) entryUrl = url;
  if (isBackPending) return;
  window.history.replaceState(window.history.state, '', url);
}

/**
 * Hold a history entry while `isActive`, and call `onBack` if the rider
 * navigates back past it. `key` names the sheet and must be unique.
 */
export function useBackDismiss(
  key: string,
  isActive: boolean,
  onBack: () => void,
): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    backHandlers.set(key, () => onBackRef.current());
    return () => {
      backHandlers.delete(key);
    };
  }, [key]);

  useEffect(() => {
    if (!isActive) return;
    activate(key);
    return () => deactivate(key);
  }, [key, isActive]);
}

/** Test-only: forget all state between cases. */
export function resetSheetHistory(): void {
  activeKey = null;
  hasEntry = false;
  isBackPending = false;
  entryUrl = null;
}
