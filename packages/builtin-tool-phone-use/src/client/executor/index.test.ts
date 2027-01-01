import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PhoneUseApiName } from '../../types';
import { phoneUseExecutor } from './index';

const { callMock } = vi.hoisted(() => ({
  callMock: vi.fn(),
}));

vi.mock('@/services/electron/phoneUse', () => ({
  electronPhoneUseService: {
    call: callMock,
  },
}));

describe('phoneUseExecutor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('forwards phone-use calls through Electron IPC and strips inspector reasoning', async () => {
    const response = {
      action: 'openApp',
      data: { appName: '微信', backend: 'iphone-mirror' },
      ok: true,
    };
    callMock.mockResolvedValueOnce(response);

    const result = await phoneUseExecutor.invoke(
      PhoneUseApiName.openApp,
      { appName: '微信', reasoning: 'Open WeChat on mirrored iPhone' },
      { messageId: 'msg-1' },
    );

    expect(callMock).toHaveBeenCalledWith('openApp', { appName: '微信' });
    expect(result).toEqual({
      content: JSON.stringify(response),
      state: response,
      success: true,
    });
  });

  it('surfaces structured runtime failures cleanly', async () => {
    const failure = {
      action: 'tap',
      error: 'iPhone Mirroring window is not open.',
      ok: false,
    };
    callMock.mockResolvedValueOnce(failure);

    const result = await phoneUseExecutor.invoke(
      PhoneUseApiName.tap,
      { x: 0.5, y: 0.5 },
      { messageId: 'msg-2' },
    );

    expect(result).toMatchObject({
      content: JSON.stringify(failure),
      error: { message: 'iPhone Mirroring window is not open.' },
      state: failure,
      success: false,
    });
  });
});
