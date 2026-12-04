/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface ShellWindow {
  ReactNativeWebView?: { postMessage: (message: string) => void };
}
const w = window as unknown as ShellWindow;

// The once-per-document flag is module state: each test gets a fresh module.
async function load() {
  vi.resetModules();
  return import('./page-ready');
}

describe('announcePageReady', () => {
  let postMessage: ReturnType<typeof vi.fn<(message: string) => void>>;
  beforeEach(() => {
    postMessage = vi.fn<(message: string) => void>();
  });
  afterEach(() => {
    delete w.ReactNativeWebView;
  });

  it('tells the shell once per document', async () => {
    w.ReactNativeWebView = { postMessage };
    const { announcePageReady } = await load();
    announcePageReady();
    announcePageReady();
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(JSON.parse(postMessage.mock.calls[0][0])).toMatchObject({
      source: 'bikemap',
      type: 'page/ready',
    });
  });

  it('does nothing in a browser, and still announces if the channel appears', async () => {
    const { announcePageReady } = await load();
    announcePageReady();
    w.ReactNativeWebView = { postMessage };
    announcePageReady();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });
});
