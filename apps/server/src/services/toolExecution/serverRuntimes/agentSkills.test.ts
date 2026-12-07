// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { agentSkillsRuntime } from './agentSkills';

const { registry, SkillRegistryService } = vi.hoisted(() => {
  const registry = {
    createAgentSkill: vi.fn(),
    getAgentSkill: vi.fn(),
    listAgentSkills: vi.fn(),
    updateAgentSkill: vi.fn(),
  };
  return {
    registry,
    SkillRegistryService: vi.fn().mockImplementation(function () {
      return registry;
    }),
  };
});

vi.mock('@/server/services/skillRegistry', () => ({ SkillRegistryService }));

vi.mock('./resolveWorkspaceScope', () => ({
  resolveTaskWorkspaceId: vi.fn(async (_db, _taskId, workspaceId) => workspaceId),
}));

const skillRow = (overrides: Record<string, unknown> = {}) => ({
  content: '## Steps',
  description: 'Weekly report',
  id: 'skill-1',
  latestVersion: 1,
  name: 'weekly-report',
  resources: { 'scripts/collect.py': { fileHash: 'h', size: 8 } },
  ...overrides,
});

const createRuntime = (overrides: Record<string, unknown> = {}) =>
  agentSkillsRuntime.factory({
    serverDB: {} as never,
    toolManifestMap: {},
    userId: 'user-1',
    workspaceId: 'ws-1',
    ...overrides,
  });

describe('agentSkillsRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is registered under the tool identifier', () => {
    expect(agentSkillsRuntime.identifier).toBe('lobe-agent-skills');
  });

  it('requires a user and a database', () => {
    expect(() =>
      agentSkillsRuntime.factory({ toolManifestMap: {}, userId: 'user-1' } as never),
    ).toThrow('userId and serverDB are required');
  });

  it('refuses Agent Share visitor runs', () => {
    expect(() =>
      createRuntime({
        agentShareVisitor: { shareId: 'share-1', visitorUserId: 'visitor-1' },
        topicId: 'topic-1',
      }),
    ).toThrow('not available to Agent Share visitors');
  });

  it('creates through the registry in the run workspace, with the agent origin', async () => {
    registry.createAgentSkill.mockResolvedValue(skillRow());

    const result = await createRuntime().createSkill(
      {
        body: '## Steps',
        description: 'Weekly report',
        files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
        name: 'weekly-report',
      },
      { agentId: 'agent-1', operationId: 'op-1' },
    );

    expect(SkillRegistryService).toHaveBeenCalledWith({}, 'user-1', 'ws-1');
    expect(registry.createAgentSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      body: '## Steps',
      description: 'Weekly report',
      files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
      name: 'weekly-report',
      note: undefined,
      origin: { agentId: 'agent-1', kind: 'agent', operationId: 'op-1' },
    });
    expect(result.success).toBe(true);
    expect(result.state).toEqual({
      files: ['scripts/collect.py'],
      id: 'skill-1',
      name: 'weekly-report',
      version: 1,
    });
  });

  it('reads one skill with its files and versions', async () => {
    registry.getAgentSkill.mockResolvedValue({
      ...skillRow({ latestVersion: 2 }),
      files: [{ content: 'print(1)', path: 'scripts/collect.py' }],
      versions: [{ createdAt: new Date('2026-12-01T00:00:00Z'), note: 'v2', version: 2 }],
    });

    const result = await createRuntime().getSkill(
      { name: 'weekly-report' },
      { agentId: 'agent-1' },
    );

    expect(registry.getAgentSkill).toHaveBeenCalledWith(
      'agent-1',
      { id: undefined, name: 'weekly-report' },
      { includeFiles: true, includeVersions: true },
    );
    expect(result.state).toEqual({
      files: ['scripts/collect.py'],
      id: 'skill-1',
      name: 'weekly-report',
      version: 2,
      versions: [{ createdAt: '2026-12-01T00:00:00.000Z', note: 'v2', version: 2 }],
    });
    expect(result.content).toContain('print(1)');
  });

  it('lists the agent skills', async () => {
    registry.listAgentSkills.mockResolvedValue([skillRow({ latestVersion: 3 })]);

    const result = await createRuntime().listSkills({}, { agentId: 'agent-1' });

    expect(registry.listAgentSkills).toHaveBeenCalledWith('agent-1');
    expect(result.state).toEqual({
      skills: [{ description: 'Weekly report', id: 'skill-1', name: 'weekly-report', version: 3 }],
    });
  });

  it('updates by target with base version and file edits', async () => {
    registry.updateAgentSkill.mockResolvedValue(skillRow({ latestVersion: 4, resources: {} }));

    const result = await createRuntime().updateSkill(
      { baseVersion: 3, files: { remove: ['scripts/collect.py'] }, id: 'skill-1' },
      { agentId: 'agent-1' },
    );

    expect(registry.updateAgentSkill).toHaveBeenCalledWith({
      agentId: 'agent-1',
      baseVersion: 3,
      body: undefined,
      description: undefined,
      files: { remove: ['scripts/collect.py'] },
      note: undefined,
      origin: { agentId: 'agent-1', kind: 'agent' },
      target: { id: 'skill-1', name: undefined },
    });
    expect(result.state).toEqual({ files: [], id: 'skill-1', name: 'weekly-report', version: 4 });
  });

  it('passes registry error codes through to the tool result', async () => {
    registry.updateAgentSkill.mockRejectedValue(
      Object.assign(new Error('The skill changed since version 3'), { code: 'STALE' }),
    );

    const result = await createRuntime().updateSkill(
      { baseVersion: 3, body: 'new', name: 'weekly-report' },
      { agentId: 'agent-1' },
    );

    expect(result.success).toBe(false);
    expect(result.error).toEqual({ message: 'The skill changed since version 3', type: 'STALE' });
    expect(result.content).toContain('Call getSkill again');
  });
});
