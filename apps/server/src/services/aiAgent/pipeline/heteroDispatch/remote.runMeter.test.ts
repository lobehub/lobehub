// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchToPlatformDevice } from './remote';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  failHeteroDispatch: vi.fn(async (..._args: unknown[]) => ({ success: false })),
  findByDeviceId: vi.fn(),
  signalAgentRunMeter: vi.fn(async () => {}),
}));

vi.mock('@/business/server/agent-run/runMeter', () => ({
  finishAgentRunMeter: vi.fn(),
  signalAgentRunMeter: mocks.signalAgentRunMeter,
}));
vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: vi.fn(async () => 'op-jwt'),
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ publishAgentRuntimeInit: vi.fn(async () => {}) }),
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { executeToolCall: mocks.executeToolCall },
}));
vi.mock('@/server/services/deviceGateway/dispatchAuthorization', () => ({
  resolveDeviceDispatchAuthorizationFailure: vi.fn(async () => undefined),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn(function () {
    return { findByDeviceId: mocks.findByDeviceId };
  }),
}));
vi.mock('./utils', () => ({
  failHeteroDispatch: mocks.failHeteroDispatch,
}));

const dispatch = () =>
  dispatchToPlatformDevice(
    { userId: 'user-1' } as any,
    { agentId: 'agent-1', assistantMessageId: 'msg-1', operationId: 'op-1', topicId: 't-1' } as any,
    {
      agentConfig: {},
      canUseDevice: true,
      heteroType: 'hermes',
      persistOperationMetadata: vi.fn(async () => {}),
      prompt: 'hello',
      remoteDeviceId: 'dev-1',
      remoteDeviceUserId: 'user-1',
    } as any,
  );

describe('dispatchToPlatformDevice run time', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Such an agent may report nothing until it is done, and queueing is not work.
  it('counts from the moment the device accepts the task', async () => {
    mocks.executeToolCall.mockResolvedValue({ success: true });
    await dispatch();

    expect(mocks.signalAgentRunMeter).toHaveBeenCalledWith({
      operationId: 'op-1',
      state: 'working',
      userId: 'user-1',
    });
  });

  it('counts nothing for a task the device refuses', async () => {
    mocks.executeToolCall.mockResolvedValue({ error: 'DEVICE_OFFLINE', success: false });
    await dispatch();

    expect(mocks.signalAgentRunMeter).not.toHaveBeenCalled();
  });
});

describe('dispatchToPlatformDevice failure type', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.executeToolCall.mockResolvedValue({
      error: '{"error":"DEVICE_NOT_FOUND","success":false}',
      success: false,
    });
  });

  it.each([
    [
      'a cloud device',
      { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE },
      'ManagedDeviceUnreachable',
    ],
    ["the user's machine", { identitySource: 'machine-id' }, 'DeviceOffline'],
    ['a device that is gone', undefined, 'DeviceBindingStale'],
  ])('names the failure of %s', async (_, row, errorType) => {
    mocks.findByDeviceId.mockResolvedValue(row);
    await dispatch();

    expect(mocks.failHeteroDispatch.mock.calls[0][2]).toMatchObject({
      dispatchCode: 'DEVICE_NOT_FOUND',
      errorType,
    });
  });

  it('still settles the run when the registry cannot be read', async () => {
    mocks.findByDeviceId.mockRejectedValue(new Error('db down'));
    await dispatch();

    expect(mocks.failHeteroDispatch.mock.calls[0][2]).toMatchObject({ errorType: 'DeviceOffline' });
  });
});
