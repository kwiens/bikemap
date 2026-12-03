import { describe, expect, it } from 'vitest';
import {
  decodePageEvent,
  isCompatibleHost,
} from '@bikemap/platform/native/protocol';
import { documentStartScript, isDocumentStart } from './document-start';
import { HOST_INFO, decodeCommand } from './host';

const DOCUMENT_START_SCRIPT = documentStartScript(HOST_INFO);

interface FakeWindow {
  __bikemapAppDocumentAnnounced?: boolean;
  __bikemapNative?: Record<string, unknown>;
  ReactNativeWebView?: { postMessage: (data: string) => void };
}

/** Run the injected script against a stand-in for the page's `window`. */
function inject(window: FakeWindow): void {
  new Function('window', DOCUMENT_START_SCRIPT)(window);
}

describe('document start', () => {
  it('announces a document once, however often the script runs in it', () => {
    const posted: string[] = [];
    const window: FakeWindow = {
      ReactNativeWebView: { postMessage: (data) => posted.push(data) },
    };
    inject(window);
    inject(window);
    expect(posted).toHaveLength(1);
    expect(isDocumentStart(posted[0])).toBe(true);
  });

  it('announces again in the next document', () => {
    const posted: string[] = [];
    const bridge = { postMessage: (data: string) => posted.push(data) };
    inject({ ReactNativeWebView: bridge });
    inject({ ReactNativeWebView: bridge });
    expect(posted).toHaveLength(2);
  });

  it('does nothing without the WebView channel', () => {
    expect(() => inject({})).not.toThrow();
  });

  it('is not mistaken for a protocol message by either side', () => {
    const posted: string[] = [];
    inject({ ReactNativeWebView: { postMessage: (d) => posted.push(d) } });
    expect(decodeCommand(posted[0])).toBeNull();
    expect(decodePageEvent(posted[0])).toBeNull();
  });

  it('leaves the host info where the page falls back to looking', () => {
    const window: FakeWindow = {};
    inject(window);
    expect(isCompatibleHost(window.__bikemapNative)).toBe(true);
  });

  it('keeps a `receive` the page installed before the script ran', () => {
    const receive = () => {};
    const window: FakeWindow = { __bikemapNative: { receive } };
    inject(window);
    expect(window.__bikemapNative?.receive).toBe(receive);
    expect(isCompatibleHost(window.__bikemapNative)).toBe(true);
  });

  it('recognises nothing else', () => {
    expect(isDocumentStart('')).toBe(false);
    expect(
      isDocumentStart(
        JSON.stringify({ source: 'bikemap', v: 1, type: 'keepAwake/acquire' }),
      ),
    ).toBe(false);
  });
});
