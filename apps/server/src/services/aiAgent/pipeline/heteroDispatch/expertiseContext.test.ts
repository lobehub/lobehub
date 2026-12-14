import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildHeteroExpertiseContext } from './expertiseContext';

const mocks = vi.hoisted(() => ({
  ExpertiseModel: vi.fn(),
  getUserPreference: vi.fn(),
  listDomainsForAgent: vi.fn(),
  listLessons: vi.fn(),
  UserModel: vi.fn(),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: mocks.UserModel,
}));

vi.mock('@/database/models/expertise', () => ({
  ExpertiseModel: mocks.ExpertiseModel,
}));

const deps = { db: {} as any, userId: 'user-1', workspaceId: 'ws-1' };

const domain = {
  canonEntries: [],
  domainFilter: 'Release notes for end users',
  flow: [],
  id: 'epd_1',
  outOfScope: null,
  slug: 'release-notes',
  title: 'Release notes',
};

const lesson = {
  code: 'P-01',
  id: 'lesson-1',
  layer: null,
  polarity: 'rule' as const,
  sections: [{ body: 'Lead with what changed for the user.', key: 'rule' as const }],
  title: 'Lead with the user-visible change',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.UserModel.mockImplementation(function () {
    return { getUserPreference: mocks.getUserPreference };
  });
  mocks.ExpertiseModel.mockImplementation(function () {
    return { listDomainsForAgent: mocks.listDomainsForAgent, listLessons: mocks.listLessons };
  });
  mocks.getUserPreference.mockResolvedValue({ lab: { enableSelfLearning: true } });
  mocks.listDomainsForAgent.mockResolvedValue([{ domain }]);
  mocks.listLessons.mockResolvedValue([lesson]);
});

describe('buildHeteroExpertiseContext', () => {
  it('renders the agent’s mounted expertise when Self-evolving is on', async () => {
    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' });

    expect(mocks.ExpertiseModel).toHaveBeenCalledWith(deps.db, 'user-1', 'ws-1');
    expect(mocks.listDomainsForAgent).toHaveBeenCalledWith('agt-1');
    expect(mocks.listLessons).toHaveBeenCalledWith('epd_1');
    expect(context).toContain('<expertise>');
    expect(context).toContain('<domain id="release-notes" name="Release notes">');
    expect(context).toContain('P-01');
    expect(context).toContain('Lead with what changed for the user.');
  });

  it('injects nothing while Self-evolving is off', async () => {
    mocks.getUserPreference.mockResolvedValue({ lab: {} });

    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' });

    expect(context).toBeUndefined();
    expect(mocks.listDomainsForAgent).not.toHaveBeenCalled();
  });

  it('injects nothing when the agent has no expertise mounted', async () => {
    mocks.listDomainsForAgent.mockResolvedValue([]);

    await expect(
      buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' }),
    ).resolves.toBeUndefined();
  });

  it('leaves an eval attempt without the owner’s learned expertise', async () => {
    const context = await buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'eval' });

    expect(context).toBeUndefined();
    expect(mocks.getUserPreference).not.toHaveBeenCalled();
  });

  it('gives a share visitor the expertise only when the share allows reading memory', async () => {
    const denied = await buildHeteroExpertiseContext(deps, {
      agentId: 'agt-1',
      shareGate: { shareConfig: { allowReadMemory: false } as any },
      trigger: 'chat',
    });
    const allowed = await buildHeteroExpertiseContext(deps, {
      agentId: 'agt-1',
      shareGate: { shareConfig: { allowReadMemory: true } as any },
      trigger: 'chat',
    });

    expect(denied).toBeUndefined();
    expect(allowed).toContain('<expertise>');
  });

  it('leaves the turn without the block when a read fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listLessons.mockRejectedValue(new Error('db down'));

    await expect(
      buildHeteroExpertiseContext(deps, { agentId: 'agt-1', trigger: 'chat' }),
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
