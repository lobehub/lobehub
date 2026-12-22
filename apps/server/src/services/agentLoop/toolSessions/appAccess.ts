import { and, eq, isNull, sql } from 'drizzle-orm';

import { interactions as sessions } from '@/database/models/agentTurn/interactions';
import { messageLinks as history } from '@/database/models/agentTurn/messageLinks';
import { toolRequests as actions } from '@/database/models/agentTurn/toolRequests';
import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { canReadLoopApp, type ConnectorExecContext } from '@/server/services/connector/exec';
import { isMcpAppsEnabled } from '@/server/services/mcp/featureGate';

import { decode } from '../state';
import { readCurrentPlan, readTurn } from '../transaction';
import { authorizeProjection } from '../views';
import { appBinding, readApp } from './app';

/** A marker on a message is never proof of ownership. Load the immutable
 * history anchor, reauthorize the exact call and only then open the view.
 * Absent, expired, revoked or legacy results render their normal text. */
export async function getLoopAppState(
  ctx: ConnectorExecContext & {
    serverDB: LobeChatDatabase;
    userId: string;
    workspaceId?: string | null;
  },
  deployment: LoopDeployment | undefined,
  request: {
    messageId: string;
    toolCallId: string;
    agentId: string;
    identifier: string;
    apiName: string;
  },
) {
  if (!deployment || !(await isMcpAppsEnabled(ctx.userId))) return null;
  const db = ctx.serverDB;
  const [source] = await db
    .select({
      id: actions.id,
      dispatchId: actions.dispatchId,
      proposal: actions.proposal,
      originTurn: actions.originTurn,
      owner: actions.ownerTurn,
      topic: messages.topicId,
      thread: messages.threadId,
      arguments: messagePlugins.arguments,
      checkpoint: sessions.checkpoint,
    })
    .from(history)
    .innerJoin(messages, eq(messages.id, history.messageId))
    .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
    .innerJoin(
      actions,
      and(
        eq(actions.originTurn, history.turnId),
        sql`${actions.id}=split_part(${history.logicalId},'/',1)`,
      ),
    )
    .innerJoin(sessions, eq(sessions.key, actions.key))
    .where(
      and(
        eq(history.messageId, request.messageId),
        eq(messages.userId, ctx.userId),
        ctx.workspaceId ? eq(messages.workspaceId, ctx.workspaceId) : isNull(messages.workspaceId),
        eq(messages.role, 'tool'),
        eq(messages.agentId, request.agentId),
        notTrashed(messages.isDeleted),
        eq(messagePlugins.userId, ctx.userId),
        eq(messagePlugins.identifier, request.identifier),
        eq(messagePlugins.apiName, request.apiName),
        eq(messagePlugins.toolCallId, request.toolCallId),
        eq(actions.executor, 'mcp'),
        eq(actions.status, 'completed'),
        eq(sessions.phase, 'closed'),
        eq(sessions.kind, 'mcp'),
        eq(sessions.binding, appBinding),
        eq(sessions.deploymentId, deployment.LOOP_DEPLOYMENT_ID),
      ),
    )
    .limit(1);
  if (!source?.checkpoint || !source.topic) return null;
  try {
    const turn = await readTurn(db, deployment, source.owner);
    if (
      turn.row.userId !== ctx.userId ||
      turn.row.agentId !== request.agentId ||
      turn.row.topicId !== source.topic ||
      turn.row.threadId !== source.thread ||
      turn.state.agentShare ||
      turn.state.external ||
      turn.state.accessRevoked ||
      (await authorizeProjection(turn, { userId: ctx.userId, workspaceId: ctx.workspaceId })) !==
        'owner'
    )
      return null;
    const proposal = decode(ProposalSchema, source.proposal);
    const call = proposal.call;
    if (
      !call ||
      call.id !== request.toolCallId ||
      call.argumentsJson !== source.arguments ||
      proposal.actionId !== source.id ||
      proposal.dispatchId !== source.dispatchId
    )
      return null;
    const plan = await readCurrentPlan(turn);
    const tool = plan.tools.find((t) => t.name === call.name);
    if (
      !tool ||
      tool.version !== proposal.definitionVersion ||
      tool.executor !== 'mcp' ||
      tool.namespace !== request.identifier ||
      tool.apiName !== request.apiName
    )
      return null;
    const view = await readApp(turn, source, source.checkpoint);
    if (
      !(await canReadLoopApp(
        { ...request, topicId: source.topic, server: view.mcpApp.server },
        ctx,
      ))
    )
      return null;
    return view;
  } catch {
    // The encrypted state and any provider details are never error text.
    return null;
  }
}
