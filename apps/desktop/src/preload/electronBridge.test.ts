import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockOn = vi.fn();
const mockOnce = vi.fn();
const mockRemoveListener = vi.fn();
const mockGetPathForFile = vi.fn();

vi.mock('electron', () => ({
  ipcRenderer: {
    on: mockOn,
    once: mockOnce,
    removeListener: mockRemoveListener,
  },
  webUtils: {
    getPathForFile: mockGetPathForFile,
  },
}));

describe('electronBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not expose environment variables or raw IPC senders', async () => {
    const { electronBridge } = await import('./electronBridge');

    expect(electronBridge.process).not.toHaveProperty('env');
    expect(Object.keys(electronBridge.ipcRenderer).sort()).toEqual(['on', 'once']);
    expect(electronBridge.process.platform).toBe(process.platform);
  });

  it('forwards broadcast payloads without the Electron event', async () => {
    const { electronBridge } = await import('./electronBridge');
    const listener = vi.fn();

    const unsubscribe = electronBridge.ipcRenderer.on('topicPopupsChanged', listener);

    expect(mockOn).toHaveBeenCalledWith('topicPopupsChanged', expect.any(Function));
    const wrapped = mockOn.mock.calls[0][1];
    const sender = { send: vi.fn() };
    wrapped({ sender }, { popups: [] });

    expect(listener).toHaveBeenCalledWith({}, { popups: [] });

    unsubscribe();
    expect(mockRemoveListener).toHaveBeenCalledWith('topicPopupsChanged', wrapped);
  });

  it('subscribes once listeners with once', async () => {
    const { electronBridge } = await import('./electronBridge');
    const listener = vi.fn();

    electronBridge.ipcRenderer.once('terminalExit', listener);

    expect(mockOnce).toHaveBeenCalledWith('terminalExit', expect.any(Function));
    expect(mockOn).not.toHaveBeenCalled();
  });

  it('resolves dropped file paths', async () => {
    const { electronBridge } = await import('./electronBridge');
    mockGetPathForFile.mockReturnValue('/abs/a.bin');

    expect(electronBridge.webUtils.getPathForFile({} as File)).toBe('/abs/a.bin');
  });
});
