import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../utils/logger';
import { registerMemoryCommand } from './memory';

const { mockTrpcClient } = vi.hoisted(() => ({
  mockTrpcClient: {
    userMemories: {
      getMemoryDetail: { query: vi.fn() },
      searchMemory: { query: vi.fn() },
      toolAddActivityMemory: { mutate: vi.fn() },
      toolAddContextMemory: { mutate: vi.fn() },
      toolAddIdentityMemory: { mutate: vi.fn() },
      toolAddPreferenceMemory: { mutate: vi.fn() },
      toolRemoveActivityMemory: { mutate: vi.fn() },
      toolRemoveContextMemory: { mutate: vi.fn() },
      toolRemoveIdentityMemory: { mutate: vi.fn() },
      toolRemovePreferenceMemory: { mutate: vi.fn() },
      toolUpdateActivityMemory: { mutate: vi.fn() },
      toolUpdateContextMemory: { mutate: vi.fn() },
      toolUpdateIdentityMemory: { mutate: vi.fn() },
      toolUpdatePreferenceMemory: { mutate: vi.fn() },
    },
    userMemory: {
      deletePersona: { mutate: vi.fn() },
      getActivities: { query: vi.fn() },
      getContexts: { query: vi.fn() },
      getIdentities: { query: vi.fn() },
      getMemoryExtractionTask: { query: vi.fn() },
      getPersona: { query: vi.fn() },
      getPreferences: { query: vi.fn() },
      listPersonaVersions: { query: vi.fn() },
      requestMemoryFromChatTopic: { mutate: vi.fn() },
      restorePersonaVersion: { mutate: vi.fn() },
      updatePersona: { mutate: vi.fn() },
    },
  },
}));

const { getTrpcClient: mockGetTrpcClient } = vi.hoisted(() => ({
  getTrpcClient: vi.fn(),
}));

vi.mock('../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));

describe('memory command', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let consoleSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    for (const router of [mockTrpcClient.userMemory, mockTrpcClient.userMemories]) {
      for (const method of Object.values(router)) {
        for (const fn of Object.values(method)) {
          (fn as ReturnType<typeof vi.fn>).mockReset();
        }
      }
    }
    vi.mocked(log.error).mockClear();
  });

  afterEach(() => {
    exitSpy.mockRestore();
    consoleSpy.mockRestore();
  });

  function createProgram() {
    const program = new Command();
    program.exitOverride();
    registerMemoryCommand(program);
    return program;
  }

  describe('list', () => {
    it('should list all categories when no category specified', async () => {
      mockTrpcClient.userMemory.getIdentities.query.mockResolvedValue([
        { description: 'Dev', id: '1', type: 'professional' },
      ]);
      mockTrpcClient.userMemory.getActivities.query.mockResolvedValue([]);
      mockTrpcClient.userMemory.getContexts.query.mockResolvedValue([]);
      mockTrpcClient.userMemory.getPreferences.query.mockResolvedValue([]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'list']);

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Identity'));
    });

    it('should list specific category', async () => {
      mockTrpcClient.userMemory.getIdentities.query.mockResolvedValue([
        { description: 'Dev', id: '1', type: 'professional' },
      ]);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'list', 'identity']);

      expect(mockTrpcClient.userMemory.getIdentities.query).toHaveBeenCalled();
    });

    it('should output JSON', async () => {
      const items = [{ id: '1', type: 'professional' }];
      mockTrpcClient.userMemory.getIdentities.query.mockResolvedValue(items);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'list', 'identity', '--json']);

      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(items, null, 2));
    });

    it.each([false, true])('preserves a successful empty list (json=%s)', async (json) => {
      mockTrpcClient.userMemory.getIdentities.query.mockResolvedValue([]);
      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'list',
        'identity',
        ...(json ? ['--json'] : []),
      ]);
      expect(consoleSpy).toHaveBeenCalledExactlyOnceWith(
        json ? '[]' : 'No identity memories found.',
      );
    });

    it.each([false, true])('propagates a single-category failure (json=%s)', async (json) => {
      const error = new Error('Identity request failed');
      mockTrpcClient.userMemory.getIdentities.query.mockRejectedValue(error);
      await expect(
        createProgram().parseAsync([
          'node',
          'test',
          'memory',
          'list',
          'identity',
          ...(json ? ['--json'] : []),
        ]),
      ).rejects.toBe(error);
      expect(consoleSpy).not.toHaveBeenCalled();
    });

    it.each([false, true])(
      'does not present partial categories as complete (json=%s)',
      async (json) => {
        const error = new Error('Activity request failed');
        mockTrpcClient.userMemory.getIdentities.query.mockResolvedValue([
          { description: 'Still present', id: 'existing-memory', type: 'personal' },
        ]);
        mockTrpcClient.userMemory.getActivities.query.mockRejectedValue(error);
        mockTrpcClient.userMemory.getContexts.query.mockResolvedValue([]);
        mockTrpcClient.userMemory.getPreferences.query.mockResolvedValue([]);
        await expect(
          createProgram().parseAsync([
            'node',
            'test',
            'memory',
            'list',
            ...(json ? ['--json'] : []),
          ]),
        ).rejects.toBe(error);
        expect(consoleSpy).not.toHaveBeenCalled();
      },
    );

    it('should reject invalid category', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'list', 'invalid']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Invalid category'));
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mockTrpcClient.userMemory.getIdentities.query).not.toHaveBeenCalled();
    });

    it('should direct deprecated experience category to lh skill', async () => {
      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'list', 'experience']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('lh skill'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('view / get', () => {
    it('should view an identity memory detail', async () => {
      mockTrpcClient.userMemories.getMemoryDetail.query.mockResolvedValue({
        identity: {
          description: 'Backend engineer',
          id: 'id-1',
          relationship: 'self',
          role: 'Engineer',
          type: 'professional',
        },
        layer: 'identity',
        memory: {
          id: 'mem-1',
          summary: 'Backend engineer',
          tags: ['work'],
          title: 'Senior Backend Engineer',
        },
      });

      await createProgram().parseAsync(['node', 'test', 'memory', 'view', 'identity', 'id-1']);

      expect(mockTrpcClient.userMemories.getMemoryDetail.query).toHaveBeenCalledWith({
        id: 'id-1',
        layer: 'identity',
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Senior Backend Engineer'));
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Engineer'));
    });

    it('should support hidden get alias and JSON output', async () => {
      const detail = {
        layer: 'preference',
        memory: { id: 'mem-2', title: 'Concise replies' },
        preference: {
          conclusionDirectives: 'Keep answers concise',
          id: 'pref-1',
          scorePriority: 0.9,
          suggestions: 'Avoid filler',
        },
      };
      mockTrpcClient.userMemories.getMemoryDetail.query.mockResolvedValue(detail);

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'get',
        'preference',
        'pref-1',
        '--json',
      ]);

      expect(mockTrpcClient.userMemories.getMemoryDetail.query).toHaveBeenCalledWith({
        id: 'pref-1',
        layer: 'preference',
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(detail, null, 2));
    });

    it('should exit 1 when memory is not found', async () => {
      mockTrpcClient.userMemories.getMemoryDetail.query.mockResolvedValue(null);

      await createProgram().parseAsync(['node', 'test', 'memory', 'view', 'context', 'missing-1']);

      expect(log.error).toHaveBeenCalledWith('Memory not found: context/missing-1');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('search', () => {
    it('should search across all categories', async () => {
      mockTrpcClient.userMemories.searchMemory.query.mockResolvedValue({
        activities: [{ id: 'act-1', narrative: 'Met Alice', status: 'completed', type: 'meeting' }],
        contexts: [],
        identities: [{ description: 'Maintainer', id: 'id-1', type: 'professional' }],
        preferences: [],
      });

      await createProgram().parseAsync(['node', 'test', 'memory', 'search', 'Alice']);

      expect(mockTrpcClient.userMemories.searchMemory.query).toHaveBeenCalledWith({
        layers: ['identity', 'activity', 'context', 'preference'],
        queries: ['Alice'],
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Identity'));
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Activity'));
    });

    it('should filter by category and limit and output JSON', async () => {
      const result = {
        activities: [],
        contexts: [],
        identities: [],
        preferences: [{ conclusionDirectives: 'Prefer TypeScript', id: 'pref-1' }],
      };
      mockTrpcClient.userMemories.searchMemory.query.mockResolvedValue(result);

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'search',
        'TypeScript',
        '--category',
        'preference',
        '--limit',
        '5',
        '--json',
      ]);

      expect(mockTrpcClient.userMemories.searchMemory.query).toHaveBeenCalledWith({
        layers: ['preference'],
        queries: ['TypeScript'],
        topK: { preferences: 5 },
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(result, null, 2));
    });

    it('should print empty message when nothing matches', async () => {
      mockTrpcClient.userMemories.searchMemory.query.mockResolvedValue({
        activities: [],
        contexts: [],
        identities: [],
        preferences: [],
      });

      await createProgram().parseAsync(['node', 'test', 'memory', 'search', 'nonexistent']);

      expect(consoleSpy).toHaveBeenCalledWith('No matching memories found.');
    });

    it('should reject invalid --limit', async () => {
      await createProgram().parseAsync(['node', 'test', 'memory', 'search', 'foo', '--limit', '0']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Invalid --limit'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('create', () => {
    it('should default to identity memory and conform to AddIdentityActionSchema', async () => {
      mockTrpcClient.userMemories.toolAddIdentityMemory.mutate.mockResolvedValue({
        identityId: 'identity-1',
        memoryId: 'mem-1',
        message: 'Identity memory saved successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        '--type',
        'professional',
        '--role',
        'Staff Engineer',
        '--description',
        'Software dev',
        '--labels',
        'backend',
        'rust',
      ]);

      const payload = mockTrpcClient.userMemories.toolAddIdentityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        details: null,
        memoryCategory: 'personal',
        memoryType: 'fact',
        summary: 'Software dev',
        tags: ['backend', 'rust'],
        title: 'Software dev',
        withIdentity: {
          description: 'Software dev',
          episodicDate: null,
          extractedLabels: ['backend', 'rust'],
          relationship: 'self',
          role: 'Staff Engineer',
          scoreConfidence: 1,
          sourceEvidence: null,
          sourceIds: [],
          type: 'professional',
        },
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('mem-1'));
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('identity: identity-1'));
    });

    it('should create an activity memory conforming to ActivityMemoryItemSchema', async () => {
      mockTrpcClient.userMemories.toolAddActivityMemory.mutate.mockResolvedValue({
        activityId: 'act-1',
        memoryId: 'mem-2',
        message: 'Memory saved successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        'activity',
        '--title',
        'Q2 sync',
        '--narrative',
        'Reviewed Q2 roadmap with the team',
        '--status',
        'completed',
        '--type',
        'meeting',
        '--notes',
        'Follow up next Monday',
        '--tags',
        'roadmap',
        '--json',
      ]);

      const payload = mockTrpcClient.userMemories.toolAddActivityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        details: '',
        memoryCategory: 'personal',
        memoryType: 'activity',
        summary: 'Reviewed Q2 roadmap with the team',
        tags: ['roadmap'],
        title: 'Q2 sync',
        withActivity: {
          endsAt: null,
          feedback: null,
          narrative: 'Reviewed Q2 roadmap with the team',
          notes: 'Follow up next Monday',
          startsAt: null,
          status: 'completed',
          tags: ['roadmap'],
          timezone: null,
          type: 'meeting',
        },
      });
      expect(consoleSpy).toHaveBeenCalledWith(
        JSON.stringify(
          {
            activityId: 'act-1',
            memoryId: 'mem-2',
            message: 'Memory saved successfully',
            success: true,
          },
          null,
          2,
        ),
      );
    });

    it('should create a context memory conforming to ContextMemoryItemSchema', async () => {
      mockTrpcClient.userMemories.toolAddContextMemory.mutate.mockResolvedValue({
        contextId: 'ctx-1',
        memoryId: 'mem-3',
        message: 'Memory saved successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        'context',
        '--title',
        'CLI migration',
        '-d',
        'Migrating memory CLI commands to full CRUD',
        '--status',
        'ongoing',
        '--impact',
        '0.8',
        '--urgency',
        '0.7',
        '--type',
        'project',
      ]);

      const payload = mockTrpcClient.userMemories.toolAddContextMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        details: '',
        memoryCategory: 'personal',
        memoryType: 'context',
        summary: 'Migrating memory CLI commands to full CRUD',
        tags: [],
        title: 'CLI migration',
        withContext: {
          associatedObjects: [],
          associatedSubjects: [],
          currentStatus: 'ongoing',
          description: 'Migrating memory CLI commands to full CRUD',
          labels: [],
          scoreImpact: 0.8,
          scoreUrgency: 0.7,
          title: 'CLI migration',
          type: 'project',
        },
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('context: ctx-1'));
    });

    it('should create a preference memory conforming to PreferenceMemoryItemSchema', async () => {
      mockTrpcClient.userMemories.toolAddPreferenceMemory.mutate.mockResolvedValue({
        memoryId: 'mem-4',
        message: 'Memory saved successfully',
        preferenceId: 'pref-1',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        'preference',
        '--directives',
        'Always write concise Chinese replies',
        '--suggestions',
        'Lead with the conclusion',
        'Skip filler',
        '--priority',
        '0.9',
        '--type',
        'communication',
      ]);

      const payload = mockTrpcClient.userMemories.toolAddPreferenceMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        details: '',
        memoryCategory: 'personal',
        memoryType: 'preference',
        summary: 'Always write concise Chinese replies',
        tags: [],
        title: 'Always write concise Chinese replies',
        withPreference: {
          appContext: null,
          conclusionDirectives: 'Always write concise Chinese replies',
          extractedLabels: [],
          extractedScopes: [],
          originContext: null,
          scorePriority: 0.9,
          suggestions: ['Lead with the conclusion', 'Skip filler'],
          type: 'communication',
        },
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('preference: pref-1'));
    });

    it('should fail when required content is missing', async () => {
      await createProgram().parseAsync(['node', 'test', 'memory', 'create', 'preference']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Missing required content'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should fail when backend returns success=false', async () => {
      mockTrpcClient.userMemories.toolAddContextMemory.mutate.mockResolvedValue({
        message: 'Embedding failed',
        success: false,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        'context',
        '-d',
        'Active project',
      ]);

      expect(log.error).toHaveBeenCalledWith('Embedding failed');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should reject out-of-range score options', async () => {
      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'create',
        'preference',
        '--directives',
        'Keep it short',
        '--priority',
        '1.5',
      ]);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Invalid --priority'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('edit', () => {
    it('should update an identity memory conforming to UpdateIdentityToolInputSchema', async () => {
      mockTrpcClient.userMemories.toolUpdateIdentityMemory.mutate.mockResolvedValue({
        identityId: 'id-1',
        message: 'Identity memory updated successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'edit',
        'identity',
        'id-1',
        '--description',
        'Updated desc',
        '--role',
        'Principal Engineer',
      ]);

      const payload = mockTrpcClient.userMemories.toolUpdateIdentityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        id: 'id-1',
        mergeStrategy: 'merge',
        set: {
          withIdentity: {
            description: 'Updated desc',
            role: 'Principal Engineer',
          },
        },
      });
    });

    it('should update an activity memory conforming to UpdateActivityToolInputSchema', async () => {
      mockTrpcClient.userMemories.toolUpdateActivityMemory.mutate.mockResolvedValue({
        activityId: 'act-1',
        message: 'Activity memory updated successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'edit',
        'activity',
        'act-1',
        '--narrative',
        'Updated story',
        '--status',
        'completed',
        '--json',
      ]);

      const payload = mockTrpcClient.userMemories.toolUpdateActivityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        id: 'act-1',
        set: {
          withActivity: {
            narrative: 'Updated story',
            status: 'completed',
          },
        },
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('"activityId": "act-1"'));
    });

    it('should update a context memory conforming to UpdateContextToolInputSchema', async () => {
      mockTrpcClient.userMemories.toolUpdateContextMemory.mutate.mockResolvedValue({
        contextId: 'ctx-1',
        message: 'Context memory updated successfully',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'edit',
        'context',
        'ctx-1',
        '--title',
        'New title',
        '--status',
        'completed',
        '--impact',
        '0.9',
      ]);

      const payload = mockTrpcClient.userMemories.toolUpdateContextMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        id: 'ctx-1',
        set: {
          title: 'New title',
          withContext: {
            currentStatus: 'completed',
            scoreImpact: 0.9,
            title: 'New title',
          },
        },
      });
    });

    it('should update a preference memory conforming to UpdatePreferenceToolInputSchema', async () => {
      mockTrpcClient.userMemories.toolUpdatePreferenceMemory.mutate.mockResolvedValue({
        message: 'Preference memory updated successfully',
        preferenceId: 'pref-1',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'edit',
        'preference',
        'pref-1',
        '--directives',
        'Prefer Bun over npm',
        '--suggestions',
        'Use bun run',
        '--priority',
        '0.8',
      ]);

      const payload =
        mockTrpcClient.userMemories.toolUpdatePreferenceMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        id: 'pref-1',
        set: {
          withPreference: {
            conclusionDirectives: 'Prefer Bun over npm',
            scorePriority: 0.8,
            suggestions: ['Use bun run'],
          },
        },
      });
    });

    it('should fail when no fields are specified', async () => {
      await createProgram().parseAsync(['node', 'test', 'memory', 'edit', 'context', 'ctx-1']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('No changes specified'));
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should fail when backend reports not found', async () => {
      mockTrpcClient.userMemories.toolUpdateContextMemory.mutate.mockResolvedValue({
        message: 'Context memory not found',
        success: false,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'edit',
        'context',
        'missing',
        '--title',
        'Nope',
      ]);

      expect(log.error).toHaveBeenCalledWith('Context memory not found');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('delete', () => {
    it('should delete an identity memory with --yes and conform to RemoveIdentityActionSchema', async () => {
      mockTrpcClient.userMemories.toolRemoveIdentityMemory.mutate.mockResolvedValue({
        identityId: 'id-1',
        message: 'Identity memory removed successfully',
        reason: 'Deleted via CLI',
        success: true,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'delete',
        'identity',
        'id-1',
        '--yes',
      ]);

      const payload = mockTrpcClient.userMemories.toolRemoveIdentityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({
        id: 'id-1',
        reason: 'Deleted via CLI',
      });
    });

    it('should delete non-identity categories with --reason and --json', async () => {
      const response = {
        activityId: 'act-1',
        message: 'Activity memory removed successfully',
        reason: 'Duplicate entry',
        success: true,
      };
      mockTrpcClient.userMemories.toolRemoveActivityMemory.mutate.mockResolvedValue(response);

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'delete',
        'activity',
        'act-1',
        '-y',
        '--reason',
        'Duplicate entry',
        '--json',
      ]);

      const payload = mockTrpcClient.userMemories.toolRemoveActivityMemory.mutate.mock.calls[0][0];
      expect(payload).toEqual({ id: 'act-1', reason: 'Duplicate entry' });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(response, null, 2));
    });

    it('should fail when backend reports not found on delete', async () => {
      mockTrpcClient.userMemories.toolRemovePreferenceMemory.mutate.mockResolvedValue({
        message: 'Preference memory not found',
        success: false,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'delete',
        'preference',
        'missing',
        '--yes',
      ]);

      expect(log.error).toHaveBeenCalledWith('Preference memory not found');
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('persona', () => {
    beforeEach(() => {
      vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('should display persona', async () => {
      mockTrpcClient.userMemory.getPersona.query.mockResolvedValue('You are a developer.');

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'persona']);

      expect(consoleSpy).toHaveBeenCalledWith('You are a developer.');
    });

    it('should output JSON', async () => {
      const persona = { summary: 'Developer' };
      mockTrpcClient.userMemory.getPersona.query.mockResolvedValue(persona);

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'persona', '--json']);

      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(persona, null, 2));
    });

    it('should edit persona with --body and --summary', async () => {
      mockTrpcClient.userMemory.updatePersona.mutate.mockResolvedValue({
        content: 'Updated persona',
        documentId: 'doc_1',
        historyId: 'hist_1',
        summary: 'Builder',
        version: 2,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'edit',
        '-b',
        'Updated persona',
        '-s',
        'Builder',
      ]);

      expect(mockTrpcClient.userMemory.updatePersona.mutate).toHaveBeenCalledWith({
        content: 'Updated persona',
        summary: 'Builder',
      });
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Updated user persona'));
    });

    it('should forward LOBEHUB_OPERATION_ID on persona edit', async () => {
      vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_test_123');
      mockTrpcClient.userMemory.updatePersona.mutate.mockResolvedValue({
        content: 'Updated persona',
        documentId: 'doc_1',
        historyId: 'hist_1',
        summary: '',
        version: 2,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'edit',
        '-b',
        'Updated persona',
      ]);

      expect(mockTrpcClient.userMemory.updatePersona.mutate).toHaveBeenCalledWith({
        content: 'Updated persona',
        operationId: 'op_test_123',
      });
    });

    it('should edit persona from --body-file and output JSON', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-persona-test-'));
      const filePath = path.join(tmpDir, 'persona.md');
      fs.writeFileSync(filePath, '# Persona from file\n', 'utf8');

      const response = {
        content: '# Persona from file\n',
        documentId: 'doc_2',
        historyId: 'hist_2',
        summary: '',
        version: 3,
      };
      mockTrpcClient.userMemory.updatePersona.mutate.mockResolvedValue(response);

      try {
        await createProgram().parseAsync([
          'node',
          'test',
          'memory',
          'persona',
          'edit',
          '-F',
          filePath,
          '--json',
        ]);
      } finally {
        fs.rmSync(tmpDir, { force: true, recursive: true });
      }

      expect(mockTrpcClient.userMemory.updatePersona.mutate).toHaveBeenCalledWith({
        content: '# Persona from file\n',
      });
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(response, null, 2));
    });

    it('should fail persona edit when neither body nor summary is provided', async () => {
      await createProgram().parseAsync(['node', 'test', 'memory', 'persona', 'edit']);

      expect(log.error).toHaveBeenCalledWith(expect.stringContaining('No changes specified'));
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mockTrpcClient.userMemory.updatePersona.mutate).not.toHaveBeenCalled();
    });

    it('should fail persona edit when both --body and --body-file are provided', async () => {
      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'edit',
        '-b',
        'inline',
        '-F',
        '/tmp/nonexistent.md',
      ]);

      expect(log.error).toHaveBeenCalledWith('Cannot specify both --body and --body-file.');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mockTrpcClient.userMemory.updatePersona.mutate).not.toHaveBeenCalled();
    });

    it('should fail persona edit when --body-file does not exist', async () => {
      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'edit',
        '-F',
        '/tmp/definitely-missing-persona-file.md',
      ]);

      expect(log.error).toHaveBeenCalledWith(
        'File not found: /tmp/definitely-missing-persona-file.md',
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mockTrpcClient.userMemory.updatePersona.mutate).not.toHaveBeenCalled();
    });

    it('should report error when persona edit fails', async () => {
      mockTrpcClient.userMemory.updatePersona.mutate.mockRejectedValue(
        new Error('Persona is available only in personal scope'),
      );

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'edit',
        '-b',
        'Blocked',
      ]);

      expect(log.error).toHaveBeenCalledWith(
        'Failed to update user persona: Persona is available only in personal scope',
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should delete persona with --yes and --json', async () => {
      mockTrpcClient.userMemory.deletePersona.mutate.mockResolvedValue({ success: true });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'delete',
        '--yes',
        '--json',
      ]);

      expect(mockTrpcClient.userMemory.deletePersona.mutate).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify({ success: true }, null, 2));
    });

    it('should report error when persona delete fails', async () => {
      mockTrpcClient.userMemory.deletePersona.mutate.mockRejectedValue(
        new Error('Persona is available only in personal scope'),
      );

      await createProgram().parseAsync(['node', 'test', 'memory', 'persona', 'delete', '--yes']);

      expect(log.error).toHaveBeenCalledWith(
        'Failed to delete user persona: Persona is available only in personal scope',
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('should list persona versions', async () => {
      mockTrpcClient.userMemory.listPersonaVersions.query.mockResolvedValue([
        {
          createdAt: '2027-01-01T00:00:00.000Z',
          id: 'hist-1',
          nextVersion: 3,
          saveSource: 'manual',
          snapshotTagline: 'Systems engineer',
        },
      ]);

      await createProgram().parseAsync(['node', 'test', 'memory', 'persona', 'versions']);

      expect(mockTrpcClient.userMemory.listPersonaVersions.query).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('hist-1'));
    });

    it('should restore persona version', async () => {
      mockTrpcClient.userMemory.restorePersonaVersion.mutate.mockResolvedValue({
        historyId: 'hist-1',
        personaVersion: 4,
      });

      await createProgram().parseAsync([
        'node',
        'test',
        'memory',
        'persona',
        'restore',
        'hist-1',
        '--json',
      ]);

      expect(mockTrpcClient.userMemory.restorePersonaVersion.mutate).toHaveBeenCalledWith({
        historyId: 'hist-1',
      });
      expect(consoleSpy).toHaveBeenCalledWith(
        JSON.stringify({ historyId: 'hist-1', personaVersion: 4 }, null, 2),
      );
    });
  });

  describe('extract', () => {
    it('should start memory extraction', async () => {
      mockTrpcClient.userMemory.requestMemoryFromChatTopic.mutate.mockResolvedValue({
        id: 'task-1',
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'extract']);

      expect(mockTrpcClient.userMemory.requestMemoryFromChatTopic.mutate).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('extraction started'));
    });

    it('should support JSON output on extract', async () => {
      const response = { deduped: false, id: 'task-1', status: 'pending' };
      mockTrpcClient.userMemory.requestMemoryFromChatTopic.mutate.mockResolvedValue(response);

      await createProgram().parseAsync(['node', 'test', 'memory', 'extract', '--json']);

      expect(consoleSpy).toHaveBeenCalledWith(JSON.stringify(response, null, 2));
    });
  });

  describe('extract-status', () => {
    it('should show extraction task status', async () => {
      mockTrpcClient.userMemory.getMemoryExtractionTask.query.mockResolvedValue({
        id: 'task-1',
        status: 'completed',
      });

      const program = createProgram();
      await program.parseAsync(['node', 'test', 'memory', 'extract-status']);

      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('task-1'));
    });
  });
});
