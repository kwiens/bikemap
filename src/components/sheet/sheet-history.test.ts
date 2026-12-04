/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { replaceUrl, resetSheetHistory, useBackDismiss } from './sheet-history';

// jsdom's history.back() is asynchronous, as in browsers; give it a turn.
async function settle() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

describe('useBackDismiss', () => {
  beforeEach(() => {
    resetSheetHistory();
    window.history.replaceState(null, '', '/');
  });

  afterEach(async () => {
    await settle();
  });

  it('pushes one entry while open and closes on back', async () => {
    const onBack = vi.fn();
    const before = window.history.length;
    renderHook(() => useBackDismiss('menu', true, onBack));
    expect(window.history.length).toBe(before + 1);
    window.history.back();
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('pops its own entry when the sheet closes some other way', async () => {
    const onBack = vi.fn();
    const { rerender } = renderHook(
      ({ isOpen }) => useBackDismiss('menu', isOpen, onBack),
      { initialProps: { isOpen: true } },
    );
    expect(window.history.state?.__bikemapSheet).toBeTruthy();
    rerender({ isOpen: false });
    await settle();
    expect(window.history.state?.__bikemapSheet).toBeUndefined();
    expect(onBack).not.toHaveBeenCalled();
  });

  it('keeps a URL written while the entry was current', async () => {
    const { rerender } = renderHook(
      ({ isOpen }) => useBackDismiss('menu', isOpen, () => {}),
      { initialProps: { isOpen: true } },
    );
    // Choosing a trail writes ?trail= and closes the menu in the same tap.
    replaceUrl('/?trail=chalkeye');
    rerender({ isOpen: false });
    replaceUrl('/?trail=chalkeye');
    await settle();
    expect(window.location.search).toBe('?trail=chalkeye');
  });

  it('adopts its own entry after a reload, so one back closes it', async () => {
    // As after a reload, or back from another page, with the menu open.
    // The page below, then the sheet entry the page reloaded on.
    window.history.pushState(null, '');
    window.history.replaceState({ __bikemapSheet: 'old' }, '');
    const length = window.history.length;
    const onBack = vi.fn();
    renderHook(() => useBackDismiss('menu', true, onBack));
    // It takes that entry over rather than stacking a second one on it.
    expect(window.history.length).toBe(length);
    window.history.back();
    await settle();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('hands the entry from one sheet to the next without popping', async () => {
    const onMenuBack = vi.fn();
    const onRidesBack = vi.fn();
    const { rerender } = renderHook(
      ({ sheet }) => {
        useBackDismiss('menu', sheet === 'menu', onMenuBack);
        useBackDismiss('rides', sheet === 'rides', onRidesBack);
      },
      { initialProps: { sheet: 'menu' } },
    );
    const length = window.history.length;
    rerender({ sheet: 'rides' });
    await settle();
    expect(window.history.length).toBe(length);
    expect(window.history.state?.__bikemapSheet).toBeTruthy();
    window.history.back();
    await settle();
    expect(onRidesBack).toHaveBeenCalledOnce();
    expect(onMenuBack).not.toHaveBeenCalled();
  });
});
