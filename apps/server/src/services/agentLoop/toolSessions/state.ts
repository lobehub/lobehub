import type { McpElicitationCheckpoint } from '@lobechat/mcp-elicitation';
import {
  validateMcpElicitationRequest,
  validateMcpElicitationResponse,
} from '@lobechat/mcp-elicitation/form';
import { type LoopToolAnswer, loopToolInputSchema } from '@lobechat/types';
import type { ElicitRequestParams, ElicitResult } from '@modelcontextprotocol/client';
import { and, eq, sql } from 'drizzle-orm';

import {
  changeInteraction,
  interactions as sessions,
  putInteraction,
} from '@/database/models/agentTurn/interactions';
import { actionKey } from '@/database/models/agentTurn/toolRequests';
import type { LobeChatDatabase } from '@/database/type';
import type { McpContinuation, McpPause } from '@/libs/mcp/continuation';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { actionOwner, lockAction, type StoredAction } from '../actionState';
import { change } from '../controlReceipt';
import { fenced, invalid, type LockedTurn, reused, revoked, type Scope, sha256 } from '../state';
import { assertStillAuthorized, controlledTurn, withLockedTurn } from '../transaction';
import { authorizeProjection } from '../views';
import { open, seal } from './privateState';

export async function lockSession({ db, state }: LockedTurn, actionId: string) {
  const [current] = await db
    .select({
      actionId: sessions.actionId,
      phase: sessions.phase,
      version: sessions.version,
      round: sessions.round,
      kind: sessions.kind,
      binding: sessions.binding,
      deadline: sessions.deadline,
      nextDue: sessions.nextDue,
      due: sql<boolean>`coalesce(${sessions.nextDue}<=now(),false)`,
      checkpoint: sessions.checkpoint,
      responseDigests: sessions.responseDigests,
    })
    .from(sessions)
    .where(
      and(eq(sessions.key, actionKey(actionId)), eq(sessions.deploymentId, state.deploymentId)),
    )
    .for('update');
  return current;
}
export type Session = Awaited<ReturnType<typeof lockSession>>;

function checkOwner(turn: LockedTurn, actor: Scope) {
  if (
    turn.row.userId !== actor.userId ||
    (turn.row.workspaceId ?? null) !== (actor.workspaceId ?? null) ||
    turn.state.agentShare
  )
    revoked();
}
export function active(turn: LockedTurn, action: StoredAction) {
  if (
    turn.state.stopRequested ||
    !action.dispatchedAt ||
    action.status !== 'claimed' ||
    action.deadline.getTime() <= Date.now()
  )
    fenced();
}

export function requestsOf(checkpoint: McpElicitationCheckpoint) {
  const entries = Object.entries(checkpoint.inputRequired.inputRequests ?? {});
  if (checkpoint.round < 1 || checkpoint.round > 10 || !entries.length || entries.length > 20)
    invalid();
  return Object.fromEntries(
    entries.map(([key, request]) => {
      if (
        !key ||
        key.length > 512 ||
        ['__proto__', 'prototype', 'constructor'].includes(key) ||
        request.method !== 'elicitation/create'
      )
        invalid();
      const input = request.params as ElicitRequestParams;
      validateMcpElicitationRequest(input);
      return [key, input];
    }),
  );
}

export async function putPause(
  turn: LockedTurn,
  action: StoredAction,
  pause: McpPause,
  priorVersion?: number,
) {
  active(turn, action);
  await assertStillAuthorized(turn);
  const current = await lockSession(turn, action.id);
  if (current?.version !== priorVersion) fenced();
  if (
    current &&
    (current.kind !== 'mcp' || current.phase === 'closed' || current.binding !== pause.binding)
  )
    revoked();
  if (!pause.binding || (!pause.remote && !pause.checkpoint)) invalid();
  const responseDigests = { ...current?.responseDigests };
  if (pause.checkpoint) {
    const requests = requestsOf(pause.checkpoint);
    for (const [id, request] of Object.entries(requests)) {
      const identity = sha256(
        JSON.stringify([
          pause.binding,
          pause.remote?.taskId ?? pause.checkpoint.inputRequired.requestState,
          id,
        ]),
      );
      if (responseDigests['challenge:' + identity]) fenced();
      responseDigests['challenge:' + identity] = sha256(JSON.stringify(request));
    }
  }
  const previousRound = current?.round ?? 0;
  const round = pause.checkpoint?.round ?? previousRound;
  if (pause.checkpoint && round !== previousRound + 1) fenced();
  const deadline = new Date(
    Math.min(
      action.deadline.getTime(),
      pause.remote?.expiresAt ?? Infinity,
      current?.deadline.getTime() ?? Infinity,
    ),
  );
  const phase = pause.checkpoint ? ('input' as const) : ('poll' as const);
  const nextDue = pause.checkpoint
    ? deadline
    : new Date(Math.min(deadline.getTime(), Date.now() + Math.max(500, pause.remote!.intervalMs)));
  const version = (current?.version ?? 0) + 1;
  const deploymentId = turn.state.deploymentId;
  const values = {
    responseDigests,
    binding: pause.binding,
    checkpoint: await seal(deploymentId, action.id, version, pause),
    deadline,
    nextDue,
    phase,
    round,
    updatedAt: new Date(),
    version,
  };
  if (current) await changeInteraction(turn.db, action.id, values);
  else await putInteraction(turn.db, { ...values, actionId: action.id, deploymentId, kind: 'mcp' });
  turn.controlChanged = true;
  return version;
}

export async function getInput(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  actor: Scope,
  actionId: string,
) {
  const turnId = await actionOwner(db, actionId);
  return withLockedTurn(db, deployment, turnId, async (turn) => {
    checkOwner(turn, actor);
    await authorizeProjection(turn, actor, true);
    const action = await lockAction(turn, actionId);
    active(turn, action);
    const current = await lockSession(turn, actionId);
    if (
      !current ||
      current.kind !== 'mcp' ||
      current.phase !== 'input' ||
      current.deadline.getTime() <= Date.now()
    )
      fenced();
    const pause = await open<McpPause>(
      turn.state.deploymentId,
      actionId,
      current.version,
      current.checkpoint,
    );
    if (!pause.checkpoint) fenced();
    return loopToolInputSchema.parse({
      round: current.round,
      version: current.version,
      requests: requestsOf(pause.checkpoint),
    });
  });
}

export async function answerInput(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  actor: Scope,
  actionId: string,
  body: LoopToolAnswer,
) {
  const turnId = await actionOwner(db, actionId);
  return controlledTurn(
    db,
    deployment,
    turnId,
    change('input', body.commandId, actionId, actor.userId, body),
    async (turn) => {
      checkOwner(turn, actor);
      await authorizeProjection(turn, actor, true);
      const action = await lockAction(turn, actionId);
      const current = await lockSession(turn, actionId);
      if (!current || current.kind !== 'mcp') fenced();
      const key = sha256(body.commandId),
        digest = sha256(JSON.stringify([actionId, actor.userId, body]));
      const recorded = current.responseDigests[key];
      if (recorded) {
        if (recorded !== digest) reused();
        return { accepted: true, duplicate: true, version: body.version + 1 };
      }
      active(turn, action);
      if (
        current.phase !== 'input' ||
        current.version !== body.version ||
        current.round !== body.round ||
        current.deadline.getTime() <= Date.now()
      )
        fenced();
      const pause = await open<McpPause>(
        turn.state.deploymentId,
        actionId,
        current.version,
        current.checkpoint,
      );
      if (!pause.checkpoint) fenced();
      const requests = requestsOf(pause.checkpoint);
      if (Object.keys(requests).length !== Object.keys(body.responses).length) invalid();
      const entries = Object.entries(requests).map(([key, request]) => {
        const answer = body.responses[key] as ElicitResult;
        if (
          !Object.hasOwn(body.responses, key) ||
          !answer ||
          validateMcpElicitationResponse(request, answer).length
        )
          invalid();
        return [key, answer] as const;
      });
      const continuation: McpContinuation = {
        ...pause,
        continuation: { ...pause.checkpoint, inputResponses: Object.fromEntries(entries) },
      };
      const version = current.version + 1;
      const checkpoint = await seal(turn.state.deploymentId, actionId, version, continuation);
      await changeInteraction(turn.db, actionId, {
        version,
        checkpoint,
        nextDue: pause.legacySession ? current.deadline : 'now',
        phase: 'queued',
        responseDigests: { ...current.responseDigests, [key]: digest },
        updatedAt: new Date(),
      });
      turn.controlChanged = true;
      return { accepted: true, duplicate: false, version };
    },
    async (snapshot) => {
      checkOwner(snapshot, actor);
      await authorizeProjection(snapshot, actor, true);
    },
  );
}
