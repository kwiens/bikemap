// Files handed to the app, read through expo-file-system. Android passes a
// `content:` URI (opened with the app) or a share intent that expo-sharing
// holds; iOS copies the document into Documents/Inbox and passes its URL.

import { File, FileMode } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import type { FileSource } from '../import/incoming-file';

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
  async read(uri, maxBytes) {
    const handle = new File(uri).open(FileMode.ReadOnly);
    try {
      // A provider backed by a pipe can return less than asked before the
      // end, so read until it returns nothing or the bound is reached. Each
      // pass reads at least one byte, so this ends within maxBytes passes.
      const chunks: Uint8Array[] = [];
      let total = 0;
      while (total < maxBytes) {
        const chunk = await handle.readBytes(maxBytes - total);
        if (chunk.length === 0) break;
        chunks.push(chunk);
        total += chunk.length;
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    } finally {
      handle.close();
    }
  },
};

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
