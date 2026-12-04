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

function temporaryFor(target: File): File {
  return new File(journalDirectory(), `${target.name}.tmp`);
}

/** Write to a sibling and move it over the original, so a process killed
 *  mid-write leaves the old file whole. The move is not atomic: with
 *  `overwrite`, expo-file-system deletes the target before renaming on
 *  both platforms, so `current` reads the sibling when the target is gone. */
function replaceAtomically(target: File, content: string): void {
  const temporary = temporaryFor(target);
  temporary.create({ overwrite: true });
  temporary.writeSync(content);
  temporary.moveSync(target, { overwrite: true });
}

/**
 * The file as last written. A process killed between the move's delete and
 * its rename leaves only the sibling, which was written in full before the
 * move began: finish the move. Null when neither exists.
 */
function current(target: File): File | null {
  if (target.exists) return target;
  const temporary = temporaryFor(target);
  if (!temporary.exists) return null;
  temporary.moveSync(target, { overwrite: true });
  return target;
}

function fileStorage(): JournalStorage {
  const state = () => new File(journalDirectory(), 'state.json');
  const fixes = () => new File(journalDirectory(), 'fixes.jsonl');

  return {
    readState() {
      return current(state())?.textSync() ?? null;
    },
    writeState(json) {
      const file = state();
      if (json === null) {
        if (file.exists) file.delete();
        const temporary = temporaryFor(file);
        if (temporary.exists) temporary.delete();
        return;
      }
      replaceAtomically(file, json);
    },
    readFixLines() {
      const file = current(fixes());
      if (!file) return [];
      return file.textSync().split('\n').filter(Boolean);
    },
    appendFixLines(lines) {
      const file = current(fixes()) ?? fixes();
      if (!file.exists) file.create();
      // Starts on a line of its own: a process killed mid-append leaves a
      // torn last line, and an append joined to it would be unreadable too.
      // Reading skips the blank lines this leaves.
      file.writeSync(`\n${lines.join('\n')}\n`, { append: true });
    },
    replaceFixLines(lines) {
      const file = fixes();
      if (lines.length === 0) {
        if (file.exists) file.delete();
        const temporary = temporaryFor(file);
        if (temporary.exists) temporary.delete();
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
