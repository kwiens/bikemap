'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '@/lib/utils';
import {
  releaseVelocity,
  resolveSnap,
  rubberband,
  springEasing,
  type DragSample,
  type SnapTarget,
} from '@/utils/sheet-physics';
import { prefersReducedMotion } from '@/utils/reduced-motion';
import { setSheetInset } from '@/utils/sheet-inset';
import {
  EMPTY_METRICS,
  SHEET_OVERHANG_PX,
  highestSnap,
  lowestOf,
  orderedSnaps,
  sameMetrics,
  sheetHeight,
  translateYOf,
  yFor,
  type SheetMetrics,
  type SheetSnap,
} from './sheet-geometry';

export type { SheetSnap } from './sheet-geometry';

/**
 * A draggable bottom sheet for the phone layout.
 *
 * Motion stays on the compositor: a drag writes `transform` straight to the
 * element once per animation frame (no React state, no layout), and a settle
 * is a CSS transform transition whose easing is a spring sampled from the
 * release velocity (`springEasing`). React renders only when the sheet
 * comes to a different snap point.
 *
 * The sheet is always as tall as its fully open state and slides by its
 * `translateY`, so moving it never changes the size of anything inside it.
 * Its body scrolls only at the top snap; below that, a drag anywhere on the
 * sheet moves the sheet.
 *
 * Where it rests is the parent's to decide (`isOpen`, `snap`): the sheet
 * reports where a gesture or key press left it through `onSnap`, and the
 * parent answers by passing that snap back (or something else).
 */
export function BottomSheet({
  id,
  label,
  isOpen,
  snap,
  snapPoints,
  onSnap,
  isDismissible = false,
  header,
  children,
  className,
  returnFocusRef,
}: BottomSheetProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const insetProbeRef = useRef<HTMLSpanElement>(null);
  const [sheetId] = useState(() => `sheet-${(nextSheetId += 1)}`);

  // Where the sheet is going (or resting): a snap name, or 'closed'.
  const targetRef = useRef<SheetSnap | 'closed'>('closed');
  const metricsRef = useRef<SheetMetrics>(EMPTY_METRICS);
  const dragRef = useRef<DragState | null>(null);
  const frameRef = useRef(0);
  const reportFrameRef = useRef(0);
  const reportTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Rendered state, updated only when the sheet heads to a new snap.
  const [restingAt, setRestingAt] = useState<SheetSnap | 'closed'>('closed');

  const propsRef = useRef({ isOpen, snap, snapPoints, isDismissible, onSnap });
  propsRef.current = { isOpen, snap, snapPoints, isDismissible, onSnap };

  const topSnap = highestSnap(snapPoints);
  const lowestSnap = lowestOf(snapPoints);
  const isScrollable = restingAt === topSnap;
  // At the peek only the header is on the screen; the body below it must not
  // take keyboard focus the rider cannot see.
  const isBodyHidden = restingAt === 'peek';

  /** Viewport, safe areas and the header/content heights, read from layout. */
  const readMetrics = useCallback((): SheetMetrics | null => {
    const probe = insetProbeRef.current;
    if (!probe) return null;
    const probeStyle = getComputedStyle(probe);
    return {
      viewportHeight: window.innerHeight,
      safeTop: parseFloat(probeStyle.paddingTop) || 0,
      safeBottom: parseFloat(probeStyle.paddingBottom) || 0,
      headerHeight: headerRef.current?.offsetHeight ?? 0,
      contentHeight: contentRef.current?.offsetHeight ?? 0,
    };
  }, []);

  const applyMetrics = useCallback((metrics: SheetMetrics) => {
    const previous = metricsRef.current;
    metricsRef.current = metrics;
    if (
      sheetRef.current &&
      metrics.viewportHeight !== previous.viewportHeight
    ) {
      sheetRef.current.style.height = `${sheetHeight(metrics)}px`;
    }
    return previous;
  }, []);

  /**
   * Move to `target`, carrying `velocity` (px/ms, + is down) into it. Runs
   * once per snap change, so it re-reads the sizes rather than trusting the
   * last observation: content that rendered in the same commit as the open
   * (a profile arriving with its selection) is measured before the sheet
   * picks its height.
   */
  const settle = useCallback(
    (target: SheetSnap | 'closed', velocityPxPerMs = 0) => {
      const sheet = sheetRef.current;
      if (!sheet) return;
      const fresh = dragRef.current ? null : readMetrics();
      if (fresh) applyMetrics(fresh);
      const metrics = metricsRef.current;
      const toY = yFor(target, metrics);
      const fromY = currentY(sheet);
      targetRef.current = target;
      setRestingAt(target);
      setSheetInset(
        sheetId,
        target === 'closed' ? 0 : metrics.viewportHeight - toY,
      );

      const distance = Math.abs(toY - fromY);
      if (distance < 0.5 || prefersReducedMotion()) {
        sheet.style.transition = 'none';
        sheet.style.transform = translate(toY);
        return;
      }
      const towardTarget = Math.sign(toY - fromY) * velocityPxPerMs;
      const { easing, durationMs } = springEasing(
        distance,
        towardTarget,
        target === 'closed' ? 1 : undefined,
      );
      sheet.style.transition = `transform ${durationMs}ms ${easing}`;
      sheet.style.transform = translate(toY);
    },
    [sheetId, readMetrics, applyMetrics],
  );

  // Re-measured on resize and content changes, never during a drag frame.
  const measure = useCallback(() => {
    const metrics = readMetrics();
    if (!metrics) return;
    const previous = applyMetrics(metrics);
    // Follow the snap as it moves: a rotation, or content that grew.
    if (
      previous !== EMPTY_METRICS &&
      !dragRef.current &&
      !sameMetrics(previous, metrics)
    ) {
      settle(targetRef.current);
    }
  }, [readMetrics, applyMetrics, settle]);

  /**
   * Go to `target` on the rider's say-so: start the settle now, then tell the
   * parent a frame later. The parent's answer is a React render of whatever
   * the sheet holds, which can take a while on a slow phone; the settle is
   * a compositor animation, so once its first frame is out that render no
   * longer holds it back, but a render that ran first would.
   */
  /** Drop a report not yet sent: a newer snap, or the sheet unmounting
   *  (a phone rotated past the breakpoint must not hear a stale one). */
  const cancelReport = useCallback(() => {
    cancelAnimationFrame(reportFrameRef.current);
    reportFrameRef.current = 0;
    if (reportTimerRef.current) clearTimeout(reportTimerRef.current);
    reportTimerRef.current = null;
  }, []);

  const requestSnap = useCallback(
    (target: SheetSnap | 'closed', velocityPxPerMs = 0) => {
      settle(target, velocityPxPerMs);
      cancelReport();
      reportFrameRef.current = requestAnimationFrame(() => {
        reportFrameRef.current = 0;
        reportTimerRef.current = setTimeout(() => {
          reportTimerRef.current = null;
          propsRef.current.onSnap(target);
        }, 0);
      });
    },
    [settle, cancelReport],
  );

  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet) return;
    // Start below the screen so the first open slides in. Strict Mode
    // replays this effect after the open below has started; the replay
    // keeps that target rather than snapping back off the screen.
    measure();
    const target = targetRef.current;
    const y = yFor(target, metricsRef.current);
    sheet.style.transform = translate(y);
    // The replay also restores the inset its cleanup withdrew.
    if (target !== 'closed') {
      setSheetInset(sheetId, metricsRef.current.viewportHeight - y);
    }
    const observer = new ResizeObserver(measure);
    if (headerRef.current) observer.observe(headerRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      cancelAnimationFrame(frameRef.current);
      cancelReport();
      setSheetInset(sheetId, 0);
    };
  }, [measure, sheetId, cancelReport]);

  // Follow the parent's choice of snap.
  useLayoutEffect(() => {
    const desired = isOpen ? snap : 'closed';
    if (desired === targetRef.current || dragRef.current) return;
    const sheet = sheetRef.current;
    // Commit the starting transform so the transition runs from it.
    if (sheet) void sheet.offsetHeight;
    settle(desired);
  }, [isOpen, snap, settle]);

  // Focus: into the sheet when its opener was just used, back to the opener
  // when the sheet closes with focus inside it.
  const isExpanded = isOpen && snap !== lowestSnap;
  useEffect(() => {
    const sheet = sheetRef.current;
    const opener = returnFocusRef?.current;
    if (!sheet || !opener) return;
    if (isExpanded && document.activeElement === opener) {
      sheet.querySelector<HTMLElement>('[data-sheet-handle]')?.focus();
    }
  }, [isExpanded, returnFocusRef]);
  // Only a sheet that leaves the screen hands focus back. One that steps
  // down to its peek keeps it on the handle, which is still there to press.
  // A layout effect, so it runs before the browser drops focus from the
  // newly inert sheet.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const opener = returnFocusRef?.current;
    if (!isOpen && sheet && opener && sheet.contains(document.activeElement)) {
      opener.focus();
    }
  }, [isOpen, returnFocusRef]);

  // Stepping down to the peek with focus in the body would drop it when the
  // body turns inert; the handle stays on the screen to take it.
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    const body = bodyRef.current;
    if (!isBodyHidden || !sheet || !body) return;
    if (body.contains(document.activeElement)) {
      sheet.querySelector<HTMLElement>('[data-sheet-handle]')?.focus();
    }
  }, [isBodyHidden]);

  // --- Dragging -----------------------------------------------------------

  const writeFrame = useCallback(() => {
    frameRef.current = 0;
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (!drag || !sheet) return;
    sheet.style.transform = translate(drag.y);
  }, []);

  const begin = useCallback((clientY: number, timeMs: number) => {
    const sheet = sheetRef.current;
    if (!sheet) return null;
    const drag: DragState = {
      startClientY: clientY,
      startY: currentY(sheet),
      y: 0,
      samples: [],
      isDragging: false,
    };
    drag.y = drag.startY;
    drag.samples.push({ timeMs, y: drag.startY });
    dragRef.current = drag;
    return drag;
  }, []);

  /** Returns false when the gesture turned out not to be a sheet drag. */
  const move = useCallback(
    (clientX: number, clientY: number, timeMs: number, startX: number) => {
      const drag = dragRef.current;
      const sheet = sheetRef.current;
      if (!drag || !sheet) return false;
      const dy = clientY - drag.startClientY;
      if (!drag.isDragging) {
        if (Math.abs(dy) < DRAG_SLOP_PX) return true;
        if (Math.abs(clientX - startX) > Math.abs(dy)) {
          dragRef.current = null;
          return false;
        }
        drag.isDragging = true;
        // Freeze a settle in flight where it is, then follow the finger.
        sheet.style.transition = 'none';
        sheet.dataset.dragging = '';
      }
      const { snapPoints, isDismissible } = propsRef.current;
      const metrics = metricsRef.current;
      const ys = snapPoints.map((name) => yFor(name, metrics));
      const minY = Math.min(...ys);
      const maxY = isDismissible ? yFor('closed', metrics) : Math.max(...ys);
      drag.y = rubberband(drag.startY + dy, minY, maxY, SHEET_OVERHANG_PX);
      drag.samples.push({ timeMs, y: drag.y });
      if (drag.samples.length > MAX_SAMPLES) drag.samples.shift();
      if (!frameRef.current) {
        frameRef.current = requestAnimationFrame(writeFrame);
      }
      return true;
    },
    [writeFrame],
  );

  const end = useCallback(
    (timeMs: number) => {
      const drag = dragRef.current;
      dragRef.current = null;
      const sheet = sheetRef.current;
      if (!drag?.isDragging || !sheet) return false;
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      delete sheet.dataset.dragging;
      const { snapPoints, isDismissible } = propsRef.current;
      const metrics = metricsRef.current;
      const points: SnapTarget<SheetSnap | 'closed'>[] = snapPoints.map(
        (name) => ({ name, y: yFor(name, metrics) }),
      );
      if (isDismissible) {
        points.push({ name: 'closed', y: yFor('closed', metrics) });
      }
      // The finger may have moved since the last frame was written.
      sheet.style.transform = translate(drag.y);
      const velocity = releaseVelocity(drag.samples, timeMs);
      requestSnap(resolveSnap(points, drag.y, velocity).name, velocity);
      return true;
    },
    [requestSnap],
  );

  // Pointer input: the header always, the body while it does not scroll.
  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || dragRef.current) return;
      const target = event.target as Element;
      if (target.closest('[data-sheet-no-drag]')) return;
      const inBody = bodyRef.current?.contains(target);
      if (inBody && bodyRef.current?.dataset.scrollable !== undefined) return;
      const sheet = sheetRef.current;
      if (!sheet) return;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      if (!begin(event.clientY, event.timeStamp)) return;

      // On the window, not the sheet: a mouse is not captured until the
      // press turns into a drag, and its first move can already be outside.
      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        const wasDragging = dragRef.current?.isDragging;
        if (!move(e.clientX, e.clientY, e.timeStamp, startX)) return finish();
        if (!wasDragging && dragRef.current?.isDragging) {
          try {
            sheet.setPointerCapture(pointerId);
          } catch {
            // The pointer is already gone; the window listeners carry on.
          }
        }
      };
      const onUp = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        if (end(e.timeStamp)) suppressNextClick(sheet);
        finish();
      };
      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (dragRef.current && !dragRef.current.isDragging) {
          dragRef.current = null;
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [begin, move, end],
  );

  // Touch input on a scrolling body: a pull down from the very top of the
  // list moves the sheet instead of overscrolling. Native listeners, because
  // only a non-passive touchmove can stop the browser claiming the gesture.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    let start: { x: number; y: number; isOwned: boolean | null } | null = null;
    const onStart = (e: TouchEvent) => {
      const target = e.target as Element | null;
      if (
        body.dataset.scrollable === undefined ||
        e.touches.length !== 1 ||
        target?.closest('[data-sheet-no-drag]')
      ) {
        start = null;
        return;
      }
      const touch = e.touches[0];
      start = { x: touch.clientX, y: touch.clientY, isOwned: null };
    };
    const onMove = (e: TouchEvent) => {
      if (!start) return;
      const touch = e.touches[0];
      if (start.isOwned === null) {
        const dy = touch.clientY - start.y;
        if (dy === 0) return;
        // The first movement decides: down from the top is ours.
        start.isOwned = dy > 0 && body.scrollTop <= 0;
        if (start.isOwned) begin(start.y, e.timeStamp);
      }
      if (!start.isOwned) return;
      // Back up past where it started, or sideways, before it became a drag:
      // the rider meant to scroll, so let the list have the gesture.
      const isDragging = dragRef.current?.isDragging ?? false;
      if (
        (!isDragging && touch.clientY < start.y) ||
        !move(touch.clientX, touch.clientY, e.timeStamp, start.x)
      ) {
        dragRef.current = null;
        start = null;
        return;
      }
      e.preventDefault();
    };
    const onEnd = (e: TouchEvent) => {
      if (start?.isOwned && end(e.timeStamp) && sheetRef.current) {
        suppressNextClick(sheetRef.current);
      }
      start = null;
    };
    body.addEventListener('touchstart', onStart, { passive: true });
    body.addEventListener('touchmove', onMove, { passive: false });
    body.addEventListener('touchend', onEnd);
    body.addEventListener('touchcancel', onEnd);
    return () => {
      body.removeEventListener('touchstart', onStart);
      body.removeEventListener('touchmove', onMove);
      body.removeEventListener('touchend', onEnd);
      body.removeEventListener('touchcancel', onEnd);
    };
  }, [begin, move, end]);

  // --- Keyboard -------------------------------------------------------------

  const step = useCallback(
    (direction: 1 | -1) => {
      const { snapPoints: points, isDismissible: dismissible } =
        propsRef.current;
      const ordered = orderedSnaps(points);
      const current = targetRef.current;
      const index = current === 'closed' ? -1 : ordered.indexOf(current);
      const next = index + direction;
      if (next >= ordered.length) return;
      if (next < 0) {
        if (dismissible) requestSnap('closed');
        return;
      }
      requestSnap(ordered[next]);
    },
    [requestSnap],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      step(-1);
    },
    [step],
  );

  const handleHandleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'ArrowUp') step(1);
      else if (event.key === 'ArrowDown') step(-1);
      else return;
      event.preventDefault();
    },
    [step],
  );

  const handleHandleClick = useCallback(() => {
    const ordered = orderedSnaps(propsRef.current.snapPoints);
    requestSnap(
      targetRef.current === ordered[0]
        ? (ordered[1] ?? ordered[0])
        : ordered[0],
    );
  }, [requestSnap]);

  const isAtLowest = restingAt === lowestSnap || restingAt === 'closed';

  return (
    <div
      ref={sheetRef}
      id={id}
      role="dialog"
      aria-label={label}
      aria-modal={restingAt === 'full' ? true : undefined}
      inert={!isOpen}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      className={cn(
        'fixed inset-x-0 top-0 z-950 flex flex-col rounded-t-2xl pl-[var(--safe-left)] pr-[var(--safe-right)] shadow-[0_-2px_16px_rgba(0,0,0,0.18)] will-change-transform select-none data-dragging:cursor-grabbing',
        className,
      )}
      // Painted below the screen until the first measurement places it.
      style={{ transform: 'translate3d(0, 100vh, 0)' }}
    >
      {/* Reads the safe areas the page uses (app insets included, see
          globals.css): the peek clears the gesture bar / home indicator. */}
      <span
        ref={insetProbeRef}
        aria-hidden="true"
        className="pointer-events-none absolute h-0 w-0 pt-[var(--safe-top)] pb-[var(--safe-bottom)]"
      />
      <div ref={headerRef} className="shrink-0 touch-none">
        <button
          type="button"
          data-sheet-handle=""
          aria-label={`${isAtLowest ? 'Expand' : 'Collapse'} ${label.toLowerCase()}`}
          aria-expanded={!isAtLowest}
          onClick={handleHandleClick}
          onKeyDown={handleHandleKeyDown}
          className="flex h-5 w-full cursor-grab items-center justify-center"
        >
          <span
            aria-hidden="true"
            className="h-1 w-10 rounded-full bg-current opacity-30"
          />
        </button>
        {header}
      </div>
      <div
        ref={bodyRef}
        inert={isBodyHidden}
        data-scrollable={isScrollable ? '' : undefined}
        className={cn(
          'min-h-0 flex-1 overscroll-contain',
          isScrollable
            ? 'overflow-y-auto touch-pan-y'
            : 'overflow-hidden touch-none',
        )}
      >
        <div ref={contentRef} className="pb-[var(--safe-bottom)]">
          {children}
        </div>
      </div>
      {/* Room to overshoot and stretch above the top snap without showing
          the map underneath the sheet. */}
      <div
        aria-hidden="true"
        className="shrink-0"
        style={{ height: SHEET_OVERHANG_PX }}
      />
    </div>
  );
}

function translate(y: number): string {
  return `translate3d(0, ${Math.round(y * 10) / 10}px, 0)`;
}

/** Where the sheet is drawn right now, mid-settle included. */
function currentY(sheet: HTMLElement): number {
  return translateYOf(getComputedStyle(sheet).transform);
}

/**
 * The click that ends a drag is not a tap on whatever was under it. A mouse
 * drag ends in such a click; a touch drag does not, so the swallower is
 * disarmed by the next press too, or it would eat the rider's next tap.
 */
function suppressNextClick(sheet: HTMLElement): void {
  const swallow = (event: MouseEvent) => {
    event.stopPropagation();
    event.preventDefault();
    disarm();
  };
  const disarm = () => {
    clearTimeout(timer);
    sheet.removeEventListener('click', swallow, true);
    window.removeEventListener('pointerdown', disarm, true);
  };
  const timer = setTimeout(disarm, CLICK_SUPPRESS_MS);
  sheet.addEventListener('click', swallow, true);
  window.addEventListener('pointerdown', disarm, true);
}

let nextSheetId = 0;

/** Px a press may wander before it becomes a drag (so taps still tap). */
const DRAG_SLOP_PX = 6;
const MAX_SAMPLES = 12;
/** Ms a finished drag waits for its trailing click before giving up. */
const CLICK_SUPPRESS_MS = 400;

interface DragState {
  startClientY: number;
  startY: number;
  y: number;
  samples: DragSample[];
  isDragging: boolean;
}

interface BottomSheetProps {
  id?: string;
  /** Accessible name, e.g. "Map menu". */
  label: string;
  /** False slides the sheet off the bottom of the screen. */
  isOpen: boolean;
  /** Where the sheet rests while open; one of `snapPoints`. */
  snap: SheetSnap;
  snapPoints: readonly SheetSnap[];
  /** A drag, key press or handle tap left the sheet at this snap. */
  onSnap: (snap: SheetSnap | 'closed') => void;
  /** Whether dragging below the lowest snap closes the sheet. */
  isDismissible?: boolean;
  /** Always-visible top of the sheet: it is the peek, and a drag handle. */
  header: ReactNode;
  children: ReactNode;
  /** Surface colours. */
  className?: string;
  /** The control that opens the sheet, which gets focus back on close. */
  returnFocusRef?: RefObject<HTMLElement | null>;
}
