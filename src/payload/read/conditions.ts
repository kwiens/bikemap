import 'server-only';

/**
 * Reads condition reports out of Payload for the public map.
 *
 * **Never throws**, same contract as `trails.ts` — conditions are a decoration
 * on a map that works without them, so a database hiccup costs a badge, not the
 * page.
 */
import { getPayload, type PopulateType, type SelectType } from 'payload';
import { sql } from '@payloadcms/db-postgres';
import config from '@payload-config';
import type { CityId } from '@/data/cities/types';
import { DEFAULT_CONDITION_COLOR } from '@/data/condition-vocabulary';
import {
  type ConditionOption,
  type ConditionReport,
  type ConditionSummary,
  resolveLockMessage,
} from '@/data/trail-conditions';
import type {
  Trail,
  TrailCondition,
  TrailConditionType,
} from '@/payload-types';

/**
 * At depth 1 a relationship arrives as its document — but only while the row
 * still points at one. A deleted condition leaves an id or a null; neither
 * should throw. Same unwrap `trails.ts` does for `rating`.
 */
function typeOf(
  report: Pick<TrailCondition, 'condition'>,
): TrailConditionType | null {
  return report.condition && typeof report.condition === 'object'
    ? report.condition
    : null;
}

function trailOf(report: Pick<TrailCondition, 'trail'>): Trail | null {
  return report.trail && typeof report.trail === 'object' ? report.trail : null;
}

function toOption(
  row: Pick<TrailConditionType, 'color' | 'description' | 'name' | 'value'>,
): ConditionOption {
  return {
    color: row.color || DEFAULT_CONDITION_COLOR,
    description: row.description ?? undefined,
    name: row.name,
    value: row.value,
  };
}

/**
 * Colour and name come off the vocabulary row rather than the report, so
 * recolouring a condition repaints every badge that used it.
 */
function toReport(
  report: Pick<
    TrailCondition,
    'condition' | 'observedAt' | 'id' | 'createdAt' | 'source'
  >,
): ConditionReport | null {
  const type = typeOf(report);
  if (!type || !report.observedAt) {
    return null;
  }
  return {
    id: report.id,
    createdAt: report.createdAt,
    color: type.color || DEFAULT_CONDITION_COLOR,
    marksClosed: type.marksClosed === true,
    name: type.name,
    observedAt: new Date(report.observedAt).toISOString(),
    source: report.source === 'admin' ? 'admin' : 'public',
    value: type.value,
  };
}

const NO_SUMMARY: ConditionSummary = {
  latest: {},
  locked: {},
  options: [],
  // Open: a failure should not read as a deliberate closure.
  reporting: { enabled: true, message: '' },
};

const REPORT_SELECT = {
  condition: true,
  trail: true,
  observedAt: true,
  source: true,
  createdAt: true,
} satisfies SelectType;

// Imported geometry and stored elevation profiles can be large. Neither
// belongs in a badge/history read, even when relationships are populated.
const REPORT_POPULATE = {
  trails: { slug: true, city: true, _status: true },
  'trail-condition-types': {
    color: true,
    marksClosed: true,
    name: true,
    value: true,
  },
} satisfies PopulateType;

/**
 * The trails closed to new reports, and the note to show for each.
 *
 * Two targeted queries rather than reading every trail — only closed complexes
 * and closed trails come back. Sequential because the second needs the first's
 * ids.
 */
async function lockedTrails(
  payload: Awaited<ReturnType<typeof getPayload>>,
  city: CityId,
): Promise<Record<string, string>> {
  const inCity = { city: { equals: city } };

  const closedAreas = await payload.find({
    collection: 'trail-areas',
    depth: 0,
    limit: 500,
    pagination: false,
    select: { conditionReportsNote: true },
    where: { and: [inCity, { conditionReportsClosed: { equals: true } }] },
  });

  const areaNotes = new Map<number, string>();
  for (const area of closedAreas.docs) {
    areaNotes.set(area.id, area.conditionReportsNote ?? '');
  }

  const closedTrails = await payload.find({
    collection: 'trails',
    // 0: `area` arrives as an id, which is all the lookup above needs.
    depth: 0,
    limit: 2000,
    pagination: false,
    select: {
      area: true,
      conditionReportsClosed: true,
      conditionReportsNote: true,
      slug: true,
    },
    where: {
      and: [
        inCity,
        { _status: { equals: 'published' } },
        {
          or: [
            { conditionReportsClosed: { equals: true } },
            ...(areaNotes.size > 0
              ? [{ area: { in: [...areaNotes.keys()] } }]
              : []),
          ],
        },
      ],
    },
  });

  const locked: Record<string, string> = {};
  for (const trail of closedTrails.docs) {
    if (!trail.slug) {
      continue;
    }
    const areaId = typeof trail.area === 'number' ? trail.area : trail.area?.id;
    // No site-wide note here: this only runs when the site switch is on, and
    // `disabledMessage` may still hold text from the last time it was off.
    // The trail's own note only counts when its switch is on — a trail pulled in
    // purely by a closed complex must show the complex's note, not a stale one
    // Payload kept from the last time the trail itself was closed.
    locked[trail.slug] = resolveLockMessage(
      trail.conditionReportsClosed === true
        ? trail.conditionReportsNote
        : undefined,
      areaId === undefined ? undefined : areaNotes.get(areaId),
    );
  }

  return locked;
}

/**
 * The dropdown's options, the newest visible report per trail, and wherever
 * reporting is switched off.
 *
 * Find one newest report per published trail in Postgres, then populate only
 * those rows. A global report limit would eventually drop old closures, even
 * though closures must remain visible until a newer report replaces them.
 */
export async function getConditionSummary(
  city: CityId,
): Promise<ConditionSummary> {
  if (!process.env.DATABASE_URL) {
    return NO_SUMMARY;
  }

  try {
    const payload = await getPayload({ config });

    const [types, reports, settings, issueSchema] = await Promise.all([
      payload.find({
        collection: 'trail-condition-types',
        depth: 0,
        limit: 100,
        pagination: false,
        sort: 'sortOrder',
        select: { color: true, description: true, name: true, value: true },
        where: { active: { not_equals: false } },
      }),
      latestReports(payload, city),
      payload.findGlobal({ slug: 'condition-reporting', depth: 0 }),
      payload.db.drizzle.execute<{ available: boolean }>(sql`
        select to_regclass('trail_issue_photos') is not null as available
      `),
    ]);

    // A global nobody has opened has no row at all, so absent means on.
    const enabled = settings?.enabled !== false;
    const siteNote = settings?.disabledMessage ?? '';

    const latest: Record<string, ConditionReport> = {};
    for (const row of reports.docs) {
      const trail = trailOf(row);
      // Recheck after population: a trail can be unpublished, moved to another
      // city, or deleted between selecting IDs and reading their relationships.
      if (
        !trail?.slug ||
        trail.city !== city ||
        trail._status !== 'published' ||
        latest[trail.slug]
      ) {
        continue;
      }
      const report = toReport(row);
      if (report) {
        latest[trail.slug] = report;
      }
    }

    return {
      // The site switch closes the issue form too. The schema probe keeps the
      // button off a deployment whose database predates the issue migration,
      // such as a preview, which skips migrations.
      issueReportingAvailable:
        enabled && issueSchema.rows[0]?.available === true,
      latest,
      // Skipped when the site switch is off — `reporting` already says every
      // trail is closed, in one field rather than hundreds of identical entries.
      locked: enabled ? await lockedTrails(payload, city) : {},
      options: types.docs.map(toOption),
      reporting: { enabled, message: siteNote },
    };
  } catch (error) {
    console.error(
      `Could not read trail conditions for "${city}" from Payload; the map will show none.`,
      error,
    );
    return NO_SUMMARY;
  }
}

async function latestReports(
  payload: Awaited<ReturnType<typeof getPayload>>,
  city: CityId,
) {
  // Payload cannot express DISTINCT ON. Select only IDs here; its Local API
  // still owns relationship population and vocabulary-to-badge conversion.
  const result = await payload.db.drizzle.execute<{ id: number }>(sql`
    SELECT DISTINCT ON (report.trail_id) report.id
    FROM trail_conditions AS report
    INNER JOIN trails AS trail ON trail.id = report.trail_id
    WHERE trail.city = ${city}
      AND trail._status = 'published'
      AND report.hidden IS DISTINCT FROM true
    ORDER BY report.trail_id, report.observed_at DESC, report.created_at DESC, report.id DESC
  `);
  const ids = result.rows.map(({ id }) => id);
  if (ids.length === 0) return { docs: [] };
  return payload.find({
    collection: 'trail-conditions',
    depth: 1,
    // Bounded by the city's published trails, not accumulated report history.
    limit: ids.length,
    pagination: false,
    select: REPORT_SELECT,
    populate: REPORT_POPULATE,
    where: { id: { in: ids }, hidden: { not_equals: true } },
  });
}

/** How many past reports a trail's history shows. */
const HISTORY_LIMIT = 20;

/**
 * One trail's recent reports, newest first.
 *
 * Returns `null` only when the trail itself is unknown, so the route can tell a
 * 404 from a trail nobody has reported on yet — which answers `[]`.
 */
export async function getTrailConditionHistory(
  slug: string,
  city: CityId,
): Promise<ConditionReport[] | null> {
  if (!process.env.DATABASE_URL) {
    return null;
  }

  try {
    const payload = await getPayload({ config });

    const trails = await payload.find({
      collection: 'trails',
      depth: 0,
      limit: 1,
      pagination: false,
      select: { slug: true },
      where: {
        and: [
          { slug: { equals: slug } },
          { city: { equals: city } },
          { _status: { equals: 'published' } },
        ],
      },
    });

    const trail = trails.docs[0];
    if (!trail) {
      return null;
    }

    const reports = await payload.find({
      collection: 'trail-conditions',
      depth: 1,
      limit: HISTORY_LIMIT,
      pagination: false,
      select: REPORT_SELECT,
      populate: REPORT_POPULATE,
      // `-createdAt` keeps reports with the same observation time in submission
      // order, including reports saved with only an observation date.
      sort: ['-observedAt', '-createdAt', '-id'],
      where: {
        and: [
          { trail: { equals: trail.id } },
          { hidden: { not_equals: true } },
        ],
      },
    });

    return reports.docs
      .map(toReport)
      .filter((report): report is ConditionReport => report !== null);
  } catch (error) {
    console.error(
      `Could not read condition history for "${slug}" from Payload.`,
      error,
    );
    // Not null: the trail may well exist, and a 404 would send someone looking
    // for one that is right there.
    return [];
  }
}
