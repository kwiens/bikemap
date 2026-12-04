/** @vitest-environment jsdom */

import { afterEach, describe, expect, it } from 'vitest';
import {
  peekLaunchAction,
  resetLaunchActionsForTest,
  takeLaunchAction,
} from './launch-action';

function open(path: string, { isInApp }: { isInApp: boolean }) {
  window.history.replaceState(null, '', path);
  const w = window as unknown as { ReactNativeWebView?: unknown };
  if (isInApp) w.ReactNativeWebView = { postMessage: () => {} };
  else delete w.ReactNativeWebView;
  resetLaunchActionsForTest();
}

afterEach(() => {
  open('/', { isInApp: false });
});

describe('launch actions', () => {
  it('runs a shortcut action once inside the app', () => {
    open('/?action=record', { isInApp: true });
    expect(peekLaunchAction('record')).toBe(true);
    expect(takeLaunchAction('trails-near-me')).toBe(false);
    expect(takeLaunchAction('record')).toBe(true);
    expect(takeLaunchAction('record')).toBe(false);
  });

  it('removes the action from the address, keeping the rest', () => {
    open('/?trail=raccoon&action=trails-near-me#map', { isInApp: true });
    expect(takeLaunchAction('trails-near-me')).toBe(true);
    expect(`${window.location.pathname}${window.location.search}`).toBe(
      '/?trail=raccoon',
    );
    expect(window.location.hash).toBe('#map');
  });

  it('ignores the action on the web, but still drops it from the address', () => {
    open('/?action=record', { isInApp: false });
    expect(takeLaunchAction('record')).toBe(false);
    expect(window.location.search).toBe('');
  });

  it('ignores an action it does not know', () => {
    open('/?action=delete-everything', { isInApp: true });
    expect(takeLaunchAction('record')).toBe(false);
  });
});
