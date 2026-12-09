// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { prewarmHeteroAgent } from '../heteroPrewarm';

const mocks = vi.hoisted(() => ({
  agencyConfig: undefined as Record<string, unknown> | undefined,
  findTopic: vi.fn(),
  gatewayPrewarm: vi.fn(),
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { prewarmHeteroAgent: mocks.gatewayPrewarm },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findTopic };
  }),
}));

const db = {
  select: () => ({
    from: () => ({
      where: () => ({
        limit: async () => (mocks.agencyConfig ? [{ agencyConfig: mocks.agencyConfig }] : []),
      }),
    }),
  }),
} as never;

const scope = { db, userId: 'user-1', workspaceId: 'ws-1' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.agencyConfig = {
    boundDeviceId: 'dev-1',
    heterogeneousProvider: { type: 'claude-code' },
  };
  mocks.findTopic.mockResolvedValue({
    metadata: { heteroPermissionMode: 'plan', heteroSessionId: 'sess-1' },
  });
  mocks.gatewayPrewarm.mockResolvedValue({ status: 'started' });
});

describe('prewarmHeteroAgent', () => {
  it("asks the caller's device to prewarm the topic's next Claude Code run", async () => {
    await expect(
      prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1', topicId: 'tpc-1' }),
    ).resolves.toEqual({ status: 'started' });

    expect(mocks.gatewayPrewarm).toHaveBeenCalledWith(
      { deviceId: 'dev-1', userId: 'user-1' },
      {
        agentId: 'agt-1',
        agentType: 'claude-code',
        permissionMode: 'plan',
        resumeSessionId: 'sess-1',
        topicId: 'tpc-1',
      },
    );
  });

  it('prewarms a new conversation fresh, in the default permission mode', async () => {
    await prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1' });

    expect(mocks.findTopic).not.toHaveBeenCalled();
    expect(mocks.gatewayPrewarm.mock.calls[0][1]).toMatchObject({
      permissionMode: 'bypassPermissions',
      resumeSessionId: undefined,
    });
  });

  it('prewarms a new conversation in the mode its chip shows, but an existing one in its own', async () => {
    await prewarmHeteroAgent(scope, {
      agentId: 'agt-1',
      deviceId: 'dev-1',
      permissionMode: 'default',
    });
    expect(mocks.gatewayPrewarm.mock.calls[0][1]).toMatchObject({ permissionMode: 'default' });

    await prewarmHeteroAgent(scope, {
      agentId: 'agt-1',
      deviceId: 'dev-1',
      permissionMode: 'default',
      topicId: 'tpc-1',
    });
    expect(mocks.gatewayPrewarm.mock.calls[1][1]).toMatchObject({ permissionMode: 'plan' });
  });

  it('skips agents that are not Claude Code, unknown, or drawn from an account pool', async () => {
    mocks.agencyConfig = { heterogeneousProvider: { type: 'codex' } };
    await expect(
      prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1' }),
    ).resolves.toMatchObject({ status: 'skipped' });

    mocks.agencyConfig = undefined;
    await expect(
      prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1' }),
    ).resolves.toMatchObject({ status: 'skipped' });

    mocks.agencyConfig = {
      accountPoolId: 'pool-1',
      heterogeneousProvider: { type: 'claude-code' },
    };
    await expect(
      prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1' }),
    ).resolves.toMatchObject({ status: 'skipped' });

    expect(mocks.gatewayPrewarm).not.toHaveBeenCalled();
  });

  it('reports an unreachable device as a skip, not an error', async () => {
    mocks.gatewayPrewarm.mockResolvedValue(undefined);
    await expect(
      prewarmHeteroAgent(scope, { agentId: 'agt-1', deviceId: 'dev-1' }),
    ).resolves.toEqual({ reason: 'device unreachable', status: 'skipped' });
  });
});
