import { and, eq, inArray, lte } from 'drizzle-orm';

import { agentLoopActions as actions, agentLoopToolSessions as sessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { McpAppResult } from '@/libs/mcp/catalog';
import { type McpContinuation, McpSuspended } from '@/libs/mcp/continuation';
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

export async function closeSession(turn: LockedTurn, action: StoredAction, response?: Outcome) {
  await turn.db
    .update(sessions)
    .set({ phase: 'closed', checkpoint: null, nextDue: null, updatedAt: new Date() })
    .where(eq(sessions.actionId, action.id));
  if (response && action.status === 'claimed' && action.dispatchedAt && !turn.state.stopRequested) {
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
  if (!session.checkpoint || !action.dispatchedAt || session.phase === 'executing') {
    await closeSession(turn, action, unavailable);
    return;
  }
  const resume = await open<McpContinuation>(
    turn.state.deploymentId,
    action.id,
    session.version,
    session.checkpoint,
  );
  if (expired || cancelled) {
    await closeSession(turn, action, unavailable);
    if (!resume.remote) return;
    resume.cancel = true;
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
    if (!current || current.version !== due.version || current.phase === 'closed') return;
    return closeSession(turn, action, response);
  });
  if (eventId) scheduleCommand(db, config, eventId);
}

export async function resumeSession(db: LobeChatDatabase, config: LoopDeployment, due: Due) {
  let expected = due;
  try {
    const input = await withLockedTurn(db, config, due.owner, (turn) => claim(turn, due));
    if (!input) return;
    expected = { ...due, version: input.version };
    const signal = AbortSignal.timeout(
      input.resume.cancel
        ? 5000
        : Math.max(1, Math.min(60_000, input.deadline.getTime() - Date.now())),
    );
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
    if (!input.resume.cancel) await finishSession(db, config, expected, { ...result, app });
  } catch (error) {
    if (error instanceof McpSuspended) return;
    await finishSession(db, config, expected, unavailable);
  }
}

export async function cancelToolSessions(db: LobeChatDatabase, turnId: string) {
  await db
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
    );
}

const running = new Map<string, Promise<void>>();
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
    const run =
      task.kind === 'code'
        ? resumeCode(
            { db, deployment: config, turnId: task.owner, actionId: task.actionId },
            task.version,
          )
        : resumeSession(db, config, task);
    running.set(task.actionId, run);
    void run.catch(() => {}).finally(() => running.delete(task.actionId));
  }
}
