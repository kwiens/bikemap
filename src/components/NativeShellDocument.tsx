'use client';

import { useEffect } from 'react';
import { announcePageReady } from '@/platform/native/page-ready';
import { isInsideNativeShell } from '@/platform/native/transport';

/**
 * Inside the Expo shell: marks `<html data-native-shell>` for the app-only
 * touch rules in globals.css, and tells the shell that a page with no map
 * is ready. Renders nothing, and does nothing in a browser.
 */
export function NativeShellDocument(): null {
  useEffect(() => {
    if (!isInsideNativeShell()) return;
    document.documentElement.setAttribute('data-native-shell', '');
    if (!document.querySelector(`[${AWAITS_MAP_ATTRIBUTE}]`)) {
      announcePageReady();
    }
  }, []);
  return null;
}

const AWAITS_MAP_ATTRIBUTE = 'data-awaits-map';

/** Spread onto the element of every page that mounts Map.tsx (the home
 *  page, the embed): Map.tsx announces that page once the map has drawn,
 *  not this component. Without it the splash lifts over the grey
 *  placeholder. */
export const AWAITS_MAP_PROPS = { [AWAITS_MAP_ATTRIBUTE]: '' };
