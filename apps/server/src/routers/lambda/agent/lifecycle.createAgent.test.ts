// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lifecycleRouter } from './lifecycle';

// `X-Workspace-Id` is verified against `workspace_members` in production. This
// suite builds its caller context by hand (and usually mocks the database), so a
// membership lookup is not part of what it asserts: the builder and the scoped
// role gate keep their pre-verification behaviour here. Real verification is
// covered by `workspaceAuth.test.ts` and `workspaceScope.content.test.ts`.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { authedProcedure } = await import('@/libs/trpc/lambda');
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const passThrough = trpc.middleware(async (opts: any) => opts.next());

  return {
    ...actual,
    lobeWorkspaceAuth: passThrough,
    requireWorkspaceRoleWhenScoped: () => passThrough,
    wsCompatProcedure: authedProcedure,
  };
});

const mocks = vi.hoisted(() => ({
  createAgent: vi.fn(),
  createAgentDirectChannel: vi.fn(),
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
vi.mock('@/server/services/channel/defaultChannel', () => ({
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
