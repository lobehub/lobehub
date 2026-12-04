// @vitest-environment node
import { isClosedByRetirement } from '@lobechat/utils/verify/acceptanceStatus';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AcceptanceService } from '../acceptanceService';

/**
 * A task acceptance carries its task through the lifecycle: when the delivery
 * lands (`delivered`) the task completes, and a reject reopens it. Goal graph
 * tasks and recurring tasks are driven elsewhere and stay out of it.
 */
const mocks = vi.hoisted(() => ({
  distilRejections: vi.fn(),
  findById: vi.fn(),
  findPolicyById: vi.fn(),
  findReportByRun: vi.fn(),
  goalFindByGraphTask: vi.fn(),
  goalLockById: vi.fn(),
  isRetiredGoalTask: vi.fn(),
  settleTaskPolicyStatus: vi.fn(),
  listByAcceptance: vi.fn(),
  setDecision: vi.fn(),
  taskFindById: vi.fn(),
  taskResolve: vi.fn(),
  taskWithdrawCompletionRequest: vi.fn(),
  taskServiceUpdateStatus: vi.fn(),
  taskTopicFindByTaskId: vi.fn(),
  taskUpdateStatusIfCurrent: vi.fn(),
  updatePolicyStatus: vi.fn(),
  updateStatus: vi.fn(),
}));

vi.mock('@/database/models/acceptance', () => ({
  AcceptanceModel: vi.fn(function () {
    return {
      findById: mocks.findById,
      findPolicyById: mocks.findPolicyById,
      settleTaskPolicyStatus: mocks.settleTaskPolicyStatus,
      updatePolicyStatus: mocks.updatePolicyStatus,
      updateStatus: mocks.updateStatus,
    };
  }),
}));
vi.mock('@/database/models/verifyRun', () => ({
  VerifyRunModel: vi.fn(function () {
    return { listByAcceptance: mocks.listByAcceptance, setDecision: mocks.setDecision };
  }),
}));
vi.mock('@/database/models/verifyCheckResult', () => ({ VerifyCheckResultModel: vi.fn() }));
vi.mock('@/database/models/verifyEvidence', () => ({ VerifyEvidenceModel: vi.fn() }));
vi.mock('@/database/models/verifyReport', () => ({
  VerifyReportModel: vi.fn(function () {
    return { findByRun: mocks.findReportByRun };
  }),
}));
vi.mock('@/database/models/task', () => ({
  TaskModel: vi.fn(function () {
    return {
      findById: mocks.taskFindById,
      resolve: mocks.taskResolve,
      withdrawCompletionRequest: mocks.taskWithdrawCompletionRequest,
      updateStatusIfCurrent: mocks.taskUpdateStatusIfCurrent,
    };
  }),
}));
vi.mock('@/database/models/taskTopic', () => ({
  TaskTopicModel: vi.fn(function () {
    return { findByTaskId: mocks.taskTopicFindByTaskId };
  }),
}));
vi.mock('@/database/models/goal', () => ({
  GoalModel: vi.fn(function () {
    return { findByGraphTask: mocks.goalFindByGraphTask, lockById: mocks.goalLockById };
  }),
}));
vi.mock('@/database/models/topic', () => ({ TopicModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/server/services/task', () => ({
  TaskService: vi.fn(function () {
    return { updateStatus: mocks.taskServiceUpdateStatus };
  }),
}));
vi.mock('@/server/workflows/expertiseRejection', () => ({
  ExpertiseRejectionWorkflow: { trigger: mocks.distilRejections },
}));

// A goal-guarded reject runs in a transaction; the mocked models ignore the handle.
const db = { transaction: (run: (tx: unknown) => unknown) => run(db) };
const service = () => new AcceptanceService(db as any, 'user-1');

const taskAcceptance = (status: string) => ({
  id: 'acc-1',
  status,
  subjectId: 'task_1',
  subjectType: 'task',
});

describe('AcceptanceService task lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findPolicyById.mockImplementation((...args: unknown[]) => mocks.findById(...args));
    mocks.goalFindByGraphTask.mockResolvedValue(undefined);
    mocks.goalLockById.mockImplementation(async (id: string) => ({ archivedAt: null, id }));
    mocks.isRetiredGoalTask.mockResolvedValue(false);
    // Mirrors AcceptanceModel.settleTaskPolicyStatus: closes a settled status on
    // a retired goal node, keeps a user's terminal decision, writes on change.
    mocks.settleTaskPolicyStatus.mockImplementation(async (id: string, status: string) => {
      const row = await mocks.findById(id);
      if (row?.status === 'accepted' || row?.status === 'closed') return row.status;
      const next =
        isClosedByRetirement(status) && (await mocks.isRetiredGoalTask(row?.subjectId))
          ? 'closed'
          : status;
      if (next !== row?.status) await mocks.updatePolicyStatus(id, next);
      return next;
    });
    mocks.taskResolve.mockResolvedValue({ automationMode: null, id: 'task_1', status: 'running' });
    // The row read back after the completion write.
    mocks.taskFindById.mockResolvedValue({ id: 'task_1', status: 'completed' });
    mocks.taskServiceUpdateStatus.mockResolvedValue({});
    // No run of the task is going unless a test says so.
    mocks.taskTopicFindByTaskId.mockResolvedValue([]);
    mocks.taskWithdrawCompletionRequest.mockResolvedValue(true);
  });

  describe('delivered → task completed', () => {
    // The stored acceptance row: the rollup writes to it, later reads see it.
    let stored: ReturnType<typeof taskAcceptance>;

    beforeEach(() => {
      stored = taskAcceptance('verifying');
      mocks.findById.mockImplementation(async () => ({ ...stored }));
      mocks.updatePolicyStatus.mockImplementation(async (_id: string, status: string) => {
        stored.status = status;
      });
      // An ingested round: no verify pipeline status, settled by its report.
      mocks.listByAcceptance.mockResolvedValue([{ id: 'run-1', roundIndex: 1, status: null }]);
      mocks.findReportByRun.mockResolvedValue({ id: 'report-1' });
    });

    it('completes the task when an ingested round delivers', async () => {
      await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');

      expect(mocks.updatePolicyStatus).toHaveBeenCalledWith('acc-1', 'delivered');
      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
        id: 'task_1',
        status: 'completed',
      });
    });

    it('hands the publishing run to the completion so the task does not interrupt it', async () => {
      // An agent ingesting acceptance for the task it is running: interrupting
      // that run mid-command surfaced as a refused tool call and stopped it.
      mocks.listByAcceptance.mockResolvedValue([
        {
          id: 'run-1',
          metadata: { origin: { operationId: 'op-self' } },
          roundIndex: 1,
          status: null,
        },
      ]);
      mocks.taskServiceUpdateStatus.mockResolvedValue({ completionDeferred: true });
      mocks.taskFindById.mockResolvedValue({ id: 'task_1', status: 'running' });

      await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');
      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
        id: 'task_1',
        operationId: 'op-self',
        status: 'completed',
      });
    });

    describe('a round that does not name the run the task is executing', () => {
      // The task's agent published with its session variables unset, a person
      // published from a terminal, or another Agent published it. Completing
      // then interrupted the task's run mid-publish: the agent read a refused
      // command, stopped, and published the same round again.
      beforeEach(() => {
        mocks.taskTopicFindByTaskId.mockResolvedValue([
          { operationId: 'op-earlier', status: 'completed', topicId: 'tpc-earlier' },
          { operationId: 'op-task', status: 'running', topicId: 'tpc-task' },
        ]);
        mocks.taskServiceUpdateStatus.mockResolvedValue({ completionDeferred: true });
        mocks.taskFindById.mockResolvedValue({
          context: { completion: { requestedByOperationId: 'op-task' } },
          id: 'task_1',
          status: 'running',
        });
      });

      it('waits for the task run when the round names no publishing run', async () => {
        await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');
        expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
          id: 'task_1',
          operationId: 'op-task',
          status: 'completed',
        });
      });

      it('waits for the task run when another run published the round', async () => {
        mocks.listByAcceptance.mockResolvedValue([
          {
            id: 'run-1',
            metadata: { origin: { operationId: 'op-other' } },
            roundIndex: 1,
            status: null,
          },
        ]);

        await service().recomputeStatus('acc-1');
        expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
          id: 'task_1',
          operationId: 'op-task',
          status: 'completed',
        });
      });

      it('withdraws that deferred completion when a reject lands meanwhile', async () => {
        stored.status = 'delivered';
        mocks.taskResolve
          .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
          .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
          .mockResolvedValue({
            automationMode: null,
            context: { completion: { requestedByOperationId: 'op-task' } },
            id: 'task_1',
            status: 'running',
          });
        mocks.taskServiceUpdateStatus.mockImplementationOnce(async () => {
          stored.status = 'rejected';
          return { completionDeferred: true };
        });

        await expect(service().completeTaskForDelivery('acc-1', 'task_1')).resolves.toBe(
          'rejected',
        );
        expect(mocks.taskWithdrawCompletionRequest).toHaveBeenCalledWith('task_1', 'op-task');
      });
    });

    it('leaves a server-verified round to driveTaskFromVerify', async () => {
      // A failed round may still be auto-repaired; settle drives the task once.
      mocks.listByAcceptance.mockResolvedValue([{ id: 'run-1', roundIndex: 1, status: 'failed' }]);

      await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('completes the task when an acceptance flow delivers its round', async () => {
      // `AcceptanceFlowModel.complete()` stamps the round `delivered` itself.
      mocks.listByAcceptance.mockResolvedValue([
        { id: 'run-1', roundIndex: 1, status: 'delivered' },
      ]);

      await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');
      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
        id: 'task_1',
        status: 'completed',
      });
    });

    it('leaves an already completed task alone when the status did not change', async () => {
      stored.status = 'delivered';
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        id: 'task_1',
        status: 'completed',
      });

      await service().recomputeStatus('acc-1');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('retries a completion that failed on the delivering recompute', async () => {
      // First recompute delivers, but completing the task fails and it stays open.
      mocks.taskServiceUpdateStatus.mockRejectedValueOnce(new Error('interrupt failed'));
      mocks.taskFindById.mockResolvedValueOnce({ id: 'task_1', status: 'running' });
      await service().recomputeStatus('acc-1');
      expect(stored.status).toBe('delivered');

      // A later recompute (status unchanged) completes it.
      await service().recomputeStatus('acc-1');
      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledTimes(2);
      expect(mocks.taskServiceUpdateStatus).toHaveBeenLastCalledWith({
        id: 'task_1',
        status: 'completed',
      });
    });

    it('leaves a Goal graph task to its coordinator', async () => {
      mocks.goalFindByGraphTask.mockResolvedValue({ id: 'goal-1' });

      await service().recomputeStatus('acc-1');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('leaves a recurring task on its schedule', async () => {
      mocks.taskResolve.mockResolvedValue({
        automationMode: 'schedule',
        id: 'task_1',
        status: 'scheduled',
      });

      await service().recomputeStatus('acc-1');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('does not touch an already completed task', async () => {
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        id: 'task_1',
        status: 'completed',
      });

      await service().recomputeStatus('acc-1');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('still settles the acceptance when completing the task fails', async () => {
      mocks.taskServiceUpdateStatus.mockRejectedValueOnce(new Error('cascade failed'));

      await expect(service().recomputeStatus('acc-1')).resolves.toBe('delivered');
      expect(mocks.updatePolicyStatus).toHaveBeenCalledWith('acc-1', 'delivered');
    });

    describe('a round that settles after its goal node was retired', () => {
      // Retirement closes only what is already waiting; a round still verifying
      // lands later and must not reopen a sign-off for work the Goal dropped.
      beforeEach(() => {
        mocks.isRetiredGoalTask.mockResolvedValue(true);
      });

      it.each([
        ['delivered', 'failed'],
        ['delivered', 'delivered'],
        ['errored', 'errored'],
      ])('closes instead of %s (round %s) and leaves the task alone', async (_, roundStatus) => {
        mocks.listByAcceptance.mockResolvedValue([
          { id: 'run-1', roundIndex: 1, status: roundStatus },
        ]);

        await expect(service().recomputeStatus('acc-1')).resolves.toBe('closed');
        expect(mocks.updatePolicyStatus).toHaveBeenCalledWith('acc-1', 'closed');
        expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
      });

      it('closes a round that comes back only planned', async () => {
        mocks.listByAcceptance.mockResolvedValue([
          { id: 'run-1', roundIndex: 1, status: 'planned' },
        ]);

        await expect(service().recomputeStatus('acc-1')).resolves.toBe('closed');
        expect(mocks.updatePolicyStatus).toHaveBeenCalledWith('acc-1', 'closed');
      });

      it('keeps a round still verifying open', async () => {
        mocks.listByAcceptance.mockResolvedValue([
          { id: 'run-1', roundIndex: 1, status: 'verifying' },
        ]);
        stored.status = 'planned';

        await expect(service().recomputeStatus('acc-1')).resolves.toBe('verifying');
        expect(mocks.updatePolicyStatus).toHaveBeenCalledWith('acc-1', 'verifying');
      });
    });
  });

  describe('a reject racing the completion', () => {
    let stored: ReturnType<typeof taskAcceptance>;

    beforeEach(() => {
      stored = taskAcceptance('delivered');
      mocks.findById.mockImplementation(async () => ({ ...stored }));
    });

    it('leaves the task open when the reject already landed', async () => {
      stored.status = 'rejected';

      await expect(service().completeTaskForDelivery('acc-1', 'task_1')).resolves.toBe('rejected');
      expect(mocks.taskServiceUpdateStatus).not.toHaveBeenCalled();
    });

    it('reopens the task when the reject lands while it is being completed', async () => {
      // The reject saw an unfinished task, so it had nothing to reopen.
      mocks.taskResolve
        .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
        .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
        .mockResolvedValue({ automationMode: null, id: 'task_1', status: 'completed' });
      mocks.taskServiceUpdateStatus.mockImplementationOnce(async () => {
        stored.status = 'rejected';
      });

      await expect(service().completeTaskForDelivery('acc-1', 'task_1')).resolves.toBe('rejected');
      expect(mocks.taskUpdateStatusIfCurrent).toHaveBeenCalledWith(
        'task_1',
        'completed',
        'paused',
        { completedAt: null },
      );
    });

    it('withdraws a deferred completion when the reject lands while it is being deferred', async () => {
      // The reject read the task before the marker existed, so it had nothing to withdraw.
      const deferredTask = {
        automationMode: null,
        context: { completion: { requestedByOperationId: 'op-self' } },
        id: 'task_1',
        status: 'running',
      };
      mocks.taskResolve
        .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
        .mockResolvedValueOnce({ automationMode: null, id: 'task_1', status: 'running' })
        .mockResolvedValue(deferredTask);
      mocks.taskServiceUpdateStatus.mockImplementationOnce(async () => {
        stored.status = 'rejected';
        return { completionDeferred: true };
      });
      mocks.taskFindById.mockResolvedValueOnce(deferredTask);

      await expect(service().completeTaskForDelivery('acc-1', 'task_1', 'op-self')).resolves.toBe(
        'rejected',
      );
      expect(mocks.taskWithdrawCompletionRequest).toHaveBeenCalledWith('task_1', 'op-self');
    });

    it('reports the completion as skipped when the task could not be completed', async () => {
      // completeTaskSubject swallows the failure; the row still reads running.
      mocks.taskServiceUpdateStatus.mockRejectedValueOnce(new Error('interrupt failed'));
      mocks.taskFindById.mockResolvedValueOnce({ id: 'task_1', status: 'running' });

      await expect(service().completeTaskForDelivery('acc-1', 'task_1')).resolves.toBe('skipped');
    });

    it('completes the task when no reject intervenes', async () => {
      await expect(service().completeTaskForDelivery('acc-1', 'task_1')).resolves.toBe('completed');
      expect(mocks.taskUpdateStatusIfCurrent).not.toHaveBeenCalled();
    });
  });

  describe('accepted while the delivering run is still going', () => {
    beforeEach(() => {
      mocks.findById.mockResolvedValue(taskAcceptance('delivered'));
      mocks.listByAcceptance.mockResolvedValue([{ id: 'run-1', roundIndex: 1 }]);
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        context: { completion: { requestedByOperationId: 'op-self' } },
        id: 'task_1',
        status: 'running',
      });
    });

    it('keeps waiting for that run on accept instead of interrupting it', async () => {
      await service().accept('acc-1');

      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
        id: 'task_1',
        operationId: 'op-self',
        status: 'completed',
      });
    });

    it('keeps waiting for that run when a merged pull request accepts it', async () => {
      await service().acceptFromScmMerge('acc-1', {
        number: 1,
        repoFullName: 'lobehub/lobehub',
      } as any);

      expect(mocks.taskServiceUpdateStatus).toHaveBeenCalledWith({
        id: 'task_1',
        operationId: 'op-self',
        status: 'completed',
      });
    });
  });

  describe('rejected → task reopened', () => {
    beforeEach(() => {
      mocks.findById.mockResolvedValue(taskAcceptance('delivered'));
      mocks.listByAcceptance.mockResolvedValue([{ id: 'run-1', roundIndex: 1 }]);
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        id: 'task_1',
        status: 'completed',
      });
    });

    it('refuses a Task of a goal found archived under its lock, recording nothing', async () => {
      mocks.goalFindByGraphTask.mockResolvedValue({ archivedAt: null, id: 'goal-1' });
      mocks.goalLockById.mockResolvedValue({ archivedAt: new Date(), id: 'goal-1' });

      await expect(service().reject('acc-1', 'Fix the header')).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
      });
      expect(mocks.setDecision).not.toHaveBeenCalled();
      expect(mocks.updateStatus).not.toHaveBeenCalled();
      expect(mocks.taskUpdateStatusIfCurrent).not.toHaveBeenCalled();
    });

    it('moves the completed task back to paused', async () => {
      await service().reject('acc-1', 'Fix the header');

      expect(mocks.updateStatus).toHaveBeenCalledWith('acc-1', 'rejected');
      expect(mocks.taskUpdateStatusIfCurrent).toHaveBeenCalledWith(
        'task_1',
        'completed',
        'paused',
        {
          completedAt: null,
        },
      );
    });

    it('keeps a task the user already moved elsewhere', async () => {
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        id: 'task_1',
        status: 'running',
      });

      await service().reject('acc-1', 'Fix the header');
      expect(mocks.taskUpdateStatusIfCurrent).not.toHaveBeenCalled();
      expect(mocks.taskWithdrawCompletionRequest).not.toHaveBeenCalled();
    });

    it('withdraws a completion still waiting for the delivering run to end', async () => {
      // Otherwise onTopicComplete would complete a task whose delivery was rejected.
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        context: { completion: { requestedByOperationId: 'op-self' } },
        id: 'task_1',
        status: 'running',
      });

      await service().reject('acc-1', 'Fix the header');
      expect(mocks.taskWithdrawCompletionRequest).toHaveBeenCalledWith('task_1', 'op-self');
      expect(mocks.taskUpdateStatusIfCurrent).not.toHaveBeenCalled();
    });

    it('reopens the task when the delivering run completed it before the withdrawal', async () => {
      mocks.taskResolve.mockResolvedValue({
        automationMode: null,
        context: { completion: { requestedByOperationId: 'op-self' } },
        id: 'task_1',
        status: 'running',
      });
      mocks.taskWithdrawCompletionRequest.mockResolvedValue(false);
      mocks.taskFindById.mockResolvedValue({ id: 'task_1', status: 'completed' });

      await service().reject('acc-1', 'Fix the header');
      expect(mocks.taskUpdateStatusIfCurrent).toHaveBeenCalledWith(
        'task_1',
        'completed',
        'paused',
        { completedAt: null },
      );
    });

    it('leaves a Goal graph task to its coordinator', async () => {
      mocks.goalFindByGraphTask.mockResolvedValue({ id: 'goal-1' });

      await service().reject('acc-1', 'Fix the header');
      expect(mocks.taskUpdateStatusIfCurrent).not.toHaveBeenCalled();
    });

    it('ignores non-task subjects', async () => {
      mocks.findById.mockResolvedValue({ ...taskAcceptance('delivered'), subjectType: 'topic' });

      await service().reject('acc-1', 'Fix the header');
      expect(mocks.taskResolve).not.toHaveBeenCalled();
    });
  });
});
