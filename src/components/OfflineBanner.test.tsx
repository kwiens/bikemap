/** @vitest-environment jsdom */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SAVED_AT_HEADER, noteContentResponse } from '@/utils/offline-copies';
import { OfflineBanner } from './OfflineBanner';

const HOUR_MS = 60 * 60 * 1000;
const TRAILS = '/api/map/trails?city=chattanooga';

let isOnline = true;

beforeEach(() => {
  isOnline = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => isOnline);
});

afterEach(() => {
  act(() => noteContentResponse(TRAILS, new Response('{}')));
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function goOffline() {
  act(() => {
    isOnline = false;
    window.dispatchEvent(new Event('offline'));
  });
}

describe('OfflineBanner', () => {
  it('stays out of the way online', () => {
    render(<OfflineBanner contentReadAtMs={Date.now()} />);

    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says the rider is offline and how old the trails are', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    render(<OfflineBanner contentReadAtMs={Date.now() - 3 * HOUR_MS} />);

    goOffline();

    expect(screen.getByRole('status').textContent).toBe(
      'You’re offline. Trails and routes saved 3 hours ago.',
    );
  });

  it('keeps the age current while offline', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    render(<OfflineBanner contentReadAtMs={Date.now()} />);
    goOffline();
    expect(screen.getByRole('status').textContent).toContain('just now');

    act(() => {
      vi.advanceTimersByTime(5 * 60_000);
    });

    expect(screen.getByRole('status').textContent).toContain('5 minutes ago');
  });

  it('goes away when the signal comes back', () => {
    render(<OfflineBanner contentReadAtMs={Date.now()} />);
    goOffline();

    act(() => {
      isOnline = true;
      window.dispatchEvent(new Event('online'));
    });

    expect(screen.queryByRole('status')).toBeNull();
  });

  it('calls out a weak signal when the map drew saved copies while online', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval'] });
    render(<OfflineBanner contentReadAtMs={Date.now()} />);

    act(() =>
      noteContentResponse(
        TRAILS,
        new Response('{}', {
          headers: { [SAVED_AT_HEADER]: String(Date.now() - 2 * 24 * HOUR_MS) },
        }),
      ),
    );

    expect(screen.getByRole('status').textContent).toBe(
      'Weak signal. Trails and routes saved 2 days ago.',
    );

    act(() => noteContentResponse(TRAILS, new Response('{}')));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('does without an age when the page did not record one', () => {
    render(<OfflineBanner />);

    goOffline();

    expect(screen.getByRole('status').textContent).toBe(
      'You’re offline. Showing saved trails and routes.',
    );
  });
});
