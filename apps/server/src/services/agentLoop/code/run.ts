import { eq } from 'drizzle-orm';

import { agentLoopToolSessions as sessions } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { McpSuspended } from '@/libs/mcp/continuation';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { ToolDefinition } from '@/server/modules/AgentLoop/proto/plan_pb';
import { HeteroToolBridgeError, type HeteroToolRun } from '@/server/services/heteroToolBridge';

import { makeReceipt, record } from '../actions';
import { lockAction } from '../actionState';
import { scheduleCommand } from '../inbox';
import { fenced, revoked, sha256 } from '../state';
import { executeConnector, scopedRun } from '../toolSessions/connector';
import { lockSession } from '../toolSessions/state';
import { withLockedTurn } from '../transaction';
import {
  abortOpenProxies,
  addCall,
  authorizedTools,
  claimApproved,
  codeHistory,
  completeProxy,
} from './ledger';
import { runSandbox } from './sandbox';

type CodeRun = {
  db: LobeChatDatabase;
  deployment: LoopDeployment;
  turnId: string;
  actionId: string;
};
type Result = { content: string; success: boolean };
type ProxyCall = { id: string; args: string; tool: ToolDefinition; run: HeteroToolRun };

async function executeProxy(scope: CodeRun, input: ProxyCall, signal: AbortSignal) {
  const { db, deployment, turnId } = scope;
  const { run, tool, id, args } = input;
  const outcome = async (status: Parameters<typeof completeProxy>[2], result?: string) =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      completeProxy(turn, id, status, result && sha256(result)),
    );
  try {
    const result = await executeConnector(db, run, tool, args, { signal });
    const content = typeof result.content === 'string' ? result.content : '';
    await outcome(result.success ? 'completed' : 'failed', content);
    return {
      success: result.success,
      content:
        Buffer.byteLength(content) > 32 * 1024 ? 'Tool output exceeded the script limit.' : content,
    };
  } catch (error) {
    if (error instanceof HeteroToolBridgeError) await outcome('cancelled');
    else await outcome('unknown');
    throw error;
  }
}

const interrupted = {
  success: false,
  content: 'Code execution stopped. Check the recorded child calls before continuing.',
};

async function settle(scope: CodeRun, version: number, result: Result) {
  const { db, deployment, turnId, actionId } = scope;
  const final = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const action = await lockAction(turn, actionId);
    const current = await lockSession(turn, actionId);
    if (
      !current ||
      current.version !== version ||
      current.kind !== 'code' ||
      current.phase === 'closed'
    )
      return;
    await abortOpenProxies(turn, actionId);
    const audit = await codeHistory(turn, actionId);
    const output = { ...result, state: { codeActions: audit } };
    await turn.db
      .update(sessions)
      .set({ phase: 'closed', nextDue: null, checkpoint: null, updatedAt: new Date() })
      .where(eq(sessions.actionId, actionId));
    if (action.status !== 'claimed' || !action.dispatchedAt || turn.state.stopRequested) return;
    const receipt = makeReceipt(
      action.id,
      action.dispatchId,
      'tool:' + action.dispatchId,
      audit.some((c) => c.status === 'unknown')
        ? 'unknown'
        : result.success
          ? 'completed'
          : 'failed',
      JSON.stringify(output),
      action.dispatchedAt.getTime(),
      Date.now(),
    );
    const { eventId } = await record(turn, action, receipt);
    return { eventId, receipt };
  });
  if (final?.eventId) scheduleCommand(db, deployment, final.eventId);
  return final?.receipt;
}

export async function runCode(scope: CodeRun, args: string, signal: AbortSignal) {
  const { db, deployment, turnId, actionId } = scope;
  const names = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const action = await lockAction(turn, actionId);
    const allowed = await authorizedTools(turn, action);
    const names = allowed.map((tool) => tool.name);
    await turn.db.insert(sessions).values({
      actionId,
      deploymentId: turn.state.deploymentId,
      kind: 'code',
      phase: 'executing',
      version: 1,
      round: 0,
      responseDigests: {},
      binding: sha256(JSON.stringify(names)),
      deadline: action.deadline,
      nextDue: new Date(Math.min(Date.now() + 45_000, action.deadline.getTime())),
    });
    return names;
  });
  let result: Result;
  try {
    const { source } = JSON.parse(args);
    const content = await runSandbox(
      source,
      names,
      async (name, encoded, position, signal) => {
        signal.throwIfAborted();
        const proxy = await withLockedTurn(db, deployment, turnId, async (turn) => {
          const action = await lockAction(turn, actionId);
          const tool = (await authorizedTools(turn, action)).find((t) => t.name === name);
          if (!tool) revoked();
          const registered = await addCall(turn, action, tool, encoded, position);
          return { ...registered, run: scopedRun(turn), args: encoded, tool };
        });
        // An approval is a durable hand-off. Destroy the VM and never retry
        // earlier statements, even if code tries to catch a simulated exception.
        if (proxy.pending) throw new McpSuspended();
        return executeProxy(scope, proxy, signal);
      },
      signal,
    );
    result = { success: true, content };
  } catch (error) {
    if (error instanceof McpSuspended) throw error;
    result = interrupted;
  }
  const receipt = await settle(scope, 1, result);
  if (!receipt) fenced();
  return receipt;
}

export async function resumeCode(scope: CodeRun, version: number) {
  const { db, deployment, turnId, actionId } = scope;
  let expected = version;
  try {
    const ready = await withLockedTurn(db, deployment, turnId, async (turn) => {
      const action = await lockAction(turn, actionId);
      const current = await lockSession(turn, actionId);
      if (
        !current ||
        current.version !== version ||
        current.kind !== 'code' ||
        !current.nextDue ||
        current.nextDue.getTime() > Date.now()
      )
        return;
      if (current.phase !== 'queued' || current.deadline.getTime() <= Date.now()) fenced();
      const input = await claimApproved(turn, action, current.round);
      const nextDue = new Date(Math.min(Date.now() + 75_000, current.deadline.getTime()));
      await turn.db
        .update(sessions)
        .set({ phase: 'executing', nextDue, version: version + 1, updatedAt: new Date() })
        .where(eq(sessions.actionId, actionId));
      return { ...input, run: scopedRun(turn), deadline: current.deadline.getTime() };
    });
    if (!ready) return;
    expected = version + 1;
    const result = await executeProxy(
      scope,
      ready,
      AbortSignal.timeout(Math.max(1, Math.min(60000, ready.deadline - Date.now()))),
    );
    await settle(scope, expected, result);
  } catch {
    await settle(scope, expected, interrupted);
  }
}
