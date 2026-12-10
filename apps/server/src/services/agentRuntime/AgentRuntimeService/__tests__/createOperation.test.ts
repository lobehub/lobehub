/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { resolveRedactionFromState } from '@/server/modules/AgentRuntime/gatewayVisitorRedaction';

import { hookDispatcher } from '../../hooks';
import { type OperationCreationParams } from '../../types';
import { AgentRuntimeService } from '..';
import { usesGatewayMessagePatch } from '../messages';
import { setUpService } from './testUtils';

vi.mock('@lobechat/model-runtime', (...args) =>
  import('./testUtils').then((m) =>
    (m.lobechatModelRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

const { ssrfSafeFetch: mockSsrfSafeFetch } = vi.hoisted(() => ({ ssrfSafeFetch: vi.fn() }));

vi.mock('@lobechat/ssrf-safe-fetch', () => ({ ssrfSafeFetch: mockSsrfSafeFetch }));

// Mock trusted client to avoid server-side env access
vi.mock('@/libs/trusted-client', (...args) =>
  import('./testUtils').then((m) => (m.libsTrustedClientModule as (...a: any[]) => any)(...args)),
);

// Mock database and models
vi.mock('@/server/services/file', (...args) =>
  import('./testUtils').then((m) => (m.serverServicesFileModule as (...a: any[]) => any)(...args)),
);

vi.mock('@/database/models/message', (...args) =>
  import('./testUtils').then((m) =>
    (m.databaseModelsMessageModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/database/models/agent', (...args) =>
  import('./testUtils').then((m) => (m.databaseModelsAgentModule as (...a: any[]) => any)(...args)),
);

vi.mock('@/database/models/plugin', (...args) =>
  import('./testUtils').then((m) =>
    (m.databaseModelsPluginModule as (...a: any[]) => any)(...args),
  ),
);

// Mock ModelRuntime to avoid server-side env access
vi.mock('@/server/modules/ModelRuntime', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesModelRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

// Mock search service to avoid server-side env access
vi.mock('@/server/services/search', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverServicesSearchModule as (...a: any[]) => any)(...args),
  ),
);

// Mock factory and redis dependencies to break env import chains,
// so the barrel can be imported with real AgentRuntimeCoordinator + InMemory backends
vi.mock('@/server/modules/AgentRuntime/factory', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeFactoryModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/server/modules/AgentRuntime/redis', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeRedisModule as (...a: any[]) => any)(...args),
  ),
);

// Use real AgentRuntimeCoordinator with InMemory backends; only mock unrelated exports
vi.mock('@/server/modules/AgentRuntime', (...args) =>
  import('./testUtils').then((m) =>
    (m.serverModulesAgentRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

// Spread the real module and override only `AgentRuntime` (to stub `.step()`).
// Keeps the real status predicates + package-hosted executors (e.g. `finish`),
// so this mock survives future executor migrations without edits.
vi.mock('@lobechat/agent-runtime', (...args) =>
  import('./testUtils').then((m) =>
    (m.lobechatAgentRuntimeModule as (...a: any[]) => any)(...args),
  ),
);

vi.mock('@/server/services/queue', (...args) =>
  import('./testUtils').then((m) => (m.serverServicesQueueModule as (...a: any[]) => any)(...args)),
);

// Mock Mecha module
vi.mock('@/server/modules/Mecha', (...args) =>
  import('./testUtils').then((m) => (m.serverModulesMechaModule as (...a: any[]) => any)(...args)),
);

// Mock model-bank
vi.mock('model-bank', (...args) =>
  import('./testUtils').then((m) => (m.modelBankModule as (...a: any[]) => any)(...args)),
);

describe('AgentRuntimeService', () => {
  let service: AgentRuntimeService;
  let mockCoordinator: any;
  const mockUserId = 'test-user-id';

  beforeEach(() => {
    ({ service, mockCoordinator } = setUpService(AgentRuntimeService, mockUserId));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.AGENT_RUNTIME_BASE_URL;
    hookDispatcher.unregister('test-operation-1');
  });

  describe('createOperation', () => {
    const mockParams: OperationCreationParams = {
      operationId: 'test-operation-1',
      initialContext: {
        phase: 'user_input',
        payload: {
          message: { content: 'test' },
          sessionId: 'test-operation-1',
          isFirstMessage: true,
        },
        session: { sessionId: 'test-operation-1', status: 'idle', stepCount: 0, messageCount: 0 },
      },
      appContext: {},
      agentConfig: { name: 'test-agent' },
      modelRuntimeConfig: { model: 'gpt-4' },
      toolSet: { manifestMap: {} },
      userId: 'user-123',
      autoStart: true,
      initialMessages: [],
    };

    it.each([undefined, 'visitor-1'])(
      'binds the gateway stream and worker redaction to the viewer (isolated visitor: %s)',
      async (isolatedVisitorUserId) => {
        await service.createOperation({
          ...mockParams,
          autoStart: false,
          clientProtocol: 2,
          isolatedVisitorUserId,
        });
        const metadata = await mockCoordinator.getOperationMetadata(mockParams.operationId);
        const state = await mockCoordinator.loadAgentState(mockParams.operationId);
        expect(metadata.userId).toBe(mockParams.userId);
        expect(metadata.streamOwnerUserId).toBe(isolatedVisitorUserId);
        expect(resolveRedactionFromState(metadata)).toBe(!!isolatedVisitorUserId);
        expect(resolveRedactionFromState(state)).toBe(!!isolatedVisitorUserId);
        expect(usesGatewayMessagePatch(state)).toBe(!isolatedVisitorUserId);
      },
    );

    it.each([undefined, 'parent-operation'])(
      'persists only caller hooks for a run with parent %s',
      async (parentOperationId) => {
        vi.stubEnv('AGENT_HOOK_WEBHOOK_URL', 'http://webhook-service/ingress');
        vi.stubEnv('AGENT_HOOK_WEBHOOK_TOKEN', 'synthetic-env-secret');
        vi.stubEnv('AGENT_HOOK_WEBHOOK_EVENTS', 'beforeToolCall, afterToolCall, beforeToolCall');
        vi.stubEnv('AGENT_HOOK_WEBHOOK_RESPONSE_HANDLING', 'toolCall');
        vi.stubEnv('AGENT_HOOK_WEBHOOK_ON_ERROR', 'block');
        const hooks = [
          {
            id: 'internal-callback',
            type: 'afterToolCall' as const,
            webhook: { url: 'http://webhook-service/internal' },
          },
        ];
        await service.createOperation({
          ...mockParams,
          autoStart: false,
          parentOperationId,
          hooks,
        });
        const state = await mockCoordinator.loadAgentState(mockParams.operationId);
        expect(state.host.hooks).toEqual(hooks);
        expect(JSON.stringify(state.host.hooks)).not.toContain('synthetic-env-secret');
        expect(hookDispatcher.hasHooks(mockParams.operationId)).toBe(true);
      },
    );

    it.each([undefined, false, true])(
      'persists the snapshot opt-in for resumed steps (%s)',
      async (includeFinalState) => {
        await service.createOperation({ ...mockParams, autoStart: false, includeFinalState });
        const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
        expect(savedState.host.includeFinalState === true).toBe(includeFinalState === true);
      },
    );

    it('leaves the init owed on the state and queues step 0 with the placeholder', async () => {
      const pendingInitRequest = { prompt: 'hi', runAttachments: {} } as any;
      const scheduleMessage = vi.fn().mockResolvedValue('msg-1');
      (service as any).queueService = { scheduleMessage };

      await service.createOperation({
        ...mockParams,
        initialMessages: [{ content: 'must not land', role: 'user' }],
        pendingInitRequest,
      });

      const saved = mockCoordinator.saveAgentState.mock.calls[0][1];
      expect(saved.request).toEqual(pendingInitRequest);
      expect(saved.messages).toEqual([]);
      expect(saved.operationToolSet).toBeUndefined();
      // The stale-run reaper redrives step 0 from this saved context.
      expect(saved.initialContext).toEqual(mockParams.initialContext);
      expect(scheduleMessage).toHaveBeenCalledWith(
        expect.objectContaining({ context: mockParams.initialContext, stepIndex: 0 }),
      );
    });

    it('records the source app on the run state and on the operation row', async () => {
      const recordStart = vi
        .spyOn(AgentOperationModel.prototype, 'recordStart')
        .mockResolvedValue(undefined);

      await service.createOperation({
        ...mockParams,
        appContext: { ...mockParams.appContext, client: 'lobot' },
        autoStart: false,
      });

      const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
      expect(savedState.principal.audit.client).toBe('lobot');
      expect(recordStart.mock.calls[0][0].metadata).toMatchObject({ client: 'lobot' });
    });

    it('mirrors a resumed LLM-call baseline into the usage counter old workers report', async () => {
      await service.createOperation({ ...mockParams, autoStart: false, initialLlmCalls: 7 });

      const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
      expect(savedState.llmCalls).toBe(7);
      // A pre-`llmCalls` worker finalizes the operation from this field alone.
      expect(savedState.usage.llm.apiCalls).toBe(7);
    });

    it('keeps the caller context on the state, even an empty one', async () => {
      const additionalContexts = [
        {
          content: { text: 'boards', type: 'text' },
          placement: 'virtual_tail',
          presentation: 'tool_result',
          wrapper: { tag: 'canvas_snapshot' },
        },
      ] as const;
      await service.createOperation({
        ...mockParams,
        additionalContexts: [...additionalContexts],
        autoStart: false,
      });
      expect(mockCoordinator.saveAgentState.mock.calls[0][1].additionalContexts).toEqual(
        additionalContexts,
      );

      mockCoordinator.saveAgentState.mockClear();
      await service.createOperation({ ...mockParams, additionalContexts: [], autoStart: false });
      expect(mockCoordinator.saveAgentState.mock.calls[0][1].additionalContexts).toEqual([]);

      mockCoordinator.saveAgentState.mockClear();
      await service.createOperation({ ...mockParams, autoStart: false });
      expect(mockCoordinator.saveAgentState.mock.calls[0][1]).not.toHaveProperty(
        'additionalContexts',
      );
    });

    it('leaves usage absent when the run carries no baseline', async () => {
      await service.createOperation({ ...mockParams, autoStart: false });

      const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
      expect(savedState.llmCalls).toBe(0);
      expect(savedState).not.toHaveProperty('usage');
    });

    describe('artboard Works declaration', () => {
      it('persists the independent artboard capability on operation host state', async () => {
        await service.createOperation({
          ...mockParams,
          acceptsArtboardWorks: true,
          autoStart: false,
        });
        const state = mockCoordinator.saveAgentState.mock.calls[0][1];
        expect(state.host.acceptsArtboardWorks).toBe(true);
        expect(state.host.acceptsFileWorks).toBeUndefined();
      });

      it('inherits the artboard capability for a mirrored group member', async () => {
        await mockCoordinator.saveAgentState('parent-op', { host: { acceptsArtboardWorks: true } });
        mockCoordinator.saveAgentState.mockClear();
        await service.createOperation({
          ...mockParams,
          appContext: { ...mockParams.appContext, orchestrationRole: 'member' },
          autoStart: false,
          parentOperationId: 'parent-op',
        });
        expect(mockCoordinator.saveAgentState.mock.calls[0][1].host.acceptsArtboardWorks).toBe(
          true,
        );
      });
    });

    describe('run-tree root agent (origin.lineage.rootAgentId)', () => {
      const spawner = { topicId: 'tpc-spawner', userId: mockParams.userId };
      const createWith = async (overrides: Partial<OperationCreationParams>) => {
        mockCoordinator.saveAgentState.mockClear();
        await service.createOperation({ ...mockParams, autoStart: false, ...overrides });
        return mockCoordinator.saveAgentState.mock.calls[0][1].origin.lineage.rootAgentId;
      };

      it('makes a root run its own root', async () => {
        expect(await createWith({ appContext: { agentId: 'agt_public' } })).toBe('agt_public');
      });

      it("inherits the parent's root through nested children", async () => {
        await mockCoordinator.saveAgentState('root-op', {
          origin: { ...spawner, agentId: 'agt_public', lineage: { rootAgentId: 'agt_public' } },
        });
        await mockCoordinator.saveAgentState('child-op', {
          origin: {
            ...spawner,
            agentId: 'agt_child',
            lineage: { parentOperationId: 'root-op', rootAgentId: 'agt_public' },
          },
        });

        expect(
          await createWith({
            appContext: { agentId: 'agt_grandchild', topicId: spawner.topicId },
            parentOperationId: 'child-op',
          }),
        ).toBe('agt_public');
      });

      it('falls back to the parent agent for a parent created before roots were recorded', async () => {
        await mockCoordinator.saveAgentState('legacy-root-op', {
          origin: { ...spawner, agentId: 'agt_public', lineage: {} },
        });

        expect(
          await createWith({
            appContext: { agentId: 'agt_child', topicId: spawner.topicId },
            parentOperationId: 'legacy-root-op',
          }),
        ).toBe('agt_public');
      });

      it.each([
        ['another user', { topicId: 'tpc-spawner', userId: 'user-other' }],
        ['another topic', { topicId: 'tpc-other', userId: 'user-123' }],
      ])('does not inherit the root of a run by %s', async (_label, parentScope) => {
        await mockCoordinator.saveAgentState('foreign-op', {
          origin: { ...parentScope, agentId: 'agt_public', lineage: { rootAgentId: 'agt_public' } },
        });

        expect(
          await createWith({
            appContext: { agentId: 'agt_child', topicId: spawner.topicId },
            parentOperationId: 'foreign-op',
          }),
        ).toBeUndefined();
      });

      it('records no root when the parent state is gone', async () => {
        expect(
          await createWith({ appContext: { agentId: 'agt_child' }, parentOperationId: 'gone-op' }),
        ).toBeUndefined();
      });
    });

    describe('file Works declaration (host.acceptsFileWorks)', () => {
      it('stores the declaration the client made', async () => {
        await service.createOperation({ ...mockParams, acceptsFileWorks: true, autoStart: false });
        const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
        expect(savedState.host.acceptsFileWorks).toBe(true);
      });

      it("lets a group member inherit its supervisor's declaration", async () => {
        await mockCoordinator.saveAgentState('parent-op', { host: { acceptsFileWorks: true } });
        mockCoordinator.saveAgentState.mockClear();

        await service.createOperation({
          ...mockParams,
          appContext: { ...mockParams.appContext, orchestrationRole: 'member' },
          autoStart: false,
          parentOperationId: 'parent-op',
        });
        const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
        expect(savedState.host.acceptsFileWorks).toBe(true);
      });

      it.each([undefined, false])('carries no declaration for %s', async (acceptsFileWorks) => {
        await service.createOperation({ ...mockParams, acceptsFileWorks, autoStart: false });
        const savedState = mockCoordinator.saveAgentState.mock.calls[0][1];
        expect(savedState.host).not.toHaveProperty('acceptsFileWorks');
      });
    });
  });
});
