import { Code, ConnectError } from '@connectrpc/connect';
import { classifyToolInterventionPresentation } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import type {
  AgentInterventionReviewStatus,
  AgentInterventionSourceAction,
  AgentInterventionSourceTarget,
} from '@/business/server/agent-run/agentInterventionReview';
import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import type { LobeChatDatabase } from '@/database/type';
import { requireLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import type { StoredAction } from './actionState';
import { bindRuntime } from './execution';
import { listTurnTools } from './execution/toolRequests';
import { stopLoopTurn } from './inbox';
import { currentShareGate } from './shareTools';
import { decode, fenced, invalid, type LockedTurn, revoked, sha256 } from './state';
import { decideForOwner, type VisitorDecision } from './successor';
import { reviewBatch, toolIdentity } from './toolCard';
import { assertStillAuthorized, readPlan, readTurn } from './transaction';

export interface VisitorDecisionParams {
  action: AgentInterventionSourceAction;
  batchId: string;
  operationId: string;
  /** Repeating a request with the same id never decides twice. */
  resolutionRequestId: string;
  shareId: string;
  targets: AgentInterventionSourceTarget[];
  topicId: string;
  visitorUserId: string;
}
type Settled = Exclude<AgentInterventionReviewStatus, 'pending' | 'unavailable'>;
export interface VisitorDecisionResult {
  state: 'already_resolved' | 'claimed';
  status: Settled;
}

/** The keys a question form sends besides the questions themselves. */
const freeKeys = new Set(['__freeform__', '__supplement__']);

function answerOf(call: { argumentsJson: string }, result: Record<string, unknown>) {
  const questions: unknown = JSON.parse(call.argumentsJson || '{}').questions;
  const asked = new Set(
    Array.isArray(questions) ? questions.map((item) => isRecord(item) && item.question) : [],
  );
  if (Object.keys(result).some((key) => !freeKeys.has(key) && !asked.has(key))) invalid();
  return {
    content: `User submitted: ${JSON.stringify(result)}`,
    state: { askUserAnswers: result },
  };
}

/** The wording and the results are the ones the previous engine gives. */
function decisionOf(
  action: AgentInterventionSourceAction,
  tool: StoredAction,
  cardId: string,
  question: boolean,
): Pick<VisitorDecision, 'answer' | 'argumentsJson' | 'decision' | 'text'> {
  switch (action.type) {
    case 'approve_tool': {
      // The creator's allow list is not the visitor's to change.
      if (question || action.scope === 'remember') revoked();
      const edited = action.edits?.[cardId];
      return { decision: 'approve', ...(edited && { argumentsJson: JSON.stringify(edited) }) };
    }
    case 'reject_continue': {
      if (question) revoked();
      return { decision: 'reject', text: action.reason };
    }
    case 'skip_interaction': {
      if (!question) revoked();
      return {
        decision: 'reject',
        answer: { content: 'User skipped this question.', skipped: true },
      };
    }
    case 'submit_answers': {
      if (!question) revoked();
      const { call } = decode(ProposalSchema, tool.proposal);
      return { decision: 'reject', answer: answerOf(call!, action.result) };
    }
    default: {
      return invalid();
    }
  }
}

const settled: Record<AgentInterventionSourceAction['type'], Settled> = {
  approve_tool: 'approved',
  cancel_interaction: 'cancelled',
  reject_continue: 'rejected',
  select_provider_option: 'resolved',
  skip_interaction: 'skipped',
  stop: 'stopped',
  submit_answers: 'resolved',
};
function currentStatus(tools: StoredAction[]): Settled {
  const states = new Set(
    tools.map(({ status }): Settled => {
      if (status === 'rejected') return 'rejected';
      if (status === 'expired') return 'timed_out';
      return status === 'cancelled' ? 'cancelled' : 'approved';
    }),
  );
  return states.size === 1 ? [...states][0] : 'mixed';
}

/** A visitor answers the calls of their own run. The creator cannot answer for
 * them, and a visitor reaches no other run of the creator. */
export async function decideForVisitor(
  db: LobeChatDatabase,
  params: VisitorDecisionParams,
): Promise<VisitorDecisionResult> {
  const { action, batchId, operationId, resolutionRequestId, shareId, targets } = params;
  const deployment = requireLoopDeployment();
  bindRuntime(db, deployment);
  const authorize = async (turn: LockedTurn) => {
    const { row, state } = turn;
    if (
      state.agentShare?.shareId !== shareId ||
      state.agentShare.visitorUserId !== params.visitorUserId ||
      row.topicId !== params.topicId
    )
      revoked();
    await assertStillAuthorized(turn);
    // Throws once the creator closed the share.
    await currentShareGate(turn);
  };
  const turn = await readTurn(db, deployment, operationId);
  await authorize(turn);
  const load = async () => {
    const tools = await listTurnTools(db, operationId);
    return targets.map(({ toolCallId, toolMessageId }) => {
      const tool = tools.find((item) => toolCardId(item.id) === toolMessageId);
      if (
        !tool ||
        tool.originTurn !== operationId ||
        decode(ProposalSchema, tool.proposal).call?.id !== toolCallId ||
        reviewBatch(turn, tool) !== batchId
      )
        throw new ConnectError('Action not found', Code.NotFound);
      return tool;
    });
  };
  const waiting = (tools: StoredAction[]) => tools.filter(({ status }) => status === 'pending');
  const tools = await load();
  const open = waiting(tools);
  if (!open.length) return { state: 'already_resolved', status: currentStatus(tools) };

  if (action.type === 'stop') {
    await stopLoopTurn(db, operationId, params.visitorUserId, { shareId, topicId: params.topicId });
    return { state: 'claimed', status: settled.stop };
  }
  const plan = await readPlan(turn);
  for (const tool of open) {
    const { call } = decode(ProposalSchema, tool.proposal);
    const { apiName, identifier } = toolIdentity(
      call!.name,
      plan.tools.find((item) => item.name === call!.name),
    );
    const question =
      classifyToolInterventionPresentation(identifier, apiName).interactionKind === 'question';
    try {
      await decideForOwner(
        db,
        deployment,
        operationId,
        tool.id,
        {
          ...decisionOf(action, tool, toolCardId(tool.id), question),
          commandId: sha256(JSON.stringify([resolutionRequestId, tool.id])),
          // The visitor decides on the call as it is stored. The device still
          // refuses a write whose file changed since it was proposed.
          resourceVersion: tool.resourceVersion ?? undefined,
          version: tool.version,
        },
        params.visitorUserId,
        authorize,
      );
    } catch (error) {
      // Another tab may have decided first. Report its decision then.
      const now = (await load()).find(({ id }) => id === tool.id)!;
      if (now.status === 'pending' || !(error instanceof ConnectError)) throw error;
      if (open.length === 1) return { state: 'already_resolved', status: currentStatus([now]) };
    }
  }
  const after = await load();
  // Approving can close the call instead, when the creator withdrew the tool.
  if (action.type === 'approve_tool' && after.every(({ status }) => status === 'expired'))
    return { state: 'already_resolved', status: currentStatus(after) };
  if (waiting(after).length) fenced();
  return { state: 'claimed', status: settled[action.type] };
}
