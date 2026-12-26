// @vitest-environment node
import type {
  OperationAnalysisReview,
  OperationClassificationResult,
  OperationFeedback,
} from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentOperations,
  messagePlugins,
  messages,
  operationAnalyses,
  topics,
  users,
  workspaces,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { OperationAnalysisModel } from '../operationAnalysis';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'op-analysis-user';
const otherUserId = 'op-analysis-user-2';
const workspaceId = 'op-analysis-ws';
const topicId = 'tpc_op_analysis';
const operationId = 'op_analysis_1';
const workspaceOperationId = 'op_analysis_ws';

const personalModel = new OperationAnalysisModel(serverDB, userId);
const workspaceModel = new OperationAnalysisModel(serverDB, userId, workspaceId);

const feedback = (overrides: Partial<OperationFeedback> = {}): OperationFeedback => ({
  confidence: 0.9,
  evidence: [{ cue: 'correction', excerpt: '不对' }],
  fault: null,
  feedbackVersion: 'v3',
  labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
  reason: 'user says the reply is wrong',
  result: 'not_satisfied',
  targetMessageId: 'msg_assistant',
  triggerMessageId: 'msg_user',
  ...overrides,
});

const classification = (
  overrides: Partial<OperationClassificationResult> = {},
): OperationClassificationResult => ({
  category: 'coding',
  intent: 'doing',
  metadata: { promptVersion: 'c1' },
  model: 'model-a',
  provider: 'provider-a',
  taxonomyVersion: 't1',
  ...overrides,
});

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(workspaces);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB
    .insert(workspaces)
    .values([{ id: workspaceId, name: 'Test WS', primaryOwnerId: userId, slug: 'op-analysis-ws' }]);
  await serverDB.insert(topics).values([{ id: topicId, userId }]);
  await serverDB.insert(agentOperations).values([
    { id: operationId, status: 'done', topicId, userId },
    { id: workspaceOperationId, status: 'done', userId, workspaceId },
  ]);
});

afterEach(async () => {
  await serverDB.delete(messagePlugins);
  await serverDB.delete(messages);
  await serverDB.delete(operationAnalyses);
  await serverDB.delete(agentOperations);
  await serverDB.delete(topics);
  await serverDB.delete(users);
  await serverDB.delete(workspaces);
});

describe('OperationAnalysisModel', () => {
  it('saves feedback with a null fault and its scope', async () => {
    await personalModel.saveFeedback({ feedback: feedback(), operationId, topicId });

    const row = await personalModel.findByOperationId(operationId);
    expect(row).toMatchObject({
      category: null,
      confidence: expect.closeTo(0.9, 5),
      fault: null,
      feedbackVersion: 'v3',
      labels: {
        feedback: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
      },
      result: 'not_satisfied',
      targetMessageId: 'msg_assistant',
      topicId,
      triggerMessageId: 'msg_user',
      userId,
      workspaceId: null,
    });
  });

  it('keeps one row per operation when classification and feedback land in either order', async () => {
    await personalModel.saveFeedback({ feedback: feedback({ fault: 'tool' }), operationId });
    await personalModel.saveClassification({ operationId, result: classification(), topicId });

    const rows = await serverDB.select().from(operationAnalyses);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      category: 'coding',
      fault: 'tool',
      result: 'not_satisfied',
      taxonomyVersion: 't1',
      topicId,
    });
  });

  it('replaces only its own labels, whichever writer comes last', async () => {
    const read = async () => (await personalModel.findByOperationId(operationId))?.labels;
    const classify = (labels?: Record<string, unknown>) =>
      personalModel.saveClassification({ operationId, result: classification({ labels }) });

    await personalModel.saveFeedback({ feedback: feedback(), operationId });
    await classify({ subcategory: 'feature' });
    expect(await read()).toEqual({
      classification: { subcategory: 'feature' },
      feedback: { aspect: ['content'], emotion: ['calm'], reaction: ['correct'] },
    });

    // The aspect of the first judgement does not survive the second one.
    await personalModel.saveFeedback({
      feedback: feedback({ labels: { reaction: ['follow_up'], topic: ['pricing'] } }),
      operationId,
    });
    await classify();
    expect(await read()).toEqual({
      classification: {},
      feedback: { reaction: ['follow_up'], topic: ['pricing'] },
    });
  });

  it('replaces an earlier judgement of the same operation', async () => {
    await personalModel.saveFeedback({ feedback: feedback(), operationId });
    await personalModel.saveFeedback({
      feedback: feedback({ result: 'satisfied', triggerMessageId: 'msg_user_2' }),
      operationId,
    });

    const rows = await serverDB.select().from(operationAnalyses);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ result: 'satisfied', triggerMessageId: 'msg_user_2' });
  });

  it('overwrites classification on a new taxonomy version', async () => {
    await personalModel.saveClassification({ operationId, result: classification() });
    await personalModel.saveClassification({
      operationId,
      result: classification({ category: 'writing', taxonomyVersion: 't2' }),
    });

    const rows = await serverDB.select().from(operationAnalyses);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ category: 'writing', taxonomyVersion: 't2' });
  });

  it("does not overwrite another owner's row", async () => {
    await personalModel.saveFeedback({ feedback: feedback(), operationId });

    const intruder = new OperationAnalysisModel(serverDB, otherUserId);
    const written = await intruder.saveFeedback({
      feedback: feedback({ result: 'satisfied' }),
      operationId,
    });

    expect(written).toBeUndefined();
    expect((await personalModel.findByOperationId(operationId))?.result).toBe('not_satisfied');
  });

  it('reads only within its own workspace scope', async () => {
    await workspaceModel.saveFeedback({ feedback: feedback(), operationId: workspaceOperationId });

    expect(await workspaceModel.findByOperationId(workspaceOperationId)).toBeDefined();
    expect(await personalModel.findByOperationId(workspaceOperationId)).toBeUndefined();
  });

  it("lets another workspace member's feedback land on the same operation row", async () => {
    await workspaceModel.saveClassification({
      operationId: workspaceOperationId,
      result: classification(),
    });

    const member = new OperationAnalysisModel(serverDB, otherUserId, workspaceId);
    const written = await member.saveFeedback({
      feedback: feedback(),
      operationId: workspaceOperationId,
    });

    expect(written).toMatchObject({ category: 'coding', result: 'not_satisfied', userId });
    expect(await serverDB.select().from(operationAnalyses)).toHaveLength(1);
  });

  it('keeps reviews across re-analysis and clears them per source', async () => {
    await personalModel.saveFeedback({ feedback: feedback(), operationId });
    const review: OperationAnalysisReview = {
      expected: {},
      modelSnapshot: {
        analyzedAt: '2026-12-17T00:00:00.000Z',
        category: null,
        fault: null,
        feedbackVersion: 'v2',
        intent: null,
        result: 'not_satisfied',
        secondaryCategory: null,
        taxonomyVersion: null,
      },
      reviewedAt: '2026-12-17T01:00:00.000Z',
      verdict: 'correct',
    };
    await OperationAnalysisModel.setReview(serverDB, { operationId, review, source: 'human' });
    await personalModel.saveFeedback({ feedback: feedback({ result: 'neutral' }), operationId });

    expect((await personalModel.findByOperationId(operationId))?.review).toEqual({ human: review });

    await OperationAnalysisModel.setReview(serverDB, {
      operationId,
      review: null,
      source: 'human',
    });
    expect((await personalModel.findByOperationId(operationId))?.review).toBeNull();
  });

  it('drops the row with its operation', async () => {
    await personalModel.saveFeedback({ feedback: feedback(), operationId });
    await serverDB.delete(agentOperations);

    expect(await serverDB.select().from(operationAnalyses)).toHaveLength(0);
  });

  describe('readJudgedTurn', () => {
    const seedTurn = async () => {
      const base = { topicId, userId };
      // user_1 -> a_call (tool call) -> tool_1 (failed) -> a_final -> user_2
      await serverDB.insert(messages).values([
        { ...base, content: 'first ask', id: 'user_1', role: 'user' },
        {
          ...base,
          content: '',
          id: 'a_call',
          metadata: { operationId },
          parentId: 'user_1',
          role: 'assistant',
        },
        { ...base, content: 'boom', id: 'tool_1', parentId: 'a_call', role: 'tool' },
        {
          ...base,
          content: 'final answer',
          id: 'a_final',
          metadata: { operationId },
          parentId: 'tool_1',
          role: 'assistant',
        },
        { ...base, content: '不对', id: 'user_2', parentId: 'a_final', role: 'user' },
      ]);
      await serverDB
        .insert(messagePlugins)
        .values({ error: { message: 'timeout' }, id: 'tool_1', userId });
    };

    it('walks back to the previous user message, nearest first', async () => {
      await seedTurn();

      const turn = await personalModel.readJudgedTurn('user_2');

      expect(turn.map((m) => m.id)).toEqual(['a_final', 'tool_1', 'a_call']);
      expect(turn[0]).toMatchObject({
        content: 'final answer',
        hasError: false,
        operationId,
        pluginFailed: false,
      });
      expect(turn[1]).toMatchObject({ pluginFailed: true, role: 'tool' });
    });

    it('includes the tool results a batch leaves beside the spine', async () => {
      const base = { topicId, userId };
      // The runtime's real shape: tool rows and the continuation assistant are all children of
      // the calling assistant, so the tools are not on the user -> assistant parent chain.
      await serverDB.insert(messages).values([
        { ...base, content: 'first ask', id: 'user_1', role: 'user' },
        {
          ...base,
          content: '',
          id: 'a_call',
          metadata: { operationId },
          parentId: 'user_1',
          role: 'assistant',
        },
        { ...base, content: 'ok', id: 'tool_ok', parentId: 'a_call', role: 'tool' },
        {
          ...base,
          content: 'denied',
          id: 'tool_bad',
          metadata: { toolResultSuccess: false },
          parentId: 'a_call',
          role: 'tool',
        },
        {
          ...base,
          content: 'final answer',
          id: 'a_final',
          metadata: { operationId },
          parentId: 'a_call',
          role: 'assistant',
        },
        { ...base, content: '不对', id: 'user_2', parentId: 'a_final', role: 'user' },
      ]);

      const turn = await personalModel.readJudgedTurn('user_2');

      expect(turn.map((m) => m.id)).toEqual(['a_final', 'a_call', 'tool_bad', 'tool_ok']);
      expect(turn.find((m) => m.id === 'tool_bad')).toMatchObject({ pluginFailed: true });
      expect(turn.find((m) => m.id === 'tool_ok')).toMatchObject({ pluginFailed: false });
    });

    it("reads a turn another member's run produced in a shared workspace topic", async () => {
      const wsTopic = 'tpc_op_analysis_ws';
      await serverDB.insert(topics).values({ id: wsTopic, userId, workspaceId });
      const base = { topicId: wsTopic, workspaceId };
      await serverDB.insert(messages).values([
        { ...base, content: 'ask', id: 'ws_user_1', role: 'user', userId },
        {
          ...base,
          content: 'answer',
          id: 'ws_a1',
          metadata: { operationId: workspaceOperationId },
          parentId: 'ws_user_1',
          role: 'assistant',
          userId,
        },
        {
          ...base,
          content: '不对',
          id: 'ws_user_2',
          parentId: 'ws_a1',
          role: 'user',
          userId: otherUserId,
        },
      ]);

      const member = new OperationAnalysisModel(serverDB, otherUserId, workspaceId);
      expect((await member.readJudgedTurn('ws_user_2')).map((m) => m.id)).toEqual(['ws_a1']);
      // The same rows stay out of reach from personal mode.
      expect(
        await new OperationAnalysisModel(serverDB, otherUserId).readJudgedTurn('ws_user_2'),
      ).toEqual([]);
    });

    it("returns nothing for a first message or another owner's message", async () => {
      await seedTurn();

      expect(await personalModel.readJudgedTurn('user_1')).toEqual([]);
      expect(
        await new OperationAnalysisModel(serverDB, otherUserId).readJudgedTurn('user_2'),
      ).toEqual([]);
    });
  });
});
