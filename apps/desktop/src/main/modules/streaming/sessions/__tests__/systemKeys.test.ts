import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
  close: vi.fn(),
  isSupported: vi.fn(() => true),
  keyCapturePermissions: vi.fn(() => ({ accessibility: true, inputMonitoring: true })),
  openKeyCapture: vi.fn(),
  requestKeyCapturePermissions: vi.fn(),
}));

vi.mock('@lobechat/electron-mac-stream', () => native);

const { createSystemKeys, missingSystemKeysPermission } = await import('../systemKeys');

const log = { warn: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSystemKeys', () => {
  it('gives the keys back to macOS when released', () => {
    native.openKeyCapture.mockReturnValue({ close: native.close });
    const keys = createSystemKeys(log)();

    keys?.release();
    expect(native.close).toHaveBeenCalledTimes(1);
  });

  it('reports a refusal as null and asks macOS for the permissions once per run', () => {
    native.openKeyCapture.mockImplementation(() => {
      throw new Error('not allowed');
    });
    const take = createSystemKeys(log);

    expect(take()).toBeNull();
    expect(take()).toBeNull();
    expect(native.requestKeyCapturePermissions).toHaveBeenCalledTimes(1);
  });
});

describe('missingSystemKeysPermission', () => {
  it('asks for Input Monitoring first, then Accessibility', () => {
    native.keyCapturePermissions.mockReturnValueOnce({
      accessibility: false,
      inputMonitoring: false,
    });
    expect(missingSystemKeysPermission()).toBe('inputMonitoring');
    native.keyCapturePermissions.mockReturnValueOnce({
      accessibility: false,
      inputMonitoring: true,
    });
    expect(missingSystemKeysPermission()).toBe('accessibility');
  });

  it('names nothing when both read as allowed, where only a restart helps', () => {
    expect(missingSystemKeysPermission()).toBeUndefined();
  });
});
