#!/usr/bin/env node
// Compares two result files from measure.mjs, scenario by scenario:
//
//   node scripts/perf/compare.mjs baseline.json candidate.json

import { readFileSync } from 'node:fs';

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error('Usage: compare.mjs <before.json> <after.json>');
  process.exit(1);
}
const before = JSON.parse(readFileSync(beforePath, 'utf8'));
const after = JSON.parse(readFileSync(afterPath, 'utf8'));

// Lower is better for every metric except fps and the number of frames.
const METRICS = [
  ['fps', 'higher'],
  ['droppedPct', 'lower'],
  ['p95Ms', 'lower'],
  ['maxMs', 'lower'],
  ['longTaskMs', 'lower'],
  ['gfxJankyPct', 'lower'],
];

console.log(
  `${before.label ?? beforePath} -> ${after.label ?? afterPath} (throttle ${before.throttle}x -> ${after.throttle}x)`,
);
for (const name of Object.keys(after.results)) {
  const a = before.results[name]?.summary;
  const b = after.results[name].summary;
  if (!a) continue;
  const cells = METRICS.map(([key, better]) => {
    // A metric one side could not read (no gfxinfo on that device) has no
    // difference to report; null would otherwise subtract as 0.
    if (a[key] == null || b[key] == null) return `${key} n/a`;
    const delta = b[key] - a[key];
    const improved = better === 'higher' ? delta > 0 : delta < 0;
    const sign = delta > 0 ? '+' : '';
    const mark = delta === 0 ? ' ' : improved ? '✓' : '✗';
    return `${key} ${a[key]}→${b[key]} (${sign}${Math.round(delta * 10) / 10})${mark}`;
  });
  console.log(`${name.padEnd(8)} ${cells.join('  ')}`);
}
