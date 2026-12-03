import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicTrailCacheToken } from '@/payload/cache/public-trail-cache-token';

const mocks = vi.hoisted(() => ({ revalidateTag: vi.fn() }));
vi.mock('next/cache', () => ({ revalidateTag: mocks.revalidateTag }));

const { POST } = await import('./route');

const SECRET = 'deployment-secret';

function request(authorization?: string): Request {
  return new Request('http://localhost/api/map/cache', {
    headers: authorization ? { authorization } : {},
    method: 'POST',
  });
}

beforeEach(() => {
  mocks.revalidateTag.mockReset();
  vi.stubEnv('PAYLOAD_SECRET', SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/map/cache', () => {
  it('expires both public trail caches for a signed request', async () => {
    const response = await POST(
      request(`Bearer ${publicTrailCacheToken(SECRET)}`),
    );

    expect(response.status).toBe(200);
    expect(mocks.revalidateTag.mock.calls.map(([tag]) => tag)).toEqual([
      'public-trail-summaries',
      'public-trail-geojson',
    ]);
  });

  it('refuses a missing or wrongly signed token', async () => {
    const unsigned = await POST(request());
    const wrong = await POST(
      request(`Bearer ${publicTrailCacheToken('another-deployment')}`),
    );

    expect(unsigned.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it('refuses everything when the deployment has no secret', async () => {
    vi.stubEnv('PAYLOAD_SECRET', '');

    const response = await POST(request(`Bearer ${publicTrailCacheToken('')}`));

    expect(response.status).toBe(503);
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});
