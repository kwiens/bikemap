import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordedRide, RideStoreService, RideSummary } from '../types';
import {
  MESSAGE_SOURCE,
  PROTOCOL_VERSION,
  decodePageEvent,
  encodeCommand,
  parseRide,
  type HostCommand,
  type PageEvent,
  type RideStoreError,
} from './protocol';
import { createNativeRides } from './rides';
import type { BridgeTransport } from './transport';

function ride(id: string, overrides: Partial<RecordedRide> = {}): RecordedRide {
  return {
    id,
    name: `Ride ${id}`,
    startTime: Number(id.replace(/\D/g, '')) || 1,
    endTime: 5000,
    points: [
      { lng: -85.3, lat: 35.0, altitude: 200, timestamp: 1000 },
      { lng: -85.31, lat: 35.01, altitude: 201, timestamp: 2000 },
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

/** IndexedDB, as far as the native store can tell. */
function memoryMirror(initial: RecordedRide[] = []) {
  const rides = new Map(initial.map((r) => [r.id, structuredClone(r)]));
  let isBroken = false;
  const check = () => {
    if (isBroken) throw new Error('QuotaExceededError');
  };
  const mirror: RideStoreService = {
    list: async () =>
      [...rides.values()]
        .map(
          ({ id, name, startTime, stats }): RideSummary => ({
            id,
            name,
            startTime,
            stats,
          }),
        )
        .sort((a, b) => b.startTime - a.startTime),
    load: async (id) => structuredClone(rides.get(id)) ?? null,
    save: async (r) => {
      check();
      rides.set(r.id, structuredClone(r));
    },
    rename: async (id, name) => {
      check();
      const r = rides.get(id);
      if (r) r.name = name;
    },
    delete: async (id) => {
      check();
      rides.delete(id);
    },
    usage: async () => ({ usedKB: 1, totalKB: 2 }),
  };
  return {
    mirror,
    rides,
    breakWrites: (broken = true) => {
      isBroken = broken;
    },
  };
}

type Behaviour = 'answer' | 'silent' | RideStoreError;

/**
 * The app, over a JSON round trip both ways, so what crosses is what the
 * real channel would carry. It keeps rides and tombstones like the host
 * store does; `behave` decides how it answers each command.
 */
function fakeHost(initial: RecordedRide[] = [], deletedIds: string[] = []) {
  const rides = new Map(initial.map((r) => [r.id, structuredClone(r)]));
  const deleted = new Set(deletedIds);
  const sent: HostCommand[] = [];
  const handlers = new Set<(event: PageEvent) => void>();
  let behave: (command: HostCommand) => Behaviour = () => 'answer';

  function deliver(event: PageEvent) {
    const decoded = decodePageEvent(
      JSON.stringify({ source: MESSAGE_SOURCE, v: PROTOCOL_VERSION, ...event }),
    );
    if (!decoded) throw new Error(`The page would drop ${event.type}`);
    queueMicrotask(() => {
      for (const handler of [...handlers]) handler(decoded);
    });
  }

  function answer(command: HostCommand): PageEvent | null {
    switch (command.type) {
      case 'rides/list':
        return {
          type: 'rides/listed',
          requestId: command.requestId,
          rides: [...rides.values()].map(({ id, name, startTime, stats }) => ({
            id,
            name,
            startTime,
            stats,
          })),
          deletedIds: [...deleted],
        };
      case 'rides/load':
        return {
          type: 'rides/loaded',
          requestId: command.requestId,
          ride: rides.get(command.rideId) ?? null,
        };
      case 'rides/save': {
        const parsed = parseRide(command.ride);
        if (!parsed) {
          return {
            type: 'rides/result',
            requestId: command.requestId,
            ok: false,
            error: 'invalid',
          };
        }
        if (!(command.ifAbsent && rides.has(parsed.id))) {
          rides.set(parsed.id, parsed);
          deleted.delete(parsed.id);
        }
        return { type: 'rides/result', requestId: command.requestId, ok: true };
      }
      case 'rides/rename': {
        const r = rides.get(command.rideId);
        if (!r) {
          return {
            type: 'rides/result',
            requestId: command.requestId,
            ok: false,
            error: 'not-found',
          };
        }
        r.name = command.name;
        return { type: 'rides/result', requestId: command.requestId, ok: true };
      }
      case 'rides/delete':
        rides.delete(command.rideId);
        deleted.add(command.rideId);
        return { type: 'rides/result', requestId: command.requestId, ok: true };
      default:
        return null;
    }
  }

  const transport: BridgeTransport = {
    send(command) {
      const wire = JSON.parse(encodeCommand(command)) as HostCommand;
      sent.push(wire);
      const behaviour = behave(wire);
      if (behaviour === 'silent') return;
      if (behaviour !== 'answer' && 'requestId' in wire) {
        deliver({
          type: 'rides/result',
          requestId: wire.requestId,
          ok: false,
          error: behaviour,
        });
        return;
      }
      const event = answer(wire);
      if (event) deliver(event);
    },
    onEvent(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };

  return {
    transport,
    rides,
    deleted,
    sent,
    behave: (fn: typeof behave) => {
      behave = fn;
    },
    saves: () => sent.filter((c) => c.type === 'rides/save'),
  };
}

const ids = (list: RideSummary[]) => list.map((r) => r.id);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('native ride store: migration', () => {
  it('copies every IndexedDB ride up once and keeps the page copies', async () => {
    const local = memoryMirror([ride('r1'), ride('r2'), ride('r3')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);

    expect(ids(await rides.list())).toEqual(['r3', 'r2', 'r1']);
    await rides.copied();
    expect(host.saves()).toHaveLength(3);
    expect(
      host.saves().every((c) => c.type === 'rides/save' && c.ifAbsent),
    ).toBe(true);
    expect([...host.rides.keys()].sort()).toEqual(['r1', 'r2', 'r3']);
    expect(host.rides.get('r2')).toEqual(ride('r2'));
    // The mirror keeps its copies until... always: it is the app's cache.
    expect(local.rides.size).toBe(3);

    // Nothing left to copy.
    await rides.list();
    await rides.copied();
    expect(host.saves()).toHaveLength(3);
  });

  it('resumes a copy interrupted half way, without sending a ride twice', async () => {
    const local = memoryMirror([ride('r1'), ride('r2'), ride('r3')]);
    const host = fakeHost();
    let accepted = 0;
    host.behave((c) =>
      c.type === 'rides/save'
        ? accepted++ < 1
          ? 'answer'
          : 'storage'
        : 'answer',
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const first = createNativeRides(host.transport, local.mirror);
    // Every ride is still shown: the unsent ones from the mirror.
    expect(ids(await first.list())).toEqual(['r3', 'r2', 'r1']);
    await first.copied();
    expect(host.rides.size).toBe(1);
    const [copied] = host.rides.keys();

    // The app is relaunched (a new page, a new store) and the host is well.
    host.behave(() => 'answer');
    host.sent.length = 0;
    const second = createNativeRides(host.transport, local.mirror);
    expect(ids(await second.list())).toEqual(['r3', 'r2', 'r1']);
    await second.copied();
    expect(
      host
        .saves()
        .map((c) => c.type === 'rides/save' && c.ride.id)
        .sort(),
    ).toEqual(['r1', 'r2', 'r3'].filter((id) => id !== copied));
    expect(host.rides.size).toBe(3);
  });

  it('survives a page reload in the middle of a copy (the host goes quiet)', async () => {
    vi.useFakeTimers();
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost();
    host.behave((c) => (c.type === 'rides/save' ? 'silent' : 'answer'));
    const rides = createNativeRides(host.transport, local.mirror);
    const listed = rides.list();
    await vi.runAllTimersAsync();
    expect(ids(await listed)).toEqual(['r2', 'r1']);
    expect(host.rides.size).toBe(0);
    expect(local.rides.size).toBe(2);
  });

  it('copies a ride whose stats IndexedDB kept as NaN', async () => {
    const odd = ride('r1');
    odd.stats.elevationMin = Number.NaN;
    odd.points[0].altitude = Number.POSITIVE_INFINITY;
    const host = fakeHost();
    const rides = createNativeRides(host.transport, memoryMirror([odd]).mirror);
    await rides.list();
    await rides.copied();
    expect(host.rides.get('r1')?.stats.elevationMin).toBe(0);
    expect(host.rides.get('r1')?.points[0].altitude).toBeNull();
  });

  it('does not resend a ride the host refused as malformed, but still shows it', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost();
    host.behave((c) => (c.type === 'rides/save' ? 'invalid' : 'answer'));
    const rides = createNativeRides(host.transport, local.mirror);
    expect(ids(await rides.list())).toEqual(['r1']);
    await rides.copied();
    expect(ids(await rides.list())).toEqual(['r1']);
    await rides.copied();
    expect(host.saves()).toHaveLength(1);
  });
});

describe('native ride store: page and host disagree', () => {
  it('drops from the mirror a ride the host deleted', async () => {
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost([ride('r2')], ['r1']);
    const rides = createNativeRides(host.transport, local.mirror);
    expect(ids(await rides.list())).toEqual(['r2']);
    await rides.copied();
    expect(local.rides.has('r1')).toBe(false);
    expect(host.saves()).toHaveLength(0);
  });

  it('takes the host name', async () => {
    const local = memoryMirror([ride('r1', { name: 'Old name' })]);
    const host = fakeHost([ride('r1', { name: 'Renamed in the app' })]);
    const rides = createNativeRides(host.transport, local.mirror);
    expect((await rides.list())[0].name).toBe('Renamed in the app');
    await rides.copied();
    expect(local.rides.get('r1')?.name).toBe('Renamed in the app');
  });

  it('never overwrites the host copy with the mirror', async () => {
    const local = memoryMirror([ride('r1', { name: 'Stale' })]);
    const host = fakeHost([ride('r1', { name: 'Kept' })]);
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.list();
    await rides.copied();
    expect(host.rides.get('r1')?.name).toBe('Kept');
    expect(host.saves()).toHaveLength(0);
  });

  it('copies back rides the host lost (restored without its files)', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    expect(ids(await rides.list())).toEqual(['r1']);
    await rides.copied();
    expect(host.rides.has('r1')).toBe(true);
  });

  it('lists a ride only the host has and caches it in the mirror on load', async () => {
    const local = memoryMirror();
    const host = fakeHost([ride('r1')]);
    const rides = createNativeRides(host.transport, local.mirror);
    expect(ids(await rides.list())).toEqual(['r1']);
    await rides.copied();
    expect(local.rides.has('r1')).toBe(false);
    expect(await rides.load('r1')).toEqual(ride('r1'));
    await Promise.resolve();
    expect(local.rides.get('r1')).toEqual(ride('r1'));
  });
});

describe('native ride store: a host that fails', () => {
  it('lists the mirror when the host does not answer', async () => {
    vi.useFakeTimers();
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost([ride('r9')]);
    host.behave(() => 'silent');
    const rides = createNativeRides(host.transport, local.mirror);
    const listed = rides.list();
    await vi.runAllTimersAsync();
    expect(ids(await listed)).toEqual(['r1']);
  });

  it('lists the mirror at once when the host reports a failure', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost();
    host.behave(() => 'storage');
    expect(
      ids(await createNativeRides(host.transport, local.mirror).list()),
    ).toEqual(['r1']);
  });

  it('loads from the mirror when the host lacks the ride or fails', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    expect(await rides.load('r1')).toEqual(ride('r1'));
    host.behave(() => 'storage');
    expect(await rides.load('r1')).toEqual(ride('r1'));
    expect(await rides.load('missing')).toBeNull();
  });
});

describe('native ride store: writes', () => {
  it('saves to the host, then the mirror', async () => {
    const local = memoryMirror();
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.save(ride('r1'));
    expect(host.rides.get('r1')).toEqual(ride('r1'));
    expect(local.rides.get('r1')).toEqual(ride('r1'));
    const save = host.saves()[0];
    expect(save.type === 'rides/save' && save.ifAbsent).toBeUndefined();
  });

  it('keeps a ride the host could not take, and copies it up at the next list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const local = memoryMirror();
    const host = fakeHost();
    host.behave(() => 'storage');
    const rides = createNativeRides(host.transport, local.mirror);
    await expect(rides.save(ride('r1'))).resolves.toBeUndefined();
    expect(local.rides.has('r1')).toBe(true);
    host.behave(() => 'answer');
    expect(ids(await rides.list())).toEqual(['r1']);
    await rides.copied();
    expect(host.rides.has('r1')).toBe(true);
  });

  it('rejects a save that could be kept nowhere', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const local = memoryMirror();
    local.breakWrites();
    const host = fakeHost();
    host.behave(() => 'storage');
    await expect(
      createNativeRides(host.transport, local.mirror).save(ride('r1')),
    ).rejects.toThrow('QuotaExceededError');
  });

  it('resolves a save the host took even if the mirror is full', async () => {
    const local = memoryMirror();
    local.breakWrites();
    const host = fakeHost();
    await createNativeRides(host.transport, local.mirror).save(ride('r1'));
    expect(host.rides.has('r1')).toBe(true);
  });

  it('renames on the host and the mirror', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost([ride('r1')]);
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.rename('r1', 'Hills');
    expect(host.rides.get('r1')?.name).toBe('Hills');
    expect(local.rides.get('r1')?.name).toBe('Hills');
  });

  it('renames a ride not copied up yet in the mirror alone', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.rename('r1', 'Hills');
    expect(local.rides.get('r1')?.name).toBe('Hills');
  });

  it('rejects a rename or delete the host failed, leaving the mirror alone', async () => {
    const local = memoryMirror([ride('r1')]);
    const host = fakeHost([ride('r1')]);
    host.behave(() => 'storage');
    const rides = createNativeRides(host.transport, local.mirror);
    await expect(rides.rename('r1', 'Hills')).rejects.toThrow('storage');
    await expect(rides.delete('r1')).rejects.toThrow('storage');
    expect(local.rides.get('r1')?.name).toBe('Ride r1');
  });

  it('deletes on the host, then the mirror; a leftover goes at the next list', async () => {
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost([ride('r1'), ride('r2')]);
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.delete('r1');
    expect(host.rides.has('r1')).toBe(false);
    expect(local.rides.has('r1')).toBe(false);

    local.breakWrites();
    await rides.delete('r2');
    expect(local.rides.has('r2')).toBe(true);
    local.breakWrites(false);
    expect(ids(await rides.list())).toEqual([]);
    await rides.copied();
    expect(local.rides.has('r2')).toBe(false);
  });

  it('shares one reconcile between concurrent lists, but not across a write', async () => {
    const host = fakeHost();
    const rides = createNativeRides(host.transport, memoryMirror().mirror);
    await Promise.all([rides.list(), rides.list(), rides.list()]);
    expect(host.sent.filter((c) => c.type === 'rides/list')).toHaveLength(1);

    const before = rides.list();
    await rides.save(ride('r1'));
    const after = await rides.list();
    await rides.copied();
    await before;
    expect(ids(after)).toEqual(['r1']);
  });

  it('lists without waiting for the copy', async () => {
    vi.useFakeTimers();
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost();
    host.behave((c) => (c.type === 'rides/save' ? 'silent' : 'answer'));
    const rides = createNativeRides(host.transport, local.mirror);
    // Resolves while the first copy is still waiting for the host.
    expect(ids(await rides.list())).toEqual(['r2', 'r1']);
    await vi.advanceTimersByTimeAsync(0);
    expect(host.saves()).toHaveLength(1);
    await vi.runAllTimersAsync();
    await rides.copied();
  });

  it('does not copy up twice when lists overlap a running copy', async () => {
    const local = memoryMirror([ride('r1'), ride('r2'), ride('r3')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    await Promise.all([rides.list(), rides.list(), rides.list()]);
    await rides.list();
    await rides.copied();
    const sentIds = host
      .saves()
      .map((c) => (c.type === 'rides/save' ? c.ride.id : ''));
    expect(new Set(sentIds).size).toBe(3);
    expect([...host.rides.keys()].sort()).toEqual(['r1', 'r2', 'r3']);
  });

  it('never brings back a ride deleted while it waited to be copied', async () => {
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.list();
    // The mirror's delete fails, so only the store's memory of the delete
    // stops the queued copy.
    local.breakWrites();
    await rides.delete('r1');
    await rides.copied();
    expect(host.rides.has('r1')).toBe(false);
    expect(host.deleted.has('r1')).toBe(true);
  });

  it('copies a ride renamed while it waited with its new name', async () => {
    const local = memoryMirror([ride('r1'), ride('r2')]);
    const host = fakeHost();
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.list();
    await rides.rename('r1', 'Hills');
    await rides.rename('r2', 'Valley');
    await rides.copied();
    expect(host.rides.get('r1')?.name).toBe('Hills');
    expect(host.rides.get('r2')?.name).toBe('Valley');
  });

  it('stops copying when the host fails, and retries at the next list', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const local = memoryMirror([ride('r1'), ride('r2'), ride('r3')]);
    const host = fakeHost();
    host.behave((c) => (c.type === 'rides/save' ? 'storage' : 'answer'));
    const rides = createNativeRides(host.transport, local.mirror);
    await rides.list();
    await rides.copied();
    expect(host.saves()).toHaveLength(1);
    host.behave(() => 'answer');
    await rides.list();
    await rides.copied();
    expect(host.rides.size).toBe(3);
  });

  it('reports no quota inside the app', async () => {
    const host = fakeHost();
    expect(
      await createNativeRides(host.transport, memoryMirror().mirror).usage(),
    ).toBeNull();
  });
});
