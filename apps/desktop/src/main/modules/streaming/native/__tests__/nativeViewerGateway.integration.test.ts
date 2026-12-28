import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { connectJson } from '../jsonSocket';
import type { AppToHelper, HelperToApp } from '../protocol';
import { spawnNativeHelper } from '../spawnHelper';
import { NativeHelperSupervisor } from '../supervisor';
import { takeCaptureLock, until } from './swiftLoopback';
import { connectViewerLink } from './viewerLinkClient';

// Two native helpers of one account through Device Gateway: "studio" views "air". A viewer app (this
// test, on studio's viewer.sock) asks studio's helper to open air; air's helper asks its app, and the
// viewer app gets air's desktop. Run through apps/stream-mac/scripts/live-gateway-test.sh.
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

const startHelper = async (deviceId: string, authorize: (viewer: string) => boolean) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), `lh-${deviceId}-`));
  cleanup.push(() => rmSync(dir, { force: true, recursive: true }));
  const socket = path.join(dir, 'helper.sock');
  let pid: number | undefined;
  const asked: string[] = [];
  const publishing: number[] = [];
  const supervisor = new NativeHelperSupervisor({
    appVersion: '9.9.9-viewer',
    authorize: async (viewerDeviceId) => {
      asked.push(viewerDeviceId);
      return { granted: authorize(viewerDeviceId) };
    },
    connect: async () => {
      const link = await connectJson<HelperToApp, AppToHelper>(socket, 500);
      link?.onMessage((message) => {
        if (message.type === 'welcome') pid = message.pid;
      });
      return link;
    },
    log: () => {},
    onLocalNetworkDenied: () => {},
    onPermissionNeeded: () => {},
    onPublishing: (sessions) => publishing.push(sessions.length),
    onViewerCredential: () => {},
    retryDelayMs: 50,
    spawn: () => void spawnNativeHelper(binary, { socket, version: '9.9.9-viewer' }, () => {}),
  });
  cleanup.push(() => {
    try {
      if (pid) process.kill(pid);
    } catch {
      // gone
    }
  });
  supervisor.setGateway({
    deviceId,
    gatewayUrl: gatewayUrl!,
    serverUrl: 'https://app.example',
    token: token!,
    userId,
  });
  supervisor.start();
  await until(() => supervisor.isReady, 15_000);
  return { asked, publishing, supervisor, viewerSocket: path.join(dir, 'viewer.sock') };
};

let releaseCapture: (() => void) | undefined;
beforeAll(async () => {
  releaseCapture = await takeCaptureLock();
}, 130_000);
afterAll(() => releaseCapture?.());

describe.skipIf(process.platform !== 'darwin' || !existsSync(binary) || !gatewayUrl || !token)(
  'native helper viewing another native helper through Device Gateway',
  () => {
    it('opens the other Mac, is asked there, streams its desktop and closes when the viewer app leaves', async () => {
      process.env.LOBEHUB_BIND_ADDRESS = '127.0.0.1';
      cleanup.push(() => delete process.env.LOBEHUB_BIND_ADDRESS);
      // Device ids of their own: other gateway tests of this account may run beside this one.
      const run = Math.random().toString(36).slice(2, 8);
      const airId = `air-${run}`;
      const studioId = `studio-${run}`;
      const air = await startHelper(airId, () => true);
      const studio = await startHelper(studioId, () => false);
      await until(() => existsSync(studio.viewerSocket));

      const app = await connectViewerLink(studio.viewerSocket);
      cleanup.push(() => app.close());
      app.send({ deviceId: airId, type: 'open' });
      await until(() => app.messages().some((m) => m.type === 'control-open'), 20_000);
      expect(app.messages().some((m) => m.type === 'state' && m.state === 'connected')).toBe(true);

      app.send({
        message: {
          decoders: { h264: true, hevc: true },
          protocol: 1,
          type: 'hello',
          viewerName: 'Studio',
        },
        type: 'control',
      });
      await until(() =>
        app
          .messages()
          .some((m) => m.type === 'control' && (m.message as { type?: string }).type === 'sources'),
      );
      app.send({ message: { source: { kind: 'display' }, type: 'select' }, type: 'control' });
      await until(() => app.frames.some((frame) => frame.kind === 'video' && frame.key), 20_000);
      // Air's app was asked, about the device the gateway says is viewing.
      expect(air.asked).toEqual([studioId]);
      await until(() => air.publishing.at(-1) === 1);

      app.close();
      await until(() => air.publishing.at(-1) === 0, 10_000);
    }, 90_000);
  },
);
