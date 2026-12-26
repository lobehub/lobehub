// @vitest-environment node
import { WebhookDeliveryIdentifier, WebhookDeliveryManifest } from '@lobechat/builtin-tool-webhook';
import { generateToolsFromManifest, type LobeToolManifest } from '@lobechat/context-engine';
import { RequestTrigger } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import { WEBHOOK_ROUTE_TOOL_UNAVAILABLE } from '@/server/services/inboundWebhook/routeGrant';

import { type OperationCreationParams } from '../types';
import { createOperation, type CreateOperationDeps } from './createOperation';
import { executeStep, type ExecuteStepDeps } from './executeStep';

const meter = vi.hoisted(() => ({
  finishAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  signalAgentRunMeter: vi.fn(async (_params: unknown) => {}),
  startAgentRunMeter: vi.fn(async (_params: unknown) => {}),
}));
vi.mock('@/business/server/agent-run/runMeter', () => meter);

const params = {
  agentConfig: {},
  appContext: {},
  initialContext: { phase: 'user_input' },
  modelRuntimeConfig: { model: 'test' },
  operationId: 'dispatch-failure',
  toolSet: { manifestMap: {} },
  userId: 'test-user',
} as OperationCreationParams;

const setup = () => {
  const failure = new Error('queue publish timed out');
  const recordDispatchFailure = vi.fn().mockResolvedValue(true);
  const deps = {
    agentOperationModel: { recordDispatchFailure },
    baseURL: 'http://localhost/api/agent',
    completionLifecycle: { recordStart: vi.fn().mockResolvedValue(true) },
    coordinator: { createAgentOperation: vi.fn(), saveAgentState: vi.fn() },
    queueService: { scheduleMessage: vi.fn().mockRejectedValue(failure) },
    resolveLlmExecutor: vi.fn(),
    userId: 'test-user',
  } as unknown as CreateOperationDeps;
  return { deps, failure, recordDispatchFailure };
};

describe('routed webhook operation dispatch', () => {
  const id = WebhookDeliveryIdentifier;
  const manifest = WebhookDeliveryManifest as LobeToolManifest;
  const toolSet = {
    enabledToolIds: [id],
    manifestMap: { [id]: manifest },
    tools: generateToolsFromManifest(manifest),
  };
  const webhookRouteGrant = {
    agentId: 'agent-1',
    userId: 'test-user',
    workspaceId: null,
    webhookId: 'hook-1',
    routeDigests: ['snapshot'],
  };
  const routed = {
    ...params,
    appContext: { agentId: webhookRouteGrant.agentId, trigger: RequestTrigger.Webhook },
    toolSet,
    webhookRouteGrant,
  };

  it('binds the grant on the initial operation row before dispatch', async () => {
    const { deps } = setup();
    Object.assign(deps.agentOperationModel, {
      findById: vi.fn().mockResolvedValue({
        metadata: { webhookRouteGrant: { ...webhookRouteGrant, operationId: params.operationId } },
        status: 'running',
      }),
    });
    vi.mocked(deps.queueService!.scheduleMessage).mockImplementation(async () => {
      expect(deps.completionLifecycle.recordStart).toHaveBeenCalledWith(
        expect.objectContaining({
          operationId: params.operationId,
          metadata: {
            webhookRouteGrant: { ...webhookRouteGrant, operationId: params.operationId },
          },
        }),
      );
      return 'queued';
    });
    expect((await createOperation(deps, routed)).autoStarted).toBe(true);
  });

  it('never derives a grant from the application context', async () => {
    const { deps } = setup();
    const appContext = { ...routed.appContext, webhookRouteGrant };
    await createOperation(deps, { ...params, appContext, autoStart: false });
    const [row] = vi.mocked(deps.completionLifecycle.recordStart).mock.calls[0];
    expect(row.metadata).not.toHaveProperty('webhookRouteGrant');
    expect(row.appContext).not.toHaveProperty('webhookRouteGrant');
  });

  it.each([
    { enabledToolIds: [] },
    { manifestMap: {} },
    { tools: [] },
    { executorMap: { [id]: 'client' as const } },
    { sourceMap: { [id]: 'mcp' as const } },
  ])('does not dispatch with a filtered or unusable delivery tool (%j)', async (patch) => {
    const { deps } = setup();
    await expect(
      createOperation(deps, { ...routed, toolSet: { ...toolSet, ...patch } }),
    ).rejects.toThrow(WEBHOOK_ROUTE_TOOL_UNAVAILABLE);
    expect(deps.completionLifecycle.recordStart).not.toHaveBeenCalled();
    expect(deps.queueService!.scheduleMessage).not.toHaveBeenCalled();
  });

  it('does not dispatch without a durable grant', async () => {
    const { deps } = setup();
    vi.mocked(deps.completionLifecycle.recordStart).mockResolvedValue(false);
    await expect(createOperation(deps, routed)).rejects.toThrow('persist webhook route grant');
    expect(deps.queueService!.scheduleMessage).not.toHaveBeenCalled();
  });

  it('does not dispatch when the start write preserved an existing operation', async () => {
    const { deps } = setup();
    Object.assign(deps.agentOperationModel, {
      findById: vi.fn().mockResolvedValue({ metadata: {}, status: 'running' }),
    });
    await expect(createOperation(deps, routed)).rejects.toThrow('persist webhook route grant');
    expect(deps.queueService!.scheduleMessage).not.toHaveBeenCalled();
  });
});

describe('operation dispatch failure', () => {
  it('durably settles a rejected first delivery before exposing its error', async () => {
    const { deps, failure, recordDispatchFailure } = setup();
    await expect(createOperation(deps, params)).rejects.toBe(failure);
    expect(recordDispatchFailure).toHaveBeenCalledWith(params.operationId, failure.message);
    expect(meter.finishAgentRunMeter).toHaveBeenCalledWith({
      operationId: params.operationId,
      reason: 'error',
      userId: 'test-user',
    });
  });

  it('awaits the durable failure write before rejecting', async () => {
    const { deps, recordDispatchFailure } = setup();
    let finish!: () => void;
    recordDispatchFailure.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    let rejected = false;
    const result = createOperation(deps, params).catch(() => {
      rejected = true;
    });
    await vi.waitFor(() => expect(recordDispatchFailure).toHaveBeenCalled());
    expect(rejected).toBe(false);
    finish();
    await result;
    expect(rejected).toBe(true);
  });

  it('leaves a prepared intervention continuation running for its own recovery', async () => {
    const { deps, failure, recordDispatchFailure } = setup();
    const interventionResolution = {
      resolutionRequestId: 'resolution-1',
      sourceOperationId: 'source-operation',
      sourceToolMessageIds: ['tool-message-1'],
    };
    Object.assign(deps.agentOperationModel, {
      findById: vi.fn().mockResolvedValue({
        metadata: { agentInterventionContinuation: interventionResolution },
        status: 'running',
      }),
      recordAgentInterventionPreparation: vi.fn().mockResolvedValue(true),
    });
    Object.assign(deps.coordinator, {
      loadAgentState: vi.fn().mockResolvedValue({ metadata: {} }),
    });

    await expect(createOperation(deps, { ...params, interventionResolution })).rejects.toBe(
      failure,
    );
    expect(recordDispatchFailure).not.toHaveBeenCalled();
  });

  it('keeps a successful first delivery running', async () => {
    const { deps, recordDispatchFailure } = setup();
    vi.mocked(deps.queueService!.scheduleMessage).mockResolvedValue('queued');
    await expect(createOperation(deps, params)).resolves.toMatchObject({ autoStarted: true });
    expect(recordDispatchFailure).not.toHaveBeenCalled();
  });
});

describe('uncertain delivery of a terminal operation', () => {
  it.each(['error', 'interrupted', 'done', 'abandoned'] as const)(
    'ACKs %s without entering model or tool execution',
    async (status) => {
      const createAgentRuntime = vi.fn();
      const tryClaimStep = vi.fn();
      const deps = {
        agentOperationModel: { findById: vi.fn().mockResolvedValue({ status }) },
        coordinator: { tryClaimStep },
        createAgentRuntime,
      } as unknown as ExecuteStepDeps;
      await expect(
        executeStep(deps, { operationId: params.operationId, stepIndex: 0 }),
      ).resolves.toMatchObject({
        success: true,
        nextStepScheduled: false,
        stepResult: null,
      });
      expect(createAgentRuntime).not.toHaveBeenCalled();
      expect(tryClaimStep).not.toHaveBeenCalled();
    },
  );

  it('refuses execution when the durable terminal status cannot be read', async () => {
    const error = new Error('operation database unavailable');
    const tryClaimStep = vi.fn();
    const deps = {
      agentOperationModel: { findById: vi.fn().mockRejectedValue(error) },
      coordinator: { tryClaimStep },
    } as unknown as ExecuteStepDeps;
    await expect(
      executeStep(deps, { operationId: params.operationId, stepIndex: 0 }),
    ).rejects.toMatchObject({ cause: error, name: 'DurableStatusUnavailableError' });
    expect(tryClaimStep).not.toHaveBeenCalled();
  });
});
