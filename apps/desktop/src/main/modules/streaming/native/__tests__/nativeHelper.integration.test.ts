import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { connectJson } from '../jsonSocket';
import type { AppToHelper, HelperToApp } from '../protocol';
import { spawnNativeHelper } from '../spawnHelper';
import { NativeHelperSupervisor } from '../supervisor';

// The real Swift helper, built with `swift build --product LobeHubStreamHelper` in apps/stream-mac.
const binary =
  process.env.LOBEHUB_STREAM_HELPER ??
  path.resolve(__dirname, '../../../../../../..', 'stream-mac/.build/debug/LobeHubStreamHelper');
const liveGateway = process.env.STREAM_GATEWAY_URL && process.env.STREAM_GATEWAY_TOKEN;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const until = async (done: () => boolean, ms = 10_000) => {
  const started = Date.now();
  while (!done()) {
    if (Date.now() - started > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

let dir: string | undefined;
let helperPid: number | undefined;
afterEach(() => {
  // A failed run must not leave a helper behind.
  if (helperPid && alive(helperPid)) process.kill(helperPid);
  helperPid = undefined;
  if (dir) rmSync(dir, { force: true, recursive: true });
});

describe.skipIf(process.platform !== 'darwin' || !existsSync(binary))(
  'native helper process',
  () => {
    it('is started, greets the app, follows its sign-in and exits when the app quits', async () => {
      dir = mkdtempSync(path.join(os.tmpdir(), 'lh-helper-'));
      const socket = path.join(dir, 'helper.sock');
      const welcomes: HelperToApp[] = [];
      const supervisor = new NativeHelperSupervisor({
        appVersion: '9.9.9-test',
        authorize: async () => ({ granted: false }),
        connect: async () => {
          const link = await connectJson<HelperToApp, AppToHelper>(socket, 500);
          link?.onMessage((message) => {
            if (message.type === 'welcome') welcomes.push(message);
          });
          return link;
        },
        log: () => {},
        onLocalNetworkDenied: () => {},
        onPermissionNeeded: () => {},
        onPublishing: () => {},
        onViewerCredential: () => {},
        retryDelayMs: 50,
        spawn: () => void spawnNativeHelper(binary, { socket, version: '9.9.9-test' }, () => {}),
      });
      if (liveGateway) {
        supervisor.setGateway({
          deviceId: 'studio',
          gatewayUrl: process.env.STREAM_GATEWAY_URL!,
          serverUrl: 'https://app.example',
          token: process.env.STREAM_GATEWAY_TOKEN!,
          userId: process.env.STREAM_GATEWAY_USER ?? 'live-user',
        });
      }
      supervisor.start();

      await until(() => welcomes.length > 0);
      const welcome = welcomes[0] as Extract<HelperToApp, { type: 'welcome' }>;
      expect(welcome.helperVersion).toBe('9.9.9-test');
      helperPid = welcome.pid;
      expect(alive(welcome.pid)).toBe(true);
      if (liveGateway) await until(() => supervisor.isReady);
      else expect(supervisor.isReady).toBe(false);

      supervisor.prepareQuit(false);
      await until(() => !alive(welcome.pid));
    }, 20_000);
  },
);
