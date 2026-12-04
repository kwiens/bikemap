/** @vitest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordedRide } from '@/data/ride';
import { MAP_EVENTS, onMapEvent } from '@/events';
import { PlatformProvider } from '@/platform/context';
import type { RideStoreService } from '@/platform/types';
import { createWebPlatform } from '@/platform/web';
import { RideDetail } from './RideDetail';

const RIDE: RecordedRide = {
  id: 'r1',
  name: 'Riverwalk',
  startTime: Date.UTC(2026, 5, 1, 14),
  endTime: Date.UTC(2026, 5, 1, 15),
  points: [],
  stats: {
    distance: 1000,
    elapsedTime: 3_600_000,
    movingTime: 3_000_000,
    avgSpeed: 3,
    maxSpeed: 6,
    elevationGain: 10,
    elevationLoss: 10,
    elevationMin: 200,
    elevationMax: 210,
  },
  bounds: [0, 0, 0, 0],
};

function renderDetail(rides: Partial<RideStoreService>) {
  const platform = createWebPlatform();
  const onDeleted = vi.fn();
  render(
    <PlatformProvider
      services={{ ...platform, rides: { ...platform.rides, ...rides } }}
    >
      <RideDetail ride={RIDE} onClose={() => {}} onDeleted={onDeleted} />
    </PlatformProvider>,
  );
  const toasts: string[] = [];
  const stop = onMapEvent(MAP_EVENTS.TOAST, (detail) =>
    toasts.push(detail.message),
  );
  return { onDeleted, toasts, stop };
}

afterEach(cleanup);

describe('RideDetail', () => {
  it('deletes through the ride store', async () => {
    const remove = vi.fn(async () => {});
    const { onDeleted } = renderDetail({ delete: remove });
    fireEvent.click(screen.getByText('Delete'));
    fireEvent.click(screen.getByText('Confirm Delete'));
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(remove).toHaveBeenCalledWith('r1');
  });

  it('keeps the ride open and says so when the delete fails', async () => {
    const { onDeleted, toasts, stop } = renderDetail({
      delete: vi.fn(async () => {
        throw new Error('storage');
      }),
    });
    fireEvent.click(screen.getByText('Delete'));
    fireEvent.click(screen.getByText('Confirm Delete'));
    await waitFor(() => expect(toasts).toEqual(['Could not delete the ride']));
    expect(onDeleted).not.toHaveBeenCalled();
    expect(screen.getByText('Delete')).toBeTruthy();
    stop();
  });

  it('puts the old name back when a rename fails', async () => {
    const { toasts, stop } = renderDetail({
      rename: vi.fn(async () => {
        throw new Error('storage');
      }),
    });
    fireEvent.click(screen.getAllByRole('button')[1]);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Hills' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(toasts).toEqual(['Could not rename the ride']));
    expect(screen.getByText('Riverwalk')).toBeTruthy();
    stop();
  });
});
