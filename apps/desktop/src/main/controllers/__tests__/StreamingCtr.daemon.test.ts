import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

const electron = vi.hoisted(() => ({ app: { isPackaged: true, on: vi.fn() } }));
const streaming = vi.hoisted(() => ({
  prepareQuit: vi.fn(),
  runtimes: 0,
  streamDaemonEnabled: vi.fn(() => true),
}));
const intent = vi.hoisted(() => ({ restarting: false }));

vi.mock('electron', () => ({ app: electron.app, ipcMain: { handle: vi.fn() } }));
vi.mock('@/modules/streaming/sessions', () => ({
  StreamingRuntime: class {
    constructor() {
      streaming.runtimes++;
    }
    prepareQuit = streaming.prepareQuit;
    serve = vi.fn();
  },
  streamDaemonEnabled: streaming.streamDaemonEnabled,
}));
vi.mock('@/modules/streaming/daemon/quitIntent', () => ({
  isAppRestarting: () => intent.restarting,
}));
vi.mock('@/modules/streaming/host/loopbackViewer', () => ({ openLoopbackViewer: vi.fn() }));
vi.mock('@/modules/streaming/sessions/localNetworkRecovery', () => ({
  openLocalNetworkSettings: vi.fn(),
}));
vi.mock('@/modules/streaming/sessions/viewerWindow', () => ({ fitViewerWindow: vi.fn() }));
vi.mock('@/modules/streaming/sources/foldableModel', () => ({ readFoldableModel: vi.fn() }));
vi.mock('@/services/gatewayDeviceSessions', () => ({ setStreamingServer: vi.fn() }));
vi.mock('@/utils/relaunchApp', () => ({ relaunchApp: vi.fn() }));

const { default: StreamingCtr } = await import('../StreamingCtr');

const beforeQuit = () => {
  const call = electron.app.on.mock.calls.find(([event]) => event === 'before-quit');
  return call?.[1] as () => void;
};

beforeEach(() => {
  vi.clearAllMocks();
  streaming.runtimes = 0;
  streaming.streamDaemonEnabled.mockReturnValue(true);
  intent.restarting = false;
});

describe('StreamingCtr with the stream host daemon', () => {
  it('takes the daemon back as soon as the app is ready', () => {
    new StreamingCtr({} as App).afterAppReady();
    expect(streaming.runtimes).toBe(1);
  });

  it('starts nothing early while the daemon is off', () => {
    streaming.streamDaemonEnabled.mockReturnValue(false);
    new StreamingCtr({} as App).afterAppReady();
    expect(streaming.runtimes).toBe(0);
  });

  it('tells the daemon on quit whether the app is coming back', () => {
    new StreamingCtr({} as App).afterAppReady();
    beforeQuit()();
    expect(streaming.prepareQuit).toHaveBeenLastCalledWith(false);
    intent.restarting = true;
    beforeQuit()();
    expect(streaming.prepareQuit).toHaveBeenLastCalledWith(true);
  });
});
