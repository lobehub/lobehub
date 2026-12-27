import { afterEach, describe, expect, it } from 'vitest';

import { type ReceivedAccessUnit, ViewerSession } from '../../transport/viewerSession';
import { loopbackAvailable, startLoopback, until } from './swiftLoopback';

// The Swift publisher's transport (apps/stream-mac, StreamPublisher) against the Electron viewer's
// own: a synthetic VideoToolbox picture, pings, keyframe requests and input.

const nalTypes = (unit: ReceivedAccessUnit) =>
  unit.nalUnits.map((nal) => (unit.codec === 'h264' ? nal[0] & 0x1f : (nal[0] >> 1) & 0x3f));

let tool: ReturnType<typeof startLoopback> | undefined;
let viewer: ViewerSession | undefined;
afterEach(() => {
  viewer?.close();
  tool?.kill();
});

describe.skipIf(!loopbackAvailable)('Swift publisher ↔ Electron viewer', () => {
  it('connects, streams H.264 and H.265 keyframes, answers pings and keyframe requests, and takes input', async () => {
    tool = startLoopback();
    const { events, send } = tool;
    const units: ReceivedAccessUnit[] = [];
    let controlOpen = false;
    viewer = new ViewerSession({
      iceServers: [],
      onAccessUnit: (unit) => units.push(unit),
      onControl: () => {},
      onControlOpen: () => {
        controlOpen = true;
      },
      signaling: tool.signaling,
    });
    await until(() => controlOpen);
    viewer.sendControl({
      decoders: { h264: true, hevc: true },
      protocol: 1,
      type: 'hello',
      viewerName: 'Interop',
    });
    await tool.waitFor('hello');

    // The viewer asks for a keyframe as soon as its track opens; the publisher must hear it.
    await tool.waitFor('keyframe-request');
    await until(() => units.some((unit) => unit.codec === 'h264' && unit.key));
    const h264Key = units.find((unit) => unit.codec === 'h264' && unit.key)!;
    expect(nalTypes(h264Key)).toEqual(expect.arrayContaining([7, 8, 5]));
    // And the frames after it keep coming.
    await until(() => units.filter((unit) => unit.codec === 'h264').length > 3);

    // Pings are answered: the round trip replaces the 50 ms default with a measured one.
    await until(() => viewer!.rttMs !== 50, 3000);
    expect(viewer.rttMs).toBeLessThan(50);

    // Input: the reliable channel always, a move only when newer than what was applied.
    viewer.sendInput({ code: 'KeyA', phase: 'down', t: 'key' });
    viewer.sendInput({ t: 'mouse-move', x: 0.5, y: 0.5 });
    viewer.sendInput({ code: 'KeyA', phase: 'up', t: 'key' });
    await until(() => events.filter((event) => event.type === 'input').length >= 3);
    const inputs = events.filter((event) => event.type === 'input');
    expect(inputs.map((input) => input.t)).toEqual(['key', 'mouse-move', 'key']);
    expect(inputs.map((input) => input.s)).toEqual([1, 2, 3]);
    await tool.waitFor('stats');

    // Switching codec keeps one video m-line: H.265 arrives on its own SSRC with VPS/SPS/PPS.
    send({ command: { codec: 'h265', type: 'codec' } });
    await until(() => units.some((unit) => unit.codec === 'h265' && unit.key));
    const h265Key = units.find((unit) => unit.codec === 'h265' && unit.key)!;
    expect(nalTypes(h265Key)).toEqual(expect.arrayContaining([32, 33, 34]));

    // And back: H.264 continues its own sequence numbers, so the viewer still assembles it.
    const before = units.length;
    send({ command: { codec: 'h264', type: 'codec' } });
    await until(() => units.slice(before).some((unit) => unit.codec === 'h264' && unit.key));
  }, 30_000);
});
