import { describe, expect, it } from 'vitest';

import { parseControlMessage, parseInputMessage, parseStatsReport } from '../protocol';

describe('parseControlMessage', () => {
  it('accepts a viewer hello and a source selection', () => {
    expect(
      parseControlMessage(
        JSON.stringify({
          decoders: { h264: true, hevc: false },
          protocol: 1,
          type: 'hello',
          viewerName: 'MacBook',
        }),
      ),
    ).toMatchObject({ type: 'hello', viewerName: 'MacBook' });
    expect(
      parseControlMessage(
        JSON.stringify({ source: { kind: 'simulator', udid: 'ABC' }, type: 'select' }),
      ),
    ).toEqual({ source: { kind: 'simulator', udid: 'ABC' }, type: 'select' });
  });

  it('carries the viewer asking to compare digits, and the publisher comparing them', () => {
    expect(
      parseControlMessage(
        JSON.stringify({
          confirmCode: true,
          decoders: { h264: true, hevc: false },
          protocol: 1,
          type: 'hello',
          viewerName: 'MacBook',
        }),
      ),
    ).toMatchObject({ confirmCode: true, type: 'hello' });
    expect(parseControlMessage(JSON.stringify({ state: 'confirm-code', type: 'consent' }))).toEqual(
      {
        state: 'confirm-code',
        type: 'consent',
      },
    );
  });

  it('accepts a single window rename and rejects oversized titles', () => {
    const update = { type: 'window-title', window: { app: 'Safari', id: 7, title: 'Inbox' } };
    expect(parseControlMessage(JSON.stringify(update))).toEqual(update);
    update.window.title = 'a'.repeat(501);
    expect(parseControlMessage(JSON.stringify(update))).toBeUndefined();
  });

  it('accepts a window selection, a window listing request and its answer', () => {
    expect(
      parseControlMessage(
        JSON.stringify({ source: { kind: 'window', windowId: 42 }, type: 'select' }),
      ),
    ).toEqual({ source: { kind: 'window', windowId: 42 }, type: 'select' });
    expect(parseControlMessage(JSON.stringify({ type: 'list-windows' }))).toEqual({
      type: 'list-windows',
    });
    expect(
      parseControlMessage(
        JSON.stringify({ type: 'windows', windows: [{ app: 'Safari', id: 7, title: 'Docs' }] }),
      ),
    ).toEqual({ type: 'windows', windows: [{ app: 'Safari', id: 7, title: 'Docs' }] });
  });

  it('accepts quality limits, all optional, and refuses ones no encoder could follow', () => {
    const parse = (quality: object) =>
      parseControlMessage(JSON.stringify({ ...quality, type: 'quality' }));
    expect(parse({})).toEqual({ type: 'quality' });
    expect(parse({ maxBitrate: 5_000_000, maxShortSide: 1080 })).toEqual({
      maxBitrate: 5_000_000,
      maxShortSide: 1080,
      type: 'quality',
    });
    expect(parse({ maxBitrate: 0 })).toBeUndefined();
    expect(parse({ maxBitrate: 1e12 })).toBeUndefined();
    expect(parse({ maxShortSide: 2 })).toBeUndefined();
    expect(parse({ scale: 2 })).toEqual({ scale: 2, type: 'quality' });
    expect(parse({ scale: 1 })).toEqual({ scale: 1, type: 'quality' });
    expect(parse({ scale: 3 })).toBeUndefined();
    expect(parse({ scale: 1.5 })).toBeUndefined();
  });

  it("accepts the publisher's encoder report, with or without a known path", () => {
    expect(
      parseControlMessage(JSON.stringify({ bitrate: 40_000_000, link: 'lan', type: 'encoder' })),
    ).toEqual({ bitrate: 40_000_000, link: 'lan', type: 'encoder' });
    expect(parseControlMessage(JSON.stringify({ bitrate: 1, type: 'encoder' }))).toEqual({
      bitrate: 1,
      type: 'encoder',
    });
    expect(
      parseControlMessage(JSON.stringify({ bitrate: 1, link: 'wifi', type: 'encoder' })),
    ).toBeUndefined();
  });

  it('accepts an unlock request, the lock state and the outcome, and bounds the password', () => {
    expect(parseControlMessage(JSON.stringify({ password: 'p@ss 中', type: 'unlock' }))).toEqual({
      password: 'p@ss 中',
      type: 'unlock',
    });
    expect(parseControlMessage(JSON.stringify({ password: '', type: 'unlock' }))).toBeUndefined();
    expect(
      parseControlMessage(JSON.stringify({ password: 'x'.repeat(513), type: 'unlock' })),
    ).toBeUndefined();
    expect(parseControlMessage(JSON.stringify({ locked: true, type: 'screen-lock' }))).toEqual({
      locked: true,
      type: 'screen-lock',
    });
    expect(
      parseControlMessage(JSON.stringify({ outcome: 'still_locked', type: 'unlock-result' })),
    ).toEqual({ outcome: 'still_locked', type: 'unlock-result' });
    expect(
      parseControlMessage(JSON.stringify({ outcome: 'maybe', type: 'unlock-result' })),
    ).toBeUndefined();
  });

  it("accepts the streamed Mac's cursor shape, with or without its image", () => {
    const shape = {
      height: 22,
      hotX: 12,
      hotY: 11,
      id: 'abc',
      sourceWidth: 1512,
      type: 'cursor',
      width: 23,
    };
    expect(parseControlMessage(JSON.stringify(shape))).toEqual(shape);
    expect(parseControlMessage(JSON.stringify({ ...shape, png: 'iVBORw0KGgo=' }))).toMatchObject({
      png: 'iVBORw0KGgo=',
    });
    expect(parseControlMessage(JSON.stringify({ ...shape, width: 0 }))).toBeUndefined();
  });

  it("accepts a Simulator's hardware and bounds what it can describe", () => {
    const body = {
      buttons: [{ length: 101, offset: 262, side: 'right' }],
      height: 910,
      model: 'iPhone 17 Pro',
      radius: 80,
      screen: { height: 874, radius: 62, width: 402, x: 18, y: 18 },
      width: 438,
    };
    const message = { body, type: 'device-body', udid: 'A' };
    expect(parseControlMessage(JSON.stringify(message))).toEqual(message);
    expect(
      parseControlMessage(JSON.stringify({ ...message, body: { ...body, width: 1e9 } })),
    ).toBeUndefined();
  });

  it("accepts a foldable's opened size and how far to open it", () => {
    const screen = { height: 678, radius: 59, width: 466, x: 26, y: 14 };
    const fold = {
      height: 703,
      hingeRadius: 8,
      screen: { height: 669, radius: 55, width: 951, x: 17, y: 17 },
      width: 985,
    };
    const body = {
      buttons: [],
      fold,
      height: 706,
      model: 'iPhone Duo',
      radius: 80,
      screen,
      width: 514,
    };
    const message = { body, type: 'device-body', udid: 'A' };
    expect(parseControlMessage(JSON.stringify(message))).toEqual(message);
    expect(parseControlMessage(JSON.stringify({ angle: 90, type: 'hinge' }))).toEqual({
      angle: 90,
      type: 'hinge',
    });
    expect(parseControlMessage(JSON.stringify({ angle: 200, type: 'hinge' }))).toBeUndefined();
  });

  it('rejects a window without a positive integer id', () => {
    for (const windowId of [0, -1, 1.5, '7']) {
      expect(
        parseControlMessage(
          JSON.stringify({ source: { kind: 'window', windowId }, type: 'select' }),
        ),
      ).toBeUndefined();
    }
  });

  it('rejects malformed JSON, unknown types and missing fields', () => {
    expect(parseControlMessage('{')).toBeUndefined();
    expect(parseControlMessage(JSON.stringify({ type: 'format-disk' }))).toBeUndefined();
    expect(
      parseControlMessage(JSON.stringify({ source: { kind: 'simulator' }, type: 'select' })),
    ).toBeUndefined();
  });
});

describe('parseInputMessage', () => {
  it('accepts touches with one or two normalized points', () => {
    expect(
      parseInputMessage(
        JSON.stringify({ phase: 'down', points: [{ x: 0.5, y: 0.25 }], s: 3, t: 'touch' }),
      ),
    ).toEqual({ phase: 'down', points: [{ x: 0.5, y: 0.25 }], s: 3, t: 'touch' });
  });

  it('rejects coordinates outside the screen and extra fingers', () => {
    expect(
      parseInputMessage(
        JSON.stringify({ phase: 'down', points: [{ x: 1.5, y: 0 }], s: 1, t: 'touch' }),
      ),
    ).toBeUndefined();
    const threeFingers = [0.1, 0.2, 0.3].map((x) => ({ x, y: 0.5 }));
    expect(
      parseInputMessage(JSON.stringify({ phase: 'move', points: threeFingers, s: 1, t: 'touch' })),
    ).toBeUndefined();
  });

  it('accepts keys by KeyboardEvent.code and hardware buttons by name only', () => {
    expect(
      parseInputMessage(JSON.stringify({ code: 'KeyA', phase: 'down', s: 2, t: 'key' })),
    ).toMatchObject({ code: 'KeyA' });
    expect(
      parseInputMessage(JSON.stringify({ name: 'home', phase: 'up', s: 2, t: 'button' })),
    ).toMatchObject({ name: 'home' });
    expect(
      parseInputMessage(JSON.stringify({ name: 'reboot', phase: 'up', s: 2, t: 'button' })),
    ).toBeUndefined();
  });
});

describe('parseStatsReport', () => {
  it('accepts a receiver report and rejects negative counters', () => {
    const report = {
      delayGradientMs: 1.5,
      intervalMs: 100,
      lost: 2,
      receivedBytes: 90_000,
      receivedPackets: 80,
      t: 'rx',
    };
    expect(parseStatsReport(JSON.stringify(report))).toEqual(report);
    expect(parseStatsReport(JSON.stringify({ ...report, lost: -1 }))).toBeUndefined();
  });
});
