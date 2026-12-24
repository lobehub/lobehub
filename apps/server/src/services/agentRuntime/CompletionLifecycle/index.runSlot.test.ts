// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SettleAgentRunFeeParams } from '@/business/server/agent-run/runFee';

import { hookDispatcher } from '../hooks';
import { CompletionLifecycle } from '.';

const { releaseAgentRunSlot, settleAgentRunFee } = vi.hoisted(() => ({
  releaseAgentRunSlot: vi.fn(),
  settleAgentRunFee: vi.fn(async (_params: SettleAgentRunFeeParams) => {}),
}));

vi.mock('@/server/services/agentRuntime/runSlots', () => ({ releaseAgentRunSlot }));
vi.mock('@/business/server/agent-run/runFee', () => ({ settleAgentRunFee }));
vi.mock('@/database/models/work', () => import('./testUtils').then((m) => m.workModelModule()));
vi.mock('@/database/models/topic', () => import('./testUtils').then((m) => m.topicModelModule()));
vi.mock('@/business/server/agent-run/agentInterventionReview', () =>
  import('./testUtils').then((m) => m.agentInterventionReviewModule()),
);
vi.mock('@/business/server/agent-run/notifyAgentRunCompleted', () =>
  import('./testUtils').then((m) => m.notifyAgentRunCompletedModule()),
);
vi.mock('../agentInterventionNotification', () =>
  import('./testUtils').then((m) => m.agentInterventionNotificationModule()),
);
vi.mock('@/server/services/workRegistration', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  registerWorksForOperation: vi.fn(),
}));

const buildLifecycle = (workspaceId?: string) => {
  const lifecycle = new CompletionLifecycle({} as any, 'user-1', workspaceId);
  (lifecycle as any).agentOperationModel = {
    findById: vi.fn(async () => null),
    recordCompletion: vi.fn(async () => true),
    sumChildUsage: vi.fn(async () => undefined),
  };
  (lifecycle as any).messageModel = { update: vi.fn(async () => ({ success: true })) };
  vi.spyOn(hookDispatcher, 'dispatch').mockResolvedValue(undefined as any);
  vi.spyOn(hookDispatcher, 'unregister').mockImplementation(function () {});
  return lifecycle;
};

const state = (status: string) => ({
  host: { hooks: [] },
  messages: [{ content: 'reply', role: 'assistant' }],
  origin: { agentId: 'agt_1', userId: 'user-1' },
  status,
});

describe('CompletionLifecycle.dispatchHooks — visitor-funded resources', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it.each(['done', 'error', 'interrupted'])(
    'uses the personal visitor on %s and redelivery',
    async (reason) => {
      const shareVisitor = {
        visitorScope: { provider: 'p', workspaceId: null },
        visitorUserId: 'visitor',
      };
      const snapshot = { ...state(reason), principal: { actor: { shareVisitor } } };
      for (const workspace of ['creator-workspace', 'another-workspace']) {
        await buildLifecycle(workspace).dispatchHooks('op', snapshot, reason);
      }
      expect(releaseAgentRunSlot.mock.calls).toEqual([
        [{ userId: 'visitor', workspaceId: null }, 'op'],
        [{ userId: 'visitor', workspaceId: null }, 'op'],
      ]);
      expect(settleAgentRunFee.mock.calls.map(([params]) => params.userId)).toEqual([
        'visitor',
        'visitor',
      ]);
      expect(snapshot.origin.userId).toBe('user-1');
    },
  );

  it('uses the conversation Workspace even when the executor is personal', async () => {
    const shareVisitor = {
      visitorScope: { provider: 'p', workspaceId: 'conversation' },
      visitorUserId: 'visitor',
    };
    await buildLifecycle().dispatchHooks(
      'op',
      {
        ...state('done'),
        principal: { actor: { shareVisitor } },
      },
      'done',
    );
    const owner = { userId: 'visitor', workspaceId: 'conversation' };
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(owner, 'op');
    expect(settleAgentRunFee).toHaveBeenCalledWith(expect.objectContaining(owner));
  });

  it('recovers the payer from the operation when the coordinator loses the step state', async () => {
    const lifecycle = buildLifecycle('creator-workspace');
    const visitorRunOwner = { userId: 'visitor', workspaceId: null };
    (lifecycle as any).agentOperationModel.findById.mockResolvedValue({
      metadata: { visitorRunOwner },
    });
    await lifecycle.dispatchHooks('op', { status: 'error' }, 'error');
    expect(releaseAgentRunSlot).toHaveBeenCalledWith(visitorRunOwner, 'op');
    expect(settleAgentRunFee).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'error', userId: 'visitor' }),
    );
  });

  it('keeps a creator-funded run on the executor', async () => {
    await buildLifecycle().dispatchHooks(
      'op',
      {
        ...state('done'),
        principal: { actor: { shareVisitor: { visitorUserId: 'visitor' } } },
      },
      'done',
    );
    expect(settleAgentRunFee).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user-1' }));
  });
});

describe('CompletionLifecycle.dispatchHooks — concurrency slot', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    releaseAgentRunSlot.mockReset();
  });

  it.each(['done', 'error', 'interrupted'])(
    'frees the slot when the run ends in %s',
    async (reason) => {
      await buildLifecycle().dispatchHooks('op-1', state(reason), reason, {
        skipErrorMessageWrite: true,
      });

      expect(releaseAgentRunSlot).toHaveBeenCalledWith({ userId: 'user-1' }, 'op-1');
    },
  );

  it("frees the Workspace's slot of a Workspace run", async () => {
    await buildLifecycle('ws-1').dispatchHooks('op-1', state('done'), 'done');

    expect(releaseAgentRunSlot).toHaveBeenCalledWith(
      { userId: 'user-1', workspaceId: 'ws-1' },
      'op-1',
    );
  });

  it('frees the slot while the run waits on a human decision', async () => {
    await buildLifecycle().dispatchHooks('op-1', state('waiting_for_human'), 'waiting_for_human');

    expect(releaseAgentRunSlot).toHaveBeenCalledWith({ userId: 'user-1' }, 'op-1');
  });

  it.each(['waiting_for_async_tool', 'waiting_for_client'])(
    'keeps the slot while the same run is parked in %s',
    async (reason) => {
      await buildLifecycle().dispatchHooks('op-1', state(reason), reason);

      expect(releaseAgentRunSlot).not.toHaveBeenCalled();
    },
  );
});

describe('CompletionLifecycle.dispatchHooks — run fee', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    settleAgentRunFee.mockReset();
    settleAgentRunFee.mockImplementation(async () => {});
  });

  it.each(['done', 'error', 'interrupted', 'waiting_for_human'])(
    'settles the fee with the terminal reason %s',
    async (reason) => {
      await buildLifecycle().dispatchHooks(
        'op-1',
        { ...state(reason), createdAt: new Date(Date.now() - 45_000).toISOString() },
        reason,
        { skipErrorMessageWrite: true },
      );

      expect(settleAgentRunFee).toHaveBeenCalledWith({
        durationMs: expect.any(Number),
        operationId: 'op-1',
        reason,
        userId: 'user-1',
      });
      expect(settleAgentRunFee.mock.calls[0]?.[0].durationMs).toBeGreaterThanOrEqual(45_000);
    },
  );

  it.each(['waiting_for_async_tool', 'waiting_for_client'])(
    'leaves the fee held while the same run is parked in %s',
    async (reason) => {
      await buildLifecycle().dispatchHooks('op-1', state(reason), reason);

      expect(settleAgentRunFee).not.toHaveBeenCalled();
    },
  );

  it('still dispatches completion hooks when settling the fee fails', async () => {
    settleAgentRunFee.mockRejectedValue(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await buildLifecycle().dispatchHooks('op-1', state('done'), 'done');

    expect(hookDispatcher.dispatch).toHaveBeenCalledWith(
      'op-1',
      'onComplete',
      expect.anything(),
      [],
    );
  });
});
