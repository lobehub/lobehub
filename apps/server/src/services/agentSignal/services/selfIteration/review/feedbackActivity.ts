import type { AgentSignalReviewContextModel } from '@/database/models/agentSignal/reviewContext';

import { toLearningResult } from '../../feedbackLabels';
import type { FeedbackActivityDigest, FeedbackSatisfactionDigest } from './collect';

type FeedbackRow = Awaited<
  ReturnType<AgentSignalReviewContextModel['listFeedbackActivity']>
>[number];

/** Judgements kept in detail per outcome; the rest only count. */
const MAX_DETAILED_FEEDBACK = 20;

/**
 * A row as learning sees it: a stated preference still counts as something to change, although it no
 * longer counts as dissatisfaction. Rows judged before `v3` only have the result.
 */
const learningResultOf = (row: FeedbackRow) => {
  if (!row.result) return null;
  const labels = row.labels?.feedback;
  if (labels) return toLearningResult(labels);
  return row.result === 'unstated' ? 'neutral' : row.result;
};

/**
 * Groups the night's per-turn judgements for the reviewer.
 *
 * A complaint about a turn that hit a platform failure is left out: it is about the outage, not
 * about how the agent works.
 */
export const toFeedbackActivityDigest = (rows: FeedbackRow[]): FeedbackActivityDigest => {
  const digest: FeedbackActivityDigest = { neutralCount: 0, notSatisfied: [], satisfied: [] };

  for (const row of rows) {
    const result = learningResultOf(row);
    if (result === 'neutral') {
      digest.neutralCount += 1;
      continue;
    }
    if (!result || (result === 'not_satisfied' && row.fault)) continue;

    const item: FeedbackSatisfactionDigest = {
      confidence: row.confidence ?? 0,
      createdAt: row.judgedAt.toISOString(),
      evidence: (row.evidence ?? [])
        .map((entry) => entry.excerpt)
        .join(' / ')
        .slice(0, 300),
      messageId: row.targetMessageId ?? row.triggerMessageId ?? '',
      reason: row.reason ?? '',
      result,
      ...(row.topicId ? { topicId: row.topicId } : {}),
    };
    const bucket = result === 'satisfied' ? digest.satisfied : digest.notSatisfied;
    if (bucket.length < MAX_DETAILED_FEEDBACK) bucket.push(item);
  }

  return digest;
};

/** The user messages that corrected the agent, by topic. Same exclusion as the digest. */
export const collectCorrectionIds = (rows: FeedbackRow[]) => {
  const byTopic = new Map<string, string[]>();
  for (const row of rows) {
    if (learningResultOf(row) !== 'not_satisfied' || row.fault) continue;
    if (!row.topicId || !row.triggerMessageId) continue;
    byTopic.set(row.topicId, [...(byTopic.get(row.topicId) ?? []), row.triggerMessageId]);
  }

  return byTopic;
};
