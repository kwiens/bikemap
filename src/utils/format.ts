// Shared formatting utilities for ride data display

import { METERS_PER_MILE } from '../platform/ride-totals';

export { METERS_PER_MILE };
export const FEET_PER_METER = 3.28084;
const MPH_PER_MPS = 2.23694;

export function formatElapsed(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0)
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatDuration(ms: number): string {
  return formatElapsed(Math.floor(ms / 1000));
}

export function formatDurationShort(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatDistance(meters: number): string {
  return `${(meters / METERS_PER_MILE).toFixed(1)} mi`;
}

export function formatSpeed(mps: number): string {
  return `${(mps * MPH_PER_MPS).toFixed(1)} mph`;
}

export function formatElevation(meters: number): string {
  return `${Math.round(meters * FEET_PER_METER)} ft`;
}

export function formatDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

export function formatBytes(kb: number): string {
  if (kb < 1024) return `${kb} KB`;
  if (kb < 1024 * 1024) return `${(kb / 1024).toFixed(1)} MB`;
  return `${(kb / (1024 * 1024)).toFixed(1)} GB`;
}

export function downloadFile(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long ago something was saved, in words: "just now", "5 minutes
 *  ago", "3 hours ago", "2 days ago". */
export function formatSavedAge(ageMs: number): string {
  if (ageMs < MINUTE_MS) return 'just now';
  const [count, unit] =
    ageMs < HOUR_MS
      ? [Math.floor(ageMs / MINUTE_MS), 'minute']
      : ageMs < 2 * DAY_MS
        ? [Math.floor(ageMs / HOUR_MS), 'hour']
        : [Math.floor(ageMs / DAY_MS), 'day'];
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}
