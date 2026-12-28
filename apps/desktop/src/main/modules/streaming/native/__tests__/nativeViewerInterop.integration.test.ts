import type { InputMessage } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, describe, expect, it } from 'vitest';

import { PublisherSession } from '../../transport/publisherSession';
import { loopbackAvailable, startLoopback, until } from './swiftLoopback';

// The Swift viewer's transport (apps/stream-mac, StreamViewer) against the Electron publisher's own:
// keyframes in both codecs across one video m-line, control both ways, input in order, audio, and
// the viewer's keyframe requests and receiver reports.

const avcc = (...nals: Buffer[]) =>
  Buffer.concat(
    nals.flatMap((nal) => [
      Buffer.from([0, 0, (nal.length >> 8) & 0xff, nal.length & 0xff]).fill(0, 0, 2),
      nal,
    ]),
  );

let tool: ReturnType<typeof startLoopback> | undefined;
let publisher: PublisherSession | undefined;
afterEach(() => {
  publisher?.close();
  tool?.kill();
});

describe.skipIf(!loopbackAvailable)('Electron publisher ↔ Swift viewer', () => {
  it('receives both codecs, control, input order, audio, keyframe requests and stats', async () => {
    tool = startLoopback(['--viewer']);
    const { events, send } = tool;
    const inputs: InputMessage[] = [];
    let keyframeRequests = 0;
    let stats = 0;
    const atPublisher: string[] = [];
    publisher = new PublisherSession({
      iceServers: [],
      onControl: (message) => atPublisher.push(message.type),
      onInput: (message) => inputs.push(message),
      onKeyframeRequest: () => {
        keyframeRequests++;
      },
      onStats: () => {
        stats++;
      },
      signaling: tool.signaling,
    });
    await tool.waitFor('control-open');

    // The viewer asks for a keyframe once the video track opens.
    await until(() => keyframeRequests > 0);

    const sps = Buffer.from([0x67, 1, 2, 3]);
    const pps = Buffer.from([0x68, 4, 5]);
    const idr = Buffer.concat([Buffer.from([0x65]), Buffer.alloc(40_000, 0x5a)]);
    publisher.useCodec('h264');
    await until(() =>
      publisher!.sendVideo({ captureUs: 1_000_000, data: avcc(idr), paramSets: [sps, pps] }),
    );
    const h264 = await tool.waitFor('unit');
    expect(h264).toMatchObject({ codec: 'h264', key: true, nalTypes: [7, 8, 5] });

    const vps = Buffer.from([0x40, 1, 9]);
    const hsps = Buffer.from([0x42, 1, 8]);
    const hpps = Buffer.from([0x44, 1, 7]);
    const irap = Buffer.concat([Buffer.from([0x26, 1]), Buffer.alloc(30_000, 0x3c)]);
    publisher.useCodec('h265');
    publisher.sendVideo({ captureUs: 1_033_000, data: avcc(irap), paramSets: [vps, hsps, hpps] });
    await until(() => events.some((event) => event.type === 'unit' && event.codec === 'h265'));
    expect(events.find((event) => event.type === 'unit' && event.codec === 'h265')).toMatchObject({
      key: true,
      nalTypes: [32, 33, 34, 19],
    });

    send({ command: { message: { type: 'list-windows' }, type: 'control' } });
    await until(() => atPublisher.includes('list-windows'));
    publisher.sendControl({ locked: true, type: 'screen-lock' });
    await until(() =>
      events.some(
        (event) =>
          event.type === 'control' && (event.message as { type?: string }).type === 'screen-lock',
      ),
    );

    send({ command: { message: { code: 'KeyA', phase: 'down', s: 0, t: 'key' }, type: 'input' } });
    send({ command: { message: { s: 0, t: 'mouse-move', x: 0.5, y: 0.5 }, type: 'input' } });
    // A move rides the lossy pointer channel; one overtaken by later input is dropped as stale.
    await until(() => inputs.length >= 2);
    send({ command: { message: { code: 'KeyA', phase: 'up', s: 0, t: 'key' }, type: 'input' } });
    await until(() => inputs.length >= 3);
    expect(inputs.map((input) => input.t)).toEqual(['key', 'mouse-move', 'key']);
    expect(inputs.map((input) => input.s)).toEqual([1, 2, 3]);

    for (let i = 0; i < 3; i++)
      publisher.sendAudio({
        captureUs: 2_000_000 + i * 20_000,
        data: Buffer.from([0xfc, 0xff, 0xfe]),
      });
    await until(() => events.filter((event) => event.type === 'audio').length >= 3);

    await until(() => stats > 0);
  }, 30_000);
});
