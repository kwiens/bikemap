// The ride journal's files: a small state file and an append-only log of
// fixes, in the app's document directory (backed up, never purged by the OS
// the way the cache directory is).
//
// Synchronous on purpose: the background task appends from a JavaScript
// context the OS may suspend or kill as soon as the task returns, so a fix
// must be on disk before it does.

import { Directory, File, Paths } from 'expo-file-system';
import {
  createRideJournal,
  type JournalStorage,
  type RideJournal,
} from '../recording/journal';

function journalDirectory(): Directory {
  const directory = new Directory(Paths.document, 'ride-recording');
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

/** Write to a sibling and move it over the original, so a process killed
 *  mid-write leaves the old file whole. */
function replaceAtomically(target: File, content: string): void {
  const temporary = new File(journalDirectory(), `${target.name}.tmp`);
  temporary.create({ overwrite: true });
  temporary.writeSync(content);
  temporary.moveSync(target, { overwrite: true });
}

function fileStorage(): JournalStorage {
  const state = () => new File(journalDirectory(), 'state.json');
  const fixes = () => new File(journalDirectory(), 'fixes.jsonl');

  return {
    readState() {
      const file = state();
      return file.exists ? file.textSync() : null;
    },
    writeState(json) {
      const file = state();
      if (json === null) {
        if (file.exists) file.delete();
        return;
      }
      replaceAtomically(file, json);
    },
    readFixLines() {
      const file = fixes();
      if (!file.exists) return [];
      return file.textSync().split('\n').filter(Boolean);
    },
    appendFixLines(lines) {
      const file = fixes();
      if (!file.exists) file.create();
      file.writeSync(`${lines.join('\n')}\n`, { append: true });
    },
    replaceFixLines(lines) {
      const file = fixes();
      if (lines.length === 0) {
        if (file.exists) file.delete();
        return;
      }
      replaceAtomically(file, `${lines.join('\n')}\n`);
    },
  };
}

/**
 * One journal per JavaScript context. The location task and the bridge host
 * share it when the app is running; a headless launch to deliver fixes gets
 * its own, which reads back what the app wrote.
 */
export const rideJournal: RideJournal = createRideJournal(fileStorage(), {
  log: (message, detail) => console.warn(`[recording] ${message}`, detail),
});
