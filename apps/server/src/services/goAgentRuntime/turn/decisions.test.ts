// @vitest-environment node
import { create, fromBinary, toBinary } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  PlanSchema,
  SignalRequestSchema,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  onAgentInterventionResolutionPublished,
  rollbackAgentInterventionResolution,
} from '@/business/server/agent-run/agentInterventionReview';
import { HumanApprovalAlreadyResolvedError, MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import * as cards from '@/server/services/agentRuntime/abortOperationCards';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, ids, parse, scope, seed } from '../host/host.testHelper';
import { loadOperation } from '../host/operation';
import {
  carryOutResolution,
  type DecidedAction,
  type DecisionRequest,
  sendDecisions,
} from './decisions';
import type { SignalInit } from './services';
import { fakeTurn } from './turn.testHelper';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-run/agentInterventionReview', { spy: true });

const db = await getTestDB();
const answered = (status = SignalStatus.ACCEPTED) =>
  vi.fn(async (_init: SignalInit) => create(SignalResponseSchema, { status }));
/** What Go receives. */
const sent = (signal: ReturnType<typeof answered>) =>
  signal.mock.calls.map(([init]) => {
    const { kind, signalId } = fromBinary(
      SignalRequestSchema,
      toBinary(SignalRequestSchema, create(SignalRequestSchema, init)),
    );
    return { ...(kind.value as any), signalId };
  });
const decide = async (
  action: DecisionRequest['action'],
  signal = answered(),
  values: Partial<DecisionRequest> = {},
) => {
  const operation = await loadOperation(db, ids.turn, scope as never);
  await sendDecisions(
    { ...fakeTurn(db), signal },
    { action, actorId: 'actor', operation, resolutionId: 'resolution', ...values },
  );
  return signal;
};

beforeEach(async () => {
  await seed(db, { operation: { status: 'waiting_for_human' } });
  await new MessageModel(db, ids.user).create(
    {
      agentId: ids.agent,
      content: '',
      parentId: ids.assistant,
      plugin: { apiName: 'b', arguments: '{}', identifier: 'x', type: 'builtin' } as never,
      role: 'tool',
      tool_call_id: 'call_2',
      topicId: ids.topic,
    },
    'host-tool-2',
  );
});
useGoDeployment();
afterEach(() => {
  hookDispatcher.unregister(ids.turn);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

const approval = (
  parentMessageId: string,
  decision: 'approved' | 'rejected_continue',
  reason?: string,
) => ({
  decision,
  parentMessageId,
  rejectionReason: reason,
});

describe('sendDecisions', () => {
  it('sends a batch with its size, and the arguments the user corrected', async () => {
    await db
      .update(messagePlugins)
      .set({ arguments: '{"items":["corrected"]}' })
      .where(eq(messagePlugins.id, ids.tool));
    const signal = await decide(
      {
        decisions: [
          approval(ids.tool, 'approved'),
          approval('host-tool-2', 'rejected_continue', 'no'),
        ],
        type: 'resume_approval',
      } as never,
      answered(),
      { approval: { allowList: ['x/y'], mode: 'allow-list' } as never },
    );
    expect(sent(signal)).toMatchObject([
      {
        approval: { allowList: ['x/y'], mode: 'allow-list' },
        argumentsJson: '{"items":["corrected"]}',
        batchSize: 2,
        kind: 'approve',
        resolutionId: 'resolution',
        signalId: `decision:resolution:${ids.tool}`,
        toolMessageId: ids.tool,
      },
      {
        batchSize: 2,
        kind: 'reject_continue',
        reason: 'no',
        signalId: 'decision:resolution:host-tool-2',
        toolMessageId: 'host-tool-2',
      },
    ]);
    expect(signal.mock.calls[0][0]).toMatchObject({ actorId: 'actor', turnId: ids.turn });
  });

  it('says what the turn goes on with, once for a batch', async () => {
    const services = fakeTurn(db);
    const keep = vi.fn(async () => {});
    const plan = create(PlanSchema, { materialsJson: '{"input":{}}', maxSteps: 7 });
    services.renew.mockResolvedValue({ keep, plan });
    const signal = vi.fn(async (_init: SignalInit) => {
      expect(keep).not.toHaveBeenCalled();
      // The turn may go on at once, and its next request is charged by this.
      const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, ids.turn));
      expect(row).toMatchObject({ metadata: { turn: { trigger: 'chat' } }, trigger: 'cli' });
      return create(SignalResponseSchema, { status: SignalStatus.DUPLICATE });
    });
    const renewal = { parentMessageId: ids.tool, trigger: 'chat' };
    await db
      .update(agentOperations)
      .set({ trigger: 'cli' })
      .where(eq(agentOperations.id, ids.turn));
    const operation = await loadOperation(db, ids.turn, scope as never);
    await sendDecisions(
      { ...services, signal },
      {
        action: {
          decisions: [approval(ids.tool, 'approved'), approval('host-tool-2', 'approved')],
          type: 'resume_approval',
        },
        actorId: 'actor',
        operation,
        renewal,
        resolutionId: 'resolution',
      },
    );
    expect(sent(signal as never).map(({ plan }) => plan?.maxSteps)).toEqual([7, undefined]);
    expect(services.renew).toHaveBeenCalledExactlyOnceWith(operation, renewal);
    expect(keep).toHaveBeenCalledOnce();
  });

  it('starts a batch with the card the request came from', async () => {
    const signal = await decide(
      {
        decisions: [
          approval(ids.tool, 'rejected_continue'),
          approval('host-tool-2', 'rejected_continue'),
        ],
        parentMessageId: 'host-tool-2',
        type: 'resume_approval',
      } as never,
      answered(),
    );
    expect(sent(signal)).toMatchObject([
      { toolMessageId: 'host-tool-2' },
      { toolMessageId: ids.tool },
    ]);
  });

  it('sends an answer, and a skipped question', async () => {
    const answer = {
      content: 'red',
      outcome: 'submitted',
      parentMessageId: ids.tool,
      pluginState: { answers: { color: 'red' } },
      type: 'resume_tool_result',
    };
    const [given] = sent(await decide(answer as never));
    expect(given).toMatchObject({ batchSize: 1, kind: 'answer', toolMessageId: ids.tool });
    expect(given.answer).toMatchObject({ content: 'red', errorJson: '' });
    expect(parse(given.answer.stateJson)).toEqual({ answers: { color: 'red' } });

    const [skipped] = sent(
      await decide({ ...answer, outcome: 'skipped', rejectionReason: 'later' } as never),
    );
    expect(skipped).toMatchObject({ kind: 'skip', reason: 'later' });
  });

  it('lets a hook withhold an answer', async () => {
    vi.spyOn(hookDispatcher, 'hasAfterToolCallControl').mockReturnValue(true);
    vi.spyOn(hookDispatcher, 'evaluateAfterToolCall').mockResolvedValue({
      reason: 'secret inside',
      status: 'blocked',
    } as never);
    const [{ answer }] = sent(
      await decide({
        content: 'the password',
        outcome: 'submitted',
        parentMessageId: ids.tool,
        type: 'resume_tool_result',
      } as never),
    );
    expect(answer.content).not.toContain('the password');
    expect(parse(answer.stateJson)).toMatchObject({ type: 'blocked' });
  });

  it('says when somebody else was first, and lets a stop come too late', async () => {
    const action = { decisions: [approval(ids.tool, 'approved')], type: 'resume_approval' };
    for (const status of [SignalStatus.CONFLICT, SignalStatus.TURN_ENDED])
      await expect(decide(action as never, answered(status))).rejects.toBeInstanceOf(
        HumanApprovalAlreadyResolvedError,
      );
    const card = { batchId: 'batch', operationId: ids.turn, status: 'pending' };
    await db
      .update(messagePlugins)
      .set({ intervention: card as never })
      .where(eq(messagePlugins.id, ids.tool));
    const stop: DecidedAction = {
      batchId: 'batch',
      terminalStatus: 'stopped',
      toolMessageIds: [ids.tool],
      topicId: ids.topic,
      type: 'stop',
    };
    const [value] = sent(await decide(stop, answered(SignalStatus.TURN_ENDED)));
    expect(value).toMatchObject({ reason: 'user_stopped', signalId: 'decision:resolution:stop' });
    await expect(decide(stop, answered(SignalStatus.UNSPECIFIED))).rejects.toThrow('did not take');
  });
});

describe('carryOutResolution', () => {
  const resolution = (...decisions: ReturnType<typeof approval>[]) =>
    ({
      claimId: 'claim',
      ownerUserId: ids.user,
      resolutionRequestId: 'resolution',
      runtimeAction: { decisions, type: 'resume_approval' },
      state: 'claimed',
    }) as never;
  const carryOut = async (
    signal: ReturnType<typeof answered>,
    value = resolution(),
    services: Partial<ReturnType<typeof fakeTurn>> = {},
  ) =>
    carryOutResolution(
      { ...fakeTurn(db), signal, ...services },
      await loadOperation(db, ids.turn, scope as never),
      value,
      'actor',
    );
  const claim = {
    actorUserId: 'actor',
    claimId: 'claim',
    ownerUserId: ids.user,
    resolutionRequestId: 'resolution',
    workspaceId: undefined,
  };

  it.each([
    [['approved', 'approved'], 'approved'],
    [['rejected_continue'], 'rejected'],
    [['approved', 'rejected_continue'], 'mixed'],
  ] as const)('records %j as %s once the turn has it', async (decisions, status) => {
    const rows = [ids.tool, 'host-tool-2'];
    const value = resolution(...decisions.map((decision, i) => approval(rows[i], decision)));
    expect(await carryOut(answered(), value)).toBe(status);
    expect(onAgentInterventionResolutionPublished).toHaveBeenCalledWith({ ...claim, status });
    expect(rollbackAgentInterventionResolution).not.toHaveBeenCalled();
  });

  it('gives the claim back when the turn refused, and ends it with an ended turn', async () => {
    const close = vi.spyOn(cards, 'closeOperationReviews');
    const value = resolution(approval(ids.tool, 'approved'));
    await expect(carryOut(answered(SignalStatus.CONFLICT), value)).rejects.toThrow();
    expect(rollbackAgentInterventionResolution).toHaveBeenCalledWith(claim);
    expect(close).not.toHaveBeenCalled();

    const signal = vi.fn(async (_init: SignalInit) => {
      await db.update(agentOperations).set({ status: 'interrupted' });
      return create(SignalResponseSchema, { status: SignalStatus.TURN_ENDED });
    });
    await expect(carryOut(signal, value)).rejects.toThrow();
    expect(close).toHaveBeenCalledWith(db, {
      operationId: ids.turn,
      userId: ids.user,
      workspaceId: undefined,
    });
    expect(onAgentInterventionResolutionPublished).not.toHaveBeenCalled();
  });

  it('keeps the claim when nobody knows whether the turn has it', async () => {
    const lost = vi.fn(async () => {
      throw new ConnectError('connection lost', Code.Unavailable);
    });
    await expect(
      carryOut(lost as never, resolution(approval(ids.tool, 'approved'))),
    ).rejects.toThrow('connection lost');
    expect(rollbackAgentInterventionResolution).not.toHaveBeenCalled();
    expect(onAgentInterventionResolutionPublished).not.toHaveBeenCalled();
  });

  it('gives the claim back when nothing could be worked out to go on with', async () => {
    const signal = answered();
    const renew = vi.fn().mockRejectedValue(new Error('The agent is gone'));
    const value = resolution(approval(ids.tool, 'approved'));
    const card = (status: string) =>
      db
        .update(messagePlugins)
        .set({ intervention: { batchId: 'batch', operationId: ids.turn, status } as never })
        .where(eq(messagePlugins.id, ids.tool));
    // An earlier try of the same request reached the turn.
    await card('approved');
    await expect(carryOut(signal, value, { renew })).rejects.toThrow('The agent is gone');
    expect(rollbackAgentInterventionResolution).not.toHaveBeenCalled();

    await card('pending');
    await expect(carryOut(signal, value, { renew })).rejects.toThrow('The agent is gone');
    expect(rollbackAgentInterventionResolution).toHaveBeenCalledWith(claim);
    expect(signal).not.toHaveBeenCalled();
  });
});
