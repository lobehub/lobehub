// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  executeToolCall,
  releaseAgentRunSlot,
  releaseHeteroSteers,
  settleAgentRunFee,
  settleHeteroTrace,
} = vi.hoisted(() => ({
  executeToolCall: vi.fn(),
  releaseAgentRunSlot: vi.fn(async () => {}),
  releaseHeteroSteers: vi.fn(async () => {}),
  settleAgentRunFee: vi.fn(async () => {}),
  settleHeteroTrace: vi.fn(async () => true),
}));

vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: { executeToolCall } }));
vi.mock('@/business/server/agent-run/runFee', () => ({ settleAgentRunFee }));
vi.mock('@/server/services/agentRuntime/runSlots', () => ({
  releaseAgentRunSlot,
  renewAgentRunSlot: vi.fn(async () => true),
}));
vi.mock('../steerQueue/hetero', () => ({ releaseHeteroSteers }));
vi.mock('@/server/services/heterogeneousAgent/finalizeTrace', () => ({ settleHeteroTrace }));

// eslint-disable-next-line import/first
import { InterventionController } from './InterventionController';

const OPERATION_ID = 'op_running';
const TOPIC_ID = 'tpc_topic';

const createController = () => {
  const deps = {
    agentOperationModel: {
      findById: vi.fn(async () => ({ createdAt: new Date(), id: OPERATION_ID })),
      settleRunning: vi.fn(async () => true),
    },
    agentRuntimeService: { interruptOperation: vi.fn(async () => false) },
    db: {},
    messageModel: {},
    resolveDeviceWorkspaceId: vi.fn(async () => undefined),
    threadModel: { findById: vi.fn(), update: vi.fn() },
    topicModel: {
      findById: vi.fn(async () => ({
        id: TOPIC_ID,
        metadata: {
          runningOperation: {
            deviceId: 'device_1',
            heteroType: 'claude-code',
            operationId: OPERATION_ID,
          },
        },
      })),
      settleRunningOperation: vi.fn(async () => true),
    },
    userId: 'user_1',
  };

  return { controller: new InterventionController(deps as any), deps };
};

describe('InterventionController.interruptTask', () => {
  beforeEach(() => {
    executeToolCall.mockReset();
    releaseHeteroSteers.mockReset();
    releaseHeteroSteers.mockImplementation(async () => {});
    settleAgentRunFee.mockClear();
    settleHeteroTrace.mockClear();
  });

  it('stops the group members still at work, and leaves other children alone', async () => {
    const { controller, deps } = createController();
    const interruptOperation = vi.fn(async (_id: string) => true);
    const children = [
      { id: OPERATION_ID, status: 'interrupted' },
      { id: 'op_member', status: 'running', threadId: 'thd_member' },
      { id: 'op_member_done', status: 'done' },
      { id: 'op_background', status: 'running' },
    ];
    Object.assign(deps.agentOperationModel, {
      listOperationTree: vi.fn(async (id: string) => (id === OPERATION_ID ? children : [])),
    });
    Object.assign(deps.agentRuntimeService, {
      interruptOperation,
      loadGroupMemberBridge: vi.fn(async (id: string) =>
        id.startsWith('op_member') ? { bridge: {} } : undefined,
      ),
    });
    deps.topicModel.findById.mockResolvedValue({ id: TOPIC_ID, metadata: {} } as any);
    deps.threadModel.findById.mockResolvedValue({ id: 'thd_member', metadata: {} });

    await controller.interruptTask({ operationId: OPERATION_ID, topicId: TOPIC_ID });

    expect(interruptOperation.mock.calls.map(([id]) => id)).toEqual([OPERATION_ID, 'op_member']);
    expect(deps.threadModel.update).toHaveBeenCalledWith(
      'thd_member',
      expect.objectContaining({ status: 'cancel' }),
    );
  });

  it('writes the trace and totals of the device run it stopped', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    const { controller, deps } = createController();

    await controller.interruptTask({ operationId: OPERATION_ID, topicId: TOPIC_ID });

    expect(settleHeteroTrace).toHaveBeenCalledWith(
      expect.objectContaining({
        db: deps.db,
        keepSources: true,
        operationId: OPERATION_ID,
        params: expect.objectContaining({ completionReason: 'interrupted', topicId: TOPIC_ID }),
        userId: 'user_1',
      }),
    );
  });

  it('frees the workspace run slot of the device run it stopped', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    const { controller, deps } = createController();
    deps.agentOperationModel.findById.mockResolvedValue({
      createdAt: new Date(),
      id: OPERATION_ID,
      userId: 'user_1',
      workspaceId: 'ws_1',
    } as any);

    await controller.interruptTask({ operationId: OPERATION_ID, topicId: TOPIC_ID });

    expect(releaseAgentRunSlot).toHaveBeenCalledWith(
      { userId: 'user_1', workspaceId: 'ws_1' },
      OPERATION_ID,
    );
  });

  it('leaves the trace to the finish that already settled the run', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    const { controller, deps } = createController();
    deps.agentOperationModel.settleRunning.mockResolvedValue(false);

    await controller.interruptTask({ operationId: OPERATION_ID, topicId: TOPIC_ID });

    expect(settleHeteroTrace).not.toHaveBeenCalled();
  });

  it('returns the follow-ups a stopped device CLI run never picked up', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    const { controller, deps } = createController();

    const result = await controller.interruptTask({
      operationId: OPERATION_ID,
      topicId: TOPIC_ID,
    });

    expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
    expect(deps.agentOperationModel.settleRunning).toHaveBeenCalledWith(
      OPERATION_ID,
      'interrupted',
    );
    expect(releaseHeteroSteers).toHaveBeenCalledWith(OPERATION_ID);
  });

  it('keeps the follow-ups held while the device has not confirmed the exit', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: false }, success: true });
    const { controller } = createController();

    const result = await controller.interruptTask({
      operationId: OPERATION_ID,
      topicId: TOPIC_ID,
    });

    expect(result).toMatchObject({ deviceCancellationConfirmed: false, success: false });
    expect(releaseHeteroSteers).not.toHaveBeenCalled();
  });

  it('still confirms the stop when returning the follow-ups fails', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    releaseHeteroSteers.mockRejectedValue(new Error('redis down'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { controller } = createController();

    const result = await controller.interruptTask({
      operationId: OPERATION_ID,
      topicId: TOPIC_ID,
    });

    expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  // A background sub-agent outlives its parent's marker entry; its own
  // operation row still names the device.
  it('stops a device run the topic marker no longer lists, from its operation row', async () => {
    executeToolCall.mockResolvedValue({ state: { exited: true }, success: true });
    const { controller, deps } = createController();
    deps.topicModel.findById.mockResolvedValue({ id: TOPIC_ID, metadata: {} } as any);
    deps.agentOperationModel.findById.mockResolvedValue({
      createdAt: new Date(),
      id: OPERATION_ID,
      metadata: {
        heteroDeviceRoute: {
          deviceId: 'device_1',
          deviceUserId: 'user_1',
          heteroType: 'claude-code',
        },
      },
      topicId: TOPIC_ID,
    } as any);

    const result = await controller.interruptTask({ operationId: OPERATION_ID });

    expect(executeToolCall).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'device_1', userId: 'user_1' }),
      expect.objectContaining({
        apiName: 'cancelHeteroTask',
        arguments: JSON.stringify({
          heteroType: 'claude-code',
          signal: 'SIGINT',
          taskId: OPERATION_ID,
        }),
      }),
      10_000,
    );
    expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
  });

  describe('when the device has no process for the operation', () => {
    const LEGACY_NOT_FOUND = {
      state: { message: `No task found with taskId: ${OPERATION_ID}`, success: false },
      success: false,
    };

    it('settles the run when the device confirms nothing is left to stop', async () => {
      executeToolCall.mockResolvedValue({
        state: { exited: true, reason: 'not_found', success: true, taskId: OPERATION_ID },
        success: true,
      });
      const { controller, deps } = createController();

      const result = await controller.interruptTask({
        operationId: OPERATION_ID,
        topicId: TOPIC_ID,
      });

      expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
      expect(deps.agentOperationModel.settleRunning).toHaveBeenCalledWith(
        OPERATION_ID,
        'interrupted',
      );
      expect(deps.topicModel.settleRunningOperation).toHaveBeenCalledWith(
        TOPIC_ID,
        OPERATION_ID,
        'active',
      );
    });

    // A repeated stop after the first one already ended the run, answered by
    // a device CLI released before the process-table lookup.
    it("accepts an older CLI's not-found once the run has already ended", async () => {
      executeToolCall.mockResolvedValue(LEGACY_NOT_FOUND);
      const { controller, deps } = createController();
      deps.agentOperationModel.findById.mockResolvedValue({
        createdAt: new Date(),
        id: OPERATION_ID,
        status: 'interrupted',
      } as any);
      deps.agentOperationModel.settleRunning.mockResolvedValue(false);

      const result = await controller.interruptTask({
        operationId: OPERATION_ID,
        topicId: TOPIC_ID,
      });

      expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
      // The first stop already settled the run fee.
      expect(settleAgentRunFee).not.toHaveBeenCalled();
    });

    it("keeps an older CLI's not-found unconfirmed while the run is still in flight", async () => {
      executeToolCall.mockResolvedValue(LEGACY_NOT_FOUND);
      const { controller, deps } = createController();
      deps.agentOperationModel.findById.mockResolvedValue({
        createdAt: new Date(),
        id: OPERATION_ID,
        status: 'running',
      } as any);

      const result = await controller.interruptTask({
        operationId: OPERATION_ID,
        topicId: TOPIC_ID,
      });

      expect(result).toMatchObject({ deviceCancellationConfirmed: false, success: false });
      expect(deps.agentOperationModel.settleRunning).not.toHaveBeenCalled();
    });

    it('keeps an unreachable device unconfirmed even when the run has ended', async () => {
      executeToolCall.mockResolvedValue({ error: 'Device is offline', success: false });
      const { controller, deps } = createController();
      deps.agentOperationModel.findById.mockResolvedValue({
        createdAt: new Date(),
        id: OPERATION_ID,
        status: 'interrupted',
      } as any);

      const result = await controller.interruptTask({
        operationId: OPERATION_ID,
        topicId: TOPIC_ID,
      });

      expect(result).toMatchObject({ deviceCancellationConfirmed: false, success: false });
      expect(deps.topicModel.settleRunningOperation).not.toHaveBeenCalled();
    });

    it('settles a local hetero run immediately without cancelling on the device while pendingWake is true', async () => {
      const { controller, deps } = createController();
      deps.topicModel.findById.mockResolvedValue({
        id: TOPIC_ID,
        metadata: {
          runningOperation: {
            deviceId: 'dev_hand_sleeping',
            heteroType: 'claude-code',
            operationId: OPERATION_ID,
            pendingWake: true,
          },
        },
      } as any);

      const result = await controller.interruptTask({
        operationId: OPERATION_ID,
        topicId: TOPIC_ID,
      });

      expect(result).toMatchObject({ deviceCancellationConfirmed: true, success: true });
      expect(executeToolCall).not.toHaveBeenCalled();
      expect(deps.agentOperationModel.settleRunning).toHaveBeenCalledWith(
        OPERATION_ID,
        'interrupted',
      );
      expect(deps.topicModel.settleRunningOperation).toHaveBeenCalledWith(
        TOPIC_ID,
        OPERATION_ID,
        'active',
      );
    });
  });
});

describe('InterventionController.retirePendingApprovalOperation', () => {
  it('stops the runtime before it reads the operation', async () => {
    const { controller, deps } = createController();
    deps.agentOperationModel.findById.mockRejectedValue(new Error('database unavailable'));

    await expect(controller.retirePendingApprovalOperation(OPERATION_ID)).rejects.toThrow(
      'database unavailable',
    );
    expect(deps.agentRuntimeService.interruptOperation).toHaveBeenCalledWith(OPERATION_ID);
  });
});
