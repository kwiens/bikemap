#!/usr/bin/env node
// Pools the per-run results of several measure.mjs files (an interleaved
// A/B session writes one file per round) and prints medians per label.
// Interleaving rounds of each configuration, rather than measuring one and
// then the other, spreads background load on the machine evenly across them.
//
//   node scripts/perf/pool.mjs results/*.json

import { readFileSync } from 'node:fs';

const KEYS = [
  'fps',
  'droppedPct',
  'p95Ms',
  'maxMs',
  'longTaskMs',
  'gfxJankyPct',
];
const groups = new Map();
for (const path of process.argv.slice(2)) {
  const file = JSON.parse(readFileSync(path, 'utf8'));
  const label = file.label ?? path;
  for (const [scenario, { runs }] of Object.entries(file.results)) {
    const key = `${label}\u0000${scenario}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(...runs);
  }
}

function median(values) {
  const sorted = values.filter((v) => v !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  const value =
    sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(value * 10) / 10;
}

const byScenario = new Map();
for (const [key, runs] of groups) {
  const [label, scenario] = key.split('\u0000');
  if (!byScenario.has(scenario)) byScenario.set(scenario, []);
  byScenario.get(scenario).push({ label, runs });
}
for (const [scenario, entries] of byScenario) {
  console.log(`\n${scenario}`);
  for (const { label, runs } of entries) {
    const cells = KEYS.map((k) => `${k} ${median(runs.map((r) => r[k]))}`);
    console.log(
      `  ${label.padEnd(28)} n=${String(runs.length).padStart(2)}  ${cells.join('  ')}`,
    );
  }
}
