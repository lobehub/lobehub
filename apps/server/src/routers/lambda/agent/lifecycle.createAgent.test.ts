// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lifecycleRouter } from './lifecycle';

const mocks = vi.hoisted(() => ({
  createAgent: vi.fn(),
  createAgentDirectChannel: vi.fn(),
  isSandboxAvailableForUser: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => ({})) }));
vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: vi.fn(() => (opts: any) => opts.next({ ctx: opts.ctx })),
}));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/chatGroup', () => ({ ChatGroupModel: vi.fn() }));
vi.mock('@/database/models/file', () => ({ FileModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: vi.fn() }));
vi.mock('@/database/models/session', () => ({ SessionModel: vi.fn() }));
vi.mock('@/server/services/editLock', () => ({ EditLockService: vi.fn() }));
vi.mock('@/server/services/agent', () => ({
  AgentService: vi.fn(function () {
    return { createAgent: mocks.createAgent };
  }),
}));
vi.mock('@/server/services/sandbox', () => ({
  isSandboxAvailableForUser: mocks.isSandboxAvailableForUser,
}));
vi.mock('@/business/server/channel/lifecycle', () => ({
  createAgentDirectChannel: mocks.createAgentDirectChannel,
}));

const caller = (workspaceId?: string) =>
  lifecycleRouter.createCaller({ userId: 'owner', workspaceId } as never);

describe('agent.createAgent direct Channel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAgent.mockResolvedValue({ agentId: 'agt_new' });
  });

  it.each([undefined, 'ws-1'])(
    "opens the creator's direct Channel to the new Agent in scope %s",
    async (workspaceId) => {
      const config = { name: '小满', title: 'Health Assistant' };
      await expect(caller(workspaceId).createAgent({ config })).resolves.toEqual({
        agentId: 'agt_new',
      });

      expect(mocks.createAgent).toHaveBeenCalledWith({ config });
      // The direct Channel binds no device, so nothing about this desktop is passed along.
      expect(mocks.createAgentDirectChannel).toHaveBeenCalledWith({
        agentId: 'agt_new',
        db: {},
        userId: 'owner',
        workspaceId,
      });
    },
  );

  it('opens no Channel to a hidden (virtual) Agent', async () => {
    // A Market agent run from an @ mention gets a hidden copy; a direct Channel
    // to it would surface in the sidebar as an empty conversation.
    const config = { title: 'OKR 教练', virtual: true };
    await expect(caller('ws-1').createAgent({ config })).resolves.toEqual({ agentId: 'agt_new' });

    expect(mocks.createAgent).toHaveBeenCalledWith({ config });
    expect(mocks.createAgentDirectChannel).not.toHaveBeenCalled();
  });

  it('opens nothing when the Agent was not created', async () => {
    mocks.createAgent.mockRejectedValue(new Error('A private agent cannot be created here'));

    await expect(caller('ws-1').createAgent({})).rejects.toThrow();
    expect(mocks.createAgentDirectChannel).not.toHaveBeenCalled();
  });
});

describe('agent.createAgent sandbox default', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createAgent.mockResolvedValue({ agentId: 'agt_new' });
    mocks.isSandboxAvailableForUser.mockResolvedValue(true);
  });

  const createdConfig = () => mocks.createAgent.mock.calls[0][0].config;

  it('runs a plain agent in the cloud sandbox when the user can use one', async () => {
    await caller().createAgent({
      config: { agencyConfig: { enableGraphMode: true }, title: 'New Agent' },
      defaultToSandbox: true,
    });

    expect(mocks.createAgent).toHaveBeenCalledWith({
      config: {
        agencyConfig: { enableGraphMode: true, executionTarget: 'sandbox' },
        title: 'New Agent',
      },
    });
  });

  it('leaves the target unset when the cloud sandbox is unavailable', async () => {
    mocks.isSandboxAvailableForUser.mockResolvedValue(false);

    await caller().createAgent({ config: { title: 'New Agent' }, defaultToSandbox: true });

    expect(createdConfig()).toEqual({ title: 'New Agent' });
  });

  it('leaves the target unset when the client does not ask for the sandbox', async () => {
    await caller().createAgent({ config: { title: 'New Agent' } });

    expect(createdConfig()).toEqual({ title: 'New Agent' });
    expect(mocks.isSandboxAvailableForUser).not.toHaveBeenCalled();
  });

  it.each([
    ['an explicit target', { agencyConfig: { executionTarget: 'auto' as const } }],
    ['a device binding', { agencyConfig: { boundDeviceId: 'dev-1' } }],
    [
      'a heterogeneous provider',
      { agencyConfig: { heterogeneousProvider: { type: 'claude-code' as const } } },
    ],
    ['a heterogeneous model', { model: 'claude-code' }],
  ])('keeps %s as given', async (_, config) => {
    await caller().createAgent({ config, defaultToSandbox: true });

    expect(createdConfig()).toEqual(config);
  });
});
