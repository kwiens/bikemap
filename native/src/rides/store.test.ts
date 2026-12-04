import type { RecordedRide } from '@bikemap/platform/types';
import { describe, expect, it, vi } from 'vitest';
import { memoryRideFiles } from './memory-files';
import { INDEX_FILE, MAX_TOMBSTONES, createHostRideStore } from './store';
import { RIDE_FILE_FORMAT } from './ride-file';

function ride(id: string, overrides: Partial<RecordedRide> = {}): RecordedRide {
  return {
    id,
    name: `Ride ${id}`,
    startTime: 1000,
    endTime: 2000,
    points: [
      { lng: -85.3, lat: 35.0, altitude: 200, timestamp: 1000 },
      {
        lng: -85.31,
        lat: 35.01,
        altitude: null,
        timestamp: 2000,
        segmentStart: true,
      },
    ],
    stats: {
      distance: 1500,
      elapsedTime: 1000,
      movingTime: 900,
      avgSpeed: 1.6,
      maxSpeed: 4,
      elevationGain: 10,
      elevationLoss: 2,
      elevationMin: 190,
      elevationMax: 210,
    },
    bounds: [-85.31, 35, -85.3, 35.01],
    ...overrides,
  };
}

const UUID = '0b3a2f6e-6c1d-4a3e-9f0a-2b8c7d6e5f41';

describe('host ride store', () => {
  it('saves, lists newest first, loads and renames', async () => {
    const store = createHostRideStore(memoryRideFiles());
    expect(await store.save(ride('old', { startTime: 1 }), false)).toEqual({
      ok: true,
    });
    expect(await store.save(ride('new', { startTime: 9 }), false)).toEqual({
      ok: true,
    });
    expect((await store.list()).rides.map((r) => r.id)).toEqual(['new', 'old']);
    expect(await store.load('new')).toEqual(ride('new', { startTime: 9 }));
    expect(await store.rename('old', 'Morning loop')).toEqual({ ok: true });
    expect((await store.load('old'))?.name).toBe('Morning loop');
    expect((await store.list()).rides[1].name).toBe('Morning loop');
  });

  it('answers not-found for a rename of a ride it lacks', async () => {
    const store = createHostRideStore(memoryRideFiles());
    expect(await store.rename('nope', 'x')).toEqual({
      ok: false,
      error: 'not-found',
    });
    expect(await store.load('nope')).toBeNull();
  });

  it('keeps its own copy for a save with ifAbsent', async () => {
    const store = createHostRideStore(memoryRideFiles());
    await store.save(ride('a'), false);
    await store.rename('a', 'Renamed on the host');
    expect(await store.save(ride('a'), true)).toEqual({ ok: true });
    expect((await store.load('a'))?.name).toBe('Renamed on the host');
    // Without it, a save replaces the ride.
    await store.save(ride('a', { name: 'Replaced' }), false);
    expect((await store.load('a'))?.name).toBe('Replaced');
  });

  it('records a tombstone for every delete, held or not', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files, { now: () => 42 });
    await store.save(ride(UUID), false);
    expect(files.files.has(`ride-${UUID}.json`)).toBe(true);
    expect(await store.delete(UUID)).toEqual({ ok: true });
    expect(await store.delete('never-held')).toEqual({ ok: true });
    expect(files.files.has(`ride-${UUID}.json`)).toBe(false);
    expect(await store.list()).toEqual({
      rides: [],
      deletedIds: [UUID, 'never-held'],
    });
    // Saving the id again brings it back and forgets the tombstone.
    await store.save(ride(UUID), false);
    expect(await store.list()).toEqual({
      rides: [expect.objectContaining({ id: UUID })],
      deletedIds: ['never-held'],
    });
  });

  it('never builds a path from an unsafe id', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files);
    await store.save(ride('../../etc/passwd'), false);
    await store.save(ride('a b'), false);
    const names = [...files.files.keys()].filter((n) => n !== INDEX_FILE);
    expect(names).toEqual(['ride-~0.json', 'ride-~1.json']);
    expect((await store.load('../../etc/passwd'))?.id).toBe('../../etc/passwd');
    expect((await store.load('a b'))?.id).toBe('a b');
  });

  it('persists across a new process', async () => {
    const files = memoryRideFiles();
    const first = createHostRideStore(files);
    await first.save(ride('a'), false);
    await first.delete('gone');
    const second = createHostRideStore(files);
    expect(await second.list()).toEqual({
      rides: [expect.objectContaining({ id: 'a' })],
      deletedIds: ['gone'],
    });
  });

  it('adopts a ride file written just before a crash, before its index', async () => {
    const files = memoryRideFiles();
    await createHostRideStore(files).save(ride('a'), false);
    // The process died after writing this ride's file and before the index.
    files.files.set('ride-b.json', JSON.stringify(ride('b')));
    files.files.set('ride-c.json.tmp', '{"half": ');
    const store = createHostRideStore(files);
    expect((await store.list()).rides.map((r) => r.id).sort()).toEqual([
      'a',
      'b',
    ]);
    expect(files.files.has('ride-c.json.tmp')).toBe(false);
    expect(JSON.parse(files.files.get(INDEX_FILE)!).rides).toHaveLength(2);
  });

  it('deletes a tombstoned leftover instead of adopting it', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files);
    await store.save(ride('a'), false);
    const content = files.files.get('ride-a.json')!;
    await store.delete('a');
    // The process died after the index was written, before the file went.
    files.files.set('ride-a.json', content);
    const reopened = createHostRideStore(files);
    expect((await reopened.list()).rides).toEqual([]);
    expect(files.files.has('ride-a.json')).toBe(false);
  });

  it('drops an index entry whose file is gone', async () => {
    const files = memoryRideFiles();
    const log = vi.fn();
    await createHostRideStore(files).save(ride('a'), false);
    files.files.delete('ride-a.json');
    const store = createHostRideStore(files, { log });
    expect((await store.list()).rides).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      'A listed ride file is missing',
      'ride-a.json',
    );
  });

  it('rebuilds a corrupt index from the ride files', async () => {
    const files = memoryRideFiles();
    const first = createHostRideStore(files);
    await first.save(ride('a'), false);
    await first.save(ride('b'), false);
    files.files.set(INDEX_FILE, '{"version": 1, "rides": [');
    const store = createHostRideStore(files);
    expect((await store.list()).rides.map((r) => r.id).sort()).toEqual([
      'a',
      'b',
    ]);
  });

  it('keeps an unreadable ride file on disk without listing it', async () => {
    const files = memoryRideFiles();
    files.files.set('ride-broken.json', 'not json');
    const store = createHostRideStore(files);
    expect((await store.list()).rides).toEqual([]);
    expect(files.files.has('ride-broken.json')).toBe(true);
  });

  it('reports a full disk as a storage failure and keeps what it had', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files, { log: () => {} });
    await store.save(ride('a'), false);
    files.failWrites.add('*');
    expect(await store.save(ride('b'), false)).toEqual({
      ok: false,
      error: 'storage',
    });
    expect(await store.rename('a', 'x')).toEqual({
      ok: false,
      error: 'storage',
    });
    expect(await store.delete('a')).toEqual({ ok: false, error: 'storage' });
    files.failWrites.clear();
    // The index is read back from disk after a failed write.
    expect((await store.list()).rides.map((r) => [r.id, r.name])).toEqual([
      ['a', 'Ride a'],
    ]);
    expect(await store.load('a')).toEqual(ride('a'));
  });

  it('runs operations one at a time', async () => {
    const store = createHostRideStore(memoryRideFiles());
    const results = await Promise.all([
      store.save(ride('a'), false),
      store.rename('a', 'First'),
      store.rename('a', 'Second'),
      store.delete('a'),
      store.list(),
    ]);
    expect(results.slice(0, 4)).toEqual([
      { ok: true },
      { ok: true },
      { ok: true },
      { ok: true },
    ]);
    expect(results[4]).toEqual({ rides: [], deletedIds: ['a'] });
  });

  it('keeps only the newest tombstones', async () => {
    let clock = 0;
    const store = createHostRideStore(memoryRideFiles(), {
      now: () => ++clock,
    });
    for (let i = 0; i < MAX_TOMBSTONES + 2; i += 1) await store.delete(`r${i}`);
    const { deletedIds } = await store.list();
    expect(deletedIds).toHaveLength(MAX_TOMBSTONES);
    expect(deletedIds).not.toContain('r0');
    expect(deletedIds).not.toContain('r1');
    expect(deletedIds).toContain(`r${MAX_TOMBSTONES + 1}`);
  });

  it('writes rides in the compact format', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files);
    await store.save(ride(UUID), false);
    const stored = JSON.parse(files.files.get(`ride-${UUID}.json`)!);
    expect(stored.format).toBe(RIDE_FILE_FORMAT);
    expect(stored.track.deltas).toHaveLength(8);
    expect(await store.load(UUID)).toEqual(ride(UUID));
  });

  it('reads and renames a plain-JSON ride written by an earlier build', async () => {
    const files = memoryRideFiles();
    // No index either: the store adopts the file when it opens.
    files.files.set('ride-old.json', JSON.stringify(ride('old')));
    const store = createHostRideStore(files);
    expect((await store.list()).rides.map((r) => r.id)).toEqual(['old']);
    expect(await store.load('old')).toEqual(ride('old'));
    await store.rename('old', 'Renamed');
    expect(JSON.parse(files.files.get('ride-old.json')!).format).toBe(
      RIDE_FILE_FORMAT,
    );
    expect((await store.load('old'))?.name).toBe('Renamed');
  });

  it('does not let a copy-up bring back a deleted ride', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files);
    await store.save(ride(UUID), false);
    await store.delete(UUID);
    // The page's mirror still had it and copied it up.
    expect(await store.save(ride(UUID), true)).toEqual({ ok: true });
    expect(await store.list()).toEqual({ rides: [], deletedIds: [UUID] });
    expect(files.files.has(`ride-${UUID}.json`)).toBe(false);
  });

  it('finishes a move a crash cut short, instead of deleting the only copy', async () => {
    const first = memoryRideFiles();
    const store = createHostRideStore(first);
    await store.save(ride(UUID), false);
    await store.save(ride('other'), false);
    // The move deletes its target before renaming: a crash in between
    // leaves only the temporary copies.
    for (const name of [`ride-${UUID}.json`, INDEX_FILE]) {
      first.files.set(`${name}.tmp`, first.files.get(name) as string);
      first.files.delete(name);
    }
    const reopened = createHostRideStore(first);
    expect((await reopened.list()).rides.map((r) => r.id).sort()).toEqual([
      UUID,
      'other',
    ]);
    expect(await reopened.load(UUID)).toEqual(ride(UUID));
    expect([...first.files.keys()].some((name) => name.endsWith('.tmp'))).toBe(
      false,
    );
  });

  it('keeps its tombstones when the index cannot be read for a moment', async () => {
    const files = memoryRideFiles();
    const store = createHostRideStore(files);
    await store.save(ride(UUID), false);
    await store.delete(UUID);
    // The delete's file removal failed: the tombstoned file is still there.
    await files.write(`ride-${UUID}.json`, JSON.stringify(ride(UUID)));
    const read = files.read;
    files.read = async (name) => {
      if (name === INDEX_FILE) throw new Error('EIO');
      return read(name);
    };
    const reopened = createHostRideStore(files);
    await expect(reopened.list()).rejects.toThrow('EIO');
    files.read = read;
    expect(await reopened.list()).toEqual({ rides: [], deletedIds: [UUID] });
  });

  it('retries opening after the directory could not be read', async () => {
    const files = memoryRideFiles();
    const list = files.list;
    files.list = async () => {
      throw new Error('EIO');
    };
    const store = createHostRideStore(files);
    await expect(store.list()).rejects.toThrow('EIO');
    files.list = list;
    expect(await store.list()).toEqual({ rides: [], deletedIds: [] });
  });
});
