// An in-memory JournalStorage for tests: two strings standing in for the
// state file and the log, so a test can corrupt them or hand them to a
// fresh journal to simulate a new process.

import type { JournalStorage } from './journal';

interface MemoryJournalStorage extends JournalStorage {
  /** The files as they are on "disk". */
  files: { state: string | null; fixes: string };
}

export function memoryJournalStorage(): MemoryJournalStorage {
  const files: MemoryJournalStorage['files'] = { state: null, fixes: '' };
  return {
    files,
    readState: () => files.state,
    writeState: (json) => {
      files.state = json;
    },
    readFixLines: () => files.fixes.split('\n').filter(Boolean),
    // As the file storage does: each append starts on a line of its own,
    // so one after a torn line does not join it.
    appendFixLines: (lines) => {
      files.fixes += `\n${lines.join('\n')}\n`;
    },
    replaceFixLines: (lines) => {
      files.fixes = lines.length > 0 ? `${lines.join('\n')}\n` : '';
    },
  };
}
