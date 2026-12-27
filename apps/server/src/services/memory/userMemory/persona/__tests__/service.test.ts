// @vitest-environment node
import { type LobeChatDatabase } from '@lobechat/database';
import {
  documentHistories,
  documents,
  userMemories,
  userPersonaDocuments,
  users,
  userSettings,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserPersonaModel } from '@/database/models/userMemory/persona';
import type * as AiInfraReposModule from '@/database/repositories/aiInfra';
import { getAutoMemoryRuntime } from '@/server/services/memory/userMemory/auto/runtime';
import { resolveRuntimeAgentConfig } from '@/server/services/memory/userMemory/extract';

import { PersonaDocumentService } from '../document';
import {
  AUTO_PERSONA_UPDATE_INTERVAL_MS,
  evaluateAutoPersonaEligibility,
  UserPersonaService,
} from '../service';

// Use vi.hoisted to ensure mocks are available when vi.mock factory runs
const aiInfraMocks = vi.hoisted(() => ({
  getAiProviderRuntimeState: vi.fn(),
  tryMatchingModelFrom: vi.fn(),
  tryMatchingProviderFrom: vi.fn(),
}));

vi.mock('@/database/repositories/aiInfra', () => {
  const AiInfraRepos = vi.fn().mockImplementation(function () {
    return {
      getAiProviderRuntimeState: aiInfraMocks.getAiProviderRuntimeState,
    };
  }) as unknown as typeof AiInfraReposModule.AiInfraRepos;

  (AiInfraRepos as any).tryMatchingModelFrom = aiInfraMocks.tryMatchingModelFrom;
  (AiInfraRepos as any).tryMatchingProviderFrom = aiInfraMocks.tryMatchingProviderFrom;

  return { AiInfraRepos };
});

vi.mock('@/server/globalConfig/parseMemoryExtractionConfig', () => ({
  parseMemoryExtractionConfig: () => ({
    agentLayerExtractor: {
      apiKey: 'test-key',
      baseURL: 'https://example.com',
      language: 'English',
      layers: { context: 'gpt-mock' },
      model: 'gpt-mock',
      provider: 'openai',
    },
    agentLayerExtractorPreferredModels: ['gpt-mock'],
    agentLayerExtractorPreferredProviders: ['openai'],
    agentPersonaWriter: {
      apiKey: 'test-key',
      baseURL: 'https://example.com',
      language: 'English',
      model: 'gpt-mock',
      provider: 'openai',
    },
    agentPersonaWriterPreferredModels: ['gpt-mock'],
    agentPersonaWriterPreferredProviders: ['openai'],
  }),
}));

vi.mock('@/server/modules/KeyVaultsEncrypt', () => ({
  KeyVaultsGateKeeper: { getUserKeyVaults: vi.fn() },
}));

const structuredResult = {
  diff: '- updated',
  memoryIds: ['mem-1'],
  persona: '# Persona',
  reasoning: 'reason',
  sourceIds: ['src-1'],
  summary: 'summary',
};

const toolCall = vi.fn().mockResolvedValue(structuredResult);

vi.mock('@lobechat/memory-user-memory', () => ({
  UserPersonaExtractor: vi.fn().mockImplementation(function () {
    return {
      toolCall,
    };
  }),
}));

vi.mock('@/server/services/memory/userMemory/extract', () => ({
  resolveRuntimeAgentConfig: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/server/services/memory/userMemory/auto/runtime', () => ({
  getAutoMemoryRuntime: vi.fn().mockResolvedValue({
    billing: { chargeToPlatform: true },
    model: 'locked-auto-model',
    runtime: {},
  }),
}));

let db: LobeChatDatabase;
const userId = 'user-persona-service';

beforeEach(async () => {
  toolCall.mockClear();
  aiInfraMocks.getAiProviderRuntimeState.mockReset();
  aiInfraMocks.tryMatchingModelFrom.mockReset();
  aiInfraMocks.tryMatchingProviderFrom.mockReset();
  aiInfraMocks.tryMatchingModelFrom.mockResolvedValue('openai');
  aiInfraMocks.tryMatchingProviderFrom.mockResolvedValue('openai');
  aiInfraMocks.getAiProviderRuntimeState.mockResolvedValue({
    enabledAiModels: [
      { abilities: {}, enabled: true, id: 'gpt-mock', providerId: 'openai', type: 'chat' },
    ],
    enabledAiProviders: [],
    enabledChatAiProviders: [],
    enabledImageAiProviders: [],
    enabledVideoAiProviders: [],
    runtimeConfig: {
      openai: { keyVaults: { apiKey: 'vault-key', baseURL: 'https://vault.example.com' } },
    },
  });
  db = await getTestDB();

  await db.delete(users);
  await db.insert(users).values({ id: userId });
});

describe('UserPersonaService', () => {
  it('composes and persists persona via agent', async () => {
    const service = new UserPersonaService(db);
    const result = await service.composeWriting({
      personaNotes: '- note',
      recentEvents: '- event',
      retrievedMemories: '- mem',
      userId,
      username: 'User',
    });

    expect(toolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        language: 'English',
        username: 'User',
      }),
    );
    expect(result.document.persona).toBe('# Persona');

    const model = new UserPersonaModel(db, userId);
    const latest = await model.getLatestPersonaDocument();
    expect(latest?.version).toBe(1);
  });

  it('passes existing persona baseline on subsequent runs', async () => {
    const service = new UserPersonaService(db);
    await service.composeWriting({ userId, username: 'User' });
    await service.composeWriting({ userId, username: 'User' });

    expect(toolCall).toHaveBeenLastCalledWith(
      expect.objectContaining({
        existingPersona: '# Persona',
      }),
    );
  });

  it('drops fallback credentials when persona writer provider is overridden', async () => {
    await db.insert(userSettings).values({
      id: userId,
      systemAgent: {
        userMemoryPersonaWriter: {
          model: 'claude-mock',
          provider: 'anthropic',
        },
      },
    });
    aiInfraMocks.tryMatchingProviderFrom.mockResolvedValue('anthropic');
    aiInfraMocks.getAiProviderRuntimeState.mockResolvedValue({
      enabledAiModels: [
        { abilities: {}, enabled: true, id: 'claude-mock', providerId: 'anthropic', type: 'chat' },
      ],
      enabledAiProviders: [],
      enabledChatAiProviders: [],
      enabledImageAiProviders: [],
      enabledVideoAiProviders: [],
      runtimeConfig: {},
    });

    const service = new UserPersonaService(db);
    await service.composeWriting({ userId, username: 'User' });

    expect(resolveRuntimeAgentConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({
        apiKey: undefined,
        baseURL: undefined,
        model: 'claude-mock',
        provider: 'anthropic',
      }),
      expect.any(Object),
      expect.objectContaining({
        fallback: {
          apiKey: undefined,
          baseURL: undefined,
        },
      }),
      undefined,
    );
  });

  it('passes persona writer preferred lists to runtime resolution', async () => {
    const service = new UserPersonaService(db);

    await service.composeWriting({ userId, username: 'User' });

    expect(aiInfraMocks.tryMatchingProviderFrom).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        fallbackProvider: 'openai',
        modelId: 'gpt-mock',
        preferredModels: ['gpt-mock'],
        preferredProviders: ['openai'],
      }),
    );
  });

  it('uses platform-funded locked runtime and forwards billing metadata when automatic is true', async () => {
    const service = new UserPersonaService(db);
    vi.mocked(getAutoMemoryRuntime).mockClear();

    const result = await service.composeWriting({
      automatic: true,
      operationId: 'wfr_auto_1',
      userId,
      username: 'User',
    });

    expect(getAutoMemoryRuntime).toHaveBeenCalledWith(db, userId);
    expect(aiInfraMocks.getAiProviderRuntimeState).not.toHaveBeenCalled();
    expect(toolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: { chargeToPlatform: true, personaRunId: 'wfr_auto_1' },
      }),
    );
    expect(result.backingDocumentId).toBeDefined();
    expect(result.document.documentId).toBe(result.backingDocumentId);
  });
});

describe('evaluateAutoPersonaEligibility', () => {
  const now = new Date('2026-12-25T12:00:00.000Z');
  const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
  const eightDaysAgo = new Date(now.getTime() - (AUTO_PERSONA_UPDATE_INTERVAL_MS + 86_400_000));

  const insertMemory = async (id: string, at: Date) => {
    await db.insert(userMemories).values({
      capturedAt: at,
      createdAt: at,
      id,
      lastAccessedAt: at,
      memoryLayer: 'preference',
      title: `Memory ${id}`,
      updatedAt: at,
      userId,
    });
  };

  it('skips users with no visible memories', async () => {
    await expect(evaluateAutoPersonaEligibility(db, userId, { now })).resolves.toEqual({
      eligible: false,
      reason: 'no_memories',
    });
  });

  it('cold-starts immediately when memories exist but no persona exists yet', async () => {
    await insertMemory('mem_cold_1', twoDaysAgo);

    await expect(evaluateAutoPersonaEligibility(db, userId, { now })).resolves.toEqual({
      eligible: true,
      mode: 'cold_start',
      preserveUserEdits: false,
    });
  });

  it('skips when existing persona was updated less than 7 days ago', async () => {
    await insertMemory('mem_recent_1', now);
    const saved = await new PersonaDocumentService(db, userId).savePersona({
      capturedAt: twoDaysAgo,
      persona: 'Recent persona',
      saveSource: 'llm_call',
    });
    await db
      .update(userPersonaDocuments)
      .set({ updatedAt: twoDaysAgo })
      .where(eq(userPersonaDocuments.id, saved.document.id));
    await db
      .update(documents)
      .set({ updatedAt: twoDaysAgo })
      .where(eq(documents.id, saved.backingDocumentId));

    await expect(evaluateAutoPersonaEligibility(db, userId, { now })).resolves.toEqual({
      eligible: false,
      reason: 'recently_updated',
    });
  });

  it('skips when persona is over 7 days old but no new memories arrived since', async () => {
    await insertMemory('mem_old_1', tenDaysAgo);
    const saved = await new PersonaDocumentService(db, userId).savePersona({
      capturedAt: eightDaysAgo,
      persona: 'Old persona',
      saveSource: 'llm_call',
    });
    await db
      .update(userPersonaDocuments)
      .set({ updatedAt: eightDaysAgo })
      .where(eq(userPersonaDocuments.id, saved.document.id));
    await db
      .update(documents)
      .set({ updatedAt: eightDaysAgo })
      .where(eq(documents.id, saved.backingDocumentId));

    await expect(evaluateAutoPersonaEligibility(db, userId, { now })).resolves.toEqual({
      eligible: false,
      reason: 'no_new_memories',
    });
  });

  it('allows weekly refresh with user-edit preservation when memories changed and last edit was manual', async () => {
    await insertMemory('mem_new_1', twoDaysAgo);
    const docService = new PersonaDocumentService(db, userId);
    const v1 = await docService.savePersona({
      capturedAt: tenDaysAgo,
      persona: 'V1 persona',
      saveSource: 'llm_call',
    });
    const v2 = await docService.savePersona({
      capturedAt: eightDaysAgo,
      editedBy: 'user',
      persona: 'User edited persona',
      saveSource: 'manual',
    });
    await db
      .update(userPersonaDocuments)
      .set({ updatedAt: eightDaysAgo })
      .where(eq(userPersonaDocuments.id, v2.document.id));
    await db
      .update(documents)
      .set({ updatedAt: eightDaysAgo })
      .where(eq(documents.id, v1.backingDocumentId));
    await db
      .update(documentHistories)
      .set({ savedAt: eightDaysAgo })
      .where(eq(documentHistories.documentId, v1.backingDocumentId));

    await expect(evaluateAutoPersonaEligibility(db, userId, { now })).resolves.toEqual({
      eligible: true,
      mode: 'weekly_refresh',
      preserveUserEdits: true,
    });
  });

  it('allows forced runs to bypass cadence and new-memory gates when memories exist', async () => {
    await insertMemory('mem_force_1', tenDaysAgo);
    await new PersonaDocumentService(db, userId).savePersona({
      capturedAt: twoDaysAgo,
      persona: 'Recent persona',
      saveSource: 'llm_call',
    });

    await expect(evaluateAutoPersonaEligibility(db, userId, { force: true, now })).resolves.toEqual(
      {
        eligible: true,
        mode: 'weekly_refresh',
        preserveUserEdits: false,
      },
    );
  });
});
