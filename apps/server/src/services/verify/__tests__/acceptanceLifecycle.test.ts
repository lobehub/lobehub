// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompletionLifecycle } from '@/server/services/agentRuntime/CompletionLifecycle';

import type * as AcceptanceServiceModule from '../acceptanceService';
import { instantiateVerifyPlanOnStart } from '../planInstantiation';
import { createRepairRunner } from '../repairService';

const mocks = vi.hoisted(() => ({
  goalFind: vi.fn(),
  loadRounds: vi.fn(),
  acceptanceAttachPolicyRun: vi.fn(),
  acceptanceEnsureForSubject: vi.fn(),
  acceptanceUpdate: vi.fn(),
  agentExec: vi.fn(),
  carryPassedResultsForward: vi.fn(),

  confirmPlan: vi.fn(),
  detachUndeliveredRound: vi.fn(),
  recomputeStatus: vi.fn(),
  ensureForOperation: vi.fn(),
  generateDraftPlan: vi.fn(),
  operationFindById: vi.fn(),
  resolveModelConfig: vi.fn(),
  runFindByOperation: vi.fn(),
  setMetadata: vi.fn(),
  setPlan: vi.fn(),
  taskFindById: vi.fn(),
  taskAcceptanceAttachRun: vi.fn(),
  taskAcceptanceResolve: vi.fn(),
}));

vi.mock('@/database/models/goal', () => ({
  GoalModel: vi.fn(function () {
    return { findByGraphTask: mocks.goalFind };
  }),
}));

vi.mock('../acceptanceService', async (original) => ({
  ...(await original<typeof AcceptanceServiceModule>()),
  AcceptanceService: vi.fn(function () {
    return {
      loadRounds: mocks.loadRounds,
      acceptanceModel: { update: mocks.acceptanceUpdate },
      attachPolicyRun: mocks.acceptanceAttachPolicyRun,
      ensureForSubject: mocks.acceptanceEnsureForSubject,
      recomputeStatus: mocks.recomputeStatus,
    };
  }),
}));

vi.mock('../carryForward', () => ({
  carryPassedResultsForward: mocks.carryPassedResultsForward,
}));
vi.mock('../planGenerator', () => ({
  VerifyPlanGeneratorService: vi.fn(function () {
    return {
      generateDraftPlan: mocks.generateDraftPlan,
    };
  }),
}));

vi.mock('../taskAcceptance', () => ({
  attachTaskRunToAcceptance: mocks.taskAcceptanceAttachRun,
  resolveTaskAcceptance: mocks.taskAcceptanceResolve,
}));

vi.mock('../modelConfig', () => ({
  resolveVerifyModelConfig: mocks.resolveModelConfig,
}));

vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn(function () {
    return {
      findById: mocks.taskFindById,
    };
  }),
}));

vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return {
      confirmPlan: mocks.confirmPlan,
      detachUndeliveredRound: mocks.detachUndeliveredRound,
      ensureForOperation: mocks.ensureForOperation,
      findByOperation: mocks.runFindByOperation,
      setMetadata: mocks.setMetadata,
      setPlan: mocks.setPlan,
    };
  }),
}));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn(function () {
    return { findById: mocks.operationFindById };
  }),
}));

vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: vi.fn(function () {
    return { execAgent: mocks.agentExec };
  }),
}));

const db = { transaction: async (callback: (tx: unknown) => Promise<void>) => callback(db) } as any;
const plan = [{ id: 'check-1', required: true }];

describe('Verify acceptance lifecycle', () => {
  afterEach(() => vi.restoreAllMocks());
  it('reuses the Goal acceptance checklist and supplemental check ids on a repair attempt', async () => {
    mocks.goalFind.mockResolvedValue({ id: 'goal-1' });
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'a1' },
      config: { enabled: true },
      requirement: 'Deliver the report',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Report' });
    const previousPlan = [
      { id: 'original', title: 'Report', required: true },
      { id: 'supplement', title: 'Evidence', required: true },
    ];
    mocks.loadRounds.mockResolvedValue({
      runs: [{ id: 'r1', roundIndex: 1, plan: previousPlan }],
      results: [],
    });
    mocks.ensureForOperation.mockResolvedValue({ id: 'retry' });
    await instantiateVerifyPlanOnStart(db, 'u1', { operationId: 'op2', taskId: 't1' });
    expect(mocks.setPlan).toHaveBeenCalledWith('retry', previousPlan);
    expect(mocks.confirmPlan).toHaveBeenCalledWith('retry');
    expect(mocks.acceptanceAttachPolicyRun).toHaveBeenCalledWith('retry', 'a1');
    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
  });

  /**
   * Regression: an older Goal round whose plan marked every check `required: false`
   * was copied verbatim on every retry, trapping the task in a loop where
   * `reviewGoalDelivery` errored with "Goal Acceptance has no required checks".
   */
  it('promotes an all-optional Goal plan to required on retry so review can run', async () => {
    mocks.goalFind.mockResolvedValue({ id: 'goal-1' });
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'a1' },
      config: { enabled: true },
      requirement: 'Bind menus and shortcuts',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Menus' });
    const allOptionalPlan = [
      { id: 'c1', required: false, title: 'App menu' },
      { id: 'c2', required: false, title: 'Tray menu' },
    ];
    mocks.loadRounds.mockResolvedValue({
      runs: [{ id: 'r1', plan: allOptionalPlan, roundIndex: 1 }],
      results: [],
    });
    mocks.ensureForOperation.mockResolvedValue({ id: 'retry' });

    await instantiateVerifyPlanOnStart(db, 'u1', { operationId: 'op2', taskId: 't1' });

    expect(mocks.setPlan).toHaveBeenCalledWith('retry', [
      { id: 'c1', required: true, title: 'App menu' },
      { id: 'c2', required: true, title: 'Tray menu' },
    ]);
    expect(mocks.confirmPlan).toHaveBeenCalledWith('retry');
    expect(mocks.acceptanceAttachPolicyRun).toHaveBeenCalledWith('retry', 'a1');
    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
  });

  it('keeps optional checks intact on Goal retry when at least one check is required', async () => {
    mocks.goalFind.mockResolvedValue({ id: 'goal-1' });
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'a1' },
      config: { enabled: true },
      requirement: 'Bind menus and shortcuts',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Menus' });
    const mixedPlan = [
      { id: 'c1', required: true, title: 'App menu' },
      { id: 'c2', required: false, title: 'Nice-to-have polish' },
    ];
    mocks.loadRounds.mockResolvedValue({
      runs: [{ id: 'r1', plan: mixedPlan, roundIndex: 1 }],
      results: [],
    });
    mocks.ensureForOperation.mockResolvedValue({ id: 'retry' });

    await instantiateVerifyPlanOnStart(db, 'u1', { operationId: 'op2', taskId: 't1' });

    expect(mocks.setPlan).toHaveBeenCalledWith('retry', mixedPlan);
  });

  it('attaches the verify run to the task acceptance that owns its policy', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true },
      requirement: 'The novel is complete and coherent',
    });
    mocks.taskFindById.mockResolvedValue({
      instruction: 'Write a science-fiction novel',
      name: 'Novel',
    });
    mocks.runFindByOperation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'run-1', plan });

    await instantiateVerifyPlanOnStart(
      db,
      'user-1',
      { operationId: 'operation-1', taskId: 'task-1' },
      'workspace-1',
    );

    expect(mocks.acceptanceAttachPolicyRun).toHaveBeenCalledWith('run-1', 'acceptance-1');
  });

  /**
   * Regression: a run that failed at dispatch was over before its plan was
   * split, and in queue mode its completion ran in another process — the
   * round landed after the release had looked for it and stayed `planned`.
   */
  it('releases the round once it lands when the run already failed', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true },
      requirement: 'The novel is complete and coherent',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Novel' });
    const round = { id: 'run-1', acceptanceId: 'acceptance-1', plan, status: 'planned' };
    mocks.runFindByOperation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'run-1', plan })
      .mockResolvedValue(round);
    mocks.operationFindById.mockResolvedValue({ parentOperationId: null, status: 'error' });
    mocks.detachUndeliveredRound.mockResolvedValue(true);

    await instantiateVerifyPlanOnStart(db, 'user-1', { operationId: 'operation-1', taskId: 't' });

    expect(mocks.acceptanceAttachPolicyRun).toHaveBeenCalledWith('run-1', 'acceptance-1');
    expect(mocks.detachUndeliveredRound).toHaveBeenCalledWith('run-1');
    expect(mocks.recomputeStatus).toHaveBeenCalledWith('acceptance-1');
  });

  /**
   * Regression: the builder authored and confirmed its own plan through the CLI,
   * so this function found a plan and returned before the attach below it. The
   * round stayed orphaned from the Task's Acceptance, passed verification, and
   * the Goal review then errored with "no Acceptance" — parking a delivery that
   * met every criterion on a human decision gate.
   */
  it('binds a plan the builder authored itself to the task acceptance', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true },
      requirement: 'Cut an isolated worktree',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Worktree' });
    const authored = { acceptanceId: null, id: 'run-1', plan, planConfirmedAt: new Date() };
    mocks.runFindByOperation.mockResolvedValue(authored);

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    // The plan is the builder's — regenerating it is exactly what the early
    // return protects — but the round still has to belong to the Acceptance.
    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
    expect(mocks.taskAcceptanceAttachRun).toHaveBeenCalledWith(
      db,
      'user-1',
      { acceptanceId: 'acceptance-1', run: authored },
      undefined,
    );
  });

  /**
   * Regression: an unconfirmed builder plan was bound too. It stayed the
   * Acceptance's newest round as a draft, and the next attempt folded into it — so
   * the round a later attempt ran in carried an operation that was not running.
   */
  it('leaves an unconfirmed builder plan unbound', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true },
      requirement: 'Cut an isolated worktree',
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Worktree' });
    mocks.runFindByOperation.mockResolvedValue({
      acceptanceId: null,
      id: 'run-1',
      plan,
      planConfirmedAt: null,
    });

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    expect(mocks.taskAcceptanceAttachRun).not.toHaveBeenCalled();
    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
  });

  it('skips instantiation for a recurring task, even when an Acceptance policy exists', async () => {
    // A failed acceptance pauses the task, and `paused` is permanently off the
    // cron — so a recurring task must never get a verify plan in the first place.
    mocks.taskFindById.mockResolvedValue({ automationMode: 'schedule', id: 'task-1' });
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true, verifyRubricId: 'rubric-1' },
    });

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    expect(mocks.taskAcceptanceResolve).not.toHaveBeenCalled();
    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
    expect(mocks.confirmPlan).not.toHaveBeenCalled();
  });

  it('keeps an empty Acceptance opted out of verification', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: {},
    });

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    expect(mocks.generateDraftPlan).not.toHaveBeenCalled();
  });

  it('AI-decomposes an undecomposed requirement into named criteria, holistic as fallback', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true, verifierAgentId: 'verifier-1' },
      requirement: 'Deliver a runnable repro under ~/WikiSkill-Repro',
    });
    mocks.taskFindById.mockResolvedValue({ instruction: 'Build the repro', name: 'Repro' });
    mocks.resolveModelConfig.mockResolvedValue({ model: 'glm-slow', provider: 'zhipu' });
    mocks.runFindByOperation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'run-1', plan });

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    // The split runs on the pinned plan model, never the verifier agent's model.
    expect(mocks.resolveModelConfig).not.toHaveBeenCalled();
    expect(mocks.generateDraftPlan).toHaveBeenCalledWith(
      expect.objectContaining({
        context: 'Deliver a runnable repro under ~/WikiSkill-Repro',
        enableAiGeneration: true,
        holisticFallback: true,
      }),
    );
    expect(mocks.generateDraftPlan.mock.calls[0][0]).not.toHaveProperty('modelConfig');
  });

  it('does not spend an AI call when the task already picked its criteria', async () => {
    mocks.taskAcceptanceResolve.mockResolvedValue({
      acceptance: { id: 'acceptance-1' },
      config: { enabled: true, verifyRubricId: 'rubric-1' },
    });
    mocks.taskFindById.mockResolvedValue({ name: 'Repro' });
    mocks.runFindByOperation
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'run-1', plan });

    await instantiateVerifyPlanOnStart(db, 'user-1', {
      operationId: 'operation-1',
      taskId: 'task-1',
    });

    expect(mocks.resolveModelConfig).not.toHaveBeenCalled();
    expect(mocks.generateDraftPlan).toHaveBeenCalledWith(
      expect.objectContaining({ enableAiGeneration: false, holisticFallback: false }),
    );
  });

  it.each(['normal', 'heterogeneous'])(
    'does not report a spawned repair after %s preparation fails',
    async (runtime) => {
      mocks.operationFindById.mockResolvedValue({ parentOperationId: null });
      mocks.runFindByOperation.mockResolvedValue({ id: 'source', plan });
      mocks.ensureForOperation.mockResolvedValue({ id: 'repair-run' });
      mocks.confirmPlan.mockRejectedValue(new Error('Plan write failed'));
      const complete = vi
        .spyOn(CompletionLifecycle.prototype, 'completeOperation')
        .mockResolvedValue(undefined);
      mocks.agentExec.mockImplementation(async ({ onOperationCreated }) => {
        try {
          await onOperationCreated('repair-op');
        } catch (error) {
          if (runtime === 'heterogeneous') throw error;
          return { operationId: 'repair-op', success: false };
        }
        throw new Error('Unexpected dispatch');
      });
      const runner = createRepairRunner({
        agentId: 'a',
        db,
        maxRepairRounds: 2,
        topicId: 't',
        userId: 'u',
      });
      expect(
        await runner!({ failedItemIds: ['check-1'], instruction: 'Fix', operationId: 'source' }),
      ).toBeNull();
      expect(complete).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: 'repair-op',
          error: { type: 'ServerAgentRuntimeError', message: 'Plan write failed' },
        }),
        'error',
      );
      expect(mocks.acceptanceAttachPolicyRun).not.toHaveBeenCalled();
    },
  );

  it('attaches an auto-repair verify run as the next round of the same acceptance', async () => {
    mocks.operationFindById.mockResolvedValue({ parentOperationId: null });
    let confirmed = false;
    let attached = false;
    let stateAtStart: boolean[] = [];
    const start = async () => {
      stateAtStart = [confirmed, attached];
    };
    mocks.agentExec.mockImplementation(async ({ onOperationCreated }) => {
      await onOperationCreated?.('repair-operation');
      await start();
      return { operationId: 'repair-operation', success: true };
    });
    mocks.confirmPlan.mockImplementation(async () => {
      confirmed = true;
    });
    mocks.acceptanceAttachPolicyRun.mockImplementation(async () => {
      attached = true;
    });
    mocks.runFindByOperation.mockResolvedValue({
      acceptanceId: 'acceptance-1',
      id: 'source-run',
      metadata: { maxRepairRounds: 2 },
      plan,
    });
    mocks.ensureForOperation.mockResolvedValue({ id: 'repair-run' });

    const runner = createRepairRunner({
      agentId: 'agent-1',
      db,
      maxRepairRounds: 2,
      taskId: 'task-1',
      topicId: 'topic-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
    });
    const result = await runner!({
      failedItemIds: ['check-1'],
      instruction: 'Fix the failed check',
      operationId: 'source-operation',
    });

    expect(result).toEqual({ repairOperationId: 'repair-operation' });
    expect(stateAtStart).toEqual([true, true]);
    expect(mocks.agentExec).toHaveBeenCalledWith(
      expect.objectContaining({
        additionalPluginIds: ['builtin-acceptance-evidence'],
        taskId: 'task-1',
      }),
    );
    expect(mocks.acceptanceAttachPolicyRun).toHaveBeenCalledWith('repair-run', 'acceptance-1');
    // Checks the repair was not asked to fix keep their earned verdict.
    expect(mocks.carryPassedResultsForward).toHaveBeenCalledWith(
      db,
      'user-1',
      expect.objectContaining({
        excludeItemIds: ['check-1'],
        operationId: 'repair-operation',
        sourceRunId: 'source-run',
        targetRunId: 'repair-run',
      }),
      'workspace-1',
    );
  });
});

vi.mock('@/server/services/task', () => ({ TaskService: vi.fn() }));
