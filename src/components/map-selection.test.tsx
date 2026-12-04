/** @vitest-environment jsdom */

import { act, cleanup, render } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlatformProvider } from '@/platform/context';
import type { PlatformServices } from '@/platform/types';
import { createWebPlatform } from '@/platform/web';
import { MapSelectionProvider, useMapSelectionStore } from './map-selection';

afterEach(cleanup);

function renderStore() {
  const play = vi.fn();
  const services: PlatformServices = {
    ...createWebPlatform(),
    haptics: { isSupported: () => true, play },
  };
  let store!: ReturnType<typeof useMapSelectionStore>;
  function Capture() {
    const value = useMapSelectionStore();
    useEffect(() => {
      store = value;
    }, [value]);
    return null;
  }
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <PlatformProvider services={services}>
        <MapSelectionProvider>{children}</MapSelectionProvider>
      </PlatformProvider>
    );
  }
  render(<Capture />, { wrapper: Wrapper });
  return { store: () => store, play };
}

describe('selection haptics', () => {
  it('plays for a route or trail the rider chose', () => {
    const { store, play } = renderStore();
    act(() => {
      store().select(
        { kind: 'route', routeId: 'riverwalk' },
        { isRiderChoice: true },
      );
      store().select(
        { kind: 'trail', trailName: 'Lookout' },
        { isRiderChoice: true },
      );
    });
    expect(play.mock.calls).toEqual([['selection'], ['selection']]);
  });

  it('stays silent for a deep link, a detected trail, an area or a clear', () => {
    const { store, play } = renderStore();
    act(() => {
      store().select({ kind: 'route', routeId: 'riverwalk' });
      store().select({
        kind: 'trail',
        trailName: 'Lookout',
        autoDetected: true,
      });
      store().select(
        { kind: 'area', areaName: 'Raccoon' },
        { isRiderChoice: true },
      );
      store().select(null, { isRiderChoice: true });
    });
    expect(play).not.toHaveBeenCalled();
  });

  it('plays for a tapped nationwide trail', async () => {
    const { store, play } = renderStore();
    await act(() => store().selectOsmTrail([], async () => null));
    expect(play).toHaveBeenCalledWith('selection');
  });
});
