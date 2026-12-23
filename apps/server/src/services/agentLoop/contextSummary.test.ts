import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ContextEstimateSchema, RouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { contextSummary, publicEstimate } from './contextSummary';
import type { LockedTurn } from './state';

const deps = vi.hoisted(() => ({
  authorizeProjection: vi.fn(),
  attempts: vi.fn(),
  parkedContext: vi.fn(),
  loadActions: vi.fn(),
  loadSpine: vi.fn(),
  preview: vi.fn(),
  estimateBranch: vi.fn(),
  getSnapshot: vi.fn(),
  readPlan: vi.fn(),
  readTurn: vi.fn(),
}));
vi.mock('./contextAttempts', () => ({
  recentAttempts: deps.attempts,
  parkedContext: deps.parkedContext,
}));
vi.mock('./previewContext', () => ({ previewContext: deps.estimateBranch }));
vi.mock('./views', () => ({ authorizeProjection: deps.authorizeProjection }));
vi.mock('./actionState', () => ({ loadActions: deps.loadActions }));
vi.mock('./transaction', () => ({ readPlan: deps.readPlan, readTurn: deps.readTurn }));
vi.mock('./loadSpine', () => ({
  loadSpine: deps.loadSpine,
  turnHistory: async (...args: unknown[]) => ({ messages: await deps.loadSpine(...args) }),
}));
vi.mock('./delivery', () => ({
  contextService: () => ({ preview: deps.preview }),
  viewService: () => ({ getSnapshot: deps.getSnapshot }),
}));

const deployment = {} as LoopDeployment;
const caller = { userId: 'owner' };
const plan = { route: create(RouteSchema, { model: 'model', provider: 'provider' }) };
const contextJson = (disposition: string) =>
  JSON.stringify({
    disposition,
    attemptId: 'first',
    model: 'prior',
    provider: 'provider',
    input: 10,
    reserved: 5,
    window: 50,
    estimated: false,
    sections: [],
    remaining: 35,
    secret: 'private metadata',
  });
const estimate = create(ContextEstimateSchema, {
  operationId: 'op',
  generation: 1n,
  historyRev: 2n,
  model: plan.route.model,
  provider: plan.route.provider,
  input: 35n,
  window: 40n,
  budget: 30n,
  reserved: 10n,
  media: 1n,
  unknown: ['media_tokens'],
  pendingActions: 1,
  sections: [{ id: 'message', label: 'Messages', estimated: true, tokens: 35n }],
});
function fixture(phase = 'committed') {
  const turn = {
    db: {},
    row: { id: 'op', userId: caller.userId },
    state: {
      generation: 1,
      historyRev: 2,
      acceptedSeq: 7,
      epoch: 4,
      phase,
      tailMessageId: 'answer',
      contextJson: contextJson('sent'),
    },
  } as unknown as LockedTurn;
  deps.readTurn.mockResolvedValue(turn);
  return turn;
}
describe('read-only context preview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    deps.authorizeProjection.mockResolvedValue('owner');
    deps.attempts.mockResolvedValue({ attempts: [], moreAttempts: false });
    deps.readPlan.mockResolvedValue(plan);
    deps.loadActions.mockResolvedValue([{ id: 'private action' }]);
    deps.loadSpine.mockResolvedValue([{ content: 'private message' }]);
    deps.preview.mockResolvedValue(estimate);
    deps.getSnapshot.mockResolvedValue(undefined);
  });
  it('keeps the confirmed request while the next retry has no certain outcome', async () => {
    const turn = fixture('parked');
    delete turn.state.contextJson;
    deps.parkedContext.mockResolvedValue(JSON.parse(contextJson('sent')));
    const route = { iterationNo: 2, model: 'prior', provider: 'provider' };
    const attempts = [
      { ...route, attemptId: 'first', attemptNo: 1, status: 'completed', input: 10, cached: 5 },
      { ...route, attemptId: 'next', attemptNo: 2, status: 'unknown', total: 11 },
    ];
    deps.attempts.mockResolvedValue({ attempts, moreAttempts: false });
    const result = await contextSummary(turn, deployment, caller);
    expect(result).toMatchObject({ attempts, last: { attemptId: 'first', input: 10 } });
    expect(result.attempts?.[1]).not.toHaveProperty('input');
    expect(deps.getSnapshot).not.toHaveBeenCalled();
    expect(deps.parkedContext).toHaveBeenCalledOnce();
    expect(deps.preview).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('rechecks branch scope after execution retirement and never reconstructs private attempt metadata', async () => {
    const turn = fixture();
    Object.assign(turn.row, {
      topicId: 'topic',
      agentId: 'agent',
      model: 'model',
      provider: 'provider',
    });
    deps.readPlan.mockRejectedValueOnce(new ConnectError('retired', Code.FailedPrecondition));
    deps.estimateBranch.mockResolvedValue(publicEstimate(estimate));
    const result = await contextSummary(turn, deployment, caller);
    expect(deps.estimateBranch).toHaveBeenCalledWith(
      turn.db,
      deployment,
      caller,
      expect.objectContaining({
        parentMessageId: 'answer',
        topicId: 'topic',
        agentId: 'agent',
      }),
    );
    expect(result.attempts).toEqual([]);
    expect(result.last).toBeUndefined();
    expect(deps.attempts).not.toHaveBeenCalled();
    expect(deps.loadActions).not.toHaveBeenCalled();
    expect(deps.authorizeProjection).toHaveBeenCalledTimes(2);
  });
  it('does not treat a missing active snapshot as retired history', async () => {
    deps.readPlan.mockRejectedValueOnce(new ConnectError('missing', Code.FailedPrecondition));
    await expect(contextSummary(fixture('dispatched'), deployment, caller)).rejects.toThrow(
      'missing',
    );
    expect(deps.estimateBranch).not.toHaveBeenCalled();
  });
  it('does not query attempt metadata for another workspace member', async () => {
    deps.authorizeProjection.mockResolvedValue('workspace');
    await expect(contextSummary(fixture('parked'), deployment, caller)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(deps.attempts).not.toHaveBeenCalled();
    expect(deps.parkedContext).not.toHaveBeenCalled();
    expect(deps.preview).not.toHaveBeenCalled();
  });

  it('includes a committed tail and separates the prior attempt from a negative budget', async () => {
    const turn = fixture();
    const result = await contextSummary(turn, deployment, caller);
    expect(deps.loadSpine).toHaveBeenCalledWith(turn, plan, 'answer');
    expect(deps.getSnapshot).not.toHaveBeenCalled();
    expect(deps.preview).toHaveBeenCalledTimes(1);
    expect(result.last).toMatchObject({ input: 10, attemptId: 'first', model: 'prior' });
    expect(result.preview).toMatchObject({
      estimated: true,
      input: 35,
      overage: 5,
      remaining: -5,
      media: 1,
      unknown: ['media_tokens'],
      pendingActions: 1,
    });
    expect(JSON.stringify(result)).not.toContain('private');
  });
  it.each(['prepared', 'unknown', 'not_sent'])(
    'does not report %s as a confirmed provider call',
    async (disposition) => {
      const turn = fixture('running');
      delete turn.state.contextJson;
      deps.getSnapshot.mockResolvedValue({
        scope: 'owner',
        operationId: 'op',
        epoch: 4n,
        historyRev: 2n,
        generation: 1n,
        contextJson: contextJson(disposition),
      });
      expect((await contextSummary(turn, deployment, caller)).last).toBeUndefined();
      expect(deps.preview).toHaveBeenCalledWith(
        expect.objectContaining({ unknown: ['uncommitted_tail'] }),
      );
    },
  );
  it('routes active summaries through the current owner and rejects a changed recipient', async () => {
    const turn = fixture('dispatched');
    turn.state.workerId = 'worker-a';
    const result = await contextSummary(turn, deployment, caller);
    expect(deps.getSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ workerId: 'worker-a', scope: 'owner', epoch: 4n }),
    );
    expect(JSON.stringify(result)).not.toContain('worker-a');
    deps.readTurn.mockResolvedValue({ ...turn, state: { ...turn.state, workerId: 'worker-b' } });
    await expect(contextSummary(turn, deployment, caller)).rejects.toMatchObject({
      code: Code.Aborted,
    });
  });
  it('rejects non-owner access before loading any source', async () => {
    deps.authorizeProjection.mockResolvedValue('workspace');
    await expect(contextSummary(fixture(), deployment, caller)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(deps.loadSpine).not.toHaveBeenCalled();
    expect(deps.preview).not.toHaveBeenCalled();
  });
  it('rechecks access after RPC', async () => {
    deps.authorizeProjection.mockResolvedValueOnce('owner').mockResolvedValueOnce('workspace');
    await expect(contextSummary(fixture(), deployment, caller)).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
  });
  it.each(['epoch', 'historyRev', 'generation', 'acceptedSeq'])(
    'invalidates a changed %s',
    async (key) => {
      const turn = fixture();
      deps.readTurn.mockResolvedValue({ ...turn, state: { ...turn.state, [key]: 9 } });
      await expect(contextSummary(turn, deployment, caller)).rejects.toMatchObject({
        code: Code.Aborted,
      });
    },
  );
  it('projects the runtime threshold separately from the safety margin and budget', () => {
    const route = create(RouteSchema, { safetyMargin: 5n });
    expect(publicEstimate(estimate, route, 25)).toMatchObject({
      budget: 30,
      compression: 'may_compress',
      compressionThreshold: 25,
      safetyMargin: 5,
    });
    expect(publicEstimate(estimate, route, 80)).toMatchObject({
      compression: 'none',
      compressionThreshold: 80,
    });
    expect(publicEstimate(estimate, route).compressionThreshold).toBeUndefined();
  });
  it('shows the size at which the conversation is really compacted', async () => {
    const compact = (compression: object) => ({
      ...plan,
      contextJson: JSON.stringify({ compression, modelParameters: {} }),
    });
    const threshold = async (compression: object) => {
      deps.readPlan.mockResolvedValue(compact(compression));
      return (await contextSummary(fixture(), deployment, caller)).preview.compressionThreshold;
    };
    const window = { enabled: true, maxWindowToken: 200_000 };
    // Half of the window, minus the margin for what the estimate misses.
    expect(await threshold(window)).toBe(80_000);
    expect(await threshold({ ...window, enabled: false })).toBeUndefined();
    deps.loadSpine.mockResolvedValue([{ content: '<compressed_history_summary>\nearlier' }]);
    expect(await threshold(window)).toBe(104_000);
  });

  it('rejects stale routes and cannot round an unsafe counter', async () => {
    deps.preview.mockResolvedValue({ ...estimate, model: 'other' });
    await expect(contextSummary(fixture(), deployment, caller)).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    expect(() => publicEstimate({ ...estimate, input: 2n ** 54n })).toThrow(
      'Invalid context count',
    );
  });
});
