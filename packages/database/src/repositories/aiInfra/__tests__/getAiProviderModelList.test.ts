import type { AiProviderModelListItem } from 'model-bank';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import type { LobeChatDatabase } from '../../../type';
import { AiInfraRepos } from '../index';

const userId = 'test-user-id';
const mockProviderConfigs = {
  openai: { enabled: true },
  anthropic: { enabled: false },
};

vi.mock('@lobechat/business-model-bank/model-config', async () => {
  const { LOBE_DEFAULT_MODEL_LIST } = await import('model-bank');
  return {
    loadModels: vi.fn().mockResolvedValue(LOBE_DEFAULT_MODEL_LIST),
  };
});

let serverDB: LobeChatDatabase;
let repo: AiInfraRepos;

beforeAll(async () => {
  serverDB = await getTestDB();
}, 30000);

beforeEach(() => {
  vi.clearAllMocks();
  repo = new AiInfraRepos(serverDB, userId, mockProviderConfigs);
});

describe('AiInfraRepos', () => {
  describe('getAiProviderModelList', () => {
    it('identifies workspace overrides separately from inherited catalog fields', async () => {
      const workspace = new AiInfraRepos(serverDB, userId, mockProviderConfigs, 'team');
      const models: AiProviderModelListItem[] = [
        { enabled: false, id: 'team-model', source: 'custom', type: 'chat' },
        { enabled: true, id: 'gpt-4', source: 'remote', type: 'chat' },
        {
          abilities: { vision: false },
          contextWindowTokens: 200_000,
          displayName: 'Shared Claude',
          enabled: true,
          id: 'claude-sonnet-4-6',
          settings: { extendParams: ['urlContext'], searchImpl: 'tool' },
          type: 'chat',
        },
      ];
      for (const target of [workspace, repo]) {
        vi.spyOn(target.aiModelModel, 'getModelListByProviderId').mockResolvedValue(models);
        vi.spyOn(target as any, 'fetchBuiltinModels').mockResolvedValue([
          { id: 'gpt-4', type: 'chat' },
          {
            abilities: { functionCall: true, vision: true },
            contextWindowTokens: 1_000_000,
            displayName: 'Claude',
            id: 'claude-sonnet-4-6',
            settings: {
              extendParams: ['disableContextCaching'],
              reasoningEffort: { levels: ['high'] },
            },
            type: 'chat',
          },
        ]);
      }

      const [custom, catalog, shared] = await workspace.getAiProviderModelList('anthropic');
      expect(custom.workspaceOverrides).toContain('displayName');
      expect(catalog).not.toHaveProperty('workspaceOverrides');
      expect(shared.workspaceOverrides).toStrictEqual([
        'abilities',
        'contextWindowTokens',
        'displayName',
        'extendParams',
      ]);
      expect(shared.workspaceAbilities).toEqual({ vision: false });
      const personal = await repo.getAiProviderModelList('anthropic');
      const unrelated = await workspace.getAiProviderModelList('azure');
      for (const model of [...personal, ...unrelated]) {
        expect(model).not.toHaveProperty('workspaceOverrides');
        expect(model).not.toHaveProperty('workspaceAbilities');
        expect(model).not.toHaveProperty('workspaceCache');
      }
    });

    it('marks conflicting workspace rows even when the visible model inherits every field', async () => {
      const team = new AiInfraRepos(serverDB, userId, mockProviderConfigs, 'team');
      const card = {
        contextWindowTokens: 1_000_000,
        enabled: true,
        id: 'claude-opus-5-6',
        type: 'chat',
      } as const;
      const stale = {
        ...card,
        contextWindowTokens: 200_000,
        isOwn: true,
        settings: { contextCachingTTL: '5m' as const },
      };
      const inherited = { enabled: true, id: card.id, type: card.type };
      vi.spyOn(team as any, 'fetchBuiltinModels').mockResolvedValue([card]);
      const rows = vi.spyOn(team.aiModelModel, 'getModelListByProviderId');
      rows
        .mockResolvedValueOnce([stale, inherited])
        .mockResolvedValueOnce([inherited, stale])
        .mockResolvedValueOnce([stale])
        .mockResolvedValueOnce([
          { ...inherited, isOwn: true },
          { ...stale, isOwn: false },
        ]);

      const [first] = await team.getAiProviderModelList('anthropic');
      expect(first.workspaceHasMultipleRows).toBe(true);
      expect(first.workspaceOverrides).toBeUndefined();
      expect(first.workspaceCache).toEqual({ contextCachingTTL: '5m', hasDefinition: true });
      expect(first.settings?.contextCachingTTL).toBeUndefined();
      expect(first).not.toHaveProperty('isOwn');
      const [second] = await team.getAiProviderModelList('anthropic');
      expect(second.workspaceHasMultipleRows).toBe(true);
      expect(second.workspaceOverrides).toEqual(['contextWindowTokens', 'contextCachingTTL']);
      expect(second.workspaceCache).toEqual(first.workspaceCache);
      expect(second).not.toHaveProperty('isOwn');
      const [single] = await team.getAiProviderModelList('anthropic');
      expect(single).not.toHaveProperty('workspaceHasMultipleRows');
      const [toggle] = await team.getAiProviderModelList('anthropic');
      expect(toggle.workspaceCache).toEqual({ hasDefinition: false });
      expect(toggle.settings?.contextCachingTTL).toBe('5m');
    });

    it.each(['custom', 'remote', 'builtin'] as const)(
      'recognizes a bare %s workspace row by source',
      async (source) => {
        const team = new AiInfraRepos(serverDB, userId, mockProviderConfigs, 'team');
        const card = { enabled: true, id: 'claude-opus-5-6', type: 'chat' } as const;
        vi.spyOn(team as any, 'fetchBuiltinModels').mockResolvedValue([card]);
        vi.spyOn(team.aiModelModel, 'getModelListByProviderId').mockResolvedValue([
          { ...card, isOwn: true, source },
          { ...card, displayName: 'Shared name', isOwn: false },
        ]);
        const [model] = await team.getAiProviderModelList('anthropic');

        expect(model.workspaceCache?.hasDefinition).toBe(source !== 'builtin');
        expect(model.displayName).toBe('Shared name');
      },
    );

    it('should merge builtin and user models', async () => {
      const providerId = 'openai';
      const mockUserModels = [
        { id: 'custom-gpt4', enabled: true, type: 'chat' },
      ] as AiProviderModelListItem[];
      const mockBuiltinModels = [{ id: 'gpt-4', enabled: true }];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(mockUserModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(mockBuiltinModels);

      const result = await repo.getAiProviderModelList(providerId);

      expect(result).toHaveLength(2);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'custom-gpt4' }),
          expect.objectContaining({ id: 'gpt-4' }),
        ]),
      );
    });

    it('should merge default and custom models', async () => {
      const mockCustomModels = [
        {
          displayName: 'Custom GPT-4',
          enabled: false,
          id: 'gpt-4',
          type: 'chat' as const,
        },
      ];

      const mockDefaultModels = [
        {
          displayName: 'GPT-4',
          enabled: true,
          id: 'gpt-4',
          type: 'chat' as const,
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(mockCustomModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(mockDefaultModels);

      const result = await repo.getAiProviderModelList('openai');

      expect(result).toContainEqual(
        expect.objectContaining({
          displayName: 'Custom GPT-4',
          enabled: false,
          id: 'gpt-4',
        }),
      );
    });

    it('should hide preference-only shells without a builtin card', async () => {
      const mockUserModels = [
        // Preference-only shell (e.g. left after clearRemoteModels demoted a
        // remote row with a saved reasoning preference): no identity at all
        {
          config: { chatConfig: { reasoningEffort: 'high' } },
          id: 'gone-remote-model',
          type: 'chat' as const,
        },
        // Preference row for a builtin model keeps merging onto its card
        {
          config: { chatConfig: { reasoningEffort: 'low' } },
          id: 'gpt-4',
          type: 'chat' as const,
        },
      ] as AiProviderModelListItem[];
      const mockBuiltinModels = [{ displayName: 'GPT-4', enabled: true, id: 'gpt-4' }];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(mockUserModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(mockBuiltinModels);

      const result = await repo.getAiProviderModelList('openai');

      expect(result.map((m) => m.id)).toEqual(['gpt-4']);
    });

    it('should use builtin models', async () => {
      const providerId = 'ai21';

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue([]);

      const result = await repo.getAiProviderModelList(providerId);

      expect(result).toHaveLength(2);
      expect(result).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'jamba-mini' }),
          expect.objectContaining({ id: 'jamba-large' }),
        ]),
      );
    });

    it('should return empty if not exist provider', async () => {
      const providerId = 'abc';

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue([]);

      const result = await repo.getAiProviderModelList(providerId);

      expect(result).toHaveLength(0);
    });

    it('should support offset/limit pagination', async () => {
      const providerId = 'openai';
      const userModels = Array.from({ length: 5 }).map((_, i) => ({
        enabled: i % 2 === 0,
        id: `u-${i + 1}`,
        type: 'chat',
      })) as AiProviderModelListItem[];

      const builtinModels = Array.from({ length: 5 }).map((_, i) => ({
        enabled: true,
        id: `b-${i + 1}`,
        type: 'chat',
      })) as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const all = await repo.getAiProviderModelList(providerId);
      const result = await repo.getAiProviderModelList(providerId, { limit: 3, offset: 2 });

      expect(result.map((i) => i.id)).toEqual(all.slice(2, 5).map((i) => i.id));
    });

    it('should filter hidden builtin models before applying pagination', async () => {
      const providerId = 'lobehub';
      const builtinModels = [
        { enabled: true, id: 'hidden-chat-model', type: 'chat', visible: false },
        { enabled: true, id: 'deepseek-v4-pro', type: 'chat' },
        { enabled: true, id: 'gpt-5.5', type: 'chat' },
      ] as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue([]);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId, { limit: 1, offset: 0 });

      expect(result.map((i) => i.id)).toEqual(['deepseek-v4-pro']);
    });

    it('should support enabled filter with pagination', async () => {
      const providerId = 'openai';

      const userModels = [
        { enabled: false, id: 'u-1', type: 'chat' },
        { enabled: true, id: 'u-2', type: 'chat' },
        { enabled: false, id: 'u-3', type: 'chat' },
      ] as AiProviderModelListItem[];

      const builtinModels = [
        { enabled: false, id: 'b-1', type: 'chat' },
        { enabled: true, id: 'b-2', type: 'chat' },
      ] as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId, {
        enabled: false,
        limit: 10,
        offset: 0,
      });

      expect(result.map((i) => i.id)).toEqual(['u-1', 'u-3', 'b-1']);
    });

    // New tests for getAiProviderModelList per the corrected behavior
    it('should allow search=true and add searchImpl=params when user enables it without providing settings (builtin has no search and no settings)', async () => {
      const providerId = 'openai';

      // User explicitly enables search in custom model, but provides no settings
      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true },
          // user never has settings
        } as any,
      ];

      // Builtin has no search and no settings
      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false },
          // no settings
        } as any,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged!.abilities).toMatchObject({ search: true });
      // when user enables search with no settings, default searchImpl should be 'params'
      expect(merged!.settings).toEqual({ searchImpl: 'params' });
    });

    it('should remove builtin search settings and disable search when user turns search off', async () => {
      const providerId = 'openai';

      // User explicitly disables search in custom model, and provides no settings
      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false },
          // user never has settings
        } as any,
      ];

      // Builtin has search with settings
      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true },
          settings: { searchImpl: 'tool' },
        } as any,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // User's choice takes precedence
      expect(merged!.abilities).toMatchObject({ search: false });
      // Builtin search settings should be removed since user turned search off
      expect(merged!.settings).toBeUndefined();
    });

    it('should set search=true and settings=params for custom provider when user enables search and builtin has no search/settings', async () => {
      const providerId = 'custom';

      // User list: model with search enabled, but no settings
      const userModels: AiProviderModelListItem[] = [
        {
          id: 'my-model',
          type: 'chat',
          enabled: true,
          abilities: { search: true },
          // user never has settings
        } as any,
      ];

      // Default list: same model without search and without settings
      const defaultModels: AiProviderModelListItem[] = [
        {
          id: 'my-model',
          type: 'chat',
          enabled: true,
          abilities: { search: false },
          // no settings
        } as any,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(defaultModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'my-model') as any;
      expect(merged).toBeDefined();
      expect(merged.abilities).toMatchObject({ search: true });
      // For custom provider, when user enables search with no builtin settings, default to 'params'
      expect(merged.settings).toEqual({ searchImpl: 'params' });
    });

    // Test scenario: user model abilities is empty (Empty) while the base model has search capability and settings
    it('should retain builtin abilities and settings when user model has no abilities (empty) and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {}, // Empty object, no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false }, // Use builtin abilities
          settings: { searchImpl: 'params', searchProvider: 'google' }, // builtin has settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // Use builtin abilities
      expect(merged?.abilities?.search).toEqual(false);
      // Retain builtin settings
      expect(merged?.settings).toBeUndefined();
    });

    it('should retain builtin abilities and settings when user model has no abilities (empty) and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {}, // Empty object, no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true }, // Use builtin abilities
          settings: { searchImpl: 'params', searchProvider: 'google' }, // builtin has settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // Use builtin abilities
      expect(merged?.abilities?.search).toEqual(true);
      // Retain builtin settings
      expect(merged?.settings).toEqual({ searchImpl: 'params', searchProvider: 'google' });
    });

    // Test scenario: user model has search disabled (abilities.search is undefined) while the base model has search capability and settings
    it('should retain builtin settings when user model has no abilities (empty) and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { vision: true }, // Enable vision ability, no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false }, // builtin abilities 会被 merge
          settings: { searchImpl: 'params', searchProvider: 'google' }, // builtin has settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // abilities.search will be merged as false, differs from getEnabledAiModel
      expect(merged?.abilities?.search).toEqual(false);
      // Remove builtin settings
      expect(merged?.settings).toBeUndefined();
    });

    it('should retain builtin settings when user model has no abilities (empty) and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { vision: true }, // Enable vision ability, no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true }, // builtin abilities will be merged
          settings: { searchImpl: 'params', searchProvider: 'google' }, // builtin has settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // abilities.search will be merged as true, differs from getEnabledAiModel
      expect(merged?.abilities?.search).toEqual(true);
      // Retain builtin settings
      expect(merged?.settings).toEqual({ searchImpl: 'params', searchProvider: 'google' });
    });

    // Test: user model has no abilities.search (undefined), retains builtin settings (mergeArrayById prefers user, falls back to builtin when absent)
    it('should retain builtin settings when user model has no abilities.search (undefined) and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {}, // no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {},
          settings: { searchImpl: 'params', searchProvider: 'google' }, // builtin 有
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities?.search).toBeUndefined();
      // Retain builtin settings
      expect(merged?.settings).toEqual({ searchImpl: 'params', searchProvider: 'google' });
    });

    it('should retain no settings when user model has no abilities.search (undefined) and builtin has no settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {}, // no search
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          // no settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities?.search).toBeUndefined();
      // no settings
      expect(merged?.settings).toBeUndefined();
    });

    // Test: user model has abilities.search: true
    it('should inject defaults when user has search: true, no existing settings (builtin none)', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true }, // user-enabled
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          // no settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities).toEqual({ search: true });
      // Inject defaults
      expect(merged?.settings).toEqual({ searchImpl: 'params' });
    });

    it('should retain existing settings when user has search: true and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: true },
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          settings: { searchImpl: 'tool' },
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities).toEqual({ search: true });
      // Use builtin settings
      expect(merged?.settings).toEqual({ searchImpl: 'tool' });
    });

    // Test: user model has abilities.search: false
    it('should remove settings when user has search: false and builtin has settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false }, // user-disabled
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          settings: { searchImpl: 'tool', extendParams: [] },
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities).toEqual({ search: false });
      // Remove search-related settings, retain others
      expect(merged?.settings).toEqual({ extendParams: [] });
    });

    it('should keep no settings when user has search: false and no existing settings', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { search: false },
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          // no settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      expect(merged?.abilities).toEqual({ search: false });
      // no settings
      expect(merged?.settings).toBeUndefined();
    });

    it('should prefer user settings over builtin settings in getAiProviderModelList', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: {},
          settings: { searchImpl: 'params', searchProvider: 'user-provider' },
        } as any,
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          settings: { searchImpl: 'tool', searchProvider: 'builtin-provider' },
        } as any,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // Should use user settings
      expect(merged?.settings).toEqual({ searchImpl: 'params', searchProvider: 'user-provider' });
    });

    it('should use builtin settings when user has no settings in getAiProviderModelList', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { vision: true },
          // user has not set settings
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          settings: { searchImpl: 'tool', searchProvider: 'google' },
        } as any,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // Should use builtin settings
      expect(merged?.settings).toEqual({ searchImpl: 'tool', searchProvider: 'google' });
    });

    it('should have no settings when both user and builtin have no settings in getAiProviderModelList', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          abilities: { vision: true },
          // user has not set settings
        },
      ];

      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'gpt-4',
          type: 'chat',
          enabled: true,
          // builtin also has no settings
        },
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'gpt-4');
      expect(merged).toBeDefined();
      // no settings
      expect(merged?.settings).toBeUndefined();
    });

    it('should preserve builtin model type when DB record has wrong type (e.g. video model stored as chat)', async () => {
      const providerId = 'openai';

      // DB record from remote fetch incorrectly defaulted to 'chat'
      const userModels: AiProviderModelListItem[] = [
        {
          id: 'sora-2',
          type: 'chat',
          enabled: true,
        },
      ];

      // Builtin correctly defines it as 'video'
      const builtinModels: AiProviderModelListItem[] = [
        {
          id: 'sora-2',
          type: 'video',
          enabled: true,
        } as AiProviderModelListItem,
      ];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const merged = result.find((m) => m.id === 'sora-2');
      expect(merged).toBeDefined();
      expect(merged!.type).toBe('video');
    });

    it('should preserve builtin type for all model types (image, embedding, tts, stt)', async () => {
      const providerId = 'openai';

      // DB records all incorrectly stored as 'chat'
      const userModels: AiProviderModelListItem[] = [
        { id: 'dall-e-3', type: 'chat', enabled: true },
        { id: 'text-embedding-3-small', type: 'chat', enabled: true },
        { id: 'tts-1', type: 'chat', enabled: true },
        { id: 'whisper-1', type: 'chat', enabled: true },
      ] as AiProviderModelListItem[];

      const builtinModels: AiProviderModelListItem[] = [
        { id: 'dall-e-3', type: 'image', enabled: true },
        { id: 'text-embedding-3-small', type: 'embedding', enabled: true },
        { id: 'tts-1', type: 'tts', enabled: true },
        { id: 'whisper-1', type: 'asr', enabled: true },
      ] as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      expect(result.find((m) => m.id === 'dall-e-3')!.type).toBe('image');
      expect(result.find((m) => m.id === 'text-embedding-3-small')!.type).toBe('embedding');
      expect(result.find((m) => m.id === 'tts-1')!.type).toBe('tts');
      expect(result.find((m) => m.id === 'whisper-1')!.type).toBe('asr');
    });

    it('should keep user type for custom models not in builtin list', async () => {
      const providerId = 'openai';

      const userModels: AiProviderModelListItem[] = [
        { id: 'my-custom-model', type: 'chat', enabled: true },
      ] as AiProviderModelListItem[];

      // Builtin list does not contain this model
      const builtinModels: AiProviderModelListItem[] = [
        { id: 'gpt-4', type: 'chat', enabled: true },
      ] as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      const custom = result.find((m) => m.id === 'my-custom-model');
      expect(custom).toBeDefined();
      expect(custom!.type).toBe('chat');
    });

    it('should normalize the legacy `stt` type to `asr` for custom models on read', async () => {
      const providerId = 'openai';

      // A custom model not in the builtin list, still stored with the old `stt`
      // value in the DB (no bulk migration). It should read back as `asr`.
      const userModels: AiProviderModelListItem[] = [
        { id: 'my-custom-transcribe', type: 'stt', enabled: true },
      ] as unknown as AiProviderModelListItem[];

      const builtinModels: AiProviderModelListItem[] = [
        { id: 'gpt-4', type: 'chat', enabled: true },
      ] as AiProviderModelListItem[];

      vi.spyOn(repo.aiModelModel, 'getModelListByProviderId').mockResolvedValue(userModels);
      vi.spyOn(repo as any, 'fetchBuiltinModels').mockResolvedValue(builtinModels);

      const result = await repo.getAiProviderModelList(providerId);

      expect(result.find((m) => m.id === 'my-custom-transcribe')!.type).toBe('asr');
    });
  });
});
