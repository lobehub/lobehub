import type { LobeChatDatabase } from '@lobechat/database';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  assertMemberAccess: vi.fn(),
  executeToolCall: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  recordMemberActivity: vi.fn(),
  resolveAuthorizationFailure: vi.fn(),
}));

vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: {
    assertMemberAccess: (...args: unknown[]) => mocks.assertMemberAccess(...args),
    recordMemberActivity: (...args: unknown[]) => mocks.recordMemberActivity(...args),
  },
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
  },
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
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertMemberAccess.mockResolvedValue(undefined);
    mocks.findWorkspaceDeviceById.mockResolvedValue(undefined);
    mocks.recordMemberActivity.mockResolvedValue(undefined);
  });

  it('refuses a workspace managed cloud device tool call when member access is denied', async () => {
    mocks.resolveAuthorizationFailure.mockResolvedValue(undefined);
    mocks.findWorkspaceDeviceById.mockResolvedValue({
      deviceId: 'device-1',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
    });
    mocks.assertMemberAccess.mockRejectedValue(new Error('Monthly cloud device budget exceeded'));

    const result = await executeAuthorizedDeviceToolCall(serverDB, params, toolCall);

    expect(result).toMatchObject({
      content: 'Monthly cloud device budget exceeded',
      error: 'MANAGED_DEVICE_ACCESS_DENIED',
      success: false,
    });
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    expect(mocks.recordMemberActivity).not.toHaveBeenCalled();
  });

  it('records member tool_call activity after executing on a workspace managed cloud device', async () => {
    mocks.resolveAuthorizationFailure.mockResolvedValue(undefined);
    mocks.findWorkspaceDeviceById.mockResolvedValue({
      deviceId: 'device-1',
      identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
    });
    mocks.executeToolCall.mockResolvedValue({ content: 'ok', success: true });

    const result = await executeAuthorizedDeviceToolCall(serverDB, params, toolCall);

    expect(result).toEqual({ content: 'ok', success: true });
    expect(mocks.assertMemberAccess).toHaveBeenCalledWith(
      { userId: 'user-1', workspaceId: 'workspace-1' },
      'device-1',
    );
    expect(mocks.recordMemberActivity).toHaveBeenCalledWith(
      expect.objectContaining({
        activityType: 'tool_call',
        deviceId: 'device-1',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      }),
    );
  });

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
