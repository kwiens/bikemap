import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import {
  ISSUE_PHOTO_MAX_BYTES,
  ISSUE_PHOTO_MAX_EDGE,
} from '@/data/trail-issues';
import { normalizeIssuePhoto, readIssuePhoto } from './photo';

describe('normalizeIssuePhoto', () => {
  it('re-encodes to a bounded JPEG without the original metadata', async () => {
    const original = await sharp({
      create: {
        width: 3200,
        height: 1000,
        channels: 3,
        background: '#3a7d44',
      },
    })
      .jpeg()
      .withExif({ IFD0: { Artist: 'Rider', Copyright: 'Somebody' } })
      .toBuffer();
    expect((await sharp(original).metadata()).exif).toBeDefined();

    const normalized = await normalizeIssuePhoto(file(original));
    const metadata = await sharp(normalized).metadata();

    expect(metadata.format).toBe('jpeg');
    expect(metadata.width).toBe(ISSUE_PHOTO_MAX_EDGE);
    expect(metadata.height).toBe(500);
    expect(metadata.exif).toBeUndefined();
  });

  it('rejects formats other than JPEG, PNG and WebP', async () => {
    const gif = await sharp({
      create: { width: 4, height: 4, channels: 3, background: '#fff' },
    })
      .gif()
      .toBuffer();

    await expect(normalizeIssuePhoto(file(gif))).rejects.toThrow(
      'Unsupported photo format.',
    );
  });

  it('rejects bytes that are not an image', async () => {
    await expect(
      normalizeIssuePhoto(file(Buffer.from('not an image'))),
    ).rejects.toThrow();
  });

  it('rejects a file over the size limit before decoding it', async () => {
    const huge = new File([new Uint8Array(ISSUE_PHOTO_MAX_BYTES + 1)], 'x.jpg');
    await expect(normalizeIssuePhoto(huge)).rejects.toThrow(
      'Photo is too large.',
    );
  });
});

describe('readIssuePhoto', () => {
  it('answers 401 without a signed-in user', async () => {
    const findByID = vi.fn();
    const response = await readIssuePhoto(
      request({ user: null, findByID, id: '1' }),
    );
    expect(response.status).toBe(401);
    expect(findByID).not.toHaveBeenCalled();
  });

  it('answers 404 for an issue the user cannot read', async () => {
    const findByID = vi.fn().mockResolvedValue(null);
    const execute = vi.fn();
    const response = await readIssuePhoto(
      request({ user: { role: 'admin' }, findByID, execute, id: '9' }),
    );
    expect(response.status).toBe(404);
    expect(findByID).toHaveBeenCalledWith(
      expect.objectContaining({ id: 9, overrideAccess: false }),
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it('answers 404 for an id that is not a positive integer', async () => {
    const findByID = vi.fn();
    const response = await readIssuePhoto(
      request({ user: { role: 'admin' }, findByID, id: '1 or 1=1' }),
    );
    expect(response.status).toBe(404);
    expect(findByID).not.toHaveBeenCalled();
  });

  it('serves the stored JPEG privately', async () => {
    const findByID = vi.fn().mockResolvedValue({ id: 3, hasPhoto: true });
    const execute = vi
      .fn()
      .mockResolvedValue({ rows: [{ image: Buffer.from('jpeg') }] });
    const response = await readIssuePhoto(
      request({ user: { role: 'admin' }, findByID, execute, id: '3' }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/jpeg');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe('jpeg');
  });
});

function file(bytes: Buffer): File {
  return new File([new Uint8Array(bytes)], 'trail.jpg');
}

function request({
  user,
  findByID,
  execute = vi.fn(),
  id,
}: {
  user: { role: string } | null;
  findByID: ReturnType<typeof vi.fn>;
  execute?: ReturnType<typeof vi.fn>;
  id: string;
}): Parameters<typeof readIssuePhoto>[0] {
  return {
    user,
    routeParams: { id },
    payload: { findByID, db: { drizzle: { execute } } },
  } as unknown as Parameters<typeof readIssuePhoto>[0];
}
