// An in-memory RideFiles for tests: a map standing in for the directory, so
// a test can corrupt a file, delete one behind the store's back, make a
// write fail, or hand the files to a fresh store to simulate a new process.

import type { RideFiles } from './store';

interface MemoryRideFiles extends RideFiles {
  files: Map<string, string>;
  /** Names whose next writes throw, as a full disk would. */
  failWrites: Set<string>;
}

export function memoryRideFiles(): MemoryRideFiles {
  const files = new Map<string, string>();
  const failWrites = new Set<string>();
  return {
    files,
    failWrites,
    list: async () => [...files.keys()],
    read: async (name) => files.get(name) ?? null,
    write: async (name, content) => {
      if (failWrites.has(name) || failWrites.has('*')) {
        throw new Error(`No space left writing ${name}`);
      }
      files.set(name, content);
    },
    remove: async (name) => {
      files.delete(name);
    },
  };
}
