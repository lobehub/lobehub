import { LayersEnum } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { UpdateIdentityMemoryParams } from '../types';
import { MemoryExecutionRuntime, type MemoryRuntimeService } from './index';

const createService = (overrides: Partial<MemoryRuntimeService> = {}): MemoryRuntimeService =>
  ({
    addActivityMemory: vi.fn(),
    addContextMemory: vi.fn(),
    addIdentityMemory: vi.fn(),
    addPreferenceMemory: vi.fn(),
    listMemories: vi.fn(),
    queryTaxonomyOptions: vi.fn(),
    removeActivityMemory: vi.fn(),
    removeContextMemory: vi.fn(),
    removeIdentityMemory: vi.fn(),
    removePreferenceMemory: vi.fn(),
    searchMemory: vi.fn(),
    updateActivityMemory: vi.fn(),
    updateContextMemory: vi.fn(),
    updateIdentityMemory: vi.fn(),
    updatePreferenceMemory: vi.fn(),
    ...overrides,
  }) as MemoryRuntimeService;

describe('MemoryExecutionRuntime', () => {
  it('normalizes missing preference sourceIds before calling the service', async () => {
    const addPreferenceMemory = vi.fn().mockResolvedValue({
      memoryId: 'memory-1',
      message: 'saved',
      preferenceId: 'preference-1',
      success: true,
    });
    const runtime = new MemoryExecutionRuntime({
      service: createService({ addPreferenceMemory }),
    });

    const result = await runtime.addPreferenceMemory({
      details: 'The user prefers concise answers.',
      memoryCategory: 'communication',
      memoryType: 'preference',
      summary: 'The user prefers concise answers.',
      tags: ['communication'],
      title: 'Concise answers',
      withPreference: {
        appContext: null,
        conclusionDirectives: 'Keep answers concise.',
        extractedLabels: ['concise'],
        extractedScopes: [],
        originContext: null,
        scorePriority: 0.7,
        suggestions: [],
        type: 'communication',
      },
    } as never);

    expect(result.success).toBe(true);
    expect(addPreferenceMemory).toHaveBeenCalledWith(expect.objectContaining({ sourceIds: [] }));
  });

  it('rejects invalid preference array fields before calling the service', async () => {
    const addPreferenceMemory = vi.fn();
    const runtime = new MemoryExecutionRuntime({
      service: createService({ addPreferenceMemory }),
    });

    const result = await runtime.addPreferenceMemory({
      details: 'The user prefers concise answers.',
      memoryCategory: 'communication',
      memoryType: 'preference',
      sourceIds: [],
      summary: 'The user prefers concise answers.',
      tags: 'communication',
      title: 'Concise answers',
      withPreference: {
        appContext: null,
        conclusionDirectives: 'Keep answers concise.',
        extractedLabels: ['concise'],
        extractedScopes: [],
        originContext: null,
        scorePriority: 0.7,
        suggestions: [],
        type: 'communication',
      },
    } as never);

    expect(result.success).toBe(false);
    expect(result.content).toContain('addPreferenceMemory with error detail');
    expect(addPreferenceMemory).not.toHaveBeenCalled();
  });

  describe('updateIdentityMemory', () => {
    const run = async (params: unknown) => {
      const updateIdentityMemory = vi
        .fn()
        .mockResolvedValue({ identityId: 'mem_1', message: 'updated', success: true });
      const runtime = new MemoryExecutionRuntime({
        service: createService({ updateIdentityMemory }),
      });
      const result = await runtime.updateIdentityMemory(params as UpdateIdentityMemoryParams);
      return { result, updateIdentityMemory };
    };

    // The manifest only requires `set.withIdentity`, so a partial update is valid.
    it('accepts a partial update that omits the optional fields', async () => {
      const { result, updateIdentityMemory } = await run({
        id: 'mem_1',
        mergeStrategy: 'merge',
        set: {
          withIdentity: {
            description: 'Senior platform engineer at Acme',
            extractedLabels: ['platform-engineer'],
            role: 'platform engineer',
          },
        },
      });

      expect(result.success).toBe(true);
      expect(updateIdentityMemory).toHaveBeenCalledWith({
        id: 'mem_1',
        mergeStrategy: 'merge',
        set: {
          withIdentity: {
            description: 'Senior platform engineer at Acme',
            extractedLabels: ['platform-engineer'],
            role: 'platform engineer',
          },
        },
      });
    });

    // The manifest says "use null for omitting the field": a null must leave the
    // stored value alone instead of being written over it.
    it('treats null fields as omitted rather than as values to store', async () => {
      const { result, updateIdentityMemory } = await run({
        id: 'mem_1',
        mergeStrategy: 'merge',
        set: {
          details: null,
          memoryCategory: null,
          memoryType: 'people',
          summary: null,
          tags: null,
          title: null,
          withIdentity: {
            description: 'Married on 2026-08-22',
            episodicDate: null,
            extractedLabels: ['spouse'],
            relationship: 'spouse',
            role: 'wife',
            scoreConfidence: 0.95,
            sourceEvidence: null,
            sourceIds: null,
            type: null,
          },
        },
      });

      expect(result.success).toBe(true);
      expect(updateIdentityMemory).toHaveBeenCalledWith({
        id: 'mem_1',
        mergeStrategy: 'merge',
        set: {
          memoryType: 'people',
          withIdentity: {
            description: 'Married on 2026-08-22',
            extractedLabels: ['spouse'],
            relationship: 'spouse',
            role: 'wife',
            scoreConfidence: 0.95,
          },
        },
      });
    });

    it('still rejects an update without withIdentity', async () => {
      const { result, updateIdentityMemory } = await run({
        id: 'mem_1',
        mergeStrategy: 'merge',
        set: { description: 'flattened by mistake' },
      });

      expect(result.success).toBe(false);
      expect(result.content).toContain('withIdentity');
      expect(updateIdentityMemory).not.toHaveBeenCalled();
    });
  });

  describe('context / preference / activity update and remove', () => {
    it('passes a partial context update with nulls dropped and reports the context id', async () => {
      const updateContextMemory = vi.fn().mockResolvedValue({ message: 'ok', success: true });
      const runtime = new MemoryExecutionRuntime({
        service: createService({ updateContextMemory }),
      });

      const result = await runtime.updateContextMemory({
        id: 'ctx-1',
        set: { details: null, withContext: { currentStatus: 'completed' } },
      } as never);

      expect(result).toEqual({
        content: 'Context memory updated: ctx-1',
        state: { contextId: 'ctx-1' },
        success: true,
      });
      expect(updateContextMemory).toHaveBeenCalledWith({
        id: 'ctx-1',
        set: { withContext: { currentStatus: 'completed' } },
      });
    });

    it('surfaces a not-found update from the service as a failure', async () => {
      const updatePreferenceMemory = vi
        .fn()
        .mockResolvedValue({ message: 'Preference memory not found', success: false });
      const runtime = new MemoryExecutionRuntime({
        service: createService({ updatePreferenceMemory }),
      });

      const result = await runtime.updatePreferenceMemory({ id: 'missing', set: {} } as never);

      expect(result).toEqual({ content: 'Preference memory not found', success: false });
    });

    it('rejects an update with unknown fields before calling the service', async () => {
      const updateActivityMemory = vi.fn();
      const runtime = new MemoryExecutionRuntime({
        service: createService({ updateActivityMemory }),
      });

      const result = await runtime.updateActivityMemory({
        id: 'act-1',
        set: { memoryType: 'activity' },
      } as never);

      expect(result.success).toBe(false);
      expect(result.content).toContain('updateActivityMemory with error detail');
      expect(updateActivityMemory).not.toHaveBeenCalled();
    });

    it('removes an activity and reports the id and reason', async () => {
      const removeActivityMemory = vi.fn().mockResolvedValue({ message: 'ok', success: true });
      const runtime = new MemoryExecutionRuntime({
        service: createService({ removeActivityMemory }),
      });

      const result = await runtime.removeActivityMemory({ id: 'act-1', reason: 'duplicate' });

      expect(result.success).toBe(true);
      expect(result.state).toEqual({ activityId: 'act-1', reason: 'duplicate' });
      expect(removeActivityMemory).toHaveBeenCalledWith({ id: 'act-1', reason: 'duplicate' });
    });

    it('blocks the new write APIs in read-only mode', async () => {
      const service = createService();
      const runtime = new MemoryExecutionRuntime({ service, toolPermission: 'read-only' });

      const results = await Promise.all([
        runtime.updateContextMemory({ id: 'c', set: {} } as never),
        runtime.removeContextMemory({ id: 'c', reason: 'r' }),
        runtime.updatePreferenceMemory({ id: 'p', set: {} } as never),
        runtime.removePreferenceMemory({ id: 'p', reason: 'r' }),
        runtime.updateActivityMemory({ id: 'a', set: {} } as never),
        runtime.removeActivityMemory({ id: 'a', reason: 'r' }),
      ]);

      for (const result of results) expect(result.success).toBe(false);
      expect(service.updateContextMemory).not.toHaveBeenCalled();
      expect(service.removeContextMemory).not.toHaveBeenCalled();
      expect(service.removeActivityMemory).not.toHaveBeenCalled();
    });
  });

  describe('listUserMemories', () => {
    it('lists a layer with pagination and formats ids for follow-up updates or removals', async () => {
      const listMemories = vi.fn().mockResolvedValue({
        hasMore: true,
        items: [
          {
            content: 'Legacy migration finished in Q1',
            id: 'ctx_123',
            status: 'completed',
            title: 'Old migration',
          },
        ],
        layer: LayersEnum.Context,
        page: 1,
        pageSize: 10,
        total: 15,
      });
      const runtime = new MemoryExecutionRuntime({
        service: createService({ listMemories }),
        toolPermission: 'read-only',
      });

      const result = await runtime.listUserMemories({
        layer: LayersEnum.Context,
        page: 1,
        pageSize: 10,
        status: ['completed'],
      });

      expect(result.success).toBe(true);
      expect(listMemories).toHaveBeenCalledWith({
        layer: LayersEnum.Context,
        page: 1,
        pageSize: 10,
        status: ['completed'],
      });
      expect(result.content).toContain('layer="context" page="1" pageSize="10"');
      expect(result.content).toContain('hasMore="true"');
      expect(result.content).toContain('id="ctx_123"');
      expect(result.state).toMatchObject({ hasMore: true, layer: LayersEnum.Context, total: 15 });
    });

    it('rejects an invalid layer before calling the service', async () => {
      const listMemories = vi.fn();
      const runtime = new MemoryExecutionRuntime({
        service: createService({ listMemories }),
      });

      const result = await runtime.listUserMemories({ layer: 'experience' } as never);

      expect(result.success).toBe(false);
      expect(result.content).toContain('listUserMemories with error detail');
      expect(listMemories).not.toHaveBeenCalled();
    });
  });
});
