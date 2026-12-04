/** @vitest-environment jsdom */

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const announcePageReady = vi.hoisted(() => vi.fn());
vi.mock('@/platform/native/page-ready', () => ({ announcePageReady }));

import { NativeShellDocument } from './NativeShellDocument';

interface ShellWindow {
  ReactNativeWebView?: { postMessage: (message: string) => void };
}
const w = window as unknown as ShellWindow;

describe('NativeShellDocument', () => {
  beforeEach(() => {
    announcePageReady.mockClear();
  });
  afterEach(() => {
    cleanup();
    delete w.ReactNativeWebView;
    document.documentElement.removeAttribute('data-native-shell');
  });

  it('does nothing in a browser', () => {
    render(<NativeShellDocument />);
    expect(document.documentElement.hasAttribute('data-native-shell')).toBe(
      false,
    );
    expect(announcePageReady).not.toHaveBeenCalled();
  });

  it('marks the document and announces a page with no map', () => {
    w.ReactNativeWebView = { postMessage: vi.fn() };
    render(
      <>
        <main>About</main>
        <NativeShellDocument />
      </>,
    );
    expect(document.documentElement.hasAttribute('data-native-shell')).toBe(
      true,
    );
    expect(announcePageReady).toHaveBeenCalledTimes(1);
  });

  it('leaves a map page to announce itself once the map has drawn', () => {
    w.ReactNativeWebView = { postMessage: vi.fn() };
    render(
      <>
        <main data-awaits-map>Loading map...</main>
        <NativeShellDocument />
      </>,
    );
    expect(document.documentElement.hasAttribute('data-native-shell')).toBe(
      true,
    );
    expect(announcePageReady).not.toHaveBeenCalled();
  });
});
