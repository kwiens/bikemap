import { describe, expect, it, vi } from 'vitest';
import {
  MAX_IMPORT_NAME_LENGTH,
  parseIncomingFile,
} from '@bikemap/platform/native/protocol';
import {
  bytesToBase64,
  displayName,
  readFileStart,
  readIncomingFile,
  type ByteAccess,
  type ByteReader,
  type FileSource,
} from './incoming-file';

const URI = 'content://com.android.providers.downloads.documents/document/42';

function source(
  bytes: Uint8Array,
  {
    size = bytes.length as number | null,
    name = 'loop.gpx' as string | null,
  } = {},
): FileSource & { read: ReturnType<typeof vi.fn> } {
  return {
    size: () => size,
    name: () => name,
    read: vi.fn(async (_uri: string, maxBytes: number) =>
      bytes.slice(0, maxBytes),
    ),
  };
}

describe('readIncomingFile', () => {
  it('reads a file under the bound as base64 the page accepts', async () => {
    const bytes = new TextEncoder().encode('<gpx>…</gpx>');
    const pending = await readIncomingFile(URI, source(bytes), 100);
    expect(pending).toEqual({
      kind: 'file',
      file: { name: 'loop.gpx', data: Buffer.from(bytes).toString('base64') },
    });
    expect(pending.kind === 'file' && parseIncomingFile(pending.file)).toEqual(
      pending.kind === 'file' && pending.file,
    );
  });

  it('never reads a file whose reported size is past the bound', async () => {
    const files = source(new Uint8Array(10), { size: 101 });
    expect(await readIncomingFile(URI, files, 100)).toEqual({
      kind: 'failed',
      name: 'loop.gpx',
      reason: 'too-large',
    });
    expect(files.read).not.toHaveBeenCalled();
  });

  it('reads at most one byte past the bound when the size is wrong', async () => {
    const files = source(new Uint8Array(500), { size: null });
    expect(await readIncomingFile(URI, files, 100)).toMatchObject({
      reason: 'too-large',
    });
    expect(files.read).toHaveBeenCalledWith(URI, 101);
  });

  it('accepts a file exactly at the bound', async () => {
    const files = source(new Uint8Array(100).fill(65), { size: 0 });
    expect((await readIncomingFile(URI, files, 100)).kind).toBe('file');
  });

  it('reports an empty or unreadable file', async () => {
    expect(
      await readIncomingFile(URI, source(new Uint8Array(0))),
    ).toMatchObject({
      reason: 'unreadable',
    });
    const failing: FileSource = {
      size: () => null,
      name: () => null,
      read: () => Promise.reject(new Error('permission revoked')),
    };
    expect(await readIncomingFile(URI, failing)).toEqual({
      kind: 'failed',
      name: 'GPX file',
      reason: 'unreadable',
    });
  });

  it('names a file from its URI when the provider has no name', async () => {
    const pending = await readIncomingFile(
      'file:///var/mobile/Documents/Inbox/Morning%20Ride.gpx',
      source(new Uint8Array([1]), { name: null }),
    );
    expect(pending.kind === 'file' && pending.file.name).toBe(
      'Morning Ride.gpx',
    );
  });
});

it('does not show an opaque content id as a name', async () => {
  const pending = await readIncomingFile(
    'content://com.android.externalstorage.documents/document/msf%3A18',
    source(new Uint8Array([1]), { name: 'msf:18' }),
  );
  expect(pending.kind === 'file' && pending.file.name).toBe('GPX file');
});

describe('displayName', () => {
  it.each([
    ['loop.gpx', 'loop.gpx'],
    ['  two   words.gpx ', 'two words.gpx'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\\\tracks\\\\loop.gpx', 'loop.gpx'],
    ['evil\u202Expg.exe', 'evilxpg.exe'],
    ['line\nbreak.gpx', 'linebreak.gpx'],
    ['', 'GPX file'],
    ['\u0000\u0001', 'GPX file'],
  ])('%j → %j', (raw, expected) => {
    expect(displayName(raw)).toBe(expected);
  });

  it('fits the protocol bound, even with characters outside the BMP', () => {
    expect(displayName('a'.repeat(500))).toHaveLength(MAX_IMPORT_NAME_LENGTH);
    const emoji = displayName('🚲'.repeat(300));
    expect(emoji.length).toBeLessThanOrEqual(MAX_IMPORT_NAME_LENGTH);
    expect(emoji.length).toBeGreaterThan(0);
  });
});

describe('bytesToBase64', () => {
  it('matches the standard encoding at every padding length and chunk size', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 12288, 12289, 12290, 40000]) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 37) % 256);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
});

describe('readFileStart', () => {
  const COPY = 'file:///data/user/0/app/cache/bikemap-imports/1-1';

  /** Reads `bytes` at most `chunkBytes` at a time, as a pipe does. */
  function reader(bytes: Uint8Array, chunkBytes = Infinity) {
    let offset = 0;
    const read: ByteReader & { requested: number[] } = {
      requested: [],
      readBytes: async (length) => {
        read.requested.push(length);
        const end = Math.min(
          bytes.length,
          offset + length,
          offset + chunkBytes,
        );
        const chunk = bytes.slice(offset, end);
        offset = end;
        return chunk;
      },
      close: vi.fn(),
    };
    return read;
  }

  /** A provider that serves `bytes` through a pipe: expo-file-system's
   *  handle seeks before each read, which a pipe refuses, but a copy streams
   *  it from start to end. */
  function pipeAccess(bytes: Uint8Array) {
    const pipe = {
      readBytes: vi.fn(async () => {
        throw new Error('Illegal seek');
      }),
      close: vi.fn(),
    };
    const copied = reader(bytes, 7);
    const discard = vi.fn();
    const access: ByteAccess = {
      open: (uri) => (uri === COPY ? copied : pipe),
      copy: vi.fn(async () => ({ uri: COPY, discard })),
    };
    return { access, pipe, copied, discard };
  }

  it('reads a streamed content URI that cannot seek', async () => {
    const bytes = new TextEncoder().encode('<gpx><trk/></gpx>');
    const { access, pipe, copied, discard } = pipeAccess(bytes);
    expect(await readFileStart(URI, 100, access)).toEqual(bytes);
    expect(access.copy).toHaveBeenCalledWith(URI);
    expect(pipe.close).toHaveBeenCalled();
    expect(copied.close).toHaveBeenCalled();
    expect(discard).toHaveBeenCalled();
  });

  it('keeps the bound on a streamed file', async () => {
    const { access, copied, discard } = pipeAccess(new Uint8Array(500));
    expect((await readFileStart(URI, 101, access)).length).toBe(101);
    expect(copied.requested.every((length) => length <= 101)).toBe(true);
    expect(discard).toHaveBeenCalled();
  });

  it('reports a streamed file through readIncomingFile', async () => {
    const big = pipeAccess(new Uint8Array(500).fill(65));
    const files = (access: ByteAccess): FileSource => ({
      size: () => null,
      name: () => 'loop.gpx',
      read: (uri, maxBytes) => readFileStart(uri, maxBytes, access),
    });
    expect(await readIncomingFile(URI, files(big.access), 100)).toMatchObject({
      reason: 'too-large',
    });
    const small = pipeAccess(new Uint8Array(50).fill(65));
    expect((await readIncomingFile(URI, files(small.access), 100)).kind).toBe(
      'file',
    );
  });

  it('reads a seekable file in place, without a copy', async () => {
    const bytes = new Uint8Array(30).fill(1);
    const inPlace = reader(bytes, 8);
    const access: ByteAccess = {
      open: () => inPlace,
      copy: vi.fn(),
    };
    expect(await readFileStart(URI, 100, access)).toEqual(bytes);
    expect(access.copy).not.toHaveBeenCalled();
    expect(inPlace.close).toHaveBeenCalled();
  });

  it('discards the copy when reading it fails', async () => {
    const discard = vi.fn();
    const access: ByteAccess = {
      open: () => {
        throw new Error('gone');
      },
      copy: async () => ({ uri: COPY, discard }),
    };
    await expect(readFileStart(URI, 100, access)).rejects.toThrow('gone');
    expect(discard).toHaveBeenCalled();
  });
});
