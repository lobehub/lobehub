// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { type Approval, ApprovalSchema } from '@lobechat/proto/agent-runtime/input';
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as review from '@/business/server/agent-run/agentInterventionReview';
import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins, topics, userSettings } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { dispatchClaimedAgentIntervention } from '@/server/routers/lambda/aiAgent/interventionDispatch';
import { claimApprovalResume } from '@/server/services/aiAgent/pipeline/approvalResume';
import { loadResumeParentMessage } from '@/server/services/aiAgent/pipeline/resumeParent';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, ids, parse, seed, toolRow } from '../host/host.testHelper';
import { keepApproval } from './approval';
import { decideByRun, decideForVisitor, dispatchTurnResolution } from './decide';
import { fakeTurn, signals, turnId as turn } from './turn.testHelper';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/business/server/agent-run/agentInterventionReview', { spy: true });

const db = await getTestDB();
const other = 'host-tool-2';
const ask = {
  apiName: 'askUserQuestion',
  arguments: '{"questions":[{"question":"Which color?"}]}',
  id: ids.toolCall,
  identifier: 'lobe-user-interaction',
  type: 'builtin',
};

async function park(operationId: string, metadata: Record<string, unknown> = {}) {
  await seed(db, {
    operation: { id: operationId, metadata, status: 'waiting_for_human' },
    tool: ask,
  });
  await new MessageModel(db, ids.user).create(
    {
      agentId: ids.agent,
      content: '',
      parentId: ids.assistant,
      plugin: { apiName: 'b', arguments: '{"n":2}', identifier: 'x', type: 'builtin' } as never,
      role: 'tool',
      tool_call_id: 'call_2',
      topicId: ids.topic,
    },
    other,
  );
  await db.update(messagePlugins).set({
    intervention: { batchId: 'batch', operationId, status: 'pending' } as never,
  });
}

const appContext = { topicId: ids.topic };
const messageModel = () => new MessageModel(db, ids.user);
const recorder = () => fakeTurn(db);
const decisions = signals;

type Resume = Parameters<typeof decideByRun>[1];
const decide = (resume: Resume, services = recorder()) =>
  decideByRun(
    { messageModel: messageModel(), services: () => services, userId: ids.user },
    { appContext, parentMessageId: ids.tool, ...resume },
  );

/** The rows the previous engine leaves for the same request. */
async function legacy({ resumeApproval, resumeApprovals, resumeToolResult, ...resume }: Resume) {
  await park('op_legacy');
  const model = messageModel();
  const input = { appContext, parentMessageId: ids.tool, ...resume };
  await claimApprovalResume(
    {
      controlToolResult: async ({ result }) => ({ blocked: false, cancelled: false, result }),
      messageModel: model,
    },
    {
      ...input,
      approvalClaim: {
        continuationPrepared: false,
        continuationStarted: false,
        rollbackSnapshot: [],
      },
      approvalDecisions: resumeApprovals ?? (resumeApproval ? [resumeApproval] : []),
      providedApprovalResolutionRequestId: resume.approvalResolutionRequestId,
      providedApprovalSourceOperationId: resume.approvalSourceOperationId,
      resumeApprovals,
      resumeParentMessage: await loadResumeParentMessage({ messageModel: model }, input),
      resumeToolResult,
    },
  );
  return Promise.all([ids.tool, other].map((id) => toolRow(db, id)));
}

const answer = {
  content: 'User submitted: {"Which color?":"red"}',
  parentMessageId: ids.tool,
  pluginState: { askUserAnswers: { 'Which color?': 'red' } },
  toolCallId: ids.toolCall,
};

useGoDeployment();
beforeEach(async () => {
  vi.clearAllMocks();
  await park(turn);
});
afterAll(() => clean(db));

describe('decisions sent as another run', () => {
  it('puts what the user wrote into the call that asked, as the previous engine does', async () => {
    const resume = { approvalResolutionRequestId: 'resolution', resumeToolResult: answer };
    const services = recorder();
    const result = await decide(resume, services);
    const [sent] = decisions(services);
    const [row] = await legacy(resume);

    expect(sent).toMatchObject({ kind: 'answer', resolutionId: 'resolution' });
    expect(sent.toolMessageId).toBe(ids.tool);
    expect(row.intervention).toMatchObject({
      resolutionRequestId: sent.resolutionId,
      status: 'approved',
    });
    expect(sent.answer!.content).toBe(row.content);
    expect(parse(sent.answer!.stateJson)).toEqual(row.state);
    expect(parse(sent.answer!.errorJson) ?? null).toEqual(row.error);
    // The user goes on watching the same turn.
    expect(result).toMatchObject({
      assistantMessageId: ids.assistant,
      engine: 'go-v1',
      operationId: turn,
      success: true,
      topicId: ids.topic,
      turnId: turn,
    });
  });

  it('leaves a question unanswered as the previous engine does', async () => {
    const resume = {
      resumeToolResult: {
        ...answer,
        content: 'User skipped this question.',
        outcome: 'skipped' as const,
        pluginState: undefined,
        rejectionReason: 'not now',
      },
    };
    const services = recorder();
    await decide(resume, services);
    const [sent] = decisions(services);
    const [row] = await legacy(resume);
    expect(sent).toMatchObject({
      answer: { content: row.content, stateJson: '' },
      kind: 'skip',
      reason: row.intervention!.rejectedReason,
    });
    expect(row.intervention).toMatchObject({ skipped: true, status: 'rejected' });
  });

  // Every answer to a run of the previous engine comes by here.
  it('reads nothing about an answer that cannot be for the Go engine', async () => {
    const model = messageModel();
    const find = vi.spyOn(model, 'findMessagePlugin');
    const answered = (resume: Resume) =>
      decideByRun(
        { messageModel: model, services: () => recorder(), userId: ids.user },
        { appContext, parentMessageId: ids.tool, resumeToolResult: answer, ...resume },
      );
    expect(await answered({ approvalSourceOperationId: 'op_1' } as Resume)).toBeUndefined();
    vi.unstubAllEnvs();
    expect(await answered({} as Resume)).toBeUndefined();
    expect(find).not.toHaveBeenCalled();
  });

  it('decides a batch once, with the arguments that are stored', async () => {
    const resume = {
      approvalResolutionRequestId: 'resolution',
      resumeApprovals: [
        { decision: 'approved' as const, parentMessageId: ids.tool, toolCallId: ids.toolCall },
        {
          decision: 'rejected' as const,
          parentMessageId: other,
          rejectionReason: 'no',
          toolCallId: 'call_2',
        },
      ],
      userInterventionConfig: { allowList: ['x/b'], approvalMode: 'allow-list' as const },
    };
    const services = recorder();
    await decide(resume, services);
    const [approved, rejected] = decisions(services);
    const rows = await legacy(resume);
    expect(rows.map((row) => row.intervention!.status)).toEqual(['approved', 'rejected']);
    expect(approved).toMatchObject({
      approval: { allowList: ['x/b'], mode: 'allow-list' },
      argumentsJson: ask.arguments,
      batchSize: 2,
      kind: 'approve',
    });
    expect(rejected).toMatchObject({
      batchSize: 2,
      kind: 'reject_continue',
      reason: rows[1].intervention!.rejectedReason,
      resolutionId: rows[1].intervention!.resolutionRequestId,
    });
  });

  it('uses the mode of the request, and never runs unattended for a visitor', async () => {
    const modes = async (values: Resume, services = recorder()) => {
      await decide({ resumeToolResult: answer, ...values }, services);
      const [{ actorId, approval }] = decisions(services);
      return [actorId, approval!.mode];
    };
    expect(await modes({})).toEqual([ids.user, 'headless']);
    expect(await modes({ userInterventionConfig: { approvalMode: 'manual' } })).toEqual([
      ids.user,
      'manual',
    ]);
    const shareGate = { visitorUserId: 'visitor' } as never;
    expect(await modes({ shareGate })).toEqual(['visitor', 'manual']);
  });

  it.each<[string, Resume, (() => Promise<unknown>)?]>([
    ['another call', { resumeToolResult: { ...answer, toolCallId: 'call_9' } }],
    ['another topic', { appContext: { topicId: 'elsewhere' }, resumeToolResult: answer }],
    [
      'another turn',
      {
        approvalSourceOperationId: 'op_1798459200000_agt_a_tpc_other_go_0123456789abcdef',
        resumeToolResult: answer,
      },
    ],
    [
      'a call that was decided',
      { resumeToolResult: answer },
      () =>
        db
          .update(messagePlugins)
          .set({ intervention: { operationId: turn, status: 'approved' } as never }),
    ],
    [
      'a batch from two answers',
      {
        resumeApprovals: [
          { decision: 'approved', parentMessageId: ids.tool, toolCallId: ids.toolCall },
          { decision: 'approved', parentMessageId: 'missing', toolCallId: 'x' },
        ],
      },
    ],
  ])('refuses %s with the words of the previous engine', async (_name, resume, change) => {
    await change?.();
    const refused = await decide(resume).catch((error: Error) => error.message);
    // The same rows, decided by the previous engine.
    await park('op_legacy');
    if (change)
      await db
        .update(messagePlugins)
        .set({ intervention: { operationId: 'op_legacy', status: 'approved' } as never });
    const model = messageModel();
    const input = { appContext, parentMessageId: ids.tool, ...resume };
    const expected = await (async () =>
      claimApprovalResume(
        {
          controlToolResult: async ({ result }) => ({ blocked: false, cancelled: false, result }),
          messageModel: model,
        },
        {
          ...input,
          approvalClaim: {
            continuationPrepared: false,
            continuationStarted: false,
            rollbackSnapshot: [],
          },
          approvalDecisions: resume.resumeApprovals ?? [],
          providedApprovalSourceOperationId: resume.approvalSourceOperationId,
          resumeParentMessage: await loadResumeParentMessage({ messageModel: model }, input),
        },
      ))().catch((error: Error) => error.message);
    expect(refused).toEqual(expect.any(String));
    expect(refused).toBe(expected);
  });

  it('leaves runs of the previous engine alone', async () => {
    await park('op_legacy');
    const services = recorder();
    expect(await decide({ resumeToolResult: answer }, services)).toBeUndefined();
    expect(await decide({}, services)).toBeUndefined();
    expect(services.signal).not.toHaveBeenCalled();
  });
});

describe('decisions claimed in the review ledger', () => {
  const claimed = (operationId: string) =>
    ({
      claimId: 'claim',
      handled: true,
      ownerUserId: ids.user,
      resolutionRequestId: 'resolution',
      runtimeAction: {
        ...answer,
        agentId: ids.agent,
        appContext,
        operationId,
        outcome: 'submitted',
        type: 'resume_tool_result',
      },
      state: 'claimed',
    }) as never;

  /** The settings the previous engine would continue with. */
  async function legacyConfig(inherited: object | undefined, shareGate?: object) {
    await park('op_legacy');
    if (settings) await db.insert(userSettings).values({ id: ids.user, tool: settings as never });
    let config: any;
    await dispatchClaimedAgentIntervention(claimed('op_legacy'), {
      aiAgentService: {
        execAgent: async (params: any) => {
          config = params.userInterventionConfig;
          throw new Error('captured');
        },
        loadInterventionContinuationState: async () =>
          inherited
            ? { policy: { intervention: inherited }, userInterventionConfig: inherited }
            : null,
      } as never,
      serverDB: db,
      shareGate: shareGate as never,
      userId: ids.user,
    }).catch(() => {});
    return config;
  }
  let settings: object | undefined;

  it.each<[string, Partial<Approval> | undefined, object | undefined, boolean]>([
    ['nothing new', { allowList: ['a/b'], mode: 'allow-list' }, undefined, false],
    [
      'an answer that is remembered',
      { allowList: ['a/b'], mode: 'allow-list' },
      { humanIntervention: { allowList: ['c/d'], approvalMode: 'allow-list' } },
      false,
    ],
    [
      'a switch to run everything',
      { allowList: [], mode: 'manual' },
      { humanIntervention: { approvalMode: 'auto-run' } },
      false,
    ],
    [
      'settings nobody has any more',
      undefined,
      { humanIntervention: { allowList: ['c/d'], approvalMode: 'headless' } },
      false,
    ],
    [
      'a visitor, whom the settings of the owner do not concern',
      { allowList: [], mode: 'manual' },
      { humanIntervention: { approvalMode: 'auto-run' } },
      true,
    ],
    ['a visitor without settings', undefined, undefined, true],
  ])('goes on as before after %s', async (_name, approval, tool, visitor) => {
    settings = tool;
    const config = await legacyConfig(
      approval && { allowList: approval.allowList, approvalMode: approval.mode },
      visitor ? {} : undefined,
    );
    expect(config).toBeDefined();
    await park(turn);
    if (tool) await db.insert(userSettings).values({ id: ids.user, tool: tool as never });
    const services = recorder();
    if (approval)
      await keepApproval(
        services.stores.main,
        turn,
        create(ApprovalSchema, { blacklistJson: '[]', ...approval } as never),
      );
    const result = await dispatchTurnResolution(services, claimed(turn), {
      actorId: 'actor',
      visitor,
    });
    const [sent] = decisions(services);
    expect({ allowList: sent.approval!.allowList, approvalMode: sent.approval!.mode }).toEqual({
      allowList: config.allowList ?? [],
      approvalMode: config.approvalMode,
    });
    expect(sent.approval!.blacklistJson).toBe(approval ? '[]' : undefined);
    expect(result).toMatchObject({ execution: { operationId: turn }, status: 'resolved' });
    expect(review.onAgentInterventionResolutionPublished).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: 'actor', status: 'resolved' }),
    );
  });

  describe('by a visitor', () => {
    const visit = (values = {}, services = recorder()) =>
      decideForVisitor(services, {
        action: { result: { 'Which color?': 'red' }, type: 'submit_answers' },
        batchId: 'batch',
        operationId: turn,
        resolutionRequestId: 'resolution',
        shareId: 'share',
        targets: [{ toolCallId: ids.toolCall, toolMessageId: ids.tool }],
        topicId: ids.topic,
        visitorUserId: 'visitor',
        ...values,
      });
    beforeEach(() =>
      park(turn, { turn: { agentShare: { shareId: 'share', visitorUserId: 'visitor' } } }),
    );

    it('answers the calls of their own turn', async () => {
      const resolve = vi
        .mocked(review.resolveAgentInterventionBySource)
        .mockResolvedValue(claimed(turn));
      const services = recorder();
      expect(await visit({}, services)).toEqual({ state: 'claimed', status: 'resolved' });
      expect(resolve).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: 'visitor',
          shareVisitor: { agentId: ids.agent, ownerUserId: ids.user, topicId: ids.topic },
        }),
      );
      expect(decisions(services)).toMatchObject([
        { actorId: 'visitor', answer: { content: answer.content }, kind: 'answer' },
      ]);
    });

    it.each([{ shareId: 'other' }, { visitorUserId: 'other' }, { topicId: 'other' }])(
      'reaches nothing else: %j',
      async (values) => {
        const services = recorder();
        await expect(visit(values, services)).rejects.toMatchObject({ code: 'NOT_FOUND' });
        expect(review.resolveAgentInterventionBySource).not.toHaveBeenCalled();
        expect(services.signal).not.toHaveBeenCalled();
      },
    );
  });
});

it('keeps the operation of another user out of reach', async () => {
  await db.update(agentOperations).set({ workspaceId: null });
  await db.update(topics).set({ title: 'x' }).where(eq(topics.id, ids.topic));
  await expect(
    decideByRun(
      { messageModel: messageModel(), services: () => recorder(), userId: 'someone' },
      { appContext, parentMessageId: ids.tool, resumeToolResult: answer },
    ),
  ).rejects.toThrow('authoritative parked operation');
});
