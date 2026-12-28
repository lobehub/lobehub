import { AGENT_SIGNAL_FEEDBACK_SATISFACTION_PROMPT_VERSION } from '@lobechat/prompts';
import type { OperationFeedbackEvidence, OperationFeedbackFault } from '@lobechat/types';

import { AgentOperationModel } from '@/database/models/agentOperation';
import {
  type JudgedTurnMessage,
  OperationAnalysisModel,
} from '@/database/models/operationAnalysis';
import type { LobeChatDatabase } from '@/database/type';

import type { AgentSignalFeedbackSatisfactionStagePayload } from '../policies/types';
import { toFeedbackResult } from './feedbackLabels';

/** Characters of the judged reply handed to the satisfaction judge, taken from its end. */
export const MAX_PRIOR_REPLY_CHARS = 1500;
/** Bounds on what a feedback row stores, so one verbose judgement cannot bloat the table. */
const MAX_STORED_EVIDENCE = 3;
const MAX_STORED_EXCERPT_CHARS = 120;
const MAX_STORED_REASON_CHARS = 200;
/** Sub-agent nesting is shallow; the cap only guards a malformed parent chain. */
const MAX_OPERATION_PARENT_HOPS = 8;

/** The assistant turn a user message responds to, as the satisfaction judge sees it. */
export interface JudgedTurn {
  agentId: string | null;
  /** Platform failure recorded on the turn; `null` when it had none. */
  fault: OperationFeedbackFault | null;
  /** Root operation of the turn; `null` when the reply carries no operation stamp. */
  operationId: string | null;
  /** The end of the judged reply, at most {@link MAX_PRIOR_REPLY_CHARS}. */
  reply: string;
  targetMessageId: string;
  topicId: string | null;
}

/**
 * Picks the judged reply and the turn's fault from the messages walked back from a user message.
 *
 * The reply is the nearest assistant row with text: a turn that ends in a tool call has an empty
 * final assistant row, and judging that would hand the model nothing. A provider failure wins
 * over a tool failure, since a failed model call is the stronger reason to not blame the content.
 */
export const summarizeJudgedTurn = (turn: JudgedTurnMessage[]) => {
  const assistants = turn.filter((message) => message.role === 'assistant');
  const target = assistants.find((message) => message.content?.trim()) ?? assistants[0];
  if (!target) return null;

  const providerFailed = assistants.some((message) => message.hasError);
  const toolFailed = turn.some(
    (message) => message.role === 'tool' && (message.pluginFailed || message.hasError),
  );
  const fault: OperationFeedbackFault | null = providerFailed
    ? 'provider'
    : toolFailed
      ? 'tool'
      : null;

  return {
    fault,
    // The stamp sits on every assistant row of the run; fall back to any row that has one.
    operationId:
      target.operationId ?? assistants.find((message) => message.operationId)?.operationId ?? null,
    reply: (target.content ?? '').slice(-MAX_PRIOR_REPLY_CHARS),
    targetMessageId: target.id,
  };
};

export interface JudgedTurnScope {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

/**
 * Resolves the turn a user message responds to: the judged reply, its root operation, and
 * whether the turn hit a provider or tool failure.
 *
 * Returns `null` when the message has no earlier assistant reply this owner can see.
 */
export const resolveJudgedTurn = async (
  scope: JudgedTurnScope,
  userMessageId: string,
): Promise<JudgedTurn | null> => {
  const analysisModel = new OperationAnalysisModel(scope.db, scope.userId, scope.workspaceId);
  const summary = summarizeJudgedTurn(await analysisModel.readJudgedTurn(userMessageId));
  if (!summary) return null;

  const { operationId: ownOperationId, ...turn } = summary;
  if (!ownOperationId) {
    return { ...turn, agentId: null, operationId: null, topicId: null };
  }

  const operationModel = new AgentOperationModel(scope.db, scope.userId, scope.workspaceId);
  const own = await operationModel.findById(ownOperationId);
  if (!own) return { ...turn, agentId: null, operationId: null, topicId: null };

  // A run that failed without writing the error onto a message still recorded it here.
  const fault = turn.fault ?? (own.error ? 'provider' : null);

  // Sub-agent turns stamp their own sub-operation; the analysis belongs to the root run.
  let root = own;
  for (let hop = 0; hop < MAX_OPERATION_PARENT_HOPS && root.parentOperationId; hop++) {
    const parent = await operationModel.findById(root.parentOperationId);
    if (!parent) break;
    root = parent;
  }

  return {
    ...turn,
    agentId: root.agentId ?? null,
    fault,
    operationId: root.id,
    topicId: root.topicId ?? null,
  };
};

/**
 * Stores one satisfaction judgement on the judged turn's operation analysis.
 *
 * Expects `turn.operationId` to be set; a turn without an operation has no row to write to.
 */
export const saveJudgedTurnFeedback = async (
  scope: JudgedTurnScope,
  input: {
    payload: AgentSignalFeedbackSatisfactionStagePayload;
    triggerMessageId: string;
    turn: JudgedTurn & { operationId: string };
  },
) => {
  const { payload, triggerMessageId, turn } = input;
  const evidence: OperationFeedbackEvidence[] = payload.evidence
    .slice(0, MAX_STORED_EVIDENCE)
    .map((item) => ({
      cue: item.cue.slice(0, MAX_STORED_EXCERPT_CHARS),
      excerpt: item.excerpt.slice(0, MAX_STORED_EXCERPT_CHARS),
    }));

  await new OperationAnalysisModel(scope.db, scope.userId, scope.workspaceId).saveFeedback({
    agentId: turn.agentId,
    feedback: {
      confidence: payload.confidence,
      evidence,
      fault: turn.fault,
      feedbackVersion: AGENT_SIGNAL_FEEDBACK_SATISFACTION_PROMPT_VERSION,
      labels: payload.labels,
      reason: payload.reason.slice(0, MAX_STORED_REASON_CHARS),
      result: toFeedbackResult(payload.labels),
      targetMessageId: turn.targetMessageId,
      triggerMessageId,
    },
    operationId: turn.operationId,
    topicId: turn.topicId,
  });
};
