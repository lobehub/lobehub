import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { GatewayClient, type StreamSignalDeliveryMessage } from '@lobechat/device-gateway-client';
import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { PublishingSessionInfo } from '../../consent/publishingPresence';
import { fromStreamSignal, toStreamSignal } from '../../sessions/signalPayload';
import type { SignalMessage } from '../../transport/signaling';
import { type ReceivedAccessUnit, ViewerSession } from '../../transport/viewerSession';
import { connectJson } from '../jsonSocket';
import type { AppToHelper, HelperToApp } from '../protocol';
import { spawnNativeHelper } from '../spawnHelper';
import { NativeHelperSupervisor } from '../supervisor';
import { takeCaptureLock, until } from './swiftLoopback';

// The whole native path on one Mac: the real helper binary, started by the app's supervisor and
// signed in through it, publishes over its own Device Gateway connection; a second device of the
// same account opens it through the gateway as the Electron viewer does and gets the desktop.
// Needs a gateway: run it through apps/stream-mac/scripts/live-gateway-test.sh, which starts one
// locally and sets STREAM_GATEWAY_URL / _TOKEN / _USER.
const binary = path.resolve(
  __dirname,
  '../../../../../../..',
  'stream-mac/.build/debug/LobeHubStreamHelper',
);
const gatewayUrl = process.env.STREAM_GATEWAY_URL;
const token = process.env.STREAM_GATEWAY_TOKEN;
const userId = process.env.STREAM_GATEWAY_USER ?? 'live-user';

let cleanup: Array<() => void> = [];
afterEach(() => {
  for (const step of cleanup.reverse()) step();
  cleanup = [];
});

let releaseCapture: (() => void) | undefined;
beforeAll(async () => {
  releaseCapture = await takeCaptureLock();
}, 130_000);
afterAll(() => releaseCapture?.());

describe.skipIf(process.platform !== 'darwin' || !existsSync(binary) || !gatewayUrl || !token)(
  'native helper through Device Gateway',
  () => {
    it('is opened by another device, asks the app, streams the desktop and ends on quit', async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'lh-helper-gw-'));
      cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
      const socket = path.join(dir, 'helper.sock');
      // The rebuilt, ad-hoc signed helper gets no inbound UDP past the Application Firewall.
      process.env.LOBEHUB_BIND_ADDRESS = '127.0.0.1';
      cleanup.push(() => delete process.env.LOBEHUB_BIND_ADDRESS);

      // Device ids of their own: other gateway tests of this account may run beside this one.
      const run = Math.random().toString(36).slice(2, 8);
      const studioId = `studio-${run}`;
      const airId = `air-${run}`;
      let helperPid: number | undefined;
      const asked: Array<[string, string, string | undefined]> = [];
      const publishing: PublishingSessionInfo[][] = [];
      const supervisor = new NativeHelperSupervisor({
        appVersion: '9.9.9-gateway',
        authorize: async (viewerDeviceId, viewerName, credential) => {
          asked.push([viewerDeviceId, viewerName, credential]);
          return { granted: true };
        },
        connect: async () => {
          const link = await connectJson<HelperToApp, AppToHelper>(socket, 500);
          link?.onMessage((message) => {
            if (message.type === 'welcome') helperPid = message.pid;
          });
          return link;
        },
        log: () => {},
        onLocalNetworkDenied: () => {},
        onPermissionNeeded: () => {},
        onPublishing: (sessions) => publishing.push(sessions),
        onViewerCredential: () => {},
        retryDelayMs: 50,
        spawn: () => void spawnNativeHelper(binary, { socket, version: '9.9.9-gateway' }, () => {}),
      });
      cleanup.push(() => {
        if (helperPid) {
          try {
            process.kill(helperPid);
          } catch {
            // already gone
          }
        }
      });
      supervisor.setGateway({
        deviceId: studioId,
        gatewayUrl: gatewayUrl!,
        serverUrl: 'https://app.example',
        token: token!,
        userId,
      });
      supervisor.start();
      await until(() => supervisor.isReady, 15_000);

      // The other device: an ordinary desktop connection of the same account.
      const air = new GatewayClient({
        autoReconnect: false,
        channel: 'desktop',
        deviceId: airId,
        gatewayUrl: gatewayUrl!,
        token: token!,
        tunnel: false,
        userId,
      });
      cleanup.push(() => void air.disconnect());
      const signals: StreamSignalDeliveryMessage[] = [];
      air.on('stream_signal', (message) => signals.push(message));
      await air.connect();
      await until(() => air.connectionStatus === 'connected', 10_000);

      const sessionId = randomUUID();
      air.sendStreamSignal({ kind: 'open', sessionId, targetDeviceId: studioId });
      await until(() =>
        signals.some(
          (message) => message.kind === 'ice_servers' && message.sessionId === sessionId,
        ),
      );

      const listeners = new Set<(message: SignalMessage) => void>();
      const held: SignalMessage[] = [];
      air.on('stream_signal', (message) => {
        if (message.sessionId !== sessionId) return;
        const signal = fromStreamSignal(message.kind, message.payload);
        if (!signal) return;
        if (listeners.size === 0) held.push(signal);
        for (const listener of listeners) listener(signal);
      });
      for (const message of signals) {
        const signal =
          message.sessionId === sessionId && fromStreamSignal(message.kind, message.payload);
        if (signal) held.push(signal);
      }
      const control: ControlMessage[] = [];
      const units: ReceivedAccessUnit[] = [];
      let open = false;
      const viewer = new ViewerSession({
        iceServers: [],
        onAccessUnit: (unit) => units.push(unit),
        onControl: (message) => control.push(message),
        onControlOpen: () => {
          open = true;
        },
        signaling: {
          onMessage: (listener) => {
            listeners.add(listener);
            for (const message of held.splice(0)) listener(message);
            return () => listeners.delete(listener);
          },
          send: (message) =>
            air.sendStreamSignal({
              ...toStreamSignal(message),
              sessionId,
              targetDeviceId: studioId,
            }),
        },
      });
      cleanup.push(() => viewer.close());
      await until(() => open, 15_000);

      viewer.sendControl({
        decoders: { h264: true, hevc: true },
        protocol: 1,
        type: 'hello',
        viewerName: 'Interop',
      });
      await until(() => control.some((message) => message.type === 'sources'));
      viewer.sendControl({ source: { kind: 'display' }, type: 'select' });
      await until(() => units.some((unit) => unit.key), 15_000);
      // The app was asked, about the device the gateway says opened the session.
      expect(asked).toEqual([[airId, 'Interop', undefined]]);
      // And its streaming indicator shows who watches what.
      await until(
        () => publishing.at(-1)?.some((session) => session.source?.kind === 'display') === true,
      );
      expect(publishing.at(-1)![0]).toMatchObject({ id: sessionId, viewerName: 'Interop' });

      // The user quits the app: the session ends for the viewer too, and the helper exits.
      supervisor.prepareQuit(false);
      await until(
        () =>
          signals.some((message) => message.kind === 'close' && message.sessionId === sessionId),
        10_000,
      );
      await until(() => {
        try {
          process.kill(helperPid!, 0);
          return false;
        } catch {
          return true;
        }
      }, 10_000);
    }, 60_000);
  },
);
