// Files handed to the app, read through expo-file-system. Android passes a
// `content:` URI (opened with the app) or a share intent that expo-sharing
// holds; iOS copies the document into Documents/Inbox and passes its URL.

import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import {
  readFileStart,
  type ByteAccess,
  type FileSource,
} from '../import/incoming-file';

export const expoFileSource: FileSource = {
  size(uri) {
    try {
      const size = new File(uri).size;
      // Some providers report 0 for "unknown".
      return Number.isFinite(size) && size > 0 ? size : null;
    } catch {
      return null;
    }
  },
  name(uri) {
    try {
      return new File(uri).name || null;
    } catch {
      return null;
    }
  },
  read(uri, maxBytes) {
    return readFileStart(uri, maxBytes, fileAccess);
  },
};

let copyCount = 0;
let hasClearedCopies = false;

const fileAccess: ByteAccess = {
  open(uri) {
    return new File(uri).open(FileMode.ReadOnly);
  },
  async copy(uri) {
    // expo-file-system copies a provider's file as a stream when its
    // descriptor is a pipe (fsops/Utilities.kt, `copyFileViaChannel`).
    copyCount += 1;
    const copy = new File(copyDirectory(), `${Date.now()}-${copyCount}`);
    const discard = () => {
      try {
        if (copy.exists) copy.delete();
      } catch {
        // Left in the cache, for the next run or the system to clear.
      }
    };
    try {
      await new File(uri).copy(copy);
    } catch (error) {
      discard();
      throw error;
    }
    return { uri: copy.uri, discard };
  },
};

/** Copies of files being read, in their own cache subdirectory. One left by
 *  a run that ended mid-read is cleared on the next run's first copy. */
function copyDirectory(): Directory {
  const directory = new Directory(Paths.cache, 'bikemap-imports');
  if (!hasClearedCopies) {
    hasClearedCopies = true;
    try {
      if (directory.exists) directory.delete();
    } catch {
      // Cleared another time.
    }
  }
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

/**
 * The files of the share that opened the app on Android, then forgotten:
 * the next share link must not hand over the same file again. Text and
 * links shared to the app are not files and are ignored.
 */
export function takeSharedFileUris(): string[] {
  if (Platform.OS !== 'android') return [];
  let uris: string[] = [];
  try {
    uris = Sharing.getSharedPayloads()
      .filter(
        (payload) =>
          payload.shareType !== 'text' && payload.shareType !== 'url',
      )
      .map((payload) => payload.value)
      .filter((value) => value.startsWith('content:'));
  } catch {
    // Nothing waiting.
  }
  try {
    Sharing.clearSharedPayloads();
  } catch {
    // Nothing to clear.
  }
  return uris;
}

/** iOS keeps the copy it made in Documents/Inbox (backed up) until the app
 *  deletes it; once read, it is not needed. */
export function discardInboxCopy(uri: string): void {
  if (Platform.OS !== 'ios' || !uri.startsWith('file:')) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // Left for iOS to clean up with the app's other files.
  }
}
