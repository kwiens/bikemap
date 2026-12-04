/**
 * How much of the bottom of the map the phone bottom sheets cover, in CSS
 * pixels, so the camera and the map's bottom controls can keep clear of it.
 *
 * Each sheet reports the height it is *settling to* when a settle starts —
 * never per drag frame — so the map moves once per sheet move, in step with
 * it. Only one sheet is up at a time, but during a hand-off the outgoing one
 * is still reporting, so the covered height is the largest report.
 *
 * The value is capped at half the viewport: above that the map is mostly
 * hidden and there is no useful region left to keep a trail in.
 */
const insets = new Map<string, number>();
const listeners = new Set<(insetPx: number) => void>();
let current = 0;

export function setSheetInset(sheetId: string, insetPx: number): void {
  if (insetPx > 0) insets.set(sheetId, insetPx);
  else insets.delete(sheetId);
  const next = Math.round(
    Math.min(Math.max(0, ...insets.values()), window.innerHeight / 2),
  );
  if (next === current) return;
  current = next;
  // Bottom map controls follow it with a compositor transform (map.css).
  document.documentElement.style.setProperty('--sheet-inset', `${next}px`);
  for (const listener of listeners) listener(next);
}

export function getSheetInset(): number {
  return current;
}

export function onSheetInsetChange(
  listener: (insetPx: number) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
