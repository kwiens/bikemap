#!/usr/bin/env node
// Frame-timing harness for the app's WebView on an Android device or
// emulator. Drives the map with the browser's own synthetic touch gestures
// over Chrome DevTools, and records, per run:
//
//   - page frames: every requestAnimationFrame interval while the scenario
//     runs (a frame longer than one vsync is a dropped frame), plus long
//     main-thread tasks;
//   - Android frames: `dumpsys gfxinfo` for the app's window, which includes
//     the WebView's draw.
//
// Needs a development or preview build (WebView debugging is on there),
// running and showing the map. Usage:
//
//   node scripts/perf/measure.mjs --serial emulator-5554 --port 9333
//     [--package com.bikechatt.app.dev] [--runs 5] [--throttle 1]
//     [--scenarios pan,pinch,fly,sidebar] [--out results.json] [--label name]
//     [--profile profile-prefix] [--setup 'js expression']
//     [--expect-url http://localhost:3100/] [--center lng,lat]
//
// --setup runs once in the page before measuring: a way to try a change
// live (a style config, a layer removed) and measure it before writing it.
//
// --profile records one extra, measured-separately run of each scenario
// under the sampling CPU profiler, writes <prefix>-<scenario>.cpuprofile
// (open it in Chrome DevTools > Performance) and prints the functions with
// the most self time.
//
// Results are printed as a table and, with --out, written as JSON so two
// runs can be compared with compare.mjs.

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const args = parseArgs(process.argv.slice(2));
// No defaults for the device or the DevTools port: on a machine running
// several emulators, a harness that quietly picked one drove another
// session's app.
if (!args.serial || !args.port) {
  console.error(
    'Pass --serial <adb serial> and --port <local DevTools port> explicitly.',
  );
  process.exit(2);
}
const SERIAL = args.serial;
const PACKAGE = args.package ?? 'com.bikechatt.app.dev';
const RUNS = Number(args.runs ?? 5);
const THROTTLE = Number(args.throttle ?? 1);
const DEVTOOLS_PORT = Number(args.port);
const SCENARIOS = (args.scenarios ?? 'pan,pinch,fly,sidebar').split(',');
/** One vsync at 60 Hz. */
const FRAME_MS = 1000 / 60;
/**
 * The view every run starts from, so tiles are cached after warm-up. Its
 * centre is `--center lng,lat`, or else the map's centre when the harness
 * connects: the city's default view after the app opens, so a Bend build
 * measures Bend. The harness puts the map back there when it finishes.
 * Set in main().
 */
let START_VIEW = null;
/** Where the camera flight goes, relative to the start: a few km, as far
 *  as a selection's fit-to-bounds typically moves. */
const FLY_OFFSET = [0.0435, -0.0394];
const START_ZOOM = 14;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    out[argv[i].replace(/^--/, '')] = argv[i + 1];
  }
  return out;
}

/**
 * The emulator may be shared. A run measured while another app is in front,
 * or with the DevTools port forwarded to some other page, is garbage, so
 * every run checks first and stops the harness if either is wrong.
 */
function assertAppInFront(session) {
  const activities = adb('shell', 'dumpsys', 'activity', 'activities');
  const top = /topResumedActivity=\S+ \S+ (\S+?)\//.exec(activities)?.[1];
  if (top !== PACKAGE) {
    throw new Error(
      `${top ?? 'nothing'} is in front on ${SERIAL}, not ${PACKAGE}`,
    );
  }
  if (args['expect-url'] && !session.pageUrl.startsWith(args['expect-url'])) {
    throw new Error(
      `DevTools is attached to ${session.pageUrl}, not ${args['expect-url']}`,
    );
  }
}

function adb(...command) {
  return execFileSync('adb', ['-s', SERIAL, ...command], {
    encoding: 'utf8',
  });
}

// ---------------------------------------------------------------------------
// DevTools connection

async function connect() {
  const pid = adb('shell', 'pidof', PACKAGE).trim().split(/\s+/)[0];
  if (!pid) throw new Error(`${PACKAGE} is not running on ${SERIAL}`);
  const sockets = adb('shell', 'cat', '/proc/net/unix');
  const socket = sockets
    .split('\n')
    .map((line) => line.trim().split(/\s+/).pop())
    .find((name) => name === `@webview_devtools_remote_${pid}`);
  if (!socket) {
    throw new Error(
      `No WebView DevTools socket for pid ${pid}; is webviewDebuggingEnabled on?`,
    );
  }
  adb('forward', `tcp:${DEVTOOLS_PORT}`, `localabstract:${socket.slice(1)}`);
  const targets = await (
    await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json`)
  ).json();
  const page = targets.find((target) => target.type === 'page');
  if (!page) throw new Error('No page target in the WebView');
  return createSession(page.webSocketDebuggerUrl, page.url);
}

function createSession(url, pageUrl) {
  const socket = new WebSocket(url);
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    }
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  return opened.then(() => ({
    pageUrl,
    send(method, params = {}) {
      const id = nextId++;
      socket.send(JSON.stringify({ id, method, params }));
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
    },
    async evaluate(expression) {
      const result = await this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ??
            result.exceptionDetails.text,
        );
      }
      return result.result.value;
    },
    close() {
      socket.close();
    },
  }));
}

// ---------------------------------------------------------------------------
// In-page recorder

const RECORDER = `(() => {
  if (window.__perfRecorder) return;
  window.__perfRecorder = {
    start() {
      this.frames = [];
      this.longTasks = [];
      this.mapRenders = 0;
      this.running = true;
      const loop = (timestamp) => {
        if (!this.running) return;
        this.frames.push(timestamp);
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
      this.observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) this.longTasks.push(entry.duration);
      });
      this.observer.observe({ type: 'longtask' });
      this.onRender = () => { this.mapRenders += 1; };
      window.__map?.on('render', this.onRender);
    },
    stop() {
      this.running = false;
      this.observer?.disconnect();
      window.__map?.off('render', this.onRender);
      return { frames: this.frames, longTasks: this.longTasks, mapRenders: this.mapRenders };
    },
  };
})()`;

/** Every run starts from the bare map: no menu or panel covering it. */
const CLOSE_OVERLAYS = `(() => {
  for (const label of ['Close map menu', 'Close rides panel']) {
    document.querySelector(\`[aria-label="\${label}"]\`)?.click();
  }
})()`;

/** Resolves once the map has stopped moving and drawn everything it has. */
const WAIT_FOR_IDLE = `new Promise((resolve) => {
  const map = window.__map;
  if (!map) return resolve(false);
  const done = () => setTimeout(() => resolve(true), 300);
  if (!map.isMoving() && map.loaded() && map.areTilesLoaded()) return done();
  map.once('idle', done);
  setTimeout(() => resolve(false), 15000);
})`;

// ---------------------------------------------------------------------------
// Scenarios. Each moves the map or UI the way a rider would and resolves
// once the motion is over.

const scenarios = {
  /** One-finger drag across the map, three times. */
  async pan(session, view) {
    await session.send('Input.synthesizeScrollGesture', {
      x: view.width / 2,
      y: view.height / 2,
      xDistance: -Math.round(view.width * 0.6),
      yDistance: -Math.round(view.height * 0.3),
      gestureSourceType: 'touch',
      speed: 1200,
      repeatCount: 2,
      repeatDelayMs: 150,
      preventFling: false,
    });
  },

  /** Two-finger pinch out, then back in. */
  async pinch(session, view) {
    for (const scaleFactor of [2.5, 0.4]) {
      await session.send('Input.synthesizePinchGesture', {
        x: view.width / 2,
        y: view.height / 2,
        scaleFactor,
        relativeSpeed: 600,
        gestureSourceType: 'touch',
      });
    }
  },

  /** The camera flight a selection or "locate me" triggers. */
  async fly(session) {
    await session.evaluate(`new Promise((resolve) => {
      const map = window.__map;
      map.once('moveend', () => resolve(true));
      // A flight that never ends (interrupted, or the map busy) must not
      // hang the harness.
      setTimeout(() => resolve(false), 8000);
      void map.flyTo({ center: ${JSON.stringify(flyTarget())}, zoom: 15.5, duration: 2500, essential: true });
    })`);
  },

  /** Open and close the map menu (the sidebar). */
  async sidebar(session) {
    for (let i = 0; i < 2; i += 1) {
      await session.evaluate(`(() => {
        const button = document.querySelector('[aria-label="Open map menu"], [aria-label="Close map menu"]');
        if (!button) throw new Error('No map menu button');
        button.click();
      })()`);
      await sleep(900);
    }
  },
};

function flyTarget() {
  const [lng, lat] = START_VIEW.center;
  return [lng + FLY_OFFSET[0], lat + FLY_OFFSET[1]];
}

function parseCenter(value) {
  const parts = value.split(',').map(Number);
  if (
    parts.length !== 2 ||
    !parts.every(Number.isFinite) ||
    Math.abs(parts[0]) > 180 ||
    Math.abs(parts[1]) > 90
  ) {
    throw new Error(`--center must be lng,lat; got "${value}"`);
  }
  return parts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Metrics

function frameStats({ frames, longTasks, mapRenders }) {
  const intervals = [];
  for (let i = 1; i < frames.length; i += 1) {
    intervals.push(frames[i] - frames[i - 1]);
  }
  const durationMs = frames.length > 1 ? frames.at(-1) - frames[0] : 0;
  // Frames that should have been produced in that time, against those that
  // were: every interval of N vsyncs dropped N-1 of them.
  const dropped = intervals.reduce(
    (sum, ms) => sum + Math.max(0, Math.round(ms / FRAME_MS) - 1),
    0,
  );
  const sorted = [...intervals].sort((a, b) => a - b);
  const pct = (p) =>
    sorted.length
      ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
      : 0;
  return {
    durationMs: round(durationMs),
    frames: intervals.length,
    fps: round(durationMs ? (intervals.length / durationMs) * 1000 : 0),
    droppedPct: round(
      intervals.length ? (dropped / (intervals.length + dropped)) * 100 : 0,
    ),
    p50Ms: round(pct(0.5)),
    p95Ms: round(pct(0.95)),
    maxMs: round(sorted.at(-1) ?? 0),
    longTaskMs: round(longTasks.reduce((a, b) => a + b, 0)),
    mapRenders,
  };
}

function gfxStats() {
  const text = adb('shell', 'dumpsys', 'gfxinfo', PACKAGE);
  const number = (pattern) => {
    const match = text.match(pattern);
    return match ? Number(match[1]) : null;
  };
  return {
    gfxFrames: number(/Total frames rendered: (\d+)/),
    gfxJankyPct: number(/Janky frames: \d+ \(([\d.]+)%\)/),
    gfxP90Ms: number(/90th percentile: (\d+)ms/),
    gfxP99Ms: number(/99th percentile: (\d+)ms/),
  };
}

function round(value) {
  return Math.round(value * 10) / 10;
}

function median(values) {
  const sorted = values.filter((v) => v !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : round((sorted[mid - 1] + sorted[mid]) / 2);
}

// ---------------------------------------------------------------------------
// CPU profile

async function profileScenario(session, name, view) {
  await session.send('Profiler.enable');
  await session.send('Profiler.setSamplingInterval', { interval: 200 });
  await session.evaluate(CLOSE_OVERLAYS);
  await sleep(600);
  await session.evaluate(
    `void window.__map.jumpTo(${JSON.stringify(START_VIEW)})`,
  );
  await session.evaluate(WAIT_FOR_IDLE);
  await session.send('Profiler.start');
  await scenarios[name](session, view);
  await session.evaluate(WAIT_FOR_IDLE);
  const { profile } = await session.send('Profiler.stop');
  await session.send('Profiler.disable');
  const path = `${args.profile}-${name}.cpuprofile`;
  writeFileSync(path, JSON.stringify(profile));
  console.log(`  profile: ${path}`);
  printTopSelfTime(profile);
}

/** Self time per function, from the profile's samples. */
function printTopSelfTime(profile, limit = 25) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const selfUs = new Map();
  const deltas = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i += 1) {
    const node = byId.get(profile.samples[i]);
    const { functionName, url, lineNumber } = node.callFrame;
    const file = url ? url.split('/').pop().split('?')[0] : '';
    const key = `${functionName || '(anonymous)'}  ${file}${file ? `:${lineNumber + 1}` : ''}`;
    selfUs.set(key, (selfUs.get(key) ?? 0) + (deltas[i] ?? 0));
  }
  const totalUs = [...selfUs.values()].reduce((a, b) => a + b, 0);
  const idleKeys = ['(idle)  ', '(program)  '];
  const busyUs = [...selfUs.entries()]
    .filter(([key]) => !idleKeys.includes(key))
    .reduce((sum, [, us]) => sum + us, 0);
  console.log(
    `  sampled ${round(totalUs / 1000)}ms, busy ${round(busyUs / 1000)}ms (excluding idle/program)`,
  );
  const rows = [...selfUs.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
  for (const [key, us] of rows) {
    console.log(`  ${String(round(us / 1000)).padStart(8)}ms  ${key}`);
  }
}

// ---------------------------------------------------------------------------

async function main() {
  const session = await connect();
  console.log(`Connected to ${session.pageUrl} on ${SERIAL}`);
  await session.send('Runtime.enable');
  await session.evaluate(RECORDER);
  if (args.setup) {
    await session.evaluate(args.setup);
    await session.evaluate(WAIT_FOR_IDLE);
    console.log(`Setup applied: ${args.setup}`);
  }
  if (THROTTLE > 1) {
    await session.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE });
  }
  const view = await session.evaluate(
    '({ width: window.innerWidth, height: window.innerHeight })',
  );
  const center = args.center
    ? parseCenter(args.center)
    : await session.evaluate(
        '(() => { const c = window.__map.getCenter(); return [c.lng, c.lat]; })()',
      );
  START_VIEW = { center, zoom: START_ZOOM, bearing: 0, pitch: 0 };
  console.log(
    `Start view: ${center.map((n) => n.toFixed(4)).join(', ')} at z${START_ZOOM}`,
  );

  const results = {};
  for (const name of SCENARIOS) {
    const scenario = scenarios[name];
    if (!scenario) throw new Error(`Unknown scenario ${name}`);
    const runs = [];
    // One warm-up run fills the tile cache for the area the scenario visits.
    for (let run = 0; run <= RUNS; run += 1) {
      assertAppInFront(session);
      await session.evaluate(CLOSE_OVERLAYS);
      await sleep(600);
      await session.evaluate(
        `void window.__map.jumpTo(${JSON.stringify(START_VIEW)})`,
      );
      await session.evaluate(WAIT_FOR_IDLE);
      adb('shell', 'dumpsys', 'gfxinfo', PACKAGE, 'reset');
      await session.evaluate('window.__perfRecorder.start()');
      await scenario(session, view);
      await session.evaluate(WAIT_FOR_IDLE);
      const recorded = await session.evaluate('window.__perfRecorder.stop()');
      if (run === 0) continue;
      runs.push({ ...frameStats(recorded), ...gfxStats() });
    }
    const summary = {};
    for (const key of Object.keys(runs[0])) {
      summary[key] = median(runs.map((r) => r[key]));
    }
    results[name] = { summary, runs };
    printSummary(name, summary);
    if (args.profile) await profileScenario(session, name, view);
  }

  if (THROTTLE > 1) {
    await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  }
  // The next invocation takes its start view from where the map is, so
  // leave it where this one started rather than where the flight ended.
  await session.evaluate(
    `void window.__map.jumpTo(${JSON.stringify(START_VIEW)})`,
  );
  session.close();
  if (args.out) {
    writeFileSync(
      args.out,
      JSON.stringify(
        {
          label: args.label ?? null,
          serial: SERIAL,
          package: PACKAGE,
          pageUrl: session.pageUrl,
          throttle: THROTTLE,
          startView: START_VIEW,
          runs: RUNS,
          at: new Date().toISOString(),
          results,
        },
        null,
        2,
      ),
    );
    console.log(`Wrote ${args.out}`);
  }
}

function printSummary(name, s) {
  console.log(
    `${name.padEnd(8)} fps ${String(s.fps).padStart(5)}  dropped ${String(s.droppedPct).padStart(5)}%` +
      `  p95 ${String(s.p95Ms).padStart(5)}ms  max ${String(s.maxMs).padStart(6)}ms` +
      `  longtasks ${String(s.longTaskMs).padStart(6)}ms  renders ${s.mapRenders}` +
      `  | android janky ${s.gfxJankyPct}%  p90 ${s.gfxP90Ms}ms`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
