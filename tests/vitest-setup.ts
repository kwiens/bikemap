import { afterAll, afterEach, beforeAll, vi } from 'vitest';

// DOM matchers are only useful in the files that opt into jsdom. Avoid loading
// Testing Library's matcher bundle in every pure Node test worker.
if (typeof document !== 'undefined') {
  await import('@testing-library/jest-dom/vitest');

  // jsdom evaluates media queries against a fixed viewport. Keep cached
  // width queries in sync with the innerWidth set by each layout test.
  const matchMedia = window.matchMedia.bind(window);
  window.matchMedia = (query) => {
    const result = matchMedia(query);
    const width = /^\(max-width: (\d+)px\)$/.exec(query);
    if (width) {
      Object.defineProperty(result, 'matches', {
        get: () => window.innerWidth <= Number(width[1]),
      });
    }
    return result;
  };
}

// Store original console methods
const originalConsoleLog = console.log;
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleInfo = console.info;

// Automatically restore all mocks between tests
afterEach(() => {
  vi.restoreAllMocks();
});

// Mock console methods to silence output during tests
beforeAll(() => {
  console.log = vi.fn();
  console.error = vi.fn();
  console.warn = vi.fn();
  console.info = vi.fn();
});

// Restore console methods after all tests
afterAll(() => {
  console.log = originalConsoleLog;
  console.error = originalConsoleError;
  console.warn = originalConsoleWarn;
  console.info = originalConsoleInfo;
  vi.restoreAllMocks();
});

// Create a global fetch mock
beforeAll(() => {
  global.fetch = vi.fn();
});

// Restore fetch after all tests
afterAll(() => {
  vi.restoreAllMocks();
});
