import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';

import type {
  ControlMessage,
  InputMessage,
  StatsReport,
} from '@lobechat/electron-client-ipc/streaming';
import { afterEach, describe, expect, it } from 'vitest';

import { FileReceiver } from '../../files/receiver';
import { FileSender } from '../../files/sender';
import { PublisherSession } from '../publisherSession';
import { relayOnlySignaling } from '../relayOnly';
import { createLoopbackSignaling } from '../signaling';
import { prepareTurn } from '../turnTunnel';
import { type ReceivedAccessUnit, type ReceivedAudioPacket, ViewerSession } from '../viewerSession';

const nal = (type: number, length: number) =>
  Buffer.concat([Buffer.of(0x60 | type), randomBytes(length)]);
const avcc = (...nals: Buffer[]) =>
  Buffer.concat(
    nals.flatMap((unit) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(unit.length);
      return [length, unit];
    }),
  );

// These tests run two real libdatachannel peers over localhost UDP: ICE, DTLS and SCTP progress on
// their own threads, so the only way to observe them is to poll the condition against the real clock.
const waitUntil = async (condition: () => boolean, ms = 5000) => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > ms) throw new Error('timed out');
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 10);
    await promise;
  }
};

describe('PublisherSession ↔ ViewerSession over loopback', () => {
  const sessions: Array<{ close: () => void }> = [];
  afterEach(() => {
    for (const session of sessions.splice(0)) session.close();
  });

  const connect = async () => {
    const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
    const received: ReceivedAccessUnit[] = [];
    const audio: ReceivedAudioPacket[] = [];
    const publisherControl: ControlMessage[] = [];
    const inputs: InputMessage[] = [];
    const reports: StatsReport[] = [];
    let keyframeRequests = 0;
    const publisher = new PublisherSession({
      iceServers: [],
      onControl: (message) => publisherControl.push(message),
      onInput: (message) => inputs.push(message),
      onKeyframeRequest: () => keyframeRequests++,
      onStats: (report) => reports.push(report),
      signaling: publisherSignaling,
    });
    const viewer = new ViewerSession({
      iceServers: [],
      onAccessUnit: (unit) => received.push(unit),
      onAudio: (packet) => audio.push(packet),
      onControl: () => {},
      signaling: viewerSignaling,
    });
    sessions.push(publisher, viewer);
    await waitUntil(() => publisher.videoOpen && publisher.controlOpen && viewer.controlOpen);
    return {
      audio,
      inputs,
      keyframeRequests: () => keyframeRequests,
      publisher,
      publisherControl,
      received,
      reports,
      viewer,
    };
  };

  it('carries access units byte for byte, parameter sets first on the keyframe', async () => {
    const { publisher, received } = await connect();
    const sps = nal(7, 12);
    const pps = nal(8, 4);
    const sent: Buffer[][] = [];
    for (let index = 0; index < 30; index++) {
      const nals = index === 0 ? [nal(5, 40_000)] : [nal(1, 1500 + index * 100)];
      sent.push(index === 0 ? [sps, pps, ...nals] : nals);
      expect(
        publisher.sendVideo({
          captureUs: 1_000_000 + index * 16_667,
          data: avcc(...nals),
          paramSets: index === 0 ? [sps, pps] : undefined,
        }),
      ).toBe(true);
    }
    await waitUntil(() => received.length === 30);
    expect(received.map((unit) => unit.key)).toEqual([
      true,
      ...Array.from({ length: 29 }, () => false),
    ]);
    expect(received[0].paramSets?.map((set) => Buffer.from(set))).toEqual([sps, pps]);
    received.forEach((unit, index) => {
      expect(unit.codec).toBe('h264');
      expect(unit.nalUnits.map((value) => Buffer.from(value))).toEqual(sent[index]);
    });
    // RTP timestamps follow capture time on the 90 kHz clock.
    expect(received[1].timestamp - received[0].timestamp).toBe(1500);
  });

  it('switches to H.265 without renegotiating', async () => {
    const { publisher, received } = await connect();
    publisher.useCodec('h265');
    const hevcNal = (type: number, length: number) =>
      Buffer.concat([Buffer.of(type << 1, 1), randomBytes(length)]);
    const idr = hevcNal(19, 5000);
    publisher.sendVideo({
      captureUs: 1,
      data: avcc(idr),
      paramSets: [hevcNal(32, 8), hevcNal(33, 8), hevcNal(34, 4)],
    });
    await waitUntil(() => received.length === 1);
    expect(received[0]).toMatchObject({ codec: 'h265', key: true });
    expect(Buffer.from(received[0].nalUnits.at(-1)!)).toEqual(idr);
  });

  // ROOT CAUSE:
  // Every useCodec built a fresh packetizer config for the same SSRC, so a source switch restarted
  // that SSRC's sequence numbers at a random value and the viewer dropped everything after it.
  it('keeps delivering after a source switch selects the same codec again', async () => {
    const { publisher, received } = await connect();
    const send = (index: number) =>
      publisher.sendVideo({
        captureUs: 1_000_000 + index * 16_667,
        data: avcc(index % 10 === 0 ? nal(5, 2000) : nal(1, 500)),
        paramSets: index % 10 === 0 ? [nal(7, 12), nal(8, 4)] : undefined,
      });
    for (let index = 0; index < 10; index++) send(index);
    await waitUntil(() => received.length === 10);

    publisher.useCodec('h264');
    for (let index = 10; index < 20; index++) send(index);
    await waitUntil(() => received.length === 20);
    expect(received[10].key).toBe(true);
  });

  it('carries Opus packets byte for byte on their own track, timed on the 48 kHz clock', async () => {
    const { audio, publisher } = await connect();
    await waitUntil(() => publisher.audioOpen);
    const sent = Array.from({ length: 25 }, (_, index) => randomBytes(100 + index));
    sent.forEach((data, index) =>
      expect(publisher.sendAudio({ captureUs: 2_000_000 + index * 20_000, data })).toBe(true),
    );
    await waitUntil(() => audio.length === sent.length);
    expect(audio.map((packet) => Buffer.from(packet.data))).toEqual(sent);
    expect(audio[1].timestamp - audio[0].timestamp).toBe(960);
  });

  it('delivers audio alongside video', async () => {
    const { audio, publisher, received } = await connect();
    await waitUntil(() => publisher.audioOpen);
    for (let index = 0; index < 20; index++) {
      publisher.sendVideo({
        captureUs: 1_000_000 + index * 16_667,
        data: avcc(index === 0 ? nal(5, 3000) : nal(1, 800)),
        paramSets: index === 0 ? [nal(7, 12), nal(8, 4)] : undefined,
      });
      publisher.sendAudio({ captureUs: 1_000_000 + index * 20_000, data: randomBytes(140) });
    }
    await waitUntil(() => received.length === 20 && audio.length === 20);
  });

  // ROOT CAUSE:
  // The viewer registered the audio track's callback but kept no reference to the Track, so once
  // the garbage collector ran (seconds into a real session) the callback was gone and no audio
  // arrived, while video, whose Track is held, kept flowing.
  it('keeps receiving audio after a garbage collection', async () => {
    const { audio, publisher } = await connect();
    await waitUntil(() => publisher.audioOpen);
    v8.setFlagsFromString('--expose-gc');
    const gc = vm.runInNewContext('gc') as () => void;
    for (let round = 0; round < 3; round++) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    for (let index = 0; index < 10; index++) {
      publisher.sendAudio({ captureUs: 1_000_000 + index * 20_000, data: randomBytes(120) });
    }
    await waitUntil(() => audio.length === 10);
  });

  it('carries a file while input keeps arriving', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'lobe-loopback-'));
    const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
    let inputsDuringTransfer = 0;
    const publisher: PublisherSession = new PublisherSession({
      iceServers: [],
      onControl: () => {},
      onFiles: (raw) => void receiver.onMessage(raw),
      onInput: (message) => {
        if (message.t === 'wheel' && savedAs === undefined) inputsDuringTransfer++;
      },
      onKeyframeRequest: () => {},
      onStats: () => {},
      signaling: publisherSignaling,
    });
    const receiver = new FileReceiver({
      allowed: () => true,
      directory: path.join(directory, 'Downloads'),
      reveal: () => {},
      send: (wire) => publisher.sendFiles(wire),
    });
    const viewer: ViewerSession = new ViewerSession({
      iceServers: [],
      onAccessUnit: () => {},
      onControl: () => {},
      onFiles: (raw) => sender.onMessage(raw),
      signaling: viewerSignaling,
    });
    let savedAs: string | undefined;
    const sender = new FileSender({
      available: () => viewer.filesOpen,
      onUpdate: (update) => {
        if (update.state === 'done') savedAs = update.savedAs;
      },
      send: (wire) => viewer.sendFiles(wire),
    });
    sessions.push(publisher, viewer);
    await waitUntil(() => viewer.filesOpen && viewer.controlOpen);

    const content = randomBytes(20 * 1024 * 1024);
    await writeFile(path.join(directory, 'movie.bin'), content);
    sender.add(1, path.join(directory, 'movie.bin'));
    const input = setInterval(
      () => viewer.sendInput({ dx: 1, dy: 0, t: 'wheel', x: 0.5, y: 0.5 }),
      10,
    );
    await waitUntil(() => savedAs !== undefined, 20_000).finally(() => clearInterval(input));
    expect((await readFile(path.join(directory, 'Downloads', savedAs!))).equals(content)).toBe(
      true,
    );
    expect(inputsDuringTransfer).toBeGreaterThan(0);
    await rm(directory, { force: true, recursive: true });
  }, 30_000);

  // Run against comma-separated TURN fixture URLs with demo/demo credentials and a trusted certificate.
  it.runIf(process.env.STREAM_TEST_TURN_URLS)(
    'sends video and input through a TURN relay with direct paths disabled',
    async () => {
      const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
      const inputs: InputMessage[] = [];
      const frames: ReceivedAccessUnit[] = [];
      const prepare = async () => {
        const servers = [
          {
            urls: process.env.STREAM_TEST_TURN_URLS!.split(','),
            username: 'demo',
            credential: 'demo',
          },
        ];
        const tunnel = await prepareTurn(servers);
        sessions.push(tunnel);
        return tunnel.servers;
      };
      const [pub, sub] = await Promise.all([prepare(), prepare()]);
      const publisher = new PublisherSession({
        iceServers: pub,
        onControl: () => {},
        onInput: (input) => inputs.push(input),
        onKeyframeRequest: () => {},
        onStats: () => {},
        signaling: publisherSignaling,
      });
      const viewer = new ViewerSession({
        iceServers: sub,
        onAccessUnit: (frame) => frames.push(frame),
        onControl: () => {},
        signaling: relayOnlySignaling(viewerSignaling),
      });
      sessions.push(publisher, viewer);
      await waitUntil(() => viewer.controlOpen && publisher.controlOpen);
      expect(viewer.link).toBe('relay');
      await waitUntil(() => publisher.videoOpen);
      const keyframe = nal(5, 12001);
      publisher.sendVideo({
        captureUs: 1000000,
        data: avcc(keyframe),
        paramSets: [nal(7, 12), nal(8, 4)],
      });
      await waitUntil(() => frames.length > 0);
      expect(Buffer.from(frames[0].nalUnits.at(-1)!)).toEqual(keyframe);
      viewer.sendInput({ code: 'KeyA', phase: 'down', t: 'key' });
      await waitUntil(() => inputs.some((input) => input.t === 'key'));
    },
    12000,
  );

  it('never connects a relay-only viewer directly when there is no relay', async () => {
    const [publisherSignaling, viewerSignaling] = createLoopbackSignaling();
    const states: string[] = [];
    const publisher = new PublisherSession({
      iceServers: [],
      onControl: () => {},
      onInput: () => {},
      onKeyframeRequest: () => {},
      onStats: () => {},
      signaling: publisherSignaling,
    });
    const viewer = new ViewerSession({
      iceServers: [],
      onAccessUnit: () => {},
      onControl: () => {},
      onStateChange: (state) => states.push(state),
      signaling: relayOnlySignaling(viewerSignaling),
    });
    sessions.push(publisher, viewer);

    // Without the filter the same two peers connect within about 60 ms.
    await expect(waitUntil(() => states.includes('connected'), 1500)).rejects.toThrow('timed out');
    expect(states).toContain('connecting');
  });

  it('turns a viewer keyframe request into a publisher callback', async () => {
    const { keyframeRequests, viewer } = await connect();
    viewer.requestKeyframe();
    await waitUntil(() => keyframeRequests() > 0);
  });

  it('stamps input with rising sequence numbers and keeps the reliable channel in order', async () => {
    const { inputs, viewer } = await connect();
    viewer.sendInput({ phase: 'down', points: [{ x: 0.1, y: 0.1 }], t: 'touch' });
    viewer.sendInput({ phase: 'move', points: [{ x: 0.2, y: 0.2 }], t: 'touch' });
    viewer.sendInput({ phase: 'up', points: [{ x: 0.2, y: 0.2 }], t: 'touch' });
    viewer.sendInput({ code: 'KeyA', phase: 'down', t: 'key' });
    await waitUntil(() => inputs.some((input) => input.t === 'key'));
    // The move rides the lossy channel and may land anywhere (or nowhere); the reliable events keep
    // their order. Dropping stale moves is PointerOrder's job, covered by its own tests.
    const reliable = inputs.filter(
      (input) => input.t === 'key' || (input.t === 'touch' && input.phase !== 'move'),
    );
    expect(reliable.map((input) => input.s)).toEqual([1, 3, 4]);
    expect(reliable.map((input) => input.t)).toEqual(['touch', 'touch', 'key']);
  });

  it('sends receiver reports, answers pings and forwards control messages', async () => {
    const { publisherControl, reports, viewer } = await connect();
    viewer.sendControl({
      decoders: { h264: true, hevc: true },
      protocol: 1,
      type: 'hello',
      viewerName: 'test',
    });
    await waitUntil(() => reports.length > 0 && publisherControl.length > 0);
    expect(publisherControl[0]).toMatchObject({ type: 'hello' });
    expect(reports[0].t).toBe('rx');
    await waitUntil(() => viewer.rttMs !== 50, 3000);
    expect(viewer.rttMs).toBeLessThan(50);
  });
});
