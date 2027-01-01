// @vitest-environment node
import {
  agentOperations,
  messagePlugins,
  messages,
  operationAnalyses,
  topics,
  users,
} from '@lobechat/database/schemas';
import { getTestDB } from '@lobechat/database/test-utils';
import type { OperationFeedbackLabels } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import type { JudgedTurnMessage } from '@/database/models/operationAnalysis';
import { uuid } from '@/utils/uuid';

import { toLearningResult } from '../feedbackLabels';
import {
  MAX_PRIOR_REPLY_CHARS,
  resolveJudgedTurn,
  saveJudgedTurnFeedback,
  summarizeJudgedTurn,
} from '../judgedTurn';

const message = (overrides: Partial<JudgedTurnMessage>): JudgedTurnMessage => ({
  content: null,
  hasError: false,
  id: 'm',
  operationId: null,
  pluginFailed: false,
  role: 'assistant',
  ...overrides,
});

describe('summarizeJudgedTurn', () => {
  it('judges the nearest assistant reply with text and reports no fault on a clean turn', () => {
    const summary = summarizeJudgedTurn([
      message({ content: 'final', id: 'a2', operationId: 'op_1' }),
      message({ id: 't1', role: 'tool' }),
      message({ content: '', id: 'a1', operationId: 'op_1' }),
    ]);

    expect(summary).toEqual({
      fault: null,
      operationId: 'op_1',
      reply: 'final',
      targetMessageId: 'a2',
    });
  });

  it('skips an empty trailing tool-call row and keeps the end of a long reply', () => {
    const long = `${'x'.repeat(10)}${'y'.repeat(MAX_PRIOR_REPLY_CHARS)}`;
    const summary = summarizeJudgedTurn([
      message({ content: '  ', id: 'a3' }),
      message({ content: long, id: 'a2', operationId: 'op_1' }),
    ]);

    expect(summary?.targetMessageId).toBe('a2');
    expect(summary?.reply).toBe('y'.repeat(MAX_PRIOR_REPLY_CHARS));
  });

  it('reports a tool fault, and a provider fault over a tool fault', () => {
    expect(
      summarizeJudgedTurn([
        message({ content: 'ok', id: 'a2' }),
        message({ id: 't1', pluginFailed: true, role: 'tool' }),
      ])?.fault,
    ).toBe('tool');

    expect(
      summarizeJudgedTurn([
        message({ content: '', hasError: true, id: 'a2' }),
        message({ id: 't1', pluginFailed: true, role: 'tool' }),
        message({ content: 'partial', id: 'a1' }),
      ])?.fault,
    ).toBe('provider');
  });

  it('returns null when the turn has no assistant reply', () => {
    expect(summarizeJudgedTurn([])).toBeNull();
    expect(summarizeJudgedTurn([message({ id: 't1', role: 'tool' })])).toBeNull();
  });
});

describe('resolveJudgedTurn', { timeout: 15_000 }, () => {
  const seed = async (rootError?: object) => {
    const db = await getTestDB();
    const userId = `user_${uuid()}`;
    const topicId = `tpc_${uuid()}`;
    const rootId = `op_root_${uuid()}`;
    const subId = `op_sub_${uuid()}`;
    const ids = {
      assistant: `msg_${uuid()}`,
      tool: `msg_${uuid()}`,
      user1: `msg_${uuid()}`,
      user2: `msg_${uuid()}`,
    };

    await db.insert(users).values({ id: userId });
    await db.insert(topics).values({ id: topicId, userId });
    await db.insert(agentOperations).values([
      { id: rootId, status: 'done', topicId, userId },
      {
        error: rootError as never,
        id: subId,
        parentOperationId: rootId,
        status: 'done',
        topicId,
        userId,
      },
    ]);
    await db.insert(messages).values([
      { content: 'ask', id: ids.user1, role: 'user', topicId, userId },
      { content: 'out', id: ids.tool, parentId: ids.user1, role: 'tool', topicId, userId },
      {
        content: 'answer',
        id: ids.assistant,
        metadata: { operationId: subId },
        parentId: ids.tool,
        role: 'assistant',
        topicId,
        userId,
      },
      { content: '不对', id: ids.user2, parentId: ids.assistant, role: 'user', topicId, userId },
    ]);

    return { db, ids, rootId, topicId, userId };
  };

  it('attributes a sub-operation reply to its root operation', async () => {
    const { db, ids, rootId, topicId, userId } = await seed();

    const turn = await resolveJudgedTurn({ db, userId }, ids.user2);

    expect(turn).toEqual({
      agentId: null,
      fault: null,
      operationId: rootId,
      reply: 'answer',
      targetMessageId: ids.assistant,
      topicId,
    });
  });

  it('reads a provider fault from the operation when no message recorded it', async () => {
    const { db, ids, userId } = await seed({ message: 'upstream 529' });

    expect((await resolveJudgedTurn({ db, userId }, ids.user2))?.fault).toBe('provider');
  });

  it('reads a tool fault from the plugin row', async () => {
    const { db, ids, userId } = await seed();
    await db.insert(messagePlugins).values({ error: { message: 'timeout' }, id: ids.tool, userId });

    expect((await resolveJudgedTurn({ db, userId }, ids.user2))?.fault).toBe('tool');
  });

  it('stores the verdict on the root operation with bounded evidence', async () => {
    const { db, ids, rootId, userId } = await seed();
    const turn = await resolveJudgedTurn({ db, userId }, ids.user2);

    await saveJudgedTurnFeedback(
      { db, userId },
      {
        payload: {
          confidence: 0.9,
          evidence: Array.from({ length: 5 }, (_, i) => ({
            cue: `c${i}`,
            excerpt: 'e'.repeat(300),
          })),
          labels: { aspect: ['content'], emotion: ['calm'], reaction: ['correct', 'set_rule'] },
          reason: 'r'.repeat(500),
          result: 'not_satisfied',
        },
        triggerMessageId: ids.user2,
        turn: { ...turn!, operationId: turn!.operationId! },
      },
    );

    const [row] = await db
      .select()
      .from(operationAnalyses)
      .where(eq(operationAnalyses.operationId, rootId));
    expect(row).toMatchObject({
      fault: null,
      feedbackVersion: 'v3',
      labels: {
        feedback: { aspect: ['content'], emotion: ['calm'], reaction: ['correct', 'set_rule'] },
      },
      result: 'not_satisfied',
      targetMessageId: ids.assistant,
      triggerMessageId: ids.user2,
    });
    expect(row.evidence).toHaveLength(3);
    expect(row.evidence![0].excerpt).toHaveLength(120);
    expect(row.reason).toHaveLength(200);
  });

  it('stores satisfaction, not the learning result, and no result for a message nobody wrote', async () => {
    const { db, ids, rootId, userId } = await seed();
    const turn = await resolveJudgedTurn({ db, userId }, ids.user2);
    const save = async (labels: OperationFeedbackLabels) => {
      await saveJudgedTurnFeedback(
        { db, userId },
        {
          payload: {
            confidence: 0.9,
            evidence: [],
            labels,
            reason: 'r',
            result: toLearningResult(labels),
          },
          triggerMessageId: ids.user2,
          turn: { ...turn!, operationId: turn!.operationId! },
        },
      );
      const [row] = await db
        .select()
        .from(operationAnalyses)
        .where(eq(operationAnalyses.operationId, rootId));
      return row;
    };

    // Learning reads a standing rule as "something to change"; the user is not dissatisfied.
    const rule = await save({ aspect: ['format'], emotion: ['calm'], reaction: ['set_rule'] });
    expect(rule).toMatchObject({
      labels: { feedback: { reaction: ['set_rule'] } },
      result: 'neutral',
    });

    const event = await save({ reaction: ['not_user'] });
    expect(event.labels).toEqual({ feedback: { reaction: ['not_user'] } });
    expect(event.result).toBeNull();
  });
});
