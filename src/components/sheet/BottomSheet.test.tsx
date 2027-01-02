/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { BottomSheet, type SheetSnap } from './BottomSheet';
import { getSheetInset } from '@/utils/sheet-inset';
import { translateYOf } from './sheet-geometry';

const SNAPS: readonly SheetSnap[] = ['peek', 'half', 'full'];

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class ResizeObserver {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('innerHeight', 800);
  // Frames run when the test says so.
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
    setTimeout(() => callback(performance.now()), 0),
  );
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  // jsdom lays nothing out: give the header a height so peek is not zero.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(
    function (this: HTMLElement) {
      return this.querySelector('[data-sheet-handle]') ? 80 : 0;
    },
  );
});

function Sheet({
  isOpen = true,
  snap = 'half',
  onSnap = () => {},
  isDismissible = false,
}: {
  isOpen?: boolean;
  snap?: SheetSnap;
  onSnap?: (snap: SheetSnap | 'closed') => void;
  isDismissible?: boolean;
}) {
  return (
    <BottomSheet
      label="Map menu"
      isOpen={isOpen}
      snap={snap}
      snapPoints={SNAPS}
      onSnap={onSnap}
      isDismissible={isDismissible}
      header={<span>Header</span>}
    >
      <button type="button">Row</button>
    </BottomSheet>
  );
}

/** The sheet tells its parent a frame after it starts moving. */
async function afterReport() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
  });
}

function sheetY(): number {
  return translateYOf(screen.getByRole('dialog').style.transform);
}

/** Drag the header from `fromY` to `toY` over `steps` moves of 16 ms. */
function drag(fromY: number, toY: number, steps = 10) {
  const header = screen.getByText('Header');
  // Event timestamps are read-only and synchronous moves can share a tick.
  function pointer(type: string, clientY: number, timeMs: number) {
    const event = new PointerEvent(type, {
      bubbles: true,
      pointerId: 1,
      button: 0,
      clientX: 100,
      clientY,
    });
    return Object.defineProperty(event, 'timeStamp', { value: 1000 + timeMs });
  }

  fireEvent(header, pointer('pointerdown', fromY, 0));
  for (let i = 1; i <= steps; i += 1) {
    const y = fromY + ((toY - fromY) * i) / steps;
    window.dispatchEvent(pointer('pointermove', y, i * 16));
  }
  window.dispatchEvent(pointer('pointerup', toY, steps * 16));
}

describe('BottomSheet', () => {
  it('rests at the snap it is given and reports the map it covers', () => {
    render(<Sheet snap="half" />);
    expect(sheetY()).toBe(400);
    expect(getSheetInset()).toBe(400);
    expect(screen.getByRole('dialog')).not.toHaveAttribute('aria-modal');
  });

  it('is inert and off the screen while closed', () => {
    render(<Sheet isOpen={false} />);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('inert');
    expect(sheetY()).toBeGreaterThan(800);
  });

  it('reports where a slow drag settles, without re-rendering per move', async () => {
    const onSnap = vi.fn();
    render(<Sheet snap="half" onSnap={onSnap} />);
    // From half (400) to near full (72 + 0 safe area).
    drag(410, 90, 40);
    // The settle starts before the parent hears of it.
    expect(sheetY()).toBe(72);
    expect(onSnap).not.toHaveBeenCalled();
    await afterReport();
    expect(onSnap).toHaveBeenCalledWith('full');
  });

  it('moves a flick one snap on even when it barely moved', async () => {
    const onSnap = vi.fn();
    render(<Sheet snap="half" onSnap={onSnap} />);
    drag(410, 380, 2);
    await afterReport();
    expect(onSnap).toHaveBeenCalledWith('full');
  });

  it('dismisses below the peek only when dismissible', async () => {
    const onSnap = vi.fn();
    const { unmount } = render(<Sheet snap="peek" onSnap={onSnap} />);
    drag(725, 799, 2);
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('peek');
    unmount();
    render(<Sheet snap="peek" onSnap={onSnap} isDismissible />);
    drag(725, 799, 2);
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('closed');
  });

  it('lets a tap through but swallows the click that ends a drag', () => {
    const onClick = vi.fn();
    render(
      <BottomSheet
        label="Map menu"
        isOpen
        snap="half"
        snapPoints={SNAPS}
        onSnap={() => {}}
        header={
          <button type="button" onClick={onClick}>
            Header
          </button>
        }
      >
        <div />
      </BottomSheet>,
    );
    fireEvent.click(screen.getByText('Header'));
    expect(onClick).toHaveBeenCalledOnce();
    drag(410, 200, 5);
    fireEvent.click(screen.getByText('Header'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('lets the next tap through after a touch drag', () => {
    const onClick = vi.fn();
    render(
      <BottomSheet
        label="Map menu"
        isOpen
        snap="half"
        snapPoints={SNAPS}
        onSnap={() => {}}
        header={
          <button type="button" onClick={onClick}>
            Header
          </button>
        }
      >
        <div />
      </BottomSheet>,
    );
    // A touch drag ends without a click of its own...
    drag(410, 200, 5);
    // ...so the rider's next tap, a fresh press, must land.
    fireEvent.pointerDown(screen.getByText('Header'), { pointerId: 2 });
    fireEvent.click(screen.getByText('Header'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('steps between snaps from the keyboard', async () => {
    const onSnap = vi.fn();
    render(<Sheet snap="half" onSnap={onSnap} />);
    const handle = screen.getByRole('button', { name: 'Collapse map menu' });
    expect(handle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(handle, { key: 'ArrowUp' });
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('full');
    // The parent never moved it, so it is still where it went: full.
    fireEvent.keyDown(handle, { key: 'ArrowDown' });
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('half');
    fireEvent.keyDown(screen.getByText('Row'), { key: 'Escape' });
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('peek');
    fireEvent.click(handle);
    await afterReport();
    expect(onSnap).toHaveBeenLastCalledWith('half');
  });

  it('keeps the body out of the tab order at the peek', () => {
    const { rerender } = render(<Sheet snap="half" />);
    const row = screen.getByRole('button', { name: 'Row' });
    row.focus();
    expect(document.activeElement).toBe(row);

    rerender(<Sheet snap="peek" />);
    expect(row.closest('[inert]')).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Expand map menu' }),
    );

    rerender(<Sheet snap="half" />);
    expect(row.closest('[inert]')).toBeNull();
  });

  it('marks the full sheet modal and lets its body scroll', () => {
    render(<Sheet snap="full" />);
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true');
    const body = screen.getByText('Row').closest('[data-scrollable]');
    expect(body).not.toBeNull();
  });

  it('moves focus in from its opener and back out on close', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    const ref = { current: opener };
    opener.focus();
    const { rerender } = render(
      <BottomSheet
        label="Map menu"
        isOpen
        snap="peek"
        snapPoints={SNAPS}
        onSnap={() => {}}
        header={null}
        returnFocusRef={ref}
      >
        <div />
      </BottomSheet>,
    );
    const props = {
      label: 'Map menu',
      isOpen: true,
      snapPoints: SNAPS,
      onSnap: () => {},
      header: null,
      returnFocusRef: ref,
    };
    act(() =>
      rerender(
        <BottomSheet {...props} snap="half">
          <div />
        </BottomSheet>,
      ),
    );
    expect(document.activeElement).toHaveAttribute('data-sheet-handle');
    // Down to the peek: the handle is still there, so focus stays on it.
    act(() =>
      rerender(
        <BottomSheet {...props} snap="peek">
          <div />
        </BottomSheet>,
      ),
    );
    expect(document.activeElement).toHaveAttribute('data-sheet-handle');
    // Off the screen: focus goes back to the opener.
    act(() =>
      rerender(
        <BottomSheet {...props} isOpen={false} snap="peek">
          <div />
        </BottomSheet>,
      ),
    );
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('drops a pending report when it unmounts', async () => {
    const onSnap = vi.fn();
    const { unmount } = render(<Sheet snap="half" onSnap={onSnap} />);
    drag(410, 90, 40);
    unmount();
    await afterReport();
    expect(onSnap).not.toHaveBeenCalled();
  });

  it('leaves a no-drag area to its own touch handling at the top snap', async () => {
    const onSnap = vi.fn();
    render(
      <BottomSheet
        label="Elevation profile"
        isOpen
        snap="full"
        snapPoints={SNAPS}
        onSnap={onSnap}
        header={<span>Header</span>}
      >
        <div data-sheet-no-drag="">
          <span>Chart</span>
        </div>
        <span>Stats</span>
      </BottomSheet>,
    );
    const pull = (target: Element) => {
      fireEvent.touchStart(target, {
        touches: [{ clientX: 100, clientY: 200 }],
      });
      for (let y = 210; y <= 400; y += 10) {
        fireEvent.touchMove(target, {
          touches: [{ clientX: 100, clientY: y }],
        });
      }
      fireEvent.touchEnd(target, { touches: [] });
    };
    // Scrubbing the chart downward is a scrub, not a sheet drag.
    pull(screen.getByText('Chart'));
    await afterReport();
    expect(onSnap).not.toHaveBeenCalled();
    // The same pull elsewhere in the body, from the top of the list, is.
    pull(screen.getByText('Stats'));
    await afterReport();
    expect(onSnap).toHaveBeenCalled();
  });

  it('hands a reversed pull back to the list at the top snap', () => {
    render(
      <BottomSheet
        label="Map menu"
        isOpen
        snap="full"
        snapPoints={SNAPS}
        onSnap={() => {}}
        header={<span>Header</span>}
      >
        <span>Row</span>
      </BottomSheet>,
    );
    const row = screen.getByText('Row');
    fireEvent.touchStart(row, { touches: [{ clientX: 100, clientY: 300 }] });
    // A nudge down from the top is held for a possible sheet drag...
    expect(
      fireEvent.touchMove(row, { touches: [{ clientX: 100, clientY: 303 }] }),
    ).toBe(false);
    // ...but going back up means scrolling: no longer prevented.
    expect(
      fireEvent.touchMove(row, { touches: [{ clientX: 100, clientY: 280 }] }),
    ).toBe(true);
    expect(
      fireEvent.touchMove(row, { touches: [{ clientX: 100, clientY: 250 }] }),
    ).toBe(true);
    fireEvent.touchEnd(row, { touches: [] });
  });
});
