import 'server-only';

/**
 * The one door an anonymous trail issue comes through.
 *
 * Like `conditions/submit.ts`, everything deciding whether a report is allowed
 * happens here, because the write uses the Local API and so skips collection
 * access control. `trail-issues` keeps `create: () => false` so Payload's own
 * REST route stays shut.
 */
import { createHash } from 'node:crypto';
import { sql, type PostgresAdapter } from '@payloadcms/db-postgres';
import { createLocalReq, getPayload, type Payload } from 'payload';
import config from '@payload-config';
import type { CityId } from '@/data/cities/types';
import { resolveLockMessage } from '@/data/trail-conditions';
import type { TrailIssueType } from '@/data/trail-issues';
import { RATE_LIMIT } from '@/payload/conditions/guard';
import { normalizeIssuePhoto } from './photo';

interface IssueInput {
  category: TrailIssueType;
  city: CityId;
  comment: string;
  photo: File | null;
  reporterHash: string;
  slug: string;
  submissionId: string;
}

type IssueResult = { ok: true } | { ok: false; status: number; error: string };

const RATE_LIMITED: IssueResult = {
  ok: false,
  status: 429,
  error: 'You have reached the hourly issue report limit. Try again later.',
};

export async function submitTrailIssue(
  input: IssueInput,
): Promise<IssueResult> {
  if (!process.env.DATABASE_URL) {
    return {
      ok: false,
      status: 503,
      error: 'Trail issues are unavailable on this map.',
    };
  }

  try {
    const payload = await getPayload({ config });
    const db = payload.db as unknown as PostgresAdapter;
    // The client's random UUID alone, not mixed with the reporter: a retry
    // after a lost response often comes from a new address (Wi-Fi to cellular)
    // and must still find the report it already filed.
    const submissionId = createHash('sha256')
      .update(input.submissionId)
      .digest('hex');

    // Unlocked checks first, so a refused request never decodes a photo or
    // holds a pooled connection. The locked transaction below repeats the two
    // that can race.
    const [settings, trails, previous, recent] = await Promise.all([
      payload.findGlobal({ slug: 'condition-reporting', depth: 0 }),
      payload.find({
        collection: 'trails',
        where: {
          slug: { equals: input.slug },
          city: { equals: input.city },
          _status: { equals: 'published' },
        },
        depth: 0,
        select: { displayName: true, trailName: true, city: true },
        limit: 1,
      }),
      isFiled(payload, submissionId),
      countRecent(payload, input.reporterHash),
    ]);

    // The site-wide switch closes every public form, not just conditions, so a
    // fork can ship the trail data without accepting anonymous uploads.
    if (settings?.enabled === false) {
      return {
        ok: false,
        status: 403,
        error: resolveLockMessage(settings.disabledMessage),
      };
    }
    if (previous) return { ok: true };
    const trail = trails.docs[0];
    if (!trail) {
      return {
        ok: false,
        status: 404,
        error: 'That trail is no longer available for reporting.',
      };
    }
    if (recent >= RATE_LIMIT.perHour) return RATE_LIMITED;

    // Decoding and re-encoding can take a while for a large photo; doing it
    // inside the transaction would hold a pooled connection and the reporter
    // lock for the whole resize.
    let image: Buffer | null = null;
    if (input.photo) {
      try {
        image = await normalizeIssuePhoto(input.photo);
      } catch {
        return {
          ok: false,
          status: 422,
          error:
            'Could not read that photo. Try another photo or send the report without it.',
        };
      }
    }

    const transactionID = await db.beginTransaction({
      isolationLevel: 'read committed',
    });
    if (!transactionID)
      throw new Error('Issue reporting requires a transaction.');

    try {
      const req = await createLocalReq({ req: { transactionID } }, payload);
      const transaction = db.sessions[transactionID]?.db;
      if (!transaction)
        throw new Error('Issue reporting transaction was lost.');

      // Serialize retries and the per-reporter count across app instances.
      await transaction.execute(sql`
        select pg_advisory_xact_lock(hashtextextended(${'bikemap-trail-issue:' + input.reporterHash}, 0))
      `);
      const [filed, count] = await Promise.all([
        isFiled(payload, submissionId, req),
        countRecent(payload, input.reporterHash, req),
      ]);
      if (filed) return { ok: true };
      if (count >= RATE_LIMIT.perHour) return RATE_LIMITED;

      const issue = await payload.create({
        collection: 'trail-issues',
        depth: 0,
        req,
        data: {
          category: input.category,
          city: trail.city,
          comment: input.comment || null,
          hasPhoto: image !== null,
          reporterHash: input.reporterHash,
          status: 'open',
          submissionId,
          trail: trail.id,
          trailName: trail.displayName || trail.trailName,
        },
      });
      if (image) {
        await transaction.execute(sql`
          insert into trail_issue_photos (issue_id, image) values (${issue.id}, ${image})
        `);
      }
      await db.commitTransaction(transactionID);
      return { ok: true };
    } finally {
      // A committed session is already gone; anything else rolls back here so
      // the advisory lock never outlives the request.
      await db.rollbackTransaction(transactionID);
    }
  } catch (error) {
    console.error('Could not file a trail issue.', error);
    return {
      ok: false,
      status: 503,
      error: 'Could not save the report. Please try again.',
    };
  }
}

type LocalReq = Awaited<ReturnType<typeof createLocalReq>>;

async function isFiled(
  payload: Payload,
  submissionId: string,
  req?: LocalReq,
): Promise<boolean> {
  const previous = await payload.find({
    collection: 'trail-issues',
    where: { submissionId: { equals: submissionId } },
    depth: 0,
    select: {},
    limit: 1,
    pagination: false,
    req,
  });
  return previous.docs.length > 0;
}

async function countRecent(
  payload: Payload,
  reporterHash: string,
  req?: LocalReq,
): Promise<number> {
  const recent = await payload.count({
    collection: 'trail-issues',
    where: {
      reporterHash: { equals: reporterHash },
      createdAt: {
        greater_than: new Date(Date.now() - 3_600_000).toISOString(),
      },
    },
    req,
  });
  return recent.totalDocs;
}
