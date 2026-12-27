/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hookDispatcher } from '../../hooks';
import { type AgentExecutionParams } from '../../types';
import { AgentRuntimeService } from '..';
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

/**
 * Every step logs one `agent.step` line whose phases account for its wall time, including the
 * exits that return before the LLM runs.
 */
describe('executeStep observation', () => {
  let service: AgentRuntimeService;
  let mockCoordinator: any;
  let info: ReturnType<typeof vi.spyOn>;

  const params: AgentExecutionParams = {
    context: {
      payload: { isFirstMessage: false, message: { content: 'test' }, sessionId: 'op-obs' },
      phase: 'user_input',
      session: { messageCount: 1, sessionId: 'op-obs', status: 'running', stepCount: 1 },
    },
    operationId: 'op-obs',
    stepIndex: 1,
  };
  const state = {
    events: [],
    lastModified: new Date().toISOString(),
    messages: [],
    operationId: 'op-obs',
    status: 'running',
    stepCount: 1,
  };

  const stepLines = () =>
    info.mock.calls
      .map(([line]: unknown[]) => {
        try {
          return JSON.parse(String(line)) as Record<string, any>;
        } catch {
          return undefined;
        }
      })
      .filter(
        (line: Record<string, any> | undefined): line is Record<string, any> =>
          line?.event === 'agent.step',
      );

  beforeEach(() => {
    ({ service, mockCoordinator } = setUpService(AgentRuntimeService, 'test-user-id'));
    mockCoordinator.loadAgentState.mockResolvedValue(state);
    mockCoordinator.getOperationMetadata.mockResolvedValue({ userId: 'user-123' });
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    hookDispatcher.unregister('op-obs');
  });

  it('logs an executed step with every phase timed', async () => {
    const runtime = {
      step: vi.fn().mockResolvedValue({
        events: [],
        newState: { ...state, status: 'done', stepCount: 2 },
        nextContext: undefined,
      }),
    };
    vi.spyOn(service as any, 'createAgentRuntime').mockReturnValue({ runtime });

    await service.executeStep(params);

    const [line] = stepLines();
    expect(line).toMatchObject({ exit: 'executed', operationId: 'op-obs', stepIndex: 1 });
    expect(Object.keys(line.phasesMs)).toEqual(
      expect.arrayContaining([
        'lockFreeDelivery',
        'claimLock',
        'touchRunning',
        'loadAgentState',
        'queryMessages',
        'publishStepStart',
        'skipCheck',
        'beforeStepHooks',
        'createRuntime',
        'prepare',
        'runStep',
        'saveAndPublish',
        'afterStepHooks',
        'appendTrace',
        'persistStepTracking',
        'finishOperation',
        'flushPartial',
        'releaseLock',
      ]),
    );
    expect(line.totalMs).toBeGreaterThanOrEqual(0);
    expect(line.untimedMs).toBeGreaterThanOrEqual(0);
  });

  it('logs a delivery for a step that already ran as stale', async () => {
    mockCoordinator.loadAgentState.mockResolvedValue({ ...state, stepCount: 5 });

    await service.executeStep(params);

    expect(stepLines()).toEqual([expect.objectContaining({ exit: 'stale', stepIndex: 1 })]);
  });

  it('logs a lock-free delivery before any lock is claimed', async () => {
    vi.spyOn((service as any).agentOperationModel, 'findById').mockResolvedValue({
      id: 'op-obs',
      status: 'abandoned',
    });

    await service.executeStep(params);

    const lines = stepLines();
    expect(lines).toEqual([expect.objectContaining({ exit: 'lock-free' })]);
    expect(Object.keys(lines[0].phasesMs)).toEqual(['lockFreeDelivery', 'messagePatch']);
  });
});
