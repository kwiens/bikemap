import { describe, expect, it } from 'vitest';
import { safeAreaScript } from './safe-area';

interface FakeRoot {
  attributes: Record<string, string>;
  properties: Record<string, string>;
  setAttribute: (name: string, value: string) => void;
  style: { setProperty: (name: string, value: string) => void };
}

function fakeRoot(): FakeRoot {
  const root: FakeRoot = {
    attributes: {},
    properties: {},
    setAttribute: (name, value) => {
      root.attributes[name] = value;
    },
    style: {
      setProperty: (name, value) => {
        root.properties[name] = value;
      },
    },
  };
  return root;
}

interface FakeDocument {
  documentElement: FakeRoot | null;
}

/** Runs the injected script against stand-ins for `document` and
 *  `MutationObserver`; returns the observer callbacks still registered. */
function inject(document: FakeDocument, script: string): (() => void)[] {
  const callbacks: (() => void)[] = [];
  class FakeObserver {
    constructor(private readonly callback: () => void) {}
    observe() {
      callbacks.push(this.callback);
    }
    disconnect() {
      callbacks.splice(callbacks.indexOf(this.callback), 1);
    }
  }
  new Function('document', 'MutationObserver', script)(document, FakeObserver);
  return callbacks;
}

describe('safe area script', () => {
  it('marks the document and sets each inset in CSS pixels', () => {
    const root = fakeRoot();
    inject(
      { documentElement: root },
      safeAreaScript({ top: 48.38, right: 0, bottom: 24, left: 31.7 }),
    );
    expect(root.attributes).toEqual({ 'data-edge-to-edge': '' });
    expect(root.properties).toEqual({
      '--native-safe-area-inset-top': '48.5px',
      '--native-safe-area-inset-right': '0px',
      '--native-safe-area-inset-bottom': '24px',
      '--native-safe-area-inset-left': '31.5px',
    });
  });

  it('only marks the document when the platform reports its own insets', () => {
    const root = fakeRoot();
    inject({ documentElement: root }, safeAreaScript(null));
    expect(root.attributes).toEqual({ 'data-edge-to-edge': '' });
    expect(root.properties).toEqual({});
  });

  it('never passes a bad measurement through to CSS', () => {
    const root = fakeRoot();
    inject(
      { documentElement: root },
      safeAreaScript({ top: Number.NaN, right: -3, bottom: Infinity, left: 0 }),
    );
    expect(Object.values(root.properties)).toEqual([
      '0px',
      '0px',
      '0px',
      '0px',
    ]);
  });

  it('waits for <html> when it runs before the document has one', () => {
    const document: FakeDocument = { documentElement: null };
    const pending = inject(
      document,
      safeAreaScript({ top: 24, right: 0, bottom: 0, left: 0 }),
    );
    expect(pending).toHaveLength(1);

    // A mutation before <html> exists keeps waiting.
    pending[0]();
    expect(pending).toHaveLength(1);

    const root = fakeRoot();
    document.documentElement = root;
    pending[0]();
    expect(pending).toHaveLength(0);
    expect(root.properties['--native-safe-area-inset-top']).toBe('24px');
  });
});
