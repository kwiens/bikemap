import { describe, it, expect } from 'vitest';
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_NAME_LENGTH,
  PROTOCOL_VERSION,
  base64Length,
  decodePageEvent,
  encodeCommand,
  isCompatibleHost,
  MAX_RIDE_POINTS,
  parseRide,
} from './protocol';

describe('native bridge protocol', () => {
  it('tags outgoing commands with the source and version', () => {
    expect(JSON.parse(encodeCommand({ type: 'keepAwake/acquire' }))).toEqual({
      source: 'bikemap',
      v: PROTOCOL_VERSION,
      type: 'keepAwake/acquire',
    });
  });

  it('decodes JSON strings and objects alike, stripping the envelope', () => {
    const message = {
      source: 'bikemap',
      v: PROTOCOL_VERSION,
      type: 'heading/reading',
      headingDegrees: 90,
    };
    const event = { type: 'heading/reading', headingDegrees: 90 };
    expect(decodePageEvent(JSON.stringify(message))).toEqual(event);
    expect(decodePageEvent(message)).toEqual(event);
  });

  it('ignores anything that is not one of our messages', () => {
    expect(decodePageEvent('not json')).toBeNull();
    expect(decodePageEvent(null)).toBeNull();
    expect(decodePageEvent({ type: 'heading/reading' })).toBeNull();
    expect(
      decodePageEvent({ source: 'bikemap', v: 99, type: 'heading/reading' }),
    ).toBeNull();
    expect(
      decodePageEvent({
        source: 'bikemap',
        v: PROTOCOL_VERSION,
        type: 'geolocation/watch',
      }),
    ).toBeNull();
  });

  it('drops events whose payload is malformed', () => {
    const envelope = { source: 'bikemap', v: PROTOCOL_VERSION };
    const fix = {
      lng: -85.3,
      lat: 35.0,
      accuracy: 5,
      altitude: null,
      altitudeAccuracy: null,
      speed: null,
      heading: null,
      timestamp: 1,
    };
    expect(
      decodePageEvent({ ...envelope, type: 'geolocation/fix', watchId: 1 }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'geolocation/fix',
        watchId: 1,
        fix: { ...fix, lng: '-85.3' },
      }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'geolocation/fix',
        watchId: 'one',
        fix,
      }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'geolocation/error',
        watchId: 1,
        error: { code: 'lost', message: '' },
      }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'heading/reading',
        headingDegrees: 'north',
      }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'heading/permission',
        requestId: 1,
        granted: 'yes',
      }),
    ).toBeNull();

    // Well-formed payloads come back with only the known fields.
    expect(
      decodePageEvent({
        ...envelope,
        type: 'geolocation/fix',
        watchId: 1,
        fix: { ...fix, extra: true },
      }),
    ).toEqual({ type: 'geolocation/fix', watchId: 1, fix });
    expect(
      decodePageEvent({
        ...envelope,
        type: 'geolocation/currentError',
        requestId: 2,
        error: { code: 'timeout' },
      }),
    ).toEqual({
      type: 'geolocation/currentError',
      requestId: 2,
      error: { code: 'timeout', message: '' },
    });
  });

  it('validates share results', () => {
    const envelope = { source: 'bikemap', v: PROTOCOL_VERSION };
    expect(
      decodePageEvent({ ...envelope, type: 'share/result', requestId: 1 }),
    ).toBeNull();
    expect(
      decodePageEvent({
        ...envelope,
        type: 'share/result',
        requestId: 1,
        ok: true,
      }),
    ).toEqual({ type: 'share/result', requestId: 1, ok: true });
  });

  it('accepts only a host speaking the current protocol', () => {
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { geolocation: true, keepAwake: true, heading: false },
      }),
    ).toBe(true);
    expect(isCompatibleHost({ protocolVersion: 0, capabilities: {} })).toBe(
      false,
    );
    expect(isCompatibleHost({ protocolVersion: PROTOCOL_VERSION })).toBe(false);
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { geolocation: 'false', keepAwake: true, heading: true },
      }),
    ).toBe(false);
    expect(isCompatibleHost(undefined)).toBe(false);
  });

  it('treats background recording as an optional capability', () => {
    const base = { geolocation: true, keepAwake: true, heading: true };
    for (const capabilities of [
      base,
      { ...base, backgroundRecording: true },
      { ...base, backgroundRecording: false },
    ]) {
      expect(
        isCompatibleHost({ protocolVersion: PROTOCOL_VERSION, capabilities }),
      ).toBe(true);
    }
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { ...base, backgroundRecording: 'yes' },
      }),
    ).toBe(false);
  });
  it('treats haptics as an optional capability', () => {
    const base = { geolocation: true, keepAwake: true, heading: true };
    for (const capabilities of [
      base,
      { ...base, haptics: true },
      { ...base, haptics: false },
    ]) {
      expect(
        isCompatibleHost({ protocolVersion: PROTOCOL_VERSION, capabilities }),
      ).toBe(true);
    }
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { ...base, haptics: 1 },
      }),
    ).toBe(false);
  });

  it('encodes the page-ready and haptic commands under the current version', () => {
    expect(JSON.parse(encodeCommand({ type: 'page/ready' }))).toEqual({
      source: 'bikemap',
      v: PROTOCOL_VERSION,
      type: 'page/ready',
    });
    expect(
      JSON.parse(encodeCommand({ type: 'haptics/play', effect: 'warning' })),
    ).toEqual({
      source: 'bikemap',
      v: PROTOCOL_VERSION,
      type: 'haptics/play',
      effect: 'warning',
    });
  });
});

describe('saved rides', () => {
  const STATS = {
    distance: 1,
    elapsedTime: 2,
    movingTime: 2,
    avgSpeed: 0.5,
    maxSpeed: 1,
    elevationGain: 0,
    elevationLoss: 0,
    elevationMin: 10,
    elevationMax: 10,
  };
  const RIDE = {
    id: 'r1',
    name: 'Ride',
    startTime: 1,
    endTime: 2,
    points: [
      { lng: 1, lat: 2, altitude: null, timestamp: 1 },
      { lng: 1, lat: 2, altitude: 3, timestamp: 2, segmentStart: true },
    ],
    stats: STATS,
    bounds: [1, 2, 1, 2],
  };
  const wire = (body: Record<string, unknown>) =>
    JSON.stringify({ source: 'bikemap', v: PROTOCOL_VERSION, ...body });

  it('treats rides as an optional capability', () => {
    const base = { geolocation: true, keepAwake: true, heading: true };
    for (const rides of [undefined, true, false]) {
      expect(
        isCompatibleHost({
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { ...base, rides },
        }),
      ).toBe(true);
    }
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { ...base, rides: 1 },
      }),
    ).toBe(false);
  });

  it('validates a whole ride and drops one with any bad part', () => {
    expect(parseRide(RIDE)).toEqual(RIDE);
    expect(parseRide({ ...RIDE, id: '' })).toBeNull();
    expect(parseRide({ ...RIDE, name: 'x'.repeat(201) })).toBeNull();
    expect(
      parseRide({ ...RIDE, stats: { ...STATS, distance: null } }),
    ).toBeNull();
    expect(parseRide({ ...RIDE, bounds: [1, 2, 3] })).toBeNull();
    expect(
      parseRide({
        ...RIDE,
        points: [{ lng: 200, lat: 0, altitude: null, timestamp: 1 }],
      }),
    ).toBeNull();
    expect(
      parseRide({
        ...RIDE,
        points: new Array(MAX_RIDE_POINTS + 1).fill(RIDE.points[0]),
      }),
    ).toBeNull();
  });

  it('decodes a list, dropping only the malformed summaries', () => {
    expect(
      decodePageEvent(
        wire({
          type: 'rides/listed',
          requestId: 3,
          rides: [
            { id: 'a', name: 'A', startTime: 1, stats: STATS },
            { id: 'b' },
          ],
          deletedIds: ['gone', 7],
        }),
      ),
    ).toEqual({
      type: 'rides/listed',
      requestId: 3,
      rides: [{ id: 'a', name: 'A', startTime: 1, stats: STATS }],
      deletedIds: ['gone'],
    });
  });

  it('decodes a loaded ride, a missing one, and results', () => {
    expect(
      decodePageEvent(wire({ type: 'rides/loaded', requestId: 1, ride: RIDE })),
    ).toEqual({
      type: 'rides/loaded',
      requestId: 1,
      ride: RIDE,
    });
    expect(
      decodePageEvent(wire({ type: 'rides/loaded', requestId: 1, ride: null })),
    ).toEqual({
      type: 'rides/loaded',
      requestId: 1,
      ride: null,
    });
    // A corrupt ride is dropped, and the page falls back to its own copy.
    expect(
      decodePageEvent(
        wire({ type: 'rides/loaded', requestId: 1, ride: { id: 'x' } }),
      ),
    ).toBeNull();
    expect(
      decodePageEvent(
        wire({
          type: 'rides/result',
          requestId: 2,
          ok: false,
          error: 'storage',
        }),
      ),
    ).toEqual({
      type: 'rides/result',
      requestId: 2,
      ok: false,
      error: 'storage',
    });
    // An error this page does not know is still a failure.
    expect(
      decodePageEvent(
        wire({ type: 'rides/result', requestId: 2, ok: false, error: 'new' }),
      ),
    ).toEqual({ type: 'rides/result', requestId: 2, ok: false });
  });
});

describe('recording events', () => {
  const SNAPSHOT = {
    recordingId: 'ride-1',
    status: 'paused',
    mode: 'background',
    startedAt: 1000,
    lastSeq: 4,
    ackedSeq: 2,
    pauses: [
      { startedAt: 2000, endedAt: 3000 },
      { startedAt: 4000, endedAt: null },
    ],
    isTruncated: false,
  };
  const FIX = {
    lng: -85.3,
    lat: 35,
    accuracy: 5,
    altitude: null,
    altitudeAccuracy: null,
    speed: 3,
    heading: null,
    timestamp: 5000,
  };
  const event = (body: Record<string, unknown>) =>
    decodePageEvent({ source: 'bikemap', v: PROTOCOL_VERSION, ...body });

  it('encodes the recording commands', () => {
    expect(
      JSON.parse(
        encodeCommand({
          type: 'recording/replay',
          requestId: 3,
          recordingId: 'ride-1',
          afterSeq: 2,
        }),
      ),
    ).toEqual({
      source: 'bikemap',
      v: PROTOCOL_VERSION,
      type: 'recording/replay',
      requestId: 3,
      recordingId: 'ride-1',
      afterSeq: 2,
    });
  });

  it('decodes a state, and an answer with no recording', () => {
    expect(
      event({ type: 'recording/state', requestId: 1, recording: SNAPSHOT }),
    ).toEqual({ type: 'recording/state', requestId: 1, recording: SNAPSHOT });
    expect(
      event({ type: 'recording/state', requestId: 2, recording: null }),
    ).toEqual({ type: 'recording/state', requestId: 2, recording: null });
    const interrupted = { ...SNAPSHOT, status: 'interrupted' };
    expect(
      event({ type: 'recording/state', requestId: 3, recording: interrupted }),
    ).toEqual({
      type: 'recording/state',
      requestId: 3,
      recording: interrupted,
    });
    // Every state answers a request.
    expect(
      event({ type: 'recording/state', requestId: null, recording: SNAPSHOT }),
    ).toBeNull();
  });

  it('drops a malformed state', () => {
    for (const recording of [
      { ...SNAPSHOT, recordingId: '' },
      { ...SNAPSHOT, status: 'stopped' },
      { ...SNAPSHOT, mode: 'always' },
      { ...SNAPSHOT, lastSeq: -1 },
      { ...SNAPSHOT, ackedSeq: 1.5 },
      { ...SNAPSHOT, isTruncated: 'no' },
      { ...SNAPSHOT, pauses: [{ startedAt: 'x', endedAt: null }] },
      { ...SNAPSHOT, pauses: 'none' },
      undefined,
    ]) {
      expect(
        event({ type: 'recording/state', requestId: 1, recording }),
      ).toBeNull();
    }
    expect(
      event({ type: 'recording/state', requestId: '1', recording: null }),
    ).toBeNull();
  });

  it('keeps sequence numbers when a fix in a batch is malformed', () => {
    expect(
      event({
        type: 'recording/fixes',
        recordingId: 'ride-1',
        firstSeq: 7,
        fixes: [FIX, { ...FIX, lat: 'north' }, { ...FIX, timestamp: 6000 }],
      }),
    ).toEqual({
      type: 'recording/fixes',
      recordingId: 'ride-1',
      firstSeq: 7,
      fixes: [FIX, null, { ...FIX, timestamp: 6000 }],
    });
  });

  it('keeps the number a batch follows on from, dropping a bad one', () => {
    const batch = {
      type: 'recording/fixes',
      recordingId: 'ride-1',
      firstSeq: 7,
      fixes: [FIX],
    };
    expect(event({ ...batch, afterSeq: 4 })).toEqual({
      ...batch,
      afterSeq: 4,
    });
    // Not before the batch it introduces: treated as absent, so skipped
    // numbers count as lost and are asked for again.
    for (const afterSeq of [7, 9, -1, 4.5, '4']) {
      expect(event({ ...batch, afterSeq })).toEqual(batch);
    }
  });

  it('drops a malformed batch envelope', () => {
    for (const body of [
      { recordingId: 'ride-1', firstSeq: 0, fixes: [FIX] },
      { recordingId: 'ride-1', firstSeq: 1.5, fixes: [FIX] },
      { recordingId: 'ride-1', firstSeq: 1, fixes: FIX },
      { recordingId: 5, firstSeq: 1, fixes: [FIX] },
    ]) {
      expect(event({ type: 'recording/fixes', ...body })).toBeNull();
    }
  });

  it('decodes the end of a replay', () => {
    const replayed = {
      type: 'recording/replayed',
      requestId: 4,
      recordingId: 'ride-1',
      throughSeq: 9,
      isOpen: true,
    };
    expect(event(replayed)).toEqual(replayed);
    expect(event({ ...replayed, isOpen: 'yes' })).toBeNull();
    expect(event({ ...replayed, throughSeq: -1 })).toBeNull();
  });
});

describe('imported files', () => {
  const envelope = { source: 'bikemap', v: PROTOCOL_VERSION };
  const file = { name: 'loop.gpx', data: btoa('<gpx/>') };

  it('treats file import as an optional capability', () => {
    const base = { geolocation: true, keepAwake: true, heading: true };
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { ...base, fileImport: true },
      }),
    ).toBe(true);
    expect(
      isCompatibleHost({
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { ...base, fileImport: 1 },
      }),
    ).toBe(false);
  });

  it('encodes a take', () => {
    expect(
      JSON.parse(encodeCommand({ type: 'import/take', requestId: 3 })),
    ).toEqual({ ...envelope, type: 'import/take', requestId: 3 });
  });

  it('decodes ready, a file, nothing waiting, and a failure', () => {
    expect(decodePageEvent({ ...envelope, type: 'import/ready' })).toEqual({
      type: 'import/ready',
    });
    expect(
      decodePageEvent({ ...envelope, type: 'import/file', requestId: 1, file }),
    ).toEqual({ type: 'import/file', requestId: 1, file });
    expect(
      decodePageEvent({
        ...envelope,
        type: 'import/file',
        requestId: 1,
        file: null,
      }),
    ).toEqual({ type: 'import/file', requestId: 1, file: null });
    expect(
      decodePageEvent({
        ...envelope,
        type: 'import/failed',
        requestId: 2,
        name: 'huge.gpx',
        reason: 'too-large',
      }),
    ).toEqual({
      type: 'import/failed',
      requestId: 2,
      name: 'huge.gpx',
      reason: 'too-large',
    });
  });

  it.each([
    ['no request id', { type: 'import/file', file }],
    ['no file member', { type: 'import/file', requestId: 1 }],
    [
      'an empty name',
      { type: 'import/file', requestId: 1, file: { ...file, name: '' } },
    ],
    [
      'a name past the bound',
      {
        type: 'import/file',
        requestId: 1,
        file: { ...file, name: 'x'.repeat(MAX_IMPORT_NAME_LENGTH + 1) },
      },
    ],
    [
      'data that is not a string',
      { type: 'import/file', requestId: 1, file: { name: 'a', data: 5 } },
    ],
    [
      'empty data',
      { type: 'import/file', requestId: 1, file: { name: 'a', data: '' } },
    ],
    [
      'data that is not base64',
      {
        type: 'import/file',
        requestId: 1,
        file: { name: 'a', data: '<gpx>!!' },
      },
    ],
    [
      'unpadded base64',
      { type: 'import/file', requestId: 1, file: { name: 'a', data: 'abc' } },
    ],
    [
      'data past the size bound',
      {
        type: 'import/file',
        requestId: 1,
        file: {
          name: 'a',
          data: 'A'.repeat(base64Length(MAX_IMPORT_BYTES) + 4),
        },
      },
    ],
    [
      'an unknown failure',
      { type: 'import/failed', requestId: 1, name: 'a', reason: 'eaten' },
    ],
    [
      'a failure with no name',
      { type: 'import/failed', requestId: 1, reason: 'too-large' },
    ],
  ])('drops a file event with %s', (_label, message) => {
    expect(decodePageEvent({ ...envelope, ...message })).toBeNull();
  });

  it('accepts data right at the size bound', () => {
    const data = 'A'.repeat(base64Length(MAX_IMPORT_BYTES));
    expect(
      decodePageEvent({
        ...envelope,
        type: 'import/file',
        requestId: 1,
        file: { name: 'a', data },
      }),
    ).not.toBeNull();
  });
});
