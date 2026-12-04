// A file the OS handed the app (a GPX opened with it, or shared to it),
// read for the page. Pure logic: the file system comes in as `FileSource`.
//
// The page parses and validates the contents; this side only enforces the
// size bound, so an oversized file is never read into memory, and gives the
// file a name that is safe to show.

import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_NAME_LENGTH,
  type ImportFailure,
  type IncomingFile,
} from '@bikemap/platform/native/protocol';

export interface FileSource {
  /** The file's size as its provider reports it, or null if unknown. A
   *  provider can be wrong, so `read` is bounded as well. */
  size(uri: string): number | null;
  /** The provider's display name for the file, if it has one. */
  name(uri: string): string | null;
  /** At most `maxBytes` bytes from the start of the file. */
  read(uri: string, maxBytes: number): Promise<Uint8Array>;
}

/** What the page receives for one file: its bytes, or why there are none. */
export type PendingImport =
  | { kind: 'file'; file: IncomingFile }
  | { kind: 'failed'; name: string; reason: ImportFailure };

/** For a file whose name is unknown. */
const FALLBACK_NAME = 'GPX file';

export async function readIncomingFile(
  uri: string,
  source: FileSource,
  maxBytes: number = MAX_IMPORT_BYTES,
): Promise<PendingImport> {
  let name = FALLBACK_NAME;
  try {
    name = displayName(
      [source.name(uri), lastPathSegment(uri)].find(hasExtension) ?? '',
    );
    const size = source.size(uri);
    if (size !== null && size > maxBytes) {
      return { kind: 'failed', name, reason: 'too-large' };
    }
    // One byte past the bound tells a file that is exactly at it from one
    // whose provider under-reported its size.
    const bytes = await source.read(uri, maxBytes + 1);
    if (bytes.length > maxBytes) {
      return { kind: 'failed', name, reason: 'too-large' };
    }
    if (bytes.length === 0) {
      return { kind: 'failed', name, reason: 'unreadable' };
    }
    return { kind: 'file', file: { name, data: bytesToBase64(bytes) } };
  } catch {
    return { kind: 'failed', name, reason: 'unreadable' };
  }
}

/**
 * A name that is safe to show and fits the protocol: no control or
 * direction-override characters, no path, not empty.
 */
export function displayName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const name = [...cleaned].slice(0, MAX_IMPORT_NAME_LENGTH).join('');
  return name.length > 0 && name.length <= MAX_IMPORT_NAME_LENGTH
    ? name
    : FALLBACK_NAME;
}

/**
 * A name with no extension is an id, not a name: a `content:` URI ends in
 * one (`msf:18`, `document/42`), and expo-file-system names such a file
 * after its URI rather than the provider's display name.
 */
function hasExtension(name: string | null): name is string {
  return name !== null && /\.[A-Za-z0-9]{1,8}$/.test(name.trim());
}

function lastPathSegment(uri: string): string {
  const path = uri.split(/[?#]/)[0];
  const segment = path.slice(path.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 with padding. Written out rather than `btoa`, which
 *  needs a binary string the size of the file first. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  // Joined in chunks: one string per three bytes would be millions of
  // small strings for a large file.
  const CHUNK_BYTES = 3 * 4096;
  for (let start = 0; start < bytes.length; start += CHUNK_BYTES) {
    const end = Math.min(start + CHUNK_BYTES, bytes.length);
    let chunk = '';
    for (let i = start; i < end; i += 3) {
      const a = bytes[i];
      const b = i + 1 < end ? bytes[i + 1] : 0;
      const c = i + 2 < end ? bytes[i + 2] : 0;
      const triple = (a << 16) | (b << 8) | c;
      chunk +=
        BASE64_ALPHABET[(triple >> 18) & 63] +
        BASE64_ALPHABET[(triple >> 12) & 63] +
        (i + 1 < end ? BASE64_ALPHABET[(triple >> 6) & 63] : '=') +
        (i + 2 < end ? BASE64_ALPHABET[triple & 63] : '=');
    }
    parts.push(chunk);
  }
  return parts.join('');
}
