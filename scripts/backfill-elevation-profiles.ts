/**
 * Generates the stored elevation profile for every trail that has geometry.
 *
 * The elevation pane asks `/api/map/elevation/<slug>` first, which serves what
 * a trail last measured on save. Legacy seed rows and deployments importing
 * their own data may have stats but no profile, and fall back to whatever
 * offline file is still on disk, which cannot follow later edits to its ways.
 *
 * This fills them in **without touching Overpass**: the geometry is already in
 * the database, so only the terrain needs sampling. That makes it safe to run
 * over every trail at once, and safe to re-run.
 *
 * It rewrites the derived stats from the same measurement, deliberately. The
 * pane's headline numbers come from the profile and the sidebar's come from the
 * row, so measuring one without the other leaves a trail showing two different
 * climb figures. Expect the numbers to move: the checked-in ones came from
 * `add_trail_elevation.py`, which accumulates raw sample-to-sample deltas with
 * no smoothing, and reads roughly 15% more climbing and 25% more descent than
 * the dead-banded maths used here.
 *
 *   pnpm backfill:elevation -- --dry-run
 *   pnpm backfill:elevation
 *   pnpm backfill:elevation -- --city=chattanooga --force
 *   pnpm backfill:elevation -- --city=chattanooga --force --multipart
 *
 * Against a deployed database, also pass that site's URL so its public trail
 * cache is expired once at the end; saves made here cannot expire it, and the
 * sidebar would show the old numbers for up to a day. That signs in to the site
 * as an admin (PAYLOAD_ADMIN_EMAIL / PAYLOAD_ADMIN_PASSWORD, or a prompt), and
 * docs/DEPLOYING.md covers reaching a deployed database:
 *
 *   pnpm backfill:elevation -- --city=chattanooga --force --site-url=https://www.bikechatt.com
 *
 * `--multipart` limits the run to trails whose line is in more than one piece.
 * Those are the only profiles that depend on the order the pieces are walked
 * in, so it is the run to use after that ordering changes.
 */
import { getPayload } from 'payload';
import config from '../src/payload.config';
import { cityIds, isCityId } from '../src/config/map.config';
import type { CityId } from '../src/data/cities/types';
import { parseTrailGeometry } from '../src/payload/osm/geometry';
import { measureParts } from '../src/payload/osm/measure';
import { DEFER_PUBLIC_TRAIL_CACHE_EXPIRY } from '../src/payload/cache/public-trails';
import {
  adminCredentials,
  expirePublicTrailCache,
  parseSiteUrl,
} from './expire-public-trail-cache';
import type { Trail } from '../src/payload-types';

/** Run without --city. Bend is the city whose geometry lives in the database. */
const DEFAULT_CITY: CityId = 'bend';

interface Options {
  city: CityId;
  dryRun: boolean;
  /** Re-measure trails that already have a profile. */
  force: boolean;
  /** Only trails whose line is in more than one piece. */
  multipartOnly: boolean;
  /** The deployment whose public trail cache to expire when done. */
  siteUrl: string | null;
}

function parseArgs(argv: string[]): Options {
  return {
    city: parseCityArg(
      argv.find((arg) => arg.startsWith('--city='))?.split('=')[1],
    ),
    dryRun: argv.includes('--dry-run'),
    force: argv.includes('--force'),
    multipartOnly: argv.includes('--multipart'),
    siteUrl: parseSiteUrl(argv),
  };
}

/**
 * A misspelled city has to stop the run rather than quietly redirect it: with
 * --force this rewrites the stats and profile of every trail it matches, so
 * landing on the wrong city is destructive.
 */
function parseCityArg(value: string | undefined): CityId {
  if (value === undefined) {
    return DEFAULT_CITY;
  }
  if (!isCityId(value)) {
    throw new Error(
      `Unknown --city=${value}. Valid city ids: ${cityIds.join(', ')}.`,
    );
  }
  return value;
}

/** Resolves to the process exit code. */
async function main(): Promise<number> {
  const { city, dryRun, force, multipartOnly, siteUrl } = parseArgs(
    process.argv.slice(2),
  );
  const token = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
  if (!token) {
    throw new Error(
      'NEXT_PUBLIC_MAPBOX_TOKEN is required — elevation comes from Mapbox Terrain-RGB.',
    );
  }
  // Asked for before any write, so a missing credential stops the run while
  // nothing has changed instead of after every row is already rewritten.
  const credentials =
    siteUrl && !dryRun ? await adminCredentials(siteUrl) : undefined;

  const payload = await getPayload({ config });
  const result = await payload.find({
    collection: 'trails',
    depth: 0,
    limit: 5000,
    pagination: false,
    where: { city: { equals: city } },
  });

  // Parsed once here: the multipart filter needs the parts, and so does the
  // measurement below.
  const todo = result.docs
    .filter((trail) => trail.geom && (force || !trail.elevationProfile))
    .map((trail) => ({ parsed: parseTrailGeometry(trail.geom), trail }))
    .filter(
      ({ parsed }) => !multipartOnly || !parsed.ok || parsed.parts.length > 1,
    );

  payload.logger.info(
    `${city}: ${result.docs.length} trails, ${todo.length} to measure` +
      `${dryRun ? ' (dry run — nothing will be written)' : ''}`,
  );

  let measured = 0;
  let noTerrain = 0;
  let noGeometry = 0;

  for (const { parsed, trail } of todo) {
    if (!parsed.ok || parsed.parts.length === 0) {
      noGeometry += 1;
      payload.logger.warn(
        `${trail.displayName}: geometry could not be read — ${parsed.error ?? 'no parts'}`,
      );
      continue;
    }

    const name = trail.displayName ?? trail.trailName ?? 'Trail';
    const stats = await measureParts(parsed.parts, name, {
      mapboxToken: token,
    });

    if (!stats.profile) {
      // Distance is still valid, but with no terrain there is no chart — and
      // overwriting good stats with nulls would be worse than leaving them.
      noTerrain += 1;
      payload.logger.warn(`${name}: no terrain could be read; left as it was.`);
      continue;
    }

    measured += 1;
    if (dryRun) {
      continue;
    }

    await payload.update({
      collection: 'trails',
      // Without this the beforeChange hook refetches the ways from Overpass —
      // a few hundred requests at a shared community endpoint, for geometry
      // that is already sitting in the row.
      // The cache is expired once at the end instead of after every row.
      context: {
        [DEFER_PUBLIC_TRAIL_CACHE_EXPIRY]: true,
        skipOsmRebuild: true,
      },
      data: {
        bounds: stats.bounds,
        distance: stats.distance,
        elevationGain: stats.elevationGain,
        elevationLoss: stats.elevationLoss,
        elevationMax: stats.elevationMax,
        elevationMin: stats.elevationMin,
        // Payload types a `json` field as an open-ended JSON value, so the
        // profile's precise shape has to be widened at this boundary.
        elevationProfile: stats.profile as unknown as Trail['elevationProfile'],
      },
      id: trail.id,
    });
  }

  payload.logger.info(
    `${city}: measured ${measured}` +
      (noTerrain ? `, ${noTerrain} without terrain` : '') +
      (noGeometry ? `, ${noGeometry} without usable geometry` : '') +
      (dryRun ? ' — dry run, nothing written.' : '.'),
  );

  if (dryRun || measured === 0) {
    return 0;
  }
  if (!siteUrl) {
    payload.logger.info(
      'Public trail cache not expired. Against a deployed database, run ' +
        '`pnpm cache:expire-trails -- --site-url=<site>` or the sidebar can ' +
        'show the old numbers for up to a day.',
    );
    return 0;
  }
  const expiry = await expirePublicTrailCache(siteUrl, credentials);
  if (expiry.ok) {
    payload.logger.info(expiry.message);
    return 0;
  }
  // The trails were written, but a wrapper must be able to tell that the
  // deployed sidebar is still serving the old numbers.
  payload.logger.error(
    `${expiry.message} Trails were updated; run \`pnpm cache:expire-trails\` to retry.`,
  );
  return 1;
}

main()
  .then((exitCode) => process.exit(exitCode))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
