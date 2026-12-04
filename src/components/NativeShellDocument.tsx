'use client';

import { useEffect } from 'react';
import { announcePageReady } from '@/platform/native/page-ready';
import { isInsideNativeShell } from '@/platform/native/transport';

/** Marks a page whose first screen is a map: Map.tsx announces it instead. */
export const AWAITS_MAP_ATTRIBUTE = 'data-awaits-map';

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
