import { beforeEach, describe, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  quit: vi.fn(),
  relaunch: vi.fn(),
  releaseSingleInstanceLock: vi.fn(),
}));
vi.mock('electron', () => ({ app: electron }));
vi.mock('@/utils/logger', () => ({ createLogger: () => ({ info: vi.fn() }) }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

const load = async () => ({
  ...(await import('../relaunchApp')),
  ...(await import('@/modules/streaming/daemon/quitIntent')),
});

describe('relaunchApp', () => {
  it('relaunches as a restart the stream host daemon waits out', async () => {
    const { isAppRestarting, relaunchApp } = await load();
    const app = { isQuiting: false };
    relaunchApp(app as never);
    expect(isAppRestarting()).toBe(true);
    expect(app.isQuiting).toBe(true);
    expect(electron.relaunch).toHaveBeenCalled();
    expect(electron.quit).toHaveBeenCalled();
  });

  it('lets the stream host daemon end when a fresh one is needed', async () => {
    const { isAppRestarting, relaunchApp } = await load();
    relaunchApp({ isQuiting: false } as never, { restartStreamHost: true });
    expect(isAppRestarting()).toBe(false);
    expect(electron.relaunch).toHaveBeenCalled();
  });
});
