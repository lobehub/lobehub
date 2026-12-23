import { create, toBinary } from '@bufbuild/protobuf';
import { DEFAULT_AGENT_CONFIG } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';
import { expect, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ParkRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  AcquireRequestSchema,
  CommitRequestSchema,
  ModelResultSchema,
  RecoveryDeltaSchema,
  StreamModelRequestSchema,
  TokenUsageSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { GatewayRouteSchema, ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { finalizeAttempt } from './attempts';
import { notifyFollowUp } from './inbox';
import { storePlan } from './plan';
import { saveProgress } from './progress';
import { acceptLoopTurn } from './retiredAccept.testHelper';
import { runtimeFixture, testClaim } from './runtime.testHelper';
import { sha256 } from './state';
import { readPlan, withLockedTurn } from './transaction';
import type { TurnStore } from './turnStore';

// Tests using these controls install the mock via a side-effect import
// of './runtime.testHelper' before services that bind runtimeClient.
export { runtimeFixture, testClaim };

export function createParkFixture(turnId: string, actionId: string) {
  const checkpoint = toBinary(
    RecoveryDeltaSchema,
    create(RecoveryDeltaSchema, {
      historyRev: 1n,
      runs: [
        { iterationNo: 1, attemptId: 'model-1', response: { content: 'waiting for approval' } },
      ],
      viewSeq: 4n,
    }),
  );
  const park = create(ParkRequestSchema, {
    turnId,
    epoch: 1n,
    historyRev: 1n,
    seenSeq: 1n,
    parkId: 'park',
    waitFor: [actionId],
    deadlineMs: BigInt(Date.now() + 120000),
    recovery: {
      checkpoint,
      digest: Buffer.from(sha256(checkpoint), 'hex'),
      lastApplied: 1n,
      nextRun: 2,
    },
  });
  return { park, checkpoint };
}

export function workerProfile(supported: string[], version = 7n) {
  return {
    supported,
    gateway: create(GatewayRouteSchema, {
      engine: 'go-v1',
      mode: 'hybrid',
      agentAuthority: 'edge',
      agentRouteVersion: version,
      deviceAuthority: 'go',
      deviceRouteVersion: 3n,
    }),
  };
}

export function createAdmissionFixture(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  userId: string,
  agentId: string,
  topicId: string,
  userMessageId: string,
  assistantMessageId: string,
  agentOverride: Partial<Parameters<typeof acceptLoopTurn>[2]['agentConfig']> = {},
  getRunFacts?: () => Parameters<typeof acceptLoopTurn>[2]['runFacts'],
) {
  const send = (override: Partial<Parameters<typeof acceptLoopTurn>[1]> = {}) =>
    acceptLoopTurn(
      { db, userId, workspaceId: agentOverride.workspaceId ?? undefined } as Parameters<
        typeof acceptLoopTurn
      >[0],
      {
        agentId,
        clientCapabilities: ['go-v1'],
        clientIds: { assistantMessageId, topicId, userMessageId },
        commandId: 'command',
        disableTools: true,
        interactiveStart: true,
        prompt: 'user input',
        trigger: RequestTrigger.Chat,
        ...override,
      } as Parameters<typeof acceptLoopTurn>[1],
      {
        agentConfig: {
          ...DEFAULT_AGENT_CONFIG,
          id: agentId,
          slug: null,
          userId,
          visibility: 'private',
          workspaceId: null,
          model: 'model',
          provider: 'provider',
          chatConfig: {},
          systemRole: 'role',
          ...agentOverride,
        },
        assistantAgentId: agentId,
        conversationAgentId: agentId,
        operationTaskId: override.taskId ?? undefined,
        deployment,
        resolvedAgentId: agentId,
        runFacts: getRunFacts?.() ?? {
          deviceSystemInfo: vi.fn(),
          invalidateTopic: vi.fn(),
          topic: vi.fn(),
          userSettings: vi.fn(),
          userPreference: vi.fn(),
        },
        runFee: {},
        runSlot: {},
        throwIfExecutionAborted: async () => {},
      },
    );

  return send;
}
export const acquireRequest = (turnId: string, generation = 1n, epoch = 1n) =>
  create(AcquireRequestSchema, {
    epoch: testClaim(turnId, generation, undefined, undefined, epoch).epoch,
    turnId,
    generation,
    claimId: 'claim-' + generation,
    workerId: 'worker',
    capabilities: [
      'turn.v1',
      'execution.redis.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
      'agent_signal.v1',
      'tools.v1',
      'actions.v1',
      'visitor.v1',
    ],
  });

export function createTurnFixture({
  db,
  userId,
  store,
  deployment,
  send,
  workerFeatures = [],
}: {
  db: LobeChatDatabase;
  userId: string;
  store: TurnStore;
  deployment: LoopDeployment;
  send: (
    override?: Partial<Parameters<typeof acceptLoopTurn>[1]>,
  ) => ReturnType<typeof acceptLoopTurn>;
  workerFeatures?: string[];
}) {
  return async function fixture(
    tool = false,
    options?: Parameters<typeof send>[0],
    waitInTurn = true,
  ) {
    const { operationId: turnId, generation } = await send(options);
    if (tool) await installBrowserTool(db, deployment, turnId, true, waitInTurn);
    const claim = acquireRequest(turnId, BigInt(generation ?? 1));
    claim.capabilities.push(...workerFeatures);
    const acquired = await store.acquire(claim);
    const request = create(StreamModelRequestSchema, {
      turnId,
      epoch: 1n,
      attemptId: 'model-1',
      messages: acquired.messages,
      model: acquired.model,
      provider: acquired.provider,
      plan: acquired.plan,
      planDigest: 'digest1',
      requestKey: 'request1',
      iterationNo: 1,
    });
    const dispatch = async (input = request) => {
      await store.dispatch(input);
      await finalizeAttempt(
        db,
        input,
        'completed',
        create(TokenUsageSchema, { inputTokens: 2n, outputTokens: 3n, totalTokens: 5n }),
      );
    };
    const command = (id: string, kind: 'steer' | 'followUp' = 'steer') =>
      notifyFollowUp(db, turnId, id, userId, kind === 'steer' ? 'steer' : 'queue');
    const commit = (
      seq: bigint,
      epoch = 1n,
      pending?: { actionId: string; callId: string },
      outcome?: { traceSeq?: bigint; errorMessage?: string; finishReason?: string },
    ) => {
      const result = create(ModelResultSchema, {
        ...outcome,
        attemptId: 'model-1',
        outputText: outcome?.errorMessage ? '' : 'answer',
        finishReason:
          outcome?.finishReason ??
          (outcome?.errorMessage ? 'error' : pending ? 'max_steps' : 'stop'),
        causeId: acquired.plan?.causeId ?? 'command',
        runs: [
          {
            iterationNo: 1,
            attemptId: 'model-1',
            provider: acquired.provider,
            model: acquired.model,
            actionIds: pending ? [pending.actionId] : [],
            response: {
              id: 'response',
              role: 'assistant',
              content: 'answer',
              toolCalls: pending ? [{ id: pending.callId, name: 'read', argumentsJson: '{}' }] : [],
            },
          },
        ],
      });
      return store.commit(
        create(CommitRequestSchema, {
          turnId,
          epoch,
          historyRev: acquired.historyRev,
          seenSeq: seq,
          commitId: 'commit',
          digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
          delta: { case: 'result', value: result },
        }),
      );
    };
    return { turnId, acquired, request, dispatch, command, commit };
  };
}

export async function registerBrowserFixture(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  fixture: ReturnType<typeof createTurnFixture>,
  waitInTurn = true,
) {
  const { turnId, acquired, dispatch, commit } = await fixture(true, undefined, waitInTurn);
  await dispatch();
  const actionId = 'browser-action-' + turnId,
    argsDigest = Buffer.from(sha256('{}'), 'hex');
  const call = { id: 'call', name: 'read', argumentsJson: '{}' };
  const registration = create(SaveProgressRequestSchema, {
    turnId,
    historyRev: acquired.historyRev,
    run: {
      attemptId: 'model-1',
      iterationNo: 1,
      requestKey: 'request1',
      model: acquired.model,
      provider: acquired.provider,
      response: { role: 'assistant', id: 'response-1', toolCalls: [call] },
    },
    epoch: 1n,
    registrationId: 'reg',
    versions: acquired.plan?.versions,
    proposals: [
      {
        actionId,
        originTurn: turnId,
        ownerTurn: turnId,
        target: 'reader',
        iterationNo: 1,
        deadlineMs: BigInt(Date.now() + 120000),
        definitionVersion: 1n,
        dispatchId: 'dispatch',
        argsDigest,
        call,
        attemptId: 'model-1',
      },
    ],
  });
  const registered = await saveProgress(db, deployment, registration);
  expect(registered.actions[0].status).toBe('pending');
  expect(await saveProgress(db, deployment, registration)).toEqual(registered);

  return { turnId, acquired, commit, actionId, argsDigest, dispatch };
}

export async function installBrowserTool(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  approvalRequired: boolean,
  waitInTurn = true,
) {
  await withLockedTurn(db, deployment, turnId, async (turn) => {
    const plan = await readPlan(turn);
    plan.interventionJson = JSON.stringify({ approvalMode: 'manual' });
    plan.tools.push(
      create(ToolDefinitionSchema, {
        name: 'read',
        executor: 'browser',
        target: 'reader',
        approvalRequired,
        version: 1n,
        namespace: 'reader',
        apiName: 'read',
        schemaJson: '{"type":"object"}',
        waitInTurn,
        timeoutMs: 60000n,
      }),
    );
    await storePlan(turn.db, turnId, turn.state.branchId!, plan);
  });
}
