import type {
  RecordedRide,
  RideStats,
  RideStoreService,
  RideSummary,
} from '../types';
import type { HostCommand, PageEvent } from './protocol';
import type { BridgeTransport } from './transport';

// The host is in the same process, so these only matter when it has gone
// wrong. A save carries a whole ride (a few megabytes for a long one), so it
// gets longer than a list.
const LIST_TIMEOUT_MS = 10_000;
const LOAD_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 30_000;

type RidesEvent = Extract<
  PageEvent,
  { type: 'rides/listed' | 'rides/loaded' | 'rides/result' }
>;
type Answer<T extends RidesEvent['type']> = Extract<RidesEvent, { type: T }>;

/**
 * Saved rides inside an app that claims `rides`: the host is the store of
 * record and IndexedDB (`mirror`) keeps a copy of every ride.
 *
 * Every `list` reconciles the two, which is also how rides saved before the
 * app could hold them reach it: a ride in the mirror that the host neither
 * has nor deleted is copied up (`ifAbsent`, so a stale mirror never
 * overwrites the host's copy), a ride the host deleted leaves the mirror,
 * and the host's name wins. The mirror's copy is never removed because it
 * was copied up, so a copy interrupted half way resumes at the next list.
 *
 * A list does not wait for the copy: it already shows the rides not on the
 * host yet, from the mirror, so the copy runs behind it, one ride at a time.
 * Saves, renames and deletes take turns with it (`exclusively`), so a copy
 * in flight can neither overwrite a rename nor bring back a deleted ride.
 */
export function createNativeRides(
  transport: BridgeTransport,
  mirror: RideStoreService,
): NativeRideStore {
  let nextRequestId = 1;
  // Bumped by every write, so a list that started before one is not reused
  // to answer a list asked for after it.
  let writeCount = 0;
  let reconciling: {
    writeCount: number;
    result: Promise<RideSummary[] | null>;
  } | null = null;
  // Ids the mirror is known to hold, so loading a ride caches it there only
  // when it is missing (rides are megabytes; rewriting one per open is waste).
  const mirroredIds = new Set<string>();
  // Rides the host refused as malformed this session: not sent again on
  // every list, but still shown, because the mirror still holds them.
  const refusedIds = new Set<string>();
  // Rides waiting to be copied up, by id, and the one run that copies them.
  const copyQueue = new Map<string, RideSummary>();
  let copying: Promise<void> | null = null;
  // Deleted in this session: a copy must not bring one back, even if the
  // mirror's delete failed and it still holds the ride.
  const deletedIds = new Set<string>();
  let writeTurn: Promise<unknown> = Promise.resolve();

  /** Run one write at a time, in the order asked. */
  function exclusively<T>(write: () => Promise<T>): Promise<T> {
    const result = writeTurn.then(write);
    writeTurn = result.catch(() => {});
    return result;
  }

  /** Copy one queued ride up. False when the host is failing, so the run
   *  stops and the next list tries again. */
  async function copyOne(summary: RideSummary): Promise<boolean> {
    if (deletedIds.has(summary.id)) return true;
    const ride = await mirror.load(summary.id).catch(() => null);
    if (!ride) return true;
    const result = await hostSave(ride, true);
    if (result?.ok) return true;
    if (result?.error === 'invalid') {
      refusedIds.add(summary.id);
      return true;
    }
    return false;
  }

  function startCopying(): void {
    if (copying || copyQueue.size === 0) return;
    copying = (async () => {
      // Bounded by the queue, which only a list fills.
      while (copyQueue.size > 0) {
        const [id, summary] = copyQueue.entries().next().value as [
          string,
          RideSummary,
        ];
        copyQueue.delete(id);
        const isHostWell = await exclusively(() => copyOne(summary)).catch(
          () => false,
        );
        if (!isHostWell) {
          copyQueue.clear();
          return;
        }
      }
    })().finally(() => {
      copying = null;
    });
  }

  function ask<T extends RidesEvent['type']>(
    type: T,
    command: (requestId: number) => HostCommand,
    timeoutMs: number,
  ): Promise<Answer<T> | null> {
    const requestId = nextRequestId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        stop();
        resolve(null);
      }, timeoutMs);
      const stop = transport.onEvent((event) => {
        if (!('requestId' in event) || event.requestId !== requestId) return;
        // A host that cannot serve a list or a load says so with a failed
        // `rides/result` rather than leaving the page to time out.
        const isFailure = event.type === 'rides/result' && !event.ok;
        if (event.type !== type && !isFailure) return;
        clearTimeout(timer);
        stop();
        resolve(event.type === type ? (event as Answer<T>) : null);
      });
      try {
        transport.send(command(requestId));
      } catch {
        clearTimeout(timer);
        stop();
        resolve(null);
      }
    });
  }

  function hostSave(ride: RecordedRide, ifAbsent: boolean) {
    return ask(
      'rides/result',
      (requestId) => ({
        type: 'rides/save',
        requestId,
        ride: toWire(ride),
        ...(ifAbsent ? { ifAbsent } : {}),
      }),
      WRITE_TIMEOUT_MS,
    );
  }

  /** The reconciled list, or null when the host did not answer. Queues the
   *  rides to copy up and starts copying, without waiting for it. */
  async function reconcile(): Promise<RideSummary[] | null> {
    const listed = await ask(
      'rides/listed',
      (requestId) => ({ type: 'rides/list', requestId }),
      LIST_TIMEOUT_MS,
    );
    if (!listed) return null;

    const mirrored = await mirror.list().catch((): RideSummary[] => []);
    const onHost = new Map(listed.rides.map((ride) => [ride.id, ride]));
    const deletedOnHost = new Set(listed.deletedIds);
    const notOnHost: RideSummary[] = [];

    // Bounded by the number of rides in the mirror.
    for (const local of mirrored) {
      mirroredIds.add(local.id);
      const hosted = onHost.get(local.id);
      if (hosted) {
        if (hosted.name !== local.name) {
          await mirror.rename(local.id, hosted.name).catch(() => {});
        }
      } else if (deletedOnHost.has(local.id)) {
        // Deleted on the host after the mirror kept its copy (the delete
        // reached the host, then the mirror's delete failed).
        await mirror.delete(local.id).catch(() => {});
        mirroredIds.delete(local.id);
      } else {
        notOnHost.push(local);
      }
    }

    for (const summary of notOnHost) {
      if (!refusedIds.has(summary.id)) copyQueue.set(summary.id, summary);
    }
    startCopying();

    // Shown whether or not their copy has finished: they are the rider's.
    return newestFirst([...onHost.values(), ...notOnHost]);
  }

  return {
    async list() {
      if (!reconciling || reconciling.writeCount !== writeCount) {
        // Queued behind any reconcile still running, so two never copy the
        // same ride up at once.
        const previous = reconciling?.result ?? Promise.resolve(null);
        const result = previous.then(reconcile).catch((error: unknown) => {
          console.error('Could not reconcile saved rides:', error);
          return null;
        });
        const entry = { writeCount, result };
        reconciling = entry;
        void result.then(() => {
          if (reconciling === entry) reconciling = null;
        });
      }
      const result = await reconciling.result;
      // The host did not answer: show what this device's mirror holds.
      return result ?? mirror.list();
    },

    async load(id) {
      const loaded = await ask(
        'rides/loaded',
        (requestId) => ({ type: 'rides/load', requestId, rideId: id }),
        LOAD_TIMEOUT_MS,
      );
      if (loaded?.ride) {
        const { ride } = loaded;
        if (!mirroredIds.has(id)) {
          mirroredIds.add(id);
          void mirror.save(ride).catch(() => mirroredIds.delete(id));
        }
        return ride;
      }
      // Not on the host (not copied up yet) or the host did not answer.
      return mirror.load(id);
    },

    save: (ride) =>
      exclusively(async () => {
        writeCount += 1;
        deletedIds.delete(ride.id);
        const result = await hostSave(ride, false);
        if (result?.ok) {
          mirroredIds.add(ride.id);
          await mirror.save(ride).catch(() => mirroredIds.delete(ride.id));
          return;
        }
        // The host could not take it. Keep it here: the next list copies it
        // up. Rejects only if the mirror fails too, so the recorder keeps its
        // recovery copy.
        console.error('The app could not store the ride:', result?.error);
        await mirror.save(ride);
        mirroredIds.add(ride.id);
      }),

    rename: (id, name) =>
      exclusively(async () => {
        writeCount += 1;
        const result = await ask(
          'rides/result',
          (requestId) => ({
            type: 'rides/rename',
            requestId,
            rideId: id,
            name,
          }),
          WRITE_TIMEOUT_MS,
        );
        if (result?.ok) {
          await mirror.rename(id, name).catch(() => {});
          return;
        }
        // A ride not copied up yet lives only in the mirror; it goes up with
        // its new name.
        if (result?.error === 'not-found') {
          await mirror.rename(id, name);
          return;
        }
        throw new Error(
          `The app could not rename the ride (${describe(result)})`,
        );
      }),

    delete: (id) =>
      exclusively(async () => {
        writeCount += 1;
        const result = await ask(
          'rides/result',
          (requestId) => ({ type: 'rides/delete', requestId, rideId: id }),
          WRITE_TIMEOUT_MS,
        );
        if (!result?.ok) {
          throw new Error(
            `The app could not delete the ride (${describe(result)})`,
          );
        }
        deletedIds.add(id);
        copyQueue.delete(id);
        mirroredIds.delete(id);
        // A copy left behind here is removed at the next list: the host keeps
        // the id as deleted.
        await mirror.delete(id).catch(() => {});
      }),

    // The app's storage is the device's, not a browser quota the rider has
    // to watch.
    usage: () => Promise.resolve(null),

    copied: async () => {
      // A copy can queue more only through a list, so one pass settles it.
      await copying;
    },
  };
}

/** The ride store, plus a way to wait for the background copy-up. */
export interface NativeRideStore extends RideStoreService {
  /** Resolves once no copy-up is running. For tests and diagnostics; the
   *  app never needs to wait for it. */
  copied(): Promise<void>;
}

function describe(result: Answer<'rides/result'> | null): string {
  return result ? (result.error ?? 'failed') : 'no answer';
}

function newestFirst(rides: RideSummary[]): RideSummary[] {
  return rides.sort((a, b) => b.startTime - a.startTime);
}

/**
 * The ride as JSON will carry it. IndexedDB stores NaN and Infinity, JSON
 * turns them into null, and the host refuses a ride whose stats are not
 * numbers, so a ride with an unmeasurable stat would never be copied up.
 */
function toWire(ride: RecordedRide): RecordedRide {
  const stats = { ...ride.stats };
  for (const key of Object.keys(stats) as (keyof RideStats)[]) {
    if (!Number.isFinite(stats[key])) stats[key] = 0;
  }
  return {
    ...ride,
    stats,
    points: ride.points.map((point) =>
      point.altitude === null || Number.isFinite(point.altitude)
        ? point
        : { ...point, altitude: null },
    ),
  };
}
