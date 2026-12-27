import { describe, expect, it } from 'vitest';

import { collectCorrectionIds, toFeedbackActivityDigest } from '../feedbackActivity';

const row = (overrides: Record<string, unknown> = {}) =>
  ({
    confidence: 0.9,
    evidence: [{ cue: 'negation', excerpt: '页边距不用那么远' }],
    fault: null,
    judgedAt: new Date('2026-12-22T10:00:00.000Z'),
    reason: 'corrects the margin',
    result: 'not_satisfied',
    targetMessageId: 'msg-reply',
    topicId: 'topic-1',
    triggerMessageId: 'msg-user',
    ...overrides,
  }) as never;

describe('nightly feedback activity', () => {
  it('groups judged turns by outcome and only counts neutral ones', () => {
    const digest = toFeedbackActivityDigest([
      row(),
      row({ result: 'satisfied' }),
      row({ result: 'neutral' }),
    ]);

    expect(digest).toEqual({
      neutralCount: 1,
      notSatisfied: [
        {
          confidence: 0.9,
          createdAt: '2026-12-22T10:00:00.000Z',
          evidence: '页边距不用那么远',
          messageId: 'msg-reply',
          reason: 'corrects the margin',
          result: 'not_satisfied',
          topicId: 'topic-1',
        },
      ],
      satisfied: [expect.objectContaining({ result: 'satisfied' })],
    });
  });

  it('does not count a complaint about a platform failure as a correction', () => {
    const rows = [row({ fault: 'tool' }), row(), row({ triggerMessageId: 'msg-user-2' })];

    expect(toFeedbackActivityDigest(rows).notSatisfied).toHaveLength(2);
    expect(collectCorrectionIds(rows)).toEqual(new Map([['topic-1', ['msg-user', 'msg-user-2']]]));
  });

  it('still learns from a standing rule that is no longer counted as dissatisfaction', () => {
    const rule = row({
      labels: { feedback: { emotion: ['calm'], reaction: ['set_rule'] } },
      result: 'neutral',
    });

    expect(toFeedbackActivityDigest([rule]).notSatisfied).toHaveLength(1);
    expect(collectCorrectionIds([rule])).toEqual(new Map([['topic-1', ['msg-user']]]));
  });

  it('counts a question without an opinion as neutral', () => {
    const question = row({
      labels: { feedback: { emotion: ['calm'], reaction: ['follow_up'] } },
      result: 'unstated',
    });

    expect(toFeedbackActivityDigest([question])).toEqual({
      neutralCount: 1,
      notSatisfied: [],
      satisfied: [],
    });
  });
});
