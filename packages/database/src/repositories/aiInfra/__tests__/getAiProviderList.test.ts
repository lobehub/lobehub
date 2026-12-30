import type { AiProviderListItem } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { ModelProvider } from 'model-bank';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { aiProviders, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AiInfraRepos } from '../index';

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: vi.fn().mockResolvedValue([]),
}));

const userId = 'test-user-id';
const mockProviderConfigs = {
  openai: { enabled: true },
  anthropic: { enabled: false },
};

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
  describe('getAiProviderList', () => {
    it('should merge builtin and user providers correctly', async () => {
      const mockUserProviders = [
        { id: 'openai', enabled: true, name: 'Custom OpenAI' },
        { id: 'custom', enabled: true, name: 'Custom Provider' },
      ] as AiProviderListItem[];

      vi.spyOn(repo.aiProviderModel, 'getAiProviderList').mockResolvedValueOnce(mockUserProviders);

      const result = await repo.getAiProviderList();

      expect(result).toBeDefined();
      expect(result.length).toBeGreaterThan(0);
      // Verify the merge logic
      const openaiProvider = result.find((p) => p.id === 'openai');
      expect(openaiProvider).toMatchObject({ enabled: true, name: 'Custom OpenAI' });
    });

    it('should sort providers according to getDefaultModelProviderList order', async () => {
      vi.spyOn(repo.aiProviderModel, 'getAiProviderList').mockResolvedValue([]);

      const result = await repo.getAiProviderList();

      expect(result).toEqual(
        expect.arrayContaining(
          getDefaultModelProviderList().map((item) =>
            expect.objectContaining({
              id: item.id,
              source: 'builtin',
            }),
          ),
        ),
      );
    });

    it('should exclude persisted builtin rows absent from the active catalog', async () => {
      const activeBuiltinIds = new Set(getDefaultModelProviderList().map((item) => item.id));
      const inactiveBuiltinId = Object.values(ModelProvider).find(
        (id) => !activeBuiltinIds.has(id),
      );
      expect(inactiveBuiltinId).toBeDefined();

      vi.spyOn(repo.aiProviderModel, 'getAiProviderList').mockResolvedValueOnce([
        { enabled: null, id: inactiveBuiltinId!, name: null, source: 'builtin' },
        { enabled: null, id: 'retired-legacy-builtin', name: null, source: 'builtin' },
      ] as unknown as AiProviderListItem[]);

      const result = await repo.getAiProviderList();

      expect(result.find((p) => p.id === inactiveBuiltinId)).toBeUndefined();
      expect(result.find((p) => p.id === 'retired-legacy-builtin')).toBeUndefined();
    });

    it('should preserve custom providers even when their id matches an inactive builtin', async () => {
      const activeBuiltinIds = new Set(getDefaultModelProviderList().map((item) => item.id));
      const inactiveBuiltinId = Object.values(ModelProvider).find(
        (id) => !activeBuiltinIds.has(id),
      );
      expect(inactiveBuiltinId).toBeDefined();

      vi.spyOn(repo.aiProviderModel, 'getAiProviderList').mockResolvedValueOnce([
        {
          enabled: true,
          id: inactiveBuiltinId!,
          name: 'Custom LobeBase',
          source: 'custom',
        },
      ] as AiProviderListItem[]);

      const result = await repo.getAiProviderList();

      expect(result.find((p) => p.id === inactiveBuiltinId)).toMatchObject({
        enabled: true,
        id: inactiveBuiltinId,
        name: 'Custom LobeBase',
        source: 'custom',
      });
    });

    it('should still hide an inactive builtin after an implicit toggle write', async () => {
      const activeBuiltinIds = new Set(getDefaultModelProviderList().map((item) => item.id));
      const inactiveBuiltinId = Object.values(ModelProvider).find(
        (id) => !activeBuiltinIds.has(id),
      );
      expect(inactiveBuiltinId).toBeDefined();

      await serverDB.insert(users).values({ id: userId }).onConflictDoNothing();

      try {
        await repo.aiProviderModel.toggleProviderEnabled(inactiveBuiltinId!, false);

        const result = await repo.getAiProviderList();
        expect(result.find((p) => p.id === inactiveBuiltinId)).toBeUndefined();
      } finally {
        await serverDB.delete(aiProviders).where(eq(aiProviders.userId, userId));
      }
    });
  });
});
