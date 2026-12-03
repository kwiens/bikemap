import { describe, it, expect } from 'vitest';
import {
  PROTOCOL_VERSION,
  decodePageEvent,
  encodeCommand,
  isCompatibleHost,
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
