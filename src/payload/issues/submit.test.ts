import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { getPayloadMock, createLocalReqMock, normalizeMock } = vi.hoisted(
  () => ({
    getPayloadMock: vi.fn(),
    createLocalReqMock: vi.fn(async ({ req }) => req),
    normalizeMock: vi.fn(),
  }),
);
vi.mock('server-only', () => ({}));
vi.mock('@payload-config', () => ({ default: {} }));
vi.mock('payload', () => ({
  getPayload: getPayloadMock,
  createLocalReq: createLocalReqMock,
}));
vi.mock('./photo', () => ({ normalizeIssuePhoto: normalizeMock }));

import { submitTrailIssue } from './submit';

const submissionId = '3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
const input = {
  category: 'down-tree' as const,
  city: 'bend' as const,
  comment: 'Across the trail at mile 2',
  photo: null as File | null,
  reporterHash: 'reporter',
  slug: 'pondo',
  submissionId,
};

function database() {
  const execute = vi.fn().mockResolvedValue(undefined);
  const db = {
    beginTransaction: vi.fn().mockResolvedValue('tx'),
    commitTransaction: vi.fn().mockResolvedValue(undefined),
    rollbackTransaction: vi.fn().mockResolvedValue(undefined),
    sessions: { tx: { db: { execute } } },
  };
  const previous: { docs: { id: number }[] } = { docs: [] };
  const payload = {
    db,
    previous,
    find: vi.fn(async ({ collection }) =>
      collection === 'trails'
        ? {
            docs: [
              { id: 1, city: 'bend', displayName: 'Pondo', trailName: 'Pondo' },
            ],
          }
        : previous,
    ),
    findGlobal: vi.fn().mockResolvedValue({ enabled: true }),
    count: vi.fn().mockResolvedValue({ totalDocs: 0 }),
    create: vi.fn().mockResolvedValue({ id: 7 }),
  };
  getPayloadMock.mockResolvedValue(payload);
  return { payload, execute };
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'test');
  normalizeMock.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe('submitTrailIssue', () => {
  it('files the issue for the published trail in the requested city', async () => {
    const { payload } = database();

    expect(await submitTrailIssue(input)).toEqual({ ok: true });

    expect(payload.find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'trails',
        where: {
          slug: { equals: 'pondo' },
          city: { equals: 'bend' },
          _status: { equals: 'published' },
        },
      }),
    );
    expect(payload.create).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'trail-issues',
        req: { transactionID: 'tx' },
        data: expect.objectContaining({
          category: 'down-tree',
          city: 'bend',
          hasPhoto: false,
          status: 'open',
          trail: 1,
          trailName: 'Pondo',
        }),
      }),
    );
    expect(payload.db.commitTransaction).toHaveBeenCalledWith('tx');
  });

  it('dedupes a retry by the client id alone, whatever address it comes from', async () => {
    const { payload } = database();
    await submitTrailIssue(input);
    await submitTrailIssue({ ...input, reporterHash: 'cellular' });

    const stored = createHash('sha256').update(submissionId).digest('hex');
    const ids = payload.create.mock.calls.map(
      ([args]) => args.data.submissionId,
    );
    expect(ids).toEqual([stored, stored]);
  });

  it('answers a retry of a filed report with success and no second row', async () => {
    const { payload } = database();
    payload.previous.docs = [{ id: 7 }];
    // Already at the limit: the retry must still succeed rather than 429.
    payload.count.mockResolvedValue({ totalDocs: 99 });

    expect(await submitTrailIssue(input)).toEqual({ ok: true });
    expect(payload.create).not.toHaveBeenCalled();
    expect(payload.db.beginTransaction).not.toHaveBeenCalled();
  });

  it('refuses every report while the site-wide switch is off', async () => {
    const { payload } = database();
    payload.findGlobal.mockResolvedValue({
      enabled: false,
      disabledMessage: 'Report on the forum instead.',
    });

    expect(await submitTrailIssue({ ...input, photo: photo() })).toEqual({
      ok: false,
      status: 403,
      error: 'Report on the forum instead.',
    });
    expect(normalizeMock).not.toHaveBeenCalled();
    expect(payload.db.beginTransaction).not.toHaveBeenCalled();
  });

  it('answers 404 for a trail that is unpublished or in another city', async () => {
    const { payload } = database();
    payload.find.mockImplementation(async () => ({ docs: [] }));

    expect(await submitTrailIssue(input)).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(payload.create).not.toHaveBeenCalled();
  });

  it('rate-limits before decoding a photo', async () => {
    const { payload } = database();
    payload.count.mockResolvedValue({ totalDocs: 5 });

    expect(await submitTrailIssue({ ...input, photo: photo() })).toMatchObject({
      ok: false,
      status: 429,
    });
    expect(normalizeMock).not.toHaveBeenCalled();
    expect(payload.db.beginTransaction).not.toHaveBeenCalled();
  });

  it('rechecks the limit under the reporter lock', async () => {
    const { payload } = database();
    payload.count
      .mockResolvedValueOnce({ totalDocs: 4 })
      .mockResolvedValueOnce({ totalDocs: 5 });

    expect(await submitTrailIssue(input)).toMatchObject({ status: 429 });
    expect(payload.create).not.toHaveBeenCalled();
    expect(payload.db.rollbackTransaction).toHaveBeenCalledWith('tx');
  });

  it('decodes the photo before opening the transaction', async () => {
    const { payload, execute } = database();
    normalizeMock.mockImplementation(async () => {
      expect(payload.db.beginTransaction).not.toHaveBeenCalled();
      return Buffer.from('jpeg');
    });

    expect(await submitTrailIssue({ ...input, photo: photo() })).toEqual({
      ok: true,
    });
    expect(payload.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ hasPhoto: true }),
      }),
    );
    // The lock, then the photo row in the same transaction as the issue.
    expect(execute).toHaveBeenCalledTimes(2);
    expect(payload.db.commitTransaction).toHaveBeenCalledWith('tx');
  });

  it('answers 422 for an unreadable photo without writing', async () => {
    const { payload } = database();
    normalizeMock.mockRejectedValue(new Error('Unsupported photo format.'));

    expect(await submitTrailIssue({ ...input, photo: photo() })).toMatchObject({
      ok: false,
      status: 422,
    });
    expect(payload.db.beginTransaction).not.toHaveBeenCalled();
  });

  it('rolls back the issue when the photo row fails', async () => {
    const { payload, execute } = database();
    normalizeMock.mockResolvedValue(Buffer.from('jpeg'));
    execute
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('photo insert failed'));

    expect(await submitTrailIssue({ ...input, photo: photo() })).toMatchObject({
      ok: false,
      status: 503,
    });
    expect(payload.db.commitTransaction).not.toHaveBeenCalled();
    expect(payload.db.rollbackTransaction).toHaveBeenCalledWith('tx');
  });
});

function photo(): File {
  return new File([new Uint8Array([1, 2, 3])], 'trail.jpg', {
    type: 'image/jpeg',
  });
}
