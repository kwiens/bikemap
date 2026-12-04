import { describe, expect, it } from 'vitest';
import { formatSavedAge } from './format';

const MINUTE_MS = 60_000;

describe('formatSavedAge', () => {
  it.each([
    [0, 'just now'],
    [59_000, 'just now'],
    [MINUTE_MS, '1 minute ago'],
    [45 * MINUTE_MS, '45 minutes ago'],
    [60 * MINUTE_MS, '1 hour ago'],
    [47 * 60 * MINUTE_MS, '47 hours ago'],
    [48 * 60 * MINUTE_MS, '2 days ago'],
    [30 * 24 * 60 * MINUTE_MS, '30 days ago'],
  ])('%i ms reads "%s"', (ageMs, words) => {
    expect(formatSavedAge(ageMs)).toBe(words);
  });
});
