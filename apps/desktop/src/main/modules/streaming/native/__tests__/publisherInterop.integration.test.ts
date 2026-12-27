import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { afterEach, describe, expect, it } from 'vitest';

import type { SignalingChannel, SignalMessage } from '../../transport/signaling';
import { type ReceivedAccessUnit, ViewerSession } from '../../transport/viewerSession';

// The Swift publisher (apps/stream-mac, StreamPublisher) against the Electron viewer's own
// transport: `swift build --product LobeHubStreamLoopback` in apps/stream-mac builds the tool,
// which publishes synthetic VideoToolbox frames and reports what reaches it as JSON lines.
const binary =
  process.env.LOBEHUB_STREAM_LOOPBACK ??
  path.resolve(__dirname, '../../../../../../..', 'stream-mac/.build/debug/LobeHubStreamLoopback');

type ToolEvent =
  | { type: 'hello'; viewerName: string }
  | { type: 'keyframe-request' }
  | { s: number; t: string; type: 'input' }
  | { type: 'stats' };

const until = async (done: () => boolean, ms = 10_000) => {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

const nalTypes = (unit: ReceivedAccessUnit) =>
  unit.nalUnits.map((nal) => (unit.codec === 'h264' ? nal[0] & 0x1f : (nal[0] >> 1) & 0x3f));

let tool: ChildProcess | undefined;
let viewer: ViewerSession | undefined;
afterEach(() => {
  viewer?.close();
  tool?.kill();
});

describe.skipIf(process.platform !== 'darwin' || !existsSync(binary))(
  'Swift publisher ↔ Electron viewer',
  () => {
    it('connects, streams H.264 and H.265 keyframes, answers pings and keyframe requests, and takes input', async () => {
      // On loopback: the Application Firewall drops inbound UDP to this rebuilt, ad-hoc signed tool.
      tool = spawn(binary, [], {
        env: { ...process.env, LOBEHUB_BIND_ADDRESS: '127.0.0.1' },
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      const events: ToolEvent[] = [];
      const listeners = new Set<(message: SignalMessage) => void>();
      // INTEROP_TRANSCRIPT=<file> keeps both directions, for when the connection never comes up.
      const transcript = (line: string) => {
        if (process.env.INTEROP_TRANSCRIPT)
          appendFileSync(process.env.INTEROP_TRANSCRIPT, `${line}\n`);
      };
      createInterface({ input: tool.stdout! }).on('line', (line) => {
        transcript(`< ${line}`);
        let message: { event?: ToolEvent; signal?: SignalMessage };
        try {
          message = JSON.parse(line);
        } catch {
          return; // not one of the tool's lines
        }
        if (message.signal) for (const listener of listeners) listener(message.signal);
        if (message.event) events.push(message.event);
      });
      const send = (message: object) => {
        transcript(`> ${JSON.stringify(message)}`);
        tool!.stdin!.write(`${JSON.stringify(message)}\n`);
      };
      const signaling: SignalingChannel = {
        onMessage: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        send: (signal) => send({ signal }),
      };

      const units: ReceivedAccessUnit[] = [];
      let controlOpen = false;
      viewer = new ViewerSession({
        iceServers: [],
        onAccessUnit: (unit) => units.push(unit),
        onControl: () => {},
        onControlOpen: () => {
          controlOpen = true;
        },
        signaling,
      });
      await until(() => controlOpen);
      viewer.sendControl({
        decoders: { h264: true, hevc: true },
        protocol: 1,
        type: 'hello',
        viewerName: 'Interop',
      });
      await until(() => events.some((event) => event.type === 'hello'));

      // The viewer asks for a keyframe as soon as its track opens; the publisher must hear it.
      await until(() => events.some((event) => event.type === 'keyframe-request'));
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
      const inputs = events.filter((event) => event.type === 'input') as Array<{
        s: number;
        t: string;
      }>;
      expect(inputs.map((input) => input.t)).toEqual(['key', 'mouse-move', 'key']);
      expect(inputs.map((input) => input.s)).toEqual([1, 2, 3]);
      await until(() => events.some((event) => event.type === 'stats'));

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
  },
);
