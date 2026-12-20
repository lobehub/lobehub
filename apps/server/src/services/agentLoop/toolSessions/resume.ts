import { and, eq, inArray, lte } from 'drizzle-orm';

import { agentLoopActions as actions, agentLoopToolSessions as sessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { McpAppResult } from '@/libs/mcp/catalog';
import { type McpContinuation, McpSuspended, McpTaskExpired } from '@/libs/mcp/continuation';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ProposalSchema } from '@/server/modules/AgentLoop/proto/action_pb';

import { makeReceipt, record } from '../actions';
import { lockAction, type StoredAction } from '../actionState';
import { resumeCode } from '../code/run';
import { scheduleCommand } from '../inbox';
import { decode, type LockedTurn, revoked } from '../state';
import { assertStillAuthorized, readCurrentPlan, withLockedTurn } from '../transaction';
import { executeConnector, scopedRun } from './connector';
import { interactionFor } from './interaction';
import { open, seal } from './privateState';
import { lockSession } from './state';

type Due = { actionId: string; owner: string; version: number };
type Outcome = { success: boolean; content: string; unknown?: boolean; app?: McpAppResult };
const unavailable = { success: false, unknown: true, content: 'Tool continuation unavailable.' };
const expiredTask = {
  ...unavailable,
  content: 'MCP task expired. Its outcome is unknown. Do not repeat the tool automatically.',
};

export async function closeSession(turn: LockedTurn, action: StoredAction, response?: Outcome) {
  await turn.db
    .update(sessions)
    .set({ phase: 'closed', checkpoint: null, nextDue: null, updatedAt: new Date() })
    .where(eq(sessions.actionId, action.id));
  if (
    response &&
    (action.status === 'claimed' || action.status === 'unknown') &&
    action.dispatchedAt
  ) {
    if (turn.state.stopRequested || action.status === 'unknown') {
      // record() retains matching evidence without publishing an app, waking a
      // successor or appending another command. A local abort proves no result.
      if (!response.success) return;
      await assertStillAuthorized(turn);
    }
    const status = response.success ? 'completed' : response.unknown ? 'unknown' : 'failed';
    const receipt = makeReceipt(
      action.id,
      action.dispatchId,
      'tool:' + action.dispatchId,
      status,
      JSON.stringify({ success: response.success, content: response.content }),
      action.dispatchedAt.getTime(),
      Date.now(),
    );
    return (await record(turn, action, receipt, response.app)).eventId;
  }
}

async function claim(turn: LockedTurn, due: Due) {
  const action = await lockAction(turn, due.actionId);
  const session = await lockSession(turn, action.id);
  if (
    !session ||
    session.version !== due.version ||
    !session.nextDue ||
    session.nextDue.getTime() > Date.now() ||
    session.kind !== 'mcp'
  )
    return;
  const cancelled = !!turn.state.stopRequested || action.status !== 'claimed';
  const expired = session.deadline.getTime() <= Date.now();
  if (
    !session.checkpoint ||
    !action.dispatchedAt ||
    (action.status !== 'claimed' && action.status !== 'unknown') ||
    (session.phase === 'executing' && !expired && !cancelled)
  ) {
    await closeSession(turn, action, unavailable);
    return;
  }
  let resume = await open<McpContinuation>(
    turn.state.deploymentId,
    action.id,
    session.version,
    session.checkpoint,
  );
  if (expired || cancelled) {
    const handleExpired = resume.remote && resume.remote.expiresAt <= Date.now();
    await closeSession(turn, action, handleExpired ? expiredTask : unavailable);
    // An interrupted tasks/update may already have consumed the answer. The
    // original, unexpired task handle permits a cancel, never another update.
    if (!resume.remote || handleExpired || resume.legacySession) return;
    resume = {
      binding: resume.binding,
      outputDigest: resume.outputDigest,
      remote: resume.remote,
      cancel: true,
    };
  }
  const proposal = decode(ProposalSchema, action.proposal);
  await assertStillAuthorized(turn);
  const plan = await readCurrentPlan(turn);
  const tool = plan.tools.find((item) => item.name === proposal.call?.name);
  if (
    !proposal.call ||
    !tool ||
    tool.version !== proposal.definitionVersion ||
    tool.executor !== action.executor ||
    tool.target !== proposal.target ||
    session.binding !== resume.binding ||
    resume.legacySession
  )
    revoked();
  // Only a side-effect-free tasks/get may be reacquired after losing a host.
  // Persist the point of no return before sending any inputResponses.
  const version = session.version + 1;
  const readOnly = !!resume.remote && !resume.continuation;
  const nextDue = readOnly
    ? new Date(Math.min(Date.now() + 75_000, session.deadline.getTime()))
    : session.deadline;
  if (!resume.cancel)
    await turn.db
      .update(sessions)
      .set({
        checkpoint: await seal(turn.state.deploymentId, action.id, version, resume),
        phase: readOnly ? 'reading' : 'executing',
        nextDue,
        version,
        updatedAt: new Date(),
      })
      .where(eq(sessions.actionId, action.id));
  return {
    version,
    resume,
    tool,
    args: proposal.call.argumentsJson,
    run: scopedRun(turn),
    deadline: session.deadline,
  };
}

export async function finishSession(
  db: LobeChatDatabase,
  config: LoopDeployment,
  due: Due,
  response: Outcome,
) {
  const eventId = await withLockedTurn(db, config, due.owner, async (turn) => {
    const action = await lockAction(turn, due.actionId);
    const current = await lockSession(turn, due.actionId);
    if (!current || current.kind !== 'mcp' || current.version !== due.version) return;
    if (
      current.phase === 'closed' &&
      !(response.success && (turn.state.stopRequested || action.status === 'unknown'))
    )
      return;
    return closeSession(turn, action, response);
  });
  if (eventId) scheduleCommand(db, config, eventId);
}

export async function resumeSession(
  db: LobeChatDatabase,
  config: LoopDeployment,
  due: Due,
  stopped?: AbortSignal,
) {
  let expected = due;
  try {
    const input = await withLockedTurn(db, config, due.owner, (turn) => claim(turn, due));
    if (!input) return;
    expected = { ...due, version: input.version };
    const timeout = AbortSignal.timeout(
      input.resume.cancel
        ? 5000
        : Math.max(1, Math.min(60_000, input.deadline.getTime() - Date.now())),
    );
    const signal = stopped && !input.resume.cancel ? AbortSignal.any([timeout, stopped]) : timeout;
    const interaction = interactionFor(
      db,
      config,
      due.owner,
      due.actionId,
      input.resume,
      input.version,
    );
    let app: McpAppResult | undefined;
    const result = await executeConnector(db, input.run, input.tool, input.args, {
      onAppResult: (view) => {
        app = view;
      },
      signal,
      interaction,
    });
    if (!input.resume.cancel && (!stopped?.aborted || result.success))
      await finishSession(db, config, expected, { ...result, app });
  } catch (error) {
    // Stop made the checkpoint due. Leave it to the authorized cancel claim,
    // including when the transport failed concurrently with the local abort.
    if (stopped?.aborted || error instanceof McpSuspended) return;
    await finishSession(
      db,
      config,
      expected,
      error instanceof McpTaskExpired ? expiredTask : unavailable,
    );
  }
}

const running = new Map<
  string,
  {
    db: LobeChatDatabase;
    deploymentId: string;
    turnId: string;
    version: number;
    controller?: AbortController;
  }
>();

export async function cancelToolSessions(db: LobeChatDatabase, turnId: string) {
  const due = await db
    .update(sessions)
    .set({ nextDue: new Date(), updatedAt: new Date() })
    .where(
      and(
        inArray(
          sessions.actionId,
          db.select({ id: actions.id }).from(actions).where(eq(actions.ownerTurn, turnId)),
        ),
        inArray(sessions.phase, ['input', 'poll', 'reading', 'queued', 'executing']),
      ),
    )
    .returning({
      actionId: sessions.actionId,
      deploymentId: sessions.deploymentId,
      version: sessions.version,
    });
  // Release a local reader or update even if all scheduler slots are busy.
  // The durable row remains authoritative for a new claimant on any host.
  for (const task of due) {
    const current = running.get(task.actionId);
    if (
      current?.db === db &&
      current.deploymentId === task.deploymentId &&
      current.turnId === turnId &&
      current.version === task.version
    )
      current.controller?.abort();
  }
}

export async function drainToolSessions(db: LobeChatDatabase, config: LoopDeployment) {
  const capacity = 16 - running.size;
  if (capacity <= 0) return;
  const tasks = await db
    .select({
      actionId: sessions.actionId,
      owner: actions.ownerTurn,
      version: sessions.version,
      kind: sessions.kind,
    })
    .from(sessions)
    .innerJoin(actions, eq(actions.id, sessions.actionId))
    .where(
      and(eq(sessions.deploymentId, config.LOOP_DEPLOYMENT_ID), lte(sessions.nextDue, new Date())),
    )
    .orderBy(sessions.nextDue)
    .limit(capacity);
  for (const task of tasks) {
    if (running.has(task.actionId)) continue;
    // Keep slow peers out of admission, settlement and trace delivery.
    const controller = task.kind === 'mcp' ? new AbortController() : undefined;
    const run =
      task.kind === 'code'
        ? resumeCode(
            { db, deployment: config, turnId: task.owner, actionId: task.actionId },
            task.version,
          )
        : resumeSession(db, config, task, controller?.signal);
    running.set(task.actionId, {
      db,
      controller,
      deploymentId: config.LOOP_DEPLOYMENT_ID,
      turnId: task.owner,
      version: task.version + 1,
    });
    void run.catch(() => {}).finally(() => running.delete(task.actionId));
  }
}
