// The app's store of record for saved rides: one file per ride (compact,
// see ride-file.ts) and a JSON index of their summaries, plus the ids of deleted rides (tombstones), so
// the page can tell a ride the rider deleted from one this store never had.
//
// Pure logic over `RideFiles`; the expo-file-system implementation is
// src/adapters/ride-files.ts. Operations run one at a time, so a rename and
// a save never interleave their index writes.

import {
  parseRideSummary,
  type RideStoreError,
} from '@bikemap/platform/native/protocol';
import type { RecordedRide, RideSummary } from '@bikemap/platform/types';
import { decodeRideFile, encodeRideFile } from './ride-file';

/**
 * The directory the store owns. `write` must be atomic (write elsewhere,
 * then move into place): a process killed half way leaves the old file or
 * the new one, never a torn one.
 */
export interface RideFiles {
  /** Names of the files in the directory. */
  list(): Promise<string[]>;
  /** Null when there is no such file. */
  read(name: string): Promise<string | null>;
  write(name: string, content: string): Promise<void>;
  /** A missing file is not an error. */
  remove(name: string): Promise<void>;
}

export type RideStoreResult =
  | { ok: true }
  | { ok: false; error: RideStoreError };

export interface HostRideStore {
  list(): Promise<{ rides: RideSummary[]; deletedIds: string[] }>;
  load(id: string): Promise<RecordedRide | null>;
  /** `ifAbsent`: succeed without writing when the ride is already stored,
   *  or was deleted. */
  save(ride: RecordedRide, ifAbsent: boolean): Promise<RideStoreResult>;
  rename(id: string, name: string): Promise<RideStoreResult>;
  /** Deleting a ride this store does not have still records the id: the
   *  page may hold a copy it has not sent. */
  delete(id: string): Promise<RideStoreResult>;
}

export const INDEX_FILE = 'index.json';
const INDEX_VERSION = 1;
const TEMPORARY_SUFFIX = '.tmp';

/**
 * Tombstones are an id and a time, a few dozen bytes each. The bound only
 * keeps a pathological page from growing the index without end; past it
 * the oldest go, and a mirror copy of one of those would be copied up again
 * (a deleted ride coming back, never a kept one lost).
 */
export const MAX_TOMBSTONES = 5000;

interface IndexEntry {
  file: string;
  summary: RideSummary;
}

interface RideIndex {
  rides: Map<string, IndexEntry>;
  /** id → when it was deleted, Unix ms. */
  deleted: Map<string, number>;
}

interface IndexFile {
  version: number;
  rides: { file: string; summary: RideSummary }[];
  deleted: [string, number][];
}

interface StoreOptions {
  now?: () => number;
  log?: (message: string, detail?: unknown) => void;
}

export function createHostRideStore(
  files: RideFiles,
  options: StoreOptions = {},
): HostRideStore {
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});

  let index: Promise<RideIndex> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  /** Run operations strictly one after another. */
  function serially<T>(
    operation: (index: RideIndex) => Promise<T>,
  ): Promise<T> {
    const result = queue.then(async () => {
      // A failed open is retried by the next operation.
      index ??= openIndex(files, log).catch((error: unknown) => {
        index = null;
        throw error;
      });
      return operation(await index);
    });
    queue = result.catch(() => {});
    return result;
  }

  async function writeIndex(current: RideIndex): Promise<void> {
    const content: IndexFile = {
      version: INDEX_VERSION,
      rides: [...current.rides.values()],
      deleted: [...current.deleted.entries()],
    };
    await files.write(INDEX_FILE, JSON.stringify(content));
  }

  /** Apply a change to the index and persist it; on failure, re-read the
   *  index from disk next time rather than trust a half-applied copy. */
  async function commit(
    current: RideIndex,
    change: (index: RideIndex) => void,
  ): Promise<void> {
    change(current);
    try {
      await writeIndex(current);
    } catch (error) {
      index = null;
      throw error;
    }
  }

  function storageFailure(message: string, error: unknown): RideStoreResult {
    log(message, error);
    return { ok: false, error: 'storage' };
  }

  return {
    list: () =>
      serially(async (current) => ({
        rides: [...current.rides.values()]
          .map((entry) => entry.summary)
          .sort((a, b) => b.startTime - a.startTime),
        deletedIds: [...current.deleted.keys()],
      })),

    load: (id) =>
      serially(async (current) => {
        const entry = current.rides.get(id);
        if (!entry) return null;
        const ride = await readRide(files, entry.file, log);
        if (!ride || ride.id !== id) {
          log('A stored ride could not be read', entry.file);
          return null;
        }
        return ride;
      }),

    save: (ride, ifAbsent) =>
      serially(async (current) => {
        const existing = current.rides.get(ride.id);
        // A copy-up must not bring back a ride the rider deleted: the
        // tombstone counts as the ride being here, and the next list tells
        // the page to drop its copy.
        if (ifAbsent && (existing || current.deleted.has(ride.id))) {
          return { ok: true };
        }
        const file = existing?.file ?? fileNameFor(ride.id, current);
        try {
          // A ride saved again after it was deleted: forget the tombstone
          // first, or a crash before the index is written would leave a
          // tombstoned file that opening the store deletes.
          if (current.deleted.has(ride.id)) {
            await commit(current, (index) => index.deleted.delete(ride.id));
          }
          await files.write(file, encodeRideFile(ride));
          await commit(current, (index) => {
            index.rides.set(ride.id, { file, summary: summarize(ride) });
          });
          return { ok: true };
        } catch (error) {
          return storageFailure('Could not store a ride', error);
        }
      }),

    rename: (id, name) =>
      serially(async (current) => {
        const entry = current.rides.get(id);
        if (!entry) return { ok: false, error: 'not-found' };
        const ride = await readRide(files, entry.file, log);
        if (!ride) return { ok: false, error: 'storage' };
        ride.name = name;
        try {
          await files.write(entry.file, encodeRideFile(ride));
          await commit(current, (index) => {
            index.rides.set(id, {
              file: entry.file,
              summary: { ...entry.summary, name },
            });
          });
          return { ok: true };
        } catch (error) {
          return storageFailure('Could not rename a ride', error);
        }
      }),

    delete: (id) =>
      serially(async (current) => {
        const entry = current.rides.get(id);
        try {
          // The index first: a crash before the file is removed leaves a
          // tombstoned file, which opening the store deletes. The other
          // order would leave an unlisted file that it adopts again.
          await commit(current, (index) => {
            index.rides.delete(id);
            index.deleted.set(id, now());
            capTombstones(index.deleted);
          });
        } catch (error) {
          return storageFailure('Could not delete a ride', error);
        }
        if (entry) {
          await files
            .remove(entry.file)
            .catch((error) => log('Could not remove a ride file', error));
        }
        return { ok: true };
      }),
  };
}

/**
 * Read the index and make it agree with the directory: drop entries whose
 * file is gone, adopt ride files the index does not list (a crash between
 * writing a ride and writing the index), delete tombstoned leftovers and
 * stray temporary files. A missing or unreadable index is rebuilt from the
 * ride files, losing only the tombstones.
 */
async function openIndex(
  files: RideFiles,
  log: (message: string, detail?: unknown) => void,
): Promise<RideIndex> {
  // A write killed between the move's delete and its rename (the move is
  // not atomic on either platform) leaves only the temporary copy, which
  // was written in full: finish the move before anything reads the files.
  // Bounded by the files in the directory.
  const listed = await files.list();
  const listedNames = new Set(listed);
  for (const name of listed) {
    if (!name.endsWith(TEMPORARY_SUFFIX)) continue;
    const target = name.slice(0, -TEMPORARY_SUFFIX.length);
    if (listedNames.has(target)) continue;
    const content = await files.read(name).catch(() => null);
    if (content === null) continue;
    try {
      await files.write(target, content);
      listedNames.add(target);
    } catch (error) {
      log('Could not restore a ride file', { name, error });
    }
  }
  // A read that fails is not a missing index: rebuilding would write an
  // index without the tombstones over a good one. Let the open fail, and
  // the next operation try again.
  const index = parseIndex(await files.read(INDEX_FILE), log);
  const names = await files.list();
  const present = new Set(names);
  let isChanged = false;

  for (const [id, entry] of index.rides) {
    if (!present.has(entry.file)) {
      log('A listed ride file is missing', entry.file);
      index.rides.delete(id);
      isChanged = true;
    }
  }

  const listedFiles = new Set(
    [...index.rides.values()].map((entry) => entry.file),
  );
  // Bounded by the number of files in the directory; each unlisted one is
  // read once.
  for (const name of names) {
    if (name.endsWith(TEMPORARY_SUFFIX)) {
      // Its file exists (restored above if it was missing): a leftover.
      await files.remove(name).catch(() => {});
      continue;
    }
    if (name === INDEX_FILE || listedFiles.has(name) || !isRideFile(name)) {
      continue;
    }
    const ride = await readRide(files, name, log);
    if (!ride) continue; // Kept on disk, unlisted: never silently deleted.
    if (index.deleted.has(ride.id)) {
      await files.remove(name).catch(() => {});
      continue;
    }
    if (index.rides.has(ride.id)) continue;
    index.rides.set(ride.id, { file: name, summary: summarize(ride) });
    listedFiles.add(name);
    isChanged = true;
  }

  if (isChanged) {
    const content: IndexFile = {
      version: INDEX_VERSION,
      rides: [...index.rides.values()],
      deleted: [...index.deleted.entries()],
    };
    await files
      .write(INDEX_FILE, JSON.stringify(content))
      .catch((error) => log('Could not rewrite the ride index', error));
  }
  return index;
}

function parseIndex(
  raw: string | null,
  log: (message: string, detail?: unknown) => void,
): RideIndex {
  const index: RideIndex = { rides: new Map(), deleted: new Map() };
  if (raw === null) return index;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    log('The ride index is unreadable; rebuilding it', error);
    return index;
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    (data as IndexFile).version !== INDEX_VERSION
  ) {
    log('The ride index has an unknown format; rebuilding it');
    return index;
  }
  const { rides, deleted } = data as Partial<IndexFile>;
  for (const entry of Array.isArray(rides) ? rides : []) {
    const summary = parseRideSummary(entry?.summary);
    if (summary && typeof entry.file === 'string' && isRideFile(entry.file)) {
      index.rides.set(summary.id, { file: entry.file, summary });
    }
  }
  for (const tombstone of Array.isArray(deleted) ? deleted : []) {
    if (
      Array.isArray(tombstone) &&
      typeof tombstone[0] === 'string' &&
      typeof tombstone[1] === 'number'
    ) {
      index.deleted.set(tombstone[0], tombstone[1]);
    }
  }
  return index;
}

async function readRide(
  files: RideFiles,
  name: string,
  log: (message: string, detail?: unknown) => void,
): Promise<RecordedRide | null> {
  try {
    const raw = await files.read(name);
    return raw === null ? null : decodeRideFile(raw);
  } catch (error) {
    log('A ride file is unreadable', { name, error });
    return null;
  }
}

function summarize(ride: RecordedRide): RideSummary {
  return {
    id: ride.id,
    name: ride.name,
    startTime: ride.startTime,
    stats: ride.stats,
  };
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

function isRideFile(name: string): boolean {
  return name.startsWith('ride-') && name.endsWith('.json');
}

/**
 * A ride's file is named after its id when the id is a safe file name (every
 * UUID is). Any other id gets a generated name, never one built from the
 * id: the id comes from the page and must not reach a path. The id inside
 * the file, not the name, is what identifies the ride.
 */
function fileNameFor(id: string, index: RideIndex): string {
  if (SAFE_ID.test(id)) return `ride-${id}.json`;
  const taken = new Set([...index.rides.values()].map((entry) => entry.file));
  // Bounded: each attempt adds one to a counter past the number of rides.
  for (let n = index.rides.size; ; n += 1) {
    const name = `ride-~${n.toString(36)}.json`;
    if (!taken.has(name)) return name;
  }
}

function capTombstones(deleted: Map<string, number>): void {
  if (deleted.size <= MAX_TOMBSTONES) return;
  const newestFirst = [...deleted.entries()].sort((a, b) => b[1] - a[1]);
  deleted.clear();
  for (const [id, at] of newestFirst.slice(0, MAX_TOMBSTONES)) {
    deleted.set(id, at);
  }
}
