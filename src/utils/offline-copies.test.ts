/** @vitest-environment jsdom */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SAVED_AT_HEADER,
  elevationProfileUrls,
  getOldestSavedContentMs,
  noteContentResponse,
  saveOfflineCopies,
  shouldRefreshMapContent,
  subscribeSavedContent,
} from './offline-copies';

vi.mock('./dem', () => ({}));

const TRAILS = '/api/map/trails?city=chattanooga';
const ROUTES = '/api/map/routes?city=chattanooga';

function saved(savedAtMs: number) {
  return new Response('{}', {
    headers: { [SAVED_AT_HEADER]: String(savedAtMs) },
  });
}

afterEach(() => {
  // Module state: leave nothing marked as saved for the next test.
  noteContentResponse(TRAILS, new Response('{}'));
  noteContentResponse(ROUTES, new Response('{}'));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saved copies on the map', () => {
  it('reports the oldest saved copy and clears it when fresh data arrives', () => {
    const notify = vi.fn();
    const unsubscribe = subscribeSavedContent(notify);

    noteContentResponse(TRAILS, saved(2_000));
    noteContentResponse(ROUTES, saved(1_000));
    expect(getOldestSavedContentMs()).toBe(1_000);

    noteContentResponse(ROUTES, new Response('{}'));
    expect(getOldestSavedContentMs()).toBe(2_000);
    noteContentResponse(TRAILS, new Response('{}'));
    expect(getOldestSavedContentMs()).toBeNull();

    // 2 000, then 1 000, back to 2 000, then none.
    expect(notify).toHaveBeenCalledTimes(4);
    unsubscribe();
  });

  it('does not notify when nothing changed', () => {
    const notify = vi.fn();
    const unsubscribe = subscribeSavedContent(notify);

    noteContentResponse(TRAILS, new Response('{}'));

    expect(notify).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe('elevationProfileUrls', () => {
  it('builds the database and file URLs the chart loads, encoded', () => {
    expect(elevationProfileUrls('lower/upper', 'bend')).toEqual({
      database: '/api/map/elevation/lower%2Fupper?city=bend',
      file: '/data/elevation/bend/lower%2Fupper.json',
    });
  });
});

describe('shouldRefreshMapContent', () => {
  const base = {
    isOnline: true,
    isVisible: true,
    lastLoadedAtMs: 0,
    nowMs: 60_000,
    isShowingSavedCopies: false,
  };

  it('refreshes saved copies as soon as there is signal', () => {
    expect(
      shouldRefreshMapContent({ ...base, isShowingSavedCopies: true }),
    ).toBe(true);
  });

  it('refreshes fresh data only once it is half an hour old', () => {
    expect(shouldRefreshMapContent(base)).toBe(false);
    expect(shouldRefreshMapContent({ ...base, nowMs: 30 * 60_000 })).toBe(true);
  });

  it('asks again for routes the launch could not load', () => {
    expect(shouldRefreshMapContent({ ...base, isMissingRoutes: true })).toBe(
      true,
    );
    expect(
      shouldRefreshMapContent({
        ...base,
        isMissingRoutes: true,
        isOnline: false,
      }),
    ).toBe(false);
  });

  it('never refreshes offline or in the background', () => {
    const stale = { ...base, isShowingSavedCopies: true };
    expect(shouldRefreshMapContent({ ...stale, isOnline: false })).toBe(false);
    expect(shouldRefreshMapContent({ ...stale, isVisible: false })).toBe(false);
  });
});

describe('saveOfflineCopies', () => {
  function stubWorker(controller: { postMessage: () => void } | null) {
    const container = Object.assign(new EventTarget(), { controller });
    vi.stubGlobal('navigator', {
      ...navigator,
      onLine: true,
      serviceWorker: container,
    });
    return container;
  }

  it('asks the worker to save every trail’s chart', () => {
    const controller = { postMessage: vi.fn() };
    stubWorker(controller);

    saveOfflineCopies('chattanooga', ['bauxite', 'lookout']);

    expect(controller.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'bikemap:save-profiles',
      profiles: [
        elevationProfileUrls('bauxite', 'chattanooga'),
        elevationProfileUrls('lookout', 'chattanooga'),
      ],
    });
  });

  it('waits for the worker to take over on a first launch', () => {
    const container = stubWorker(null);
    const controller = { postMessage: vi.fn() };

    saveOfflineCopies('bend', ['tiddlywinks']);
    expect(controller.postMessage).not.toHaveBeenCalled();

    container.controller = controller;
    container.dispatchEvent(new Event('controllerchange'));
    expect(controller.postMessage).toHaveBeenCalledOnce();
  });

  it('saves nothing offline', () => {
    const controller = { postMessage: vi.fn() };
    const container = Object.assign(new EventTarget(), { controller });
    vi.stubGlobal('navigator', { onLine: false, serviceWorker: container });

    saveOfflineCopies('bend', ['tiddlywinks']);

    expect(controller.postMessage).not.toHaveBeenCalled();
  });

  it('saves nothing when the browser asks to save data', () => {
    const controller = { postMessage: vi.fn() };
    const container = Object.assign(new EventTarget(), { controller });
    vi.stubGlobal('navigator', {
      onLine: true,
      serviceWorker: container,
      connection: { saveData: true },
    });

    saveOfflineCopies('bend', ['tiddlywinks']);

    expect(controller.postMessage).not.toHaveBeenCalled();
  });
});
