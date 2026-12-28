// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillsRouter } from './agentSkills';

const mocks = vi.hoisted(() => ({
  checkMoveToAgent: vi.fn(),
  deleteAgentSkill: vi.fn(),
  deleteLibrarySkill: vi.fn(),
  findLibrarySkill: vi.fn(),
  getAgentSkill: vi.fn(),
  locateAgentSkill: vi.fn(),
  listAgentSkills: vi.fn(),
  listVersions: vi.fn(),
  moveSkillToAgent: vi.fn(),
  promoteAgentSkill: vi.fn(),
  registryConstructor: vi.fn(),
}));

vi.mock('@/libs/trpc/lambda', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return { router: trpc.router };
});
vi.mock('@/libs/trpc/lambda/middleware', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    resolveMarketUserContext: vi.fn(),
    serverDatabase: trpc.middleware(({ next }) => next({ ctx: { serverDB: {} } })),
  };
});
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return { wsCompatProcedure: trpc.procedure };
});
vi.mock('@/business/server/trpc-middlewares/rbacPermission', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    withScopedPermission: (action: string) =>
      trpc.middleware(({ ctx, next }) => {
        if (
          action !== 'agent:update' ||
          (ctx as { workspaceRole?: string }).workspaceRole === 'viewer'
        ) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }
        return next({ ctx: { workspaceRole: 'member' } });
      }),
  };
});
vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: class {
    findById = mocks.findLibrarySkill;
  },
}));
vi.mock('@/database/models/agentSkillRegistry', () => ({
  AgentSkillRegistryModel: class {
    listVersions = mocks.listVersions;
  },
}));
vi.mock('@/database/repositories/agentSkillDeletion', () => ({
  AgentSkillDeletionRepository: class {
    deleteSkill = mocks.deleteLibrarySkill;
  },
}));
vi.mock('@/database/models/file', () => ({ FileModel: class {} }));
vi.mock('@/server/services/file', () => ({ FileService: class {} }));
vi.mock('@/server/services/market', () => ({ MarketService: class {} }));
vi.mock('@/server/services/skill', () => ({
  ensureMarketSkills: vi.fn(),
  ensureMarketSkillsInputSchema: { parse: (v: unknown) => v },
  SkillImporter: class {},
  SkillImportError: class extends Error {},
  SkillResourceError: class extends Error {},
  SkillResourceService: class {},
}));
vi.mock('@/server/services/skill/vaultGitHubToken', () => ({
  resolveVaultGitHubToken: vi.fn(),
  workspaceOwned: vi.fn(),
}));
vi.mock('@/server/services/skillRegistry', () => {
  class SkillRegistryError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    SkillRegistryError,
    SkillRegistryService: class {
      constructor(...args: unknown[]) {
        mocks.registryConstructor(...args);
      }
      checkMoveToAgent = mocks.checkMoveToAgent;
      deleteAgentSkill = mocks.deleteAgentSkill;
      getAgentSkill = mocks.getAgentSkill;
      locateAgentSkill = mocks.locateAgentSkill;
      listAgentSkills = mocks.listAgentSkills;
      moveSkillToAgent = mocks.moveSkillToAgent;
      promoteAgentSkill = mocks.promoteAgentSkill;
    },
  };
});

const { SkillRegistryError } = (await import('@/server/services/skillRegistry')) as unknown as {
  SkillRegistryError: new (code: string, message: string) => Error;
};

const caller = (options: { workspaceId?: string | null; workspaceRole?: string } = {}) =>
  agentSkillsRouter.createCaller({
    userId: 'user',
    workspaceId: options.workspaceId === undefined ? 'workspace' : options.workspaceId,
    workspaceRole: options.workspaceRole ?? 'member',
  } as Parameters<typeof agentSkillsRouter.createCaller>[0]);

const updatedAt = new Date('2026-12-01T00:00:00Z');

const ownedSkill = {
  content: 'Run the weekly report.',
  description: 'Builds the weekly report',
  id: 'skill-1',
  identifier: 'agent-skills:weekly-report',
  latestVersion: 3,
  name: 'weekly-report',
  resources: { 'scripts/run.py': { fileHash: 'h', size: 1 } },
  updatedAt,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('agentSkills.listAgentOwned', () => {
  it('lists the agent skills in the caller scope with their file paths', async () => {
    mocks.listAgentSkills.mockResolvedValue([ownedSkill]);

    await expect(caller().listAgentOwned({ agentId: 'agent-1' })).resolves.toEqual([
      {
        description: 'Builds the weekly report',
        files: ['scripts/run.py'],
        id: 'skill-1',
        identifier: 'agent-skills:weekly-report',
        latestVersion: 3,
        name: 'weekly-report',
        updatedAt,
      },
    ]);
    expect(mocks.registryConstructor).toHaveBeenCalledWith({}, 'user', 'workspace');
    expect(mocks.listAgentSkills).toHaveBeenCalledWith('agent-1');
  });

  it('maps a missing agent to NOT_FOUND', async () => {
    mocks.listAgentSkills.mockRejectedValue(new SkillRegistryError('AGENT_NOT_FOUND', 'no agent'));

    await expect(caller().listAgentOwned({ agentId: 'nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'no agent',
    });
  });
});

describe('agentSkills.getAgentOwned', () => {
  it('returns SKILL.md, files and versions', async () => {
    const createdAt = new Date('2026-11-30T00:00:00Z');
    mocks.getAgentSkill.mockResolvedValue({
      ...ownedSkill,
      files: [{ content: 'print(1)', path: 'scripts/run.py' }],
      versions: [
        {
          createdAt,
          id: 'v3',
          note: 'Tighten steps',
          origin: { kind: 'agent' },
          skillId: 'skill-1',
          version: 3,
          zipFileHash: 'z',
        },
      ],
    });

    const result = await caller().getAgentOwned({ agentId: 'agent-1', id: 'skill-1' });

    expect(mocks.getAgentSkill).toHaveBeenCalledWith(
      'agent-1',
      { id: 'skill-1' },
      { includeFiles: true, includeVersions: true },
    );
    expect(result.skillMd).toContain('name: weekly-report');
    expect(result.skillMd).toContain('Run the weekly report.');
    expect(result.title).toBeNull();
    expect(result.files).toEqual([{ content: 'print(1)', path: 'scripts/run.py' }]);
    expect(result.versions).toEqual([
      { createdAt, id: 'v3', note: 'Tighten steps', origin: { kind: 'agent' }, version: 3 },
    ]);
  });

  it('shows people the summary of a version, and the note only where there is none', async () => {
    const version = { createdAt: null, origin: { kind: 'agent' }, skillId: 'skill-1' };
    mocks.getAgentSkill.mockResolvedValue({
      ...ownedSkill,
      versions: [
        {
          ...version,
          id: 'v2',
          note: 'generalize: add pre-authorization to triage.md',
          summary: '修好的 issue 会直接关闭，不再先问你。',
          version: 2,
        },
        {
          ...version,
          id: 'v1',
          note: 'generalize: 去掉署名行 · correct: 修复查询',
          summary: null,
          version: 1,
        },
      ],
    });

    const { versions } = await caller().getAgentOwned({ agentId: 'agent-1', id: 'skill-1' });

    expect(versions.map((item) => item.note)).toEqual([
      '修好的 issue 会直接关闭，不再先问你。',
      '去掉署名行 · 修复查询',
    ]);
  });

  it('takes the title from the leading heading of SKILL.md', async () => {
    mocks.getAgentSkill.mockResolvedValue({
      ...ownedSkill,
      content: '\n# 周报生成\n\nRun the weekly report.',
    });

    const result = await caller().getAgentOwned({ agentId: 'agent-1', id: 'skill-1' });

    expect(result.title).toBe('周报生成');
    expect(result.name).toBe('weekly-report');
  });

  it('maps an unknown skill to NOT_FOUND', async () => {
    mocks.getAgentSkill.mockRejectedValue(new SkillRegistryError('NOT_FOUND', 'no skill'));

    await expect(
      caller().getAgentOwned({ agentId: 'agent-1', id: 'missing' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('agentSkills.listVersions', () => {
  it('lists the versions of a library skill with what people read', async () => {
    const version = { createdAt: updatedAt, origin: { kind: 'cli' }, skillId: 'skl_lib' };
    mocks.findLibrarySkill.mockResolvedValue({ id: 'skl_lib' });
    mocks.listVersions.mockResolvedValue([
      { ...version, id: 'v2', note: 'correct: fix the query', summary: null, version: 2 },
      { ...version, id: 'v1', note: 'internal', summary: 'First version', version: 1 },
    ]);

    await expect(caller().listVersions({ id: 'skl_lib' })).resolves.toEqual([
      {
        createdAt: updatedAt,
        id: 'v2',
        note: 'fix the query',
        origin: { kind: 'cli' },
        version: 2,
      },
      {
        createdAt: updatedAt,
        id: 'v1',
        note: 'First version',
        origin: { kind: 'cli' },
        version: 1,
      },
    ]);
  });

  it('answers NOT_FOUND for a skill the library read does not show, its history unread', async () => {
    mocks.findLibrarySkill.mockResolvedValue(undefined);

    await expect(caller().listVersions({ id: 'skl_hidden' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(mocks.listVersions).not.toHaveBeenCalled();
  });
});

describe('agentSkills.promoteAgentOwned', () => {
  it('promotes with the chosen visibility in a workspace', async () => {
    mocks.promoteAgentSkill.mockResolvedValue(ownedSkill);

    await expect(
      caller().promoteAgentOwned({ agentId: 'agent-1', id: 'skill-1', visibility: 'public' }),
    ).resolves.toEqual({
      id: 'skill-1',
      identifier: 'agent-skills:weekly-report',
      name: 'weekly-report',
    });
    expect(mocks.promoteAgentSkill).toHaveBeenCalledWith('agent-1', 'skill-1', 'public');
  });

  it('stores the skill private in personal mode', async () => {
    mocks.promoteAgentSkill.mockResolvedValue(ownedSkill);

    await caller({ workspaceId: null }).promoteAgentOwned({
      agentId: 'agent-1',
      id: 'skill-1',
      visibility: 'public',
    });
    expect(mocks.promoteAgentSkill).toHaveBeenCalledWith('agent-1', 'skill-1', 'private');
  });

  it('keeps workspace viewers out', async () => {
    await expect(
      caller({ workspaceRole: 'viewer' }).promoteAgentOwned({
        agentId: 'agent-1',
        id: 'skill-1',
        visibility: 'private',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.promoteAgentSkill).not.toHaveBeenCalled();
  });

  it('reports a library name clash as CONFLICT', async () => {
    mocks.promoteAgentSkill.mockRejectedValue(
      new SkillRegistryError('NAME_TAKEN', 'The library already has a skill named "x".'),
    );

    await expect(
      caller().promoteAgentOwned({ agentId: 'agent-1', id: 'skill-1', visibility: 'private' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it("refuses a member promoting another member's agent skill", async () => {
    const message = "Only the agent's creator or a workspace owner can change this agent's skills.";
    mocks.promoteAgentSkill.mockRejectedValue(new SkillRegistryError('FORBIDDEN', message));

    await expect(
      caller({ workspaceRole: 'member' }).promoteAgentOwned({
        agentId: 'agent-of-other-member',
        id: 'skill-1',
        visibility: 'private',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message });
  });

  it('maps a skill the agent does not own to NOT_FOUND', async () => {
    mocks.promoteAgentSkill.mockRejectedValue(new SkillRegistryError('NOT_FOUND', 'not owned'));

    await expect(
      caller().promoteAgentOwned({ agentId: 'agent-1', id: 'skill-2', visibility: 'private' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('agentSkills.moveToAgentOwned', () => {
  const input = { agentId: 'agent-1', id: 'skill-1' };
  const librarySkill = { id: 'skill-1', identifier: 'papercraft', name: 'papercraft' };

  it('moves a skill the member added themselves', async () => {
    mocks.findLibrarySkill.mockResolvedValue({ ...librarySkill, userId: 'user' });
    mocks.moveSkillToAgent.mockResolvedValue({
      ...librarySkill,
      identifier: 'agent-skills:papercraft',
    });

    await expect(caller().moveToAgentOwned(input)).resolves.toEqual({
      id: 'skill-1',
      identifier: 'agent-skills:papercraft',
      name: 'papercraft',
    });
    expect(mocks.moveSkillToAgent).toHaveBeenCalledWith('agent-1', 'skill-1');
  });

  it("refuses a member another member's skill, for the check and the move", async () => {
    mocks.findLibrarySkill.mockResolvedValue({ ...librarySkill, userId: 'someone-else' });

    await expect(caller().moveToAgentOwned(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller().checkMoveToAgentOwned(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(mocks.moveSkillToAgent).not.toHaveBeenCalled();
    expect(mocks.checkMoveToAgent).not.toHaveBeenCalled();
  });

  it('keeps workspace viewers out', async () => {
    await expect(caller({ workspaceRole: 'viewer' }).moveToAgentOwned(input)).rejects.toMatchObject(
      { code: 'FORBIDDEN' },
    );
    expect(mocks.moveSkillToAgent).not.toHaveBeenCalled();
  });

  it('answers NOT_FOUND for a skill the library does not have', async () => {
    mocks.findLibrarySkill.mockResolvedValue(undefined);

    await expect(caller().moveToAgentOwned(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each(['IN_USE', 'NAME_TAKEN'])('reports %s as CONFLICT', async (code) => {
    mocks.findLibrarySkill.mockResolvedValue({ ...librarySkill, userId: 'user' });
    mocks.moveSkillToAgent.mockRejectedValue(new SkillRegistryError(code, 'no'));

    await expect(caller().moveToAgentOwned(input)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('answers the check with the blocker, or null', async () => {
    mocks.findLibrarySkill.mockResolvedValue({ ...librarySkill, userId: 'user' });
    mocks.checkMoveToAgent.mockResolvedValueOnce({ agents: [], hidden: 1, kind: 'in-use' });
    await expect(caller().checkMoveToAgentOwned(input)).resolves.toMatchObject({ hidden: 1 });

    mocks.checkMoveToAgent.mockResolvedValueOnce(undefined);
    await expect(caller().checkMoveToAgentOwned(input)).resolves.toBeNull();
  });
});

describe('agentSkills.deleteAgentOwned', () => {
  it('deletes the skill through the registry', async () => {
    mocks.deleteAgentSkill.mockResolvedValue(ownedSkill);

    await expect(caller().deleteAgentOwned({ agentId: 'agent-1', id: 'skill-1' })).resolves.toEqual(
      { success: true },
    );
    expect(mocks.deleteAgentSkill).toHaveBeenCalledWith('agent-1', 'skill-1');
  });

  it('keeps workspace viewers out', async () => {
    await expect(
      caller({ workspaceRole: 'viewer' }).deleteAgentOwned({ agentId: 'agent-1', id: 'skill-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.deleteAgentSkill).not.toHaveBeenCalled();
  });

  it("refuses a member deleting another member's agent skill", async () => {
    mocks.deleteAgentSkill.mockRejectedValue(new SkillRegistryError('FORBIDDEN', 'not yours'));

    await expect(
      caller().deleteAgentOwned({ agentId: 'agent-of-other-member', id: 'skill-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('agentSkills.delete', () => {
  it('deletes an agent-owned skill the library reader cannot see', async () => {
    mocks.findLibrarySkill.mockResolvedValue(undefined);
    mocks.locateAgentSkill.mockResolvedValue({ agentId: 'agent-1', id: 'skill-1', name: 'x' });
    mocks.deleteAgentSkill.mockResolvedValue(ownedSkill);

    await expect(caller().delete({ id: 'skill-1' })).resolves.toEqual({ success: true });
    expect(mocks.deleteAgentSkill).toHaveBeenCalledWith('agent-1', 'skill-1');
    expect(mocks.deleteLibrarySkill).not.toHaveBeenCalled();
  });

  it('reports success: false when no skill has the id', async () => {
    mocks.findLibrarySkill.mockResolvedValue(undefined);
    mocks.locateAgentSkill.mockRejectedValue(new SkillRegistryError('NOT_FOUND', 'none'));

    await expect(caller().delete({ id: 'missing' })).resolves.toEqual({ success: false });
    expect(mocks.deleteAgentSkill).not.toHaveBeenCalled();
  });

  it("refuses an agent-owned skill of an agent the caller can't manage", async () => {
    mocks.findLibrarySkill.mockResolvedValue(undefined);
    mocks.locateAgentSkill.mockResolvedValue({ agentId: 'agent-2', id: 'skill-1', name: 'x' });
    mocks.deleteAgentSkill.mockRejectedValue(new SkillRegistryError('FORBIDDEN', 'not yours'));

    await expect(caller().delete({ id: 'skill-1' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('still deletes a library skill through the deletion repository', async () => {
    mocks.findLibrarySkill.mockResolvedValue({ id: 'lib-1', userId: 'user' });
    mocks.deleteLibrarySkill.mockResolvedValue({ droppedZips: [], success: true });

    await expect(caller().delete({ id: 'lib-1' })).resolves.toEqual({ success: true });
    expect(mocks.locateAgentSkill).not.toHaveBeenCalled();
  });
});
