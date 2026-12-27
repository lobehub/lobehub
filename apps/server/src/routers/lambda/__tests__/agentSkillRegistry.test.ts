// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SkillRegistryError } from '@/server/services/skillRegistry';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/business/server/trpc-middlewares/rbacPermission', () => ({
  withScopedPermission: vi.fn(function () {
    return (opts: any) => opts.next({ ctx: opts.ctx });
  }),
}));

const authoring = vi.hoisted(() => ({
  createSkill: vi.fn(),
  getSkill: vi.fn(),
  listSkills: vi.fn(),
  updateSkill: vi.fn(),
}));

vi.mock('@/server/services/skillRegistry/skillAuthoring', () => ({
  createSkillAuthoringService: vi.fn(() => authoring),
}));

const { agentSkillRegistryRouter } = await import('../agentSkillRegistry');

describe('agentSkillRegistryRouter', () => {
  const ctx: any = { serverDB: {}, userId: 'member-2', workspaceId: 'ws-1' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses with FORBIDDEN when a member writes another member's agent skills", async () => {
    const message = "Only the agent's creator or a workspace owner can change this agent's skills.";
    authoring.updateSkill.mockRejectedValue(new SkillRegistryError('FORBIDDEN', message));
    authoring.createSkill.mockRejectedValue(new SkillRegistryError('FORBIDDEN', message));
    const caller = agentSkillRegistryRouter.createCaller(ctx);

    const update = caller.updateSkill({
      agentId: 'agent-of-member-1',
      body: 'x',
      name: 'n',
      note: 'why',
    });
    await expect(update).rejects.toBeInstanceOf(TRPCError);
    await expect(update).rejects.toMatchObject({ code: 'FORBIDDEN', message });

    await expect(
      caller.createSkill({
        agentId: 'agent-of-member-1',
        body: 'b',
        description: 'd',
        name: 'n',
        note: 'why',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message });
  });

  it('refuses an update without a note before it reaches the registry', async () => {
    const caller = agentSkillRegistryRouter.createCaller(ctx);

    await expect(
      caller.updateSkill({ agentId: 'agent-1', body: 'x', name: 'n' } as never),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(authoring.updateSkill).not.toHaveBeenCalled();
  });

  it.each([
    ['NAME_TAKEN', 'CONFLICT'],
    ['STALE', 'PRECONDITION_FAILED'],
    ['NOT_FOUND', 'NOT_FOUND'],
    ['AGENT_NOT_FOUND', 'NOT_FOUND'],
    ['INVALID', 'BAD_REQUEST'],
  ] as const)('maps registry %s to tRPC %s', async (registryCode, trpcCode) => {
    authoring.updateSkill.mockRejectedValue(new SkillRegistryError(registryCode, 'refused'));
    const caller = agentSkillRegistryRouter.createCaller(ctx);

    await expect(
      caller.updateSkill({ agentId: 'agent-1', body: 'x', name: 'n', note: 'why' }),
    ).rejects.toMatchObject({ code: trpcCode });
  });
});
