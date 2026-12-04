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

/** A file open for reading, each read continuing where the last stopped. */
export interface ByteReader {
  /** Up to `length` bytes; fewer before the end is possible, none at it. */
  readBytes(length: number): Promise<Uint8Array>;
  close(): void;
}

/** How `readFileStart` reaches a file's bytes. */
export interface ByteAccess {
  /** Opens the file where it is. expo-file-system's reader seeks before
   *  every read, so a file a provider serves through a pipe or a socket
   *  fails here or on its first read. */
  open(uri: string): ByteReader;
  /** A private copy of the file, read once from start to end without
   *  seeking, for `open` to read instead; `discard` deletes it. */
  copy(uri: string): Promise<{ uri: string; discard(): void }>;
}

/**
 * At most `maxBytes` bytes from the start of the file (`FileSource.read`).
 *
 * Android providers may serve a `content:` URI as a pipe or a socket
 * (`ContentResolver.openFileDescriptor`), which cannot seek, so the file is
 * read in place only when that works. Otherwise it is copied and the copy is
 * read: the bound on what is read into memory is the same either way. The
 * copy is only made after `readIncomingFile` has checked the reported size,
 * so it is only larger than the bound when the provider misreports it.
 * A file that reads as empty in place is tried as a copy too, in case its
 * reader took a pipe for an empty file.
 */
export async function readFileStart(
  uri: string,
  maxBytes: number,
  access: ByteAccess,
): Promise<Uint8Array> {
  try {
    const bytes = await readUpTo(access.open(uri), maxBytes);
    if (bytes.length > 0) return bytes;
  } catch {
    // Not seekable, or not readable at all: the copy will tell which.
  }
  const copy = await access.copy(uri);
  try {
    return await readUpTo(access.open(copy.uri), maxBytes);
  } finally {
    copy.discard();
  }
}

/** Reads until the file ends or `maxBytes` have been read, then closes it. */
async function readUpTo(
  reader: ByteReader,
  maxBytes: number,
): Promise<Uint8Array> {
  try {
    // A reader can return less than asked before the end, so read until it
    // returns nothing or the bound is reached. Each pass reads at least one
    // byte, so this ends within maxBytes passes.
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < maxBytes) {
      const chunk = await reader.readBytes(maxBytes - total);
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
    reader.close();
  }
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
