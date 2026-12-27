import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  resolveAuthorizationFailure: vi.fn(),
}));

vi.mock('./dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: mocks.resolveAuthorizationFailure,
}));
vi.mock('./index', () => ({ deviceGateway: { executeToolCall: mocks.executeToolCall } }));

const { executeAuthorizedDeviceToolCall } = await import('./authorizedToolCall');
const serverDB = {} as LobeChatDatabase;
const params = { deviceId: 'device-1', userId: 'user-1', workspaceId: 'workspace-1' };
const toolCall = { apiName: 'readFile', arguments: '{}', identifier: 'local-system' };

describe('executeAuthorizedDeviceToolCall', () => {
  beforeEach(() => vi.clearAllMocks());

  /** @example A stale workspace socket receives no new work after Unshare. */
  it('fails before Gateway dispatch when registry authority was removed', async () => {
    mocks.resolveAuthorizationFailure.mockResolvedValue({
      code: 'DEVICE_NOT_FOUND',
      deviceId: 'device-1',
      retryable: true,
      scope: 'workspace',
      workspaceId: 'workspace-1',
    });

    const result = await executeAuthorizedDeviceToolCall(serverDB, params, toolCall);

    expect(result).toMatchObject({
      error: 'DEVICE_NOT_FOUND',
      errorData: { code: 'DEVICE_NOT_FOUND', retryable: true },
      success: false,
    });
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });

  describe('for a share visitor', () => {
    const fenced = {
      agentId: 'agt_1',
      visitorFence: { deviceId: 'device-1', sharedPaths: [] },
      visitorUserId: 'visitor',
    };
    const local = { ...toolCall, identifier: 'lobe-local-system' };
    beforeEach(() => mocks.resolveAuthorizationFailure.mockResolvedValue(undefined));

    it('sends the call to the device only inside the fence', async () => {
      mocks.executeToolCall.mockResolvedValue({ content: 'ok', success: true });
      await executeAuthorizedDeviceToolCall(serverDB, { ...params, visitor: fenced }, local, 5000);

      expect(mocks.executeToolCall).toHaveBeenCalledExactlyOnceWith(
        params,
        expect.objectContaining({ apiName: 'runVisitorFencedTool' }),
        5000,
      );
    });

    it('runs nothing for another device or a tool without a fenced form', async () => {
      const calls = [
        executeAuthorizedDeviceToolCall(
          serverDB,
          { ...params, deviceId: 'device-2', visitor: fenced },
          local,
        ),
        executeAuthorizedDeviceToolCall(
          serverDB,
          { ...params, visitor: fenced },
          { ...toolCall, identifier: 'lobe-browser' },
        ),
      ];

      for (const result of await Promise.all(calls))
        expect(result).toMatchObject({ error: 'SHARE_GATE_BLOCKED', success: false });
      expect(mocks.executeToolCall).not.toHaveBeenCalled();
    });

    it('explains a client that is too old for the fence', async () => {
      mocks.executeToolCall.mockResolvedValue({
        content: '',
        error: 'Unknown tool API: runVisitorFencedTool',
        success: false,
      });

      const result = await executeAuthorizedDeviceToolCall(
        serverDB,
        { ...params, visitor: fenced },
        local,
      );
      expect(result.content).toContain('must be updated');
    });
  });
});
