/**
 * The pure motion model behind the phone bottom sheets: where a drag lands,
 * how far past either end the sheet may stretch, and the easing that carries
 * the finger's speed into the settle.
 *
 * Positions are the sheet's `translateY` in CSS pixels from the top of the
 * viewport, so a smaller value is a more open sheet and a positive velocity
 * moves it down (towards closed).
 */

export interface SnapTarget<Name extends string = string> {
  name: Name;
  y: number;
}

export interface DragSample {
  timeMs: number;
  y: number;
}

/** How far ahead of the release point the momentum is projected. */
const PROJECTION_MS = 200;
/** A release at least this fast (px/ms) always moves on to the next snap. */
const FLICK_VELOCITY_PX_PER_MS = 0.4;
/** Only the last stretch of a drag says how fast the finger was moving. */
const VELOCITY_WINDOW_MS = 80;
/** A finger that rested this long before lifting has no momentum left. */
const STALE_SAMPLE_MS = 60;

/**
 * Pick the snap point a release settles on. The momentum is projected
 * forward and the nearest snap to that wins; a flick additionally always
 * travels in its own direction from where the finger let go, so a quick
 * short swipe still opens or closes the sheet a step.
 *
 * `points` must not be empty.
 */
export function resolveSnap<Name extends string>(
  points: readonly SnapTarget<Name>[],
  y: number,
  velocityPxPerMs: number,
): SnapTarget<Name> {
  const projected = y + velocityPxPerMs * PROJECTION_MS;
  const nearest = (candidates: readonly SnapTarget<Name>[]) =>
    candidates.reduce((best, point) =>
      Math.abs(point.y - projected) < Math.abs(best.y - projected)
        ? point
        : best,
    );

  if (Math.abs(velocityPxPerMs) >= FLICK_VELOCITY_PX_PER_MS) {
    const isDown = velocityPxPerMs > 0;
    const ahead = points.filter((point) =>
      isDown ? point.y > y + 1 : point.y < y - 1,
    );
    if (ahead.length > 0) return nearest(ahead);
    // Already past the last snap in that direction: settle on it.
    return points.reduce((best, point) =>
      isDown
        ? point.y > best.y
          ? point
          : best
        : point.y < best.y
          ? point
          : best,
    );
  }
  return nearest(points);
}

/**
 * Velocity at release, in px/ms, from the samples of the last
 * `VELOCITY_WINDOW_MS`. A finger that stopped before lifting gives zero, so
 * a slow, deliberate placement is not mistaken for a flick.
 */
export function releaseVelocity(
  samples: readonly DragSample[],
  releaseTimeMs: number,
): number {
  const last = samples.at(-1);
  if (!last || releaseTimeMs - last.timeMs > STALE_SAMPLE_MS) return 0;
  let first = last;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    if (last.timeMs - samples[i].timeMs > VELOCITY_WINDOW_MS) break;
    first = samples[i];
  }
  const dt = last.timeMs - first.timeMs;
  return dt > 0 ? (last.y - first.y) / dt : 0;
}

/**
 * Resistance past either end of the travel: the sheet keeps following the
 * finger but ever more slowly, approaching `dimension` px of stretch. This is
 * the curve iOS uses for scroll views (`c` ≈ 0.55).
 */
export function rubberband(
  y: number,
  minY: number,
  maxY: number,
  dimension: number,
  c = 0.55,
): number {
  const stretch = (distance: number) =>
    (1 - 1 / ((distance * c) / dimension + 1)) * dimension;
  if (y < minY) return minY - stretch(minY - y);
  if (y > maxY) return maxY + stretch(y - maxY);
  return y;
}

export interface SpringEasing {
  /** A CSS `linear()` timing function sampled from the spring. */
  easing: string;
  durationMs: number;
}

/** Natural frequency (rad/s): most of the travel is done in ~250 ms. */
const SPRING_OMEGA_RAD_PER_S = 16.5;
/** Settle once the remaining distance is this fraction of the travel. */
const SPRING_REST = 0.003;
const SPRING_SAMPLES = 32;
const SPRING_STEP_S = 0.005;
const SPRING_MAX_S = 1.2;

/**
 * Sample a damped spring from 0 to 1 into a CSS `linear()` easing, starting
 * at the finger's speed so there is no jolt between dragging and settling.
 * The settle then runs as a CSS transition, which the compositor animates
 * without the main thread — the point of sampling it rather than stepping a
 * spring in JavaScript.
 *
 * `velocityPxPerMs` is in the direction of travel (negative values are
 * treated as zero: the snap choice already points the sheet the right way).
 * A `dampingRatio` below 1 lets the sheet overshoot a little; 1 settles
 * without overshoot (used for closing, where there is nothing to overshoot
 * into).
 */
export function springEasing(
  distancePx: number,
  velocityPxPerMs: number,
  dampingRatio = 0.86,
): SpringEasing {
  const omega = SPRING_OMEGA_RAD_PER_S;
  const zeta = Math.min(1, Math.max(0.1, dampingRatio));
  // Initial speed in travel-fractions per second, capped so a fast flick
  // over a short distance cannot fling the sheet far past its snap.
  const v0 =
    distancePx > 0
      ? Math.min(
          Math.max(0, (velocityPxPerMs * 1000) / distancePx),
          omega * 1.5,
        )
      : 0;

  // u is the displacement from the target: u(0) = -1, u'(0) = v0.
  let position: (t: number) => number;
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const b = (v0 - zeta * omega) / omegaD;
    position = (t) =>
      1 +
      Math.exp(-zeta * omega * t) *
        (-Math.cos(omegaD * t) + b * Math.sin(omegaD * t));
  } else {
    const b = v0 - omega;
    position = (t) => 1 + (-1 + b * t) * Math.exp(-omega * t);
  }

  // The spring is visually at rest after the last moment it is further than
  // SPRING_REST from the target. Scanned rather than derived so the bound
  // holds for both damping regimes. Bounded: SPRING_MAX_S / SPRING_STEP_S
  // steps.
  let durationS = SPRING_STEP_S;
  for (let t = SPRING_STEP_S; t <= SPRING_MAX_S; t += SPRING_STEP_S) {
    if (Math.abs(position(t) - 1) > SPRING_REST) durationS = t + SPRING_STEP_S;
  }
  const values: string[] = [];
  for (let i = 0; i <= SPRING_SAMPLES; i += 1) {
    const value =
      i === SPRING_SAMPLES ? 1 : position((durationS * i) / SPRING_SAMPLES);
    values.push(String(Math.round(value * 10000) / 10000));
  }
  return {
    easing: `linear(${values.join(', ')})`,
    durationMs: Math.round(durationS * 1000),
  };
}
