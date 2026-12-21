/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AgentOperationModel } from '@/database/models/agentOperation';

import { AgentRuntimeService } from '..';
import { DEFERRED_SHELL_MISS_GRACE_MS } from '../constants';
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

describe('AgentRuntimeService.checkDeferredShellWait', () => {
  let service: AgentRuntimeService;
  let coordinator: any;

  beforeEach(() => {
    ({ service, mockCoordinator: coordinator } = setUpService(AgentRuntimeService, 'user_1'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    delete process.env.AGENT_RUNTIME_BASE_URL;
  });

  const saveStatus = (operationId: string, status: string) =>
    coordinator.saveAgentState(operationId, {
      lastModified: new Date().toISOString(),
      messages: [],
      operationId,
      status,
      stepCount: 2,
    });

  it('is gone when the operation has no runtime state', async () => {
    await expect(service.checkDeferredShellWait('op_missing', 'call_1')).resolves.toBe(
      'operation_gone',
    );
  });

  it.each(['done', 'error', 'interrupted'])('is over once the run is %s', async (status) => {
    await saveStatus('op_end', status);
    // Even while the last step still holds the lock: a finished run never parks.
    await coordinator.tryClaimStep('op_end', 2, 60, 'owner');

    await expect(service.checkDeferredShellWait('op_end', 'call_1')).resolves.toBe(
      'operation_ended',
    );
  });

  it('awaits while a step is executing', async () => {
    await saveStatus('op_live', 'running');
    await coordinator.tryClaimStep('op_live', 2, 60, 'owner');

    await expect(service.checkDeferredShellWait('op_live', 'call_1')).resolves.toBe('awaiting');
  });

  it('awaits an approved call whose resume step runs before the status is saved', async () => {
    // The approval resume flips the status in memory only; the persisted one
    // stays `waiting_for_human` until the step that runs the command saves.
    await saveStatus('op_approved', 'waiting_for_human');
    await coordinator.tryClaimStep('op_approved', 2, 60, 'owner');

    await expect(service.checkDeferredShellWait('op_approved', 'call_1')).resolves.toBe('awaiting');
  });

  it('gives up on a parked run with no step executing', async () => {
    // Parked on something else: its pause names no placeholder for this call.
    await saveStatus('op_parked', 'waiting_for_async_tool');

    await expect(service.checkDeferredShellWait('op_parked', 'call_1')).resolves.toBe(
      'no_step_in_flight',
    );
  });

  it('gives up on a running run whose step died', async () => {
    // The step that dispatched the command died (e.g. its Pod was replaced
    // mid-step): its lock expired and its durable lease went stale.
    await saveStatus('op_dead', 'running');
    vi.spyOn(AgentOperationModel.prototype, 'findById').mockResolvedValue({
      status: 'running',
      updatedAt: new Date(Date.now() - 10 * 60_000),
    } as any);

    await expect(service.checkDeferredShellWait('op_dead', 'call_1')).resolves.toBe(
      'no_step_in_flight',
    );
  });

  describe('a call no running step parks', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('stops asking for resends once the grace window from the first miss is over', async () => {
      // The step that dispatched the command moved on without parking it, and
      // later steps of the same run keep the lock: the run is busy, but nothing
      // will ever write this call's placeholder.
      vi.useFakeTimers({ now: new Date('2026-12-18T00:00:00Z'), toFake: ['Date'] });
      await saveStatus('op_busy', 'running');
      await coordinator.tryClaimStep('op_busy', 2, 3600, 'owner');

      await expect(service.checkDeferredShellWait('op_busy', 'call_1')).resolves.toBe('awaiting');

      vi.setSystemTime(Date.now() + DEFERRED_SHELL_MISS_GRACE_MS - 1000);
      await expect(service.checkDeferredShellWait('op_busy', 'call_1')).resolves.toBe('awaiting');

      vi.setSystemTime(Date.now() + 2000);
      await expect(service.checkDeferredShellWait('op_busy', 'call_1')).resolves.toBe(
        'wait_expired',
      );
      // Bounded per call: another call of the same run gets its own window.
      await expect(service.checkDeferredShellWait('op_busy', 'call_2')).resolves.toBe('awaiting');
    });
  });

  it('awaits a step admitted without a lock while its lease is fresh', async () => {
    // `tryClaimStep` fails open on a Redis error and takes no lock; the step
    // still refreshes the durable lease and can still park the call.
    await saveStatus('op_unlocked', 'running');
    vi.spyOn(AgentOperationModel.prototype, 'findById').mockResolvedValue({
      status: 'running',
      updatedAt: new Date(),
    } as any);

    await expect(service.checkDeferredShellWait('op_unlocked', 'call_1')).resolves.toBe('awaiting');
  });
});
