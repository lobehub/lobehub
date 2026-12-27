import { LayersEnum } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { SkillManagementService } from '@/server/services/skillManagement';
import { SkillRegistryError } from '@/server/services/skillRegistry';

import { createResourceRuntimePrimitives } from '../runtimePrimitives';
import type {
  CreateSkillIfAbsentInput,
  ReplaceSkillContentCASInput,
  WriteMemoryInput,
} from '../shared';

const mocks = vi.hoisted(() => ({
  runMemoryActionAgent: vi.fn(),
}));

vi.mock('@/server/services/agentSignal/policies/analyzeIntent/actions/userMemory', () => ({
  runMemoryActionAgent: mocks.runMemoryActionAgent,
}));

interface TestResourceRuntime {
  createSkillIfAbsent: (input: CreateSkillIfAbsentInput) => Promise<{
    resourceId?: string;
    status?: string;
    summary?: string;
  }>;
  replaceSkillContentCAS: (input: ReplaceSkillContentCASInput) => Promise<{
    agentDocumentId?: string;
    skillId?: string;
    skillVersion?: number;
    status?: string;
    documentId?: string;
    expectedCurrentDocumentUpdatedAt?: string;
    historyId?: string;
    resourceId?: string;
    summary?: string;
  }>;
  writeMemory: (input: WriteMemoryInput) => Promise<{
    resourceId?: string;
    summary?: string;
  }>;
}

const createSkillDocumentService = (
  overrides: Partial<SkillManagementService> = {},
): SkillManagementService =>
  ({
    createSkill: vi.fn().mockResolvedValue({
      bundle: {
        agentDocumentId: 'adoc_created',
        documentId: 'doc_bundle_created',
      },
      index: {
        agentDocumentId: 'adoc_index_created',
        documentId: 'doc_index_created',
      },
      name: 'support-skill',
      title: 'Support Skill',
    }),
    getSkill: vi.fn(),
    listSkills: vi.fn().mockResolvedValue([]),
    readSkillTargetSnapshot: vi.fn(),
    replaceSkillIndex: vi.fn().mockResolvedValue({
      bundle: {
        agentDocumentId: 'adoc_1',
        documentId: 'doc_bundle_1',
      },
      index: {
        agentDocumentId: 'adoc_index_1',
        documentId: 'doc_index_1',
      },
      expectedCurrentDocumentUpdatedAt: '2026-06-29T00:00:00.000Z',
      name: 'support-skill',
      preMutationHistoryId: 'history_1',
      title: 'Support Skill',
    }),
    ...overrides,
  }) as unknown as SkillManagementService;

describe('createResourceRuntimePrimitives', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('preserves writeMemory target metadata without creating rollback mutations', async () => {
    mocks.runMemoryActionAgent.mockResolvedValue({
      detail: 'Saved tone preference',
      status: 'applied',
      target: {
        id: 'pref_1',
        memoryId: 'mem_1',
        memoryLayer: LayersEnum.Preference,
        summary: 'Use concise implementation notes.',
        title: 'Prefers concise implementation notes',
        type: 'memory',
      },
    });
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      operationId: 'op_1',
      sourceId: 'source_1',
      skillDocumentService: createSkillDocumentService(),
      topicId: 'topic_1',
      userId: 'user_1',
      workspaceId: 'workspace_1',
    }) as unknown as TestResourceRuntime;

    const result = await service.writeMemory({
      content: 'Prefers concise notes.',
      evidenceRefs: [],
      idempotencyKey: 'mem_key_1',
      userId: 'user_1',
    });

    expect(result).toEqual({
      resourceId: 'pref_1',
      summary: 'Saved tone preference',
      target: {
        id: 'pref_1',
        memoryId: 'mem_1',
        memoryLayer: LayersEnum.Preference,
        summary: 'Use concise implementation notes.',
        title: 'Prefers concise implementation notes',
        type: 'memory',
      },
    });
  });

  it('does not create rollback metadata for skill creation', async () => {
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      operationId: 'op_1',
      sourceId: 'source_1',
      skillDocumentService: createSkillDocumentService(),
      topicId: 'topic_1',
      userId: 'user_1',
      workspaceId: 'workspace_1',
    }) as unknown as TestResourceRuntime;

    const result = await service.createSkillIfAbsent({
      bodyMarkdown: 'Use concise support steps.',
      idempotencyKey: 'skill_create_1',
      name: 'support-skill',
      userId: 'user_1',
    });

    expect(result.resourceId).toBe('adoc_created');
  });

  it('returns replaceSkillContentCAS rollback refs from document history', async () => {
    const readSkillTargetSnapshot = vi.fn().mockResolvedValue({
      agentDocumentId: 'adoc_1',
      contentHash: 'sha256:before',
      documentId: 'doc_bundle_1',
      managed: true,
      targetType: 'skill',
      writable: true,
    });
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      operationId: 'op_1',
      sourceId: 'source_1',
      skillDocumentService: createSkillDocumentService({ readSkillTargetSnapshot }),
      topicId: 'topic_1',
      userId: 'user_1',
      workspaceId: 'workspace_1',
    }) as unknown as TestResourceRuntime;

    const result = await service.replaceSkillContentCAS({
      bodyMarkdown: 'Updated skill body.',
      idempotencyKey: 'skill_replace_1',
      skillDocumentId: 'adoc_1',
      userId: 'user_1',
    });

    expect(result).toMatchObject({
      agentDocumentId: 'adoc_1',
      documentId: 'doc_index_1',
      expectedCurrentDocumentUpdatedAt: '2026-06-29T00:00:00.000Z',
      historyId: 'history_1',
      resourceId: 'adoc_1',
      summary: 'Refined managed skill support-skill.',
    });
  });

  it('records Agent Signal as the origin of a skill it creates', async () => {
    const skillDocumentService = createSkillDocumentService();
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      operationId: 'op_1',
      skillDocumentService,
      userId: 'user_1',
    }) as unknown as TestResourceRuntime;

    await service.createSkillIfAbsent({
      bodyMarkdown: 'Use concise support steps.',
      idempotencyKey: 'skill_create_1',
      name: 'support-skill',
      userId: 'user_1',
    });

    expect(skillDocumentService.createSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agent_1',
        name: 'support-skill',
        origin: { agentId: 'agent_1', kind: 'system', operationId: 'op_1' },
      }),
    );
  });

  it('skips a skill write the run user may not make instead of failing', async () => {
    const forbidden = new SkillRegistryError(
      'FORBIDDEN',
      "Only the agent's creator or a workspace owner can change this agent's skills.",
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      skillDocumentService: createSkillDocumentService({
        createSkill: vi.fn().mockRejectedValue(forbidden),
        readSkillTargetSnapshot: vi.fn().mockResolvedValue({
          agentDocumentId: 'skl_1',
          contentHash: 'sha256:before',
          documentId: 'skl_1',
          managed: true,
          writable: true,
        }),
        replaceSkillIndex: vi.fn().mockRejectedValue(forbidden),
      }),
      userId: 'user_1',
    }) as unknown as TestResourceRuntime;

    await expect(
      service.createSkillIfAbsent({
        bodyMarkdown: 'Body',
        idempotencyKey: 'skill_create_1',
        name: 'support-skill',
        userId: 'user_1',
      }),
    ).resolves.toEqual({
      status: 'skipped_unsupported',
      summary: `Skipped skill write: ${forbidden.message}`,
    });
    await expect(
      service.replaceSkillContentCAS({
        bodyMarkdown: 'Updated',
        idempotencyKey: 'skill_replace_1',
        skillDocumentId: 'skl_1',
        userId: 'user_1',
      }),
    ).resolves.toMatchObject({ resourceId: 'skl_1', status: 'skipped_unsupported' });
    expect(warn).toHaveBeenCalled();
  });

  it('still fails on other skill write errors', async () => {
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      skillDocumentService: createSkillDocumentService({
        createSkill: vi.fn().mockRejectedValue(new Error('boom')),
      }),
      userId: 'user_1',
    }) as unknown as TestResourceRuntime;

    await expect(
      service.createSkillIfAbsent({
        bodyMarkdown: 'Body',
        idempotencyKey: 'skill_create_1',
        name: 'support-skill',
        userId: 'user_1',
      }),
    ).rejects.toThrow('boom');
  });

  it('returns the registry version a refine published, for undo', async () => {
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      skillDocumentService: createSkillDocumentService({
        readSkillTargetSnapshot: vi.fn().mockResolvedValue({
          agentDocumentId: 'skl_1',
          contentHash: 'sha256:before',
          documentId: 'skl_1',
          managed: true,
          writable: true,
        }),
        replaceSkillIndex: vi.fn().mockResolvedValue({
          bundle: { agentDocumentId: 'skl_1', documentId: 'skl_1' },
          index: { agentDocumentId: 'skl_1', documentId: 'skl_1' },
          name: 'support-skill',
          store: 'registry',
          title: 'support-skill',
          version: 4,
        }),
      }),
      userId: 'user_1',
    }) as unknown as TestResourceRuntime;

    const result = await service.replaceSkillContentCAS({
      bodyMarkdown: 'Updated',
      idempotencyKey: 'skill_replace_1',
      skillDocumentId: 'skl_1',
      userId: 'user_1',
    });

    expect(result).toMatchObject({ skillId: 'skl_1', skillVersion: 4 });
    expect(result).not.toHaveProperty('historyId');
  });

  it('publishes the summary of a skill write as its version note', async () => {
    const skillDocumentService = createSkillDocumentService({
      readSkillTargetSnapshot: vi.fn().mockResolvedValue({
        agentDocumentId: 'skl_1',
        contentHash: 'sha256:before',
        documentId: 'skl_1',
        managed: true,
        writable: true,
      }),
    });
    const service = createResourceRuntimePrimitives({
      agentId: 'agent_1',
      db: {} as LobeChatDatabase,
      memoryReason: (count) => `reason ${count}`,
      skillDocumentService,
      userId: 'user_1',
    }) as unknown as TestResourceRuntime;

    await service.createSkillIfAbsent({
      bodyMarkdown: 'Use concise support steps.',
      idempotencyKey: 'skill_create_1',
      name: 'support-skill',
      summary: '按固定步骤回复客服问题。',
      userId: 'user_1',
    });
    await service.replaceSkillContentCAS({
      bodyMarkdown: 'Updated',
      idempotencyKey: 'skill_replace_1',
      skillDocumentId: 'skl_1',
      summary: '退款问题会先核对订单，再给答复。',
      userId: 'user_1',
    });

    expect(skillDocumentService.createSkill).toHaveBeenCalledWith(
      expect.objectContaining({ note: '按固定步骤回复客服问题。' }),
    );
    expect(skillDocumentService.replaceSkillIndex).toHaveBeenCalledWith(
      expect.objectContaining({ updateReason: '退款问题会先核对订单，再给答复。' }),
    );
  });
});
