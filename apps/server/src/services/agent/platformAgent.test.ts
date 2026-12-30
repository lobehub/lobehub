// @vitest-environment node
import type { PlatformAgentDefinition } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getPlatformAgentDefinition, listPlatformAgents } from '@/business/server/platformAgents';
import { AgentModel } from '@/database/models/agent';
import { UserModel } from '@/database/models/user';

import { AgentService } from './index';
import {
  applyPlatformAgentIdentityOverlay,
  applyPlatformAgentOverlay,
  overlayPlatformAgentDefinition,
  resolvePlatformAgentSkillIds,
  stripPlatformAgentLockedFields,
} from './platformAgent';

vi.mock('@/business/server/platformAgents', () => ({
  getPlatformAgentDefinition: vi.fn(),
  listPlatformAgents: vi.fn(),
}));
vi.mock('@lobechat/builtin-skills', () => ({
  builtinSkills: [{ identifier: 'builtin-skill' }],
}));
vi.mock('@/business/agent-share', () => ({ AGENT_SHARE_ALLOWED_PROVIDERS: undefined }));
vi.mock('@/business/server/agentDefaults', () => ({
  getPersonalAgentDefaults: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/business/server/workspaceAgentDefaults', () => ({
  getWorkspaceAgentDefaults: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/server/globalConfig', () => ({
  getServerDefaultAgentConfig: vi.fn(() => ({})),
}));
vi.mock('@/database/models/agent', () => ({ AgentModel: vi.fn() }));
vi.mock('@/database/models/user', () => ({ UserModel: vi.fn() }));
vi.mock('@/database/models/resourcePermission', () => ({
  ResourcePermissionModel: vi.fn(function () {
    return { setAccessLevel: vi.fn() };
  }),
}));
vi.mock('@/envs/redis', () => ({ getRedisConfig: vi.fn(() => ({ enabled: false })) }));

const definition: PlatformAgentDefinition = {
  avatar: '🧭',
  backgroundColor: '#123456',
  description: 'Platform description',
  model: 'platform-model',
  openingMessage: 'Hi there',
  openingQuestions: ['What can you do?'],
  plugins: ['lobe-web-browsing'],
  provider: 'platform-provider',
  skills: ['builtin-skill', 'platform-skill'],
  systemRole: 'Platform system role',
  tags: ['support'],
  title: 'Platform Agent',
};

const row = {
  avatar: '🤖',
  description: 'Row description',
  editorData: { root: {} },
  id: 'agt-1',
  model: null as string | null,
  plugins: ['user-plugin'],
  provider: null as string | null,
  slug: 'platform:advisor',
  systemRole: 'Stale system role',
  title: 'Row title',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPlatformAgentDefinition).mockResolvedValue(definition);
  (UserModel as any).mockImplementation(function () {
    return { getUserSettingsDefaultAgentConfig: vi.fn().mockResolvedValue({}) };
  });
});

describe('overlayPlatformAgentDefinition', () => {
  it('replaces identity, system role, tools and opening messages', () => {
    const result = overlayPlatformAgentDefinition(row, definition);

    expect(result).toMatchObject({
      avatar: '🧭',
      backgroundColor: '#123456',
      description: 'Platform description',
      editorData: null,
      id: 'agt-1',
      openingMessage: 'Hi there',
      openingQuestions: ['What can you do?'],
      systemRole: 'Platform system role',
      tags: ['support'],
      title: 'Platform Agent',
    });
    // Builtin tools pinned, builtin skills turned on; platform skills are not plugins.
    expect(result.plugins).toEqual([
      'lobe-web-browsing',
      { identifier: 'builtin-skill', mode: 'auto' },
    ]);
  });

  it('uses the default model and provider only when the row has none', () => {
    expect(overlayPlatformAgentDefinition(row, definition)).toMatchObject({
      model: 'platform-model',
      provider: 'platform-provider',
    });
    expect(
      overlayPlatformAgentDefinition(
        { ...row, model: 'mine', provider: 'my-provider' },
        definition,
      ),
    ).toMatchObject({ model: 'mine', provider: 'my-provider' });
  });

  it('keeps the row as it is without a definition', () => {
    expect(overlayPlatformAgentDefinition(row, undefined)).toBe(row);
  });
});

describe('applyPlatformAgentOverlay', () => {
  it('does not look up an ordinary agent', async () => {
    const plain = { ...row, slug: 'my-agent' };
    expect(await applyPlatformAgentOverlay(plain)).toBe(plain);
    expect(getPlatformAgentDefinition).not.toHaveBeenCalled();
  });

  it('falls back to the row when the definition is gone or the lookup fails', async () => {
    vi.mocked(getPlatformAgentDefinition).mockResolvedValueOnce(undefined);
    expect(await applyPlatformAgentOverlay(row)).toBe(row);

    vi.mocked(getPlatformAgentDefinition).mockRejectedValueOnce(new Error('down'));
    expect(await applyPlatformAgentOverlay(row)).toBe(row);
  });

  it('resolves the definition by the id in the slug', async () => {
    await applyPlatformAgentOverlay(row);
    expect(getPlatformAgentDefinition).toHaveBeenCalledWith('advisor');
  });
});

describe('applyPlatformAgentIdentityOverlay', () => {
  it('overlays identity on platform rows only, one lookup per agent', async () => {
    const plain = { avatar: 'a', slug: 'x', title: 'Mine' };
    const result = await applyPlatformAgentIdentityOverlay([row, { ...row, id: 'agt-2' }, plain]);

    expect(result[0]).toMatchObject({ avatar: '🧭', title: 'Platform Agent' });
    expect(result[1]).toMatchObject({ avatar: '🧭', title: 'Platform Agent' });
    expect(result[2]).toBe(plain);
    expect(getPlatformAgentDefinition).toHaveBeenCalledTimes(1);
  });
});

describe('resolvePlatformAgentSkillIds', () => {
  it('returns the definition skills for a platform agent, none otherwise', async () => {
    expect(await resolvePlatformAgentSkillIds('platform:advisor')).toEqual([
      'builtin-skill',
      'platform-skill',
    ]);
    expect(await resolvePlatformAgentSkillIds('my-agent')).toEqual([]);
    expect(await resolvePlatformAgentSkillIds(undefined)).toEqual([]);
  });
});

describe('stripPlatformAgentLockedFields', () => {
  it('keeps only user-overridable fields', () => {
    expect(
      stripPlatformAgentLockedFields({
        chatConfig: { historyCount: 3 },
        editorData: {},
        model: 'm',
        plugins: ['x'],
        provider: 'p',
        systemRole: 'hijack',
        title: 'renamed',
      }),
    ).toEqual({ chatConfig: { historyCount: 3 }, model: 'm', provider: 'p' });
  });
});

describe('AgentService with platform agents', () => {
  const mockModel = (overrides: Record<string, unknown> = {}) => {
    const model = {
      createPlatformAgent: vi.fn(),
      duplicate: vi.fn().mockResolvedValue({ agentId: 'agt-copy' }),
      getAgentConfig: vi.fn().mockResolvedValue(row),
      getAgentConfigById: vi.fn().mockResolvedValue(row),
      getSlugAndModelById: vi
        .fn()
        .mockResolvedValue({ model: null, provider: null, slug: 'platform:advisor' }),
      resolveIdBySlug: vi.fn().mockResolvedValue(null),
      updateConfig: vi.fn(),
      ...overrides,
    };
    (AgentModel as any).mockImplementation(function () {
      return model;
    });
    return model;
  };

  it('overlays the definition on getAgentConfig and getAgentConfigById', async () => {
    mockModel();
    const service = new AgentService({} as any, 'user-1');

    for (const config of [
      await service.getAgentConfig('platform:advisor'),
      await service.getAgentConfigById('agt-1'),
    ]) {
      expect(config).toMatchObject({
        model: 'platform-model',
        provider: 'platform-provider',
        systemRole: 'Platform system role',
        title: 'Platform Agent',
      });
    }
  });

  it('still loads a platform agent whose definition is gone, with its row values', async () => {
    mockModel();
    vi.mocked(getPlatformAgentDefinition).mockResolvedValue(undefined);
    const service = new AgentService({} as any, 'user-1');

    expect(await service.getAgentConfigById('agt-1')).toMatchObject({
      systemRole: 'Stale system role',
      title: 'Row title',
    });
  });

  it('lists the platform agents the deployment offers', async () => {
    mockModel();
    vi.mocked(listPlatformAgents).mockResolvedValue([
      { avatar: '🧭', description: 'd', id: 'advisor', title: 'Advisor' },
    ]);

    expect(await new AgentService({} as any, 'user-1').listPlatformAgents()).toHaveLength(1);
  });

  describe('addPlatformAgent', () => {
    it('creates the row with slug platform:<id> and a snapshot of the identity', async () => {
      const model = mockModel({
        createPlatformAgent: vi.fn().mockResolvedValue({ id: 'agt-new', visibility: 'public' }),
      });
      const service = new AgentService({} as any, 'user-1');

      expect(await service.addPlatformAgent('advisor')).toEqual({
        agentId: 'agt-new',
        created: true,
      });
      expect(model.createPlatformAgent).toHaveBeenCalledWith(
        'platform:advisor',
        expect.objectContaining({ systemRole: 'Platform system role', title: 'Platform Agent' }),
      );
      // Model and provider stay unset so later definition defaults still apply.
      const values = model.createPlatformAgent.mock.calls[0][1];
      expect(values).not.toHaveProperty('model');
      expect(values).not.toHaveProperty('provider');
    });

    it('returns the existing agent instead of adding a second one', async () => {
      const model = mockModel({ resolveIdBySlug: vi.fn().mockResolvedValue('agt-existing') });
      const service = new AgentService({} as any, 'user-1');

      expect(await service.addPlatformAgent('advisor')).toEqual({
        agentId: 'agt-existing',
        created: false,
      });
      expect(model.createPlatformAgent).not.toHaveBeenCalled();
    });

    it('returns the winner of a concurrent add', async () => {
      const model = mockModel({
        createPlatformAgent: vi.fn().mockResolvedValue(null),
        resolveIdBySlug: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('agt-raced'),
      });
      const service = new AgentService({} as any, 'user-1');

      expect(await service.addPlatformAgent('advisor')).toEqual({
        agentId: 'agt-raced',
        created: false,
      });
      expect(model.createPlatformAgent).toHaveBeenCalledTimes(1);
    });

    it('rejects an agent the deployment does not offer', async () => {
      mockModel();
      vi.mocked(getPlatformAgentDefinition).mockResolvedValue(undefined);

      await expect(
        new AgentService({} as any, 'user-1').addPlatformAgent('missing'),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });
  });

  describe('updateAgentConfig', () => {
    it('ignores locked fields on a platform agent but keeps model and chat config', async () => {
      const model = mockModel();
      const service = new AgentService({} as any, 'user-1');

      await service.updateAgentConfig('agt-1', {
        chatConfig: { historyCount: 4 },
        model: 'mine',
        plugins: ['evil'],
        systemRole: 'hijack',
        title: 'renamed',
      } as any);

      expect(model.updateConfig).toHaveBeenCalledWith(
        'agt-1',
        { chatConfig: { historyCount: 4 }, model: 'mine' },
        undefined,
      );
    });

    it('writes every field of an ordinary agent', async () => {
      const model = mockModel({
        getSlugAndModelById: vi.fn().mockResolvedValue({ slug: 'mine' }),
      });
      const service = new AgentService({} as any, 'user-1');

      await service.updateAgentConfig('agt-1', { systemRole: 'mine', title: 'Mine' } as any);

      expect(model.updateConfig).toHaveBeenCalledWith(
        'agt-1',
        { editorData: null, systemRole: 'mine', title: 'Mine' },
        undefined,
      );
    });

    it('does not look up the slug when no locked field is written', async () => {
      const model = mockModel();
      await new AgentService({} as any, 'user-1').updateAgentConfig('agt-1', {
        chatConfig: { historyCount: 2 },
      } as any);

      expect(model.getSlugAndModelById).not.toHaveBeenCalled();
    });
  });

  describe('duplicateAgent', () => {
    it('copies a platform agent as an ordinary agent from its resolved config', async () => {
      const model = mockModel({
        getSlugAndModelById: vi
          .fn()
          .mockResolvedValue({ model: 'mine', provider: null, slug: 'platform:advisor' }),
      });
      const service = new AgentService({} as any, 'user-1');

      expect(await service.duplicateAgent('agt-1')).toEqual({ agentId: 'agt-copy' });
      const [, , overrides] = model.duplicate.mock.calls[0];
      expect(overrides).toMatchObject({
        model: 'mine',
        provider: 'platform-provider',
        systemRole: 'Platform system role',
        title: 'Platform Agent (Copy)',
      });
      expect(overrides).not.toHaveProperty('slug');
    });

    it('duplicates an ordinary agent as before', async () => {
      const model = mockModel({
        getSlugAndModelById: vi.fn().mockResolvedValue({ slug: 'mine' }),
      });

      await new AgentService({} as any, 'user-1').duplicateAgent('agt-1', 'Copy');
      expect(model.duplicate).toHaveBeenCalledWith('agt-1', 'Copy', undefined, undefined);
    });
  });
});
