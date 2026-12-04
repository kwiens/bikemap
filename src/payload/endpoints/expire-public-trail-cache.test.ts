import type { PayloadRequest } from 'payload';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ revalidateTag: vi.fn() }));
vi.mock('next/cache', () => ({ revalidateTag: mocks.revalidateTag }));

const { expirePublicTrailCacheEndpoint } = await import(
  './expire-public-trail-cache'
);

function request(user: { role: string } | null): PayloadRequest {
  return { user } as unknown as PayloadRequest;
}

beforeEach(() => {
  mocks.revalidateTag.mockReset();
});

describe('POST /api/trails/expire-public-cache', () => {
  it('expires both public trail caches for an admin', async () => {
    const response = await expirePublicTrailCacheEndpoint(
      request({ role: 'admin' }),
    );

    expect(response.status).toBe(200);
    expect(mocks.revalidateTag.mock.calls.map(([tag]) => tag)).toEqual([
      'public-trail-summaries',
      'public-trail-geojson',
    ]);
  });

  it('refuses anyone who is not signed in as an admin', async () => {
    const anonymous = await expirePublicTrailCacheEndpoint(request(null));
    const otherRole = await expirePublicTrailCacheEndpoint(
      request({ role: 'editor' }),
    );

    expect(anonymous.status).toBe(401);
    expect(otherRole.status).toBe(401);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});
