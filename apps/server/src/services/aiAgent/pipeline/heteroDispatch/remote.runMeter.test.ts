// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchToPlatformDevice } from './remote';

const mocks = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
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
vi.mock('./utils', () => ({
  failHeteroDispatch: vi.fn(async () => ({ success: false })),
  markRunPlaceholder: vi.fn(async () => {}),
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
