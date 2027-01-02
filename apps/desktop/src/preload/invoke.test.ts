import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock electron module
const mockIpcRendererInvoke = vi.fn();

vi.mock('electron', () => ({
  ipcRenderer: {
    invoke: mockIpcRendererInvoke,
  },
}));

const { invoke } = await import('./invoke');

describe('invoke', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should invoke ipcRenderer with correct event name and no data', async () => {
    const expectedResult = { success: true };
    mockIpcRendererInvoke.mockResolvedValue(expectedResult);

    const result = await invoke('system.getAppVersion');

    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('system.getAppVersion');
    expect(mockIpcRendererInvoke).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expectedResult);
  });

  it('should invoke ipcRenderer with event name and single data parameter', async () => {
    const eventData = { path: '/settings' };
    const expectedResult = { navigated: true };
    mockIpcRendererInvoke.mockResolvedValue(expectedResult);

    const result = await invoke('windows.interceptRoute', eventData);

    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('windows.interceptRoute', eventData);
    expect(mockIpcRendererInvoke).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expectedResult);
  });

  it('should invoke ipcRenderer with event name and multiple data parameters', async () => {
    const param1 = 'test-param-1';
    const param2 = { value: 42 };
    const param3 = [1, 2, 3];
    const expectedResult = { processed: true };
    mockIpcRendererInvoke.mockResolvedValue(expectedResult);

    // Use 'as any' to bypass type checking for testing multiple parameters
    const result = await (invoke as any)('someEvent', param1, param2, param3);

    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('someEvent', param1, param2, param3);
    expect(mockIpcRendererInvoke).toHaveBeenCalledTimes(1);
    expect(result).toEqual(expectedResult);
  });

  it('should handle ipcRenderer invoke rejection', async () => {
    const error = new Error('IPC communication failed');
    mockIpcRendererInvoke.mockRejectedValue(error);

    await expect(invoke('system.getAppVersion')).rejects.toThrow('IPC communication failed');
    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('system.getAppVersion');
  });

  it('should rebuild and throw a real Error (with cause) from a main-process error envelope', async () => {
    mockIpcRendererInvoke.mockResolvedValue({
      __lobeIpcError__: true,
      error: {
        cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND example.com', name: 'Error' },
        message: 'fetch failed',
        name: 'TypeError',
      },
    });

    await expect(invoke('heterogeneousAgent.sendPrompt')).rejects.toMatchObject({
      cause: { code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND example.com' },
      message: 'fetch failed',
      name: 'TypeError',
    });
  });

  it('should not treat a plain object result as an error envelope', async () => {
    const result = { __lobeIpcError__: false, data: 'ok' };
    mockIpcRendererInvoke.mockResolvedValue(result);

    await expect(invoke('someEvent')).resolves.toEqual(result);
  });

  it('should handle ipcRenderer returning undefined', async () => {
    mockIpcRendererInvoke.mockResolvedValue(undefined);

    const result = await invoke('someEvent');

    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('someEvent');
    expect(result).toBeUndefined();
  });

  it('should handle ipcRenderer returning null', async () => {
    mockIpcRendererInvoke.mockResolvedValue(null);

    const result = await invoke('someEvent');

    expect(mockIpcRendererInvoke).toHaveBeenCalledWith('someEvent');
    expect(result).toBeNull();
  });
});
