import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  isLocalHeterogeneousType,
  isRemoteHeterogeneousType,
  type RemoteHeterogeneousAgentType,
} from '@lobechat/heterogeneous-agents';
import { findOperationProcessGroups } from '@lobechat/heterogeneous-agents/heteroExecProcess';
import type {
  HeterogeneousAgentCancellationResult,
  HeterogeneousAgentCancellationSignal,
} from '@lobechat/heterogeneous-agents/protocol';
import { resolveRemotePlatformRuntime } from '@lobechat/heterogeneous-agents/scanHost';
import { sleep } from '@lobechat/utils/sleep';

import { getTrpcClient } from '../api/client';
import { CLI_PRODUCT_NAME, resolveCliDirName } from '../constants/identity';
import { getTask, listTasks, removeTask, saveTask } from '../daemon/taskRegistry';
import { cancelAgentRun, markAgentRunStopRequested } from '../device/agentRunRegistry';
import { log } from '../utils/logger';

// ─── Hermes session persistence ───
// Maps topicId → hermes session_id so multi-turn conversations can resume
// the same session across separate `runHeteroTask` invocations.

const LOBEHUB_DIR_NAME = resolveCliDirName();
const HERMES_SESSIONS_FILE = path.join(os.homedir(), LOBEHUB_DIR_NAME, 'hermes-sessions.json');

function parseHermesSessionId(stderr: string): string | undefined {
  for (const line of stderr.split(/\r?\n/).reverse()) {
    const match = line.match(/^session_id:\s*(\S+)\s*$/);
    if (match) return match[1];
  }

  return undefined;
}

function getHermesSessionId(topicId: string): string | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(HERMES_SESSIONS_FILE, 'utf8')) as Record<
      string,
      string
    >;
    return data[topicId];
  } catch {
    return undefined;
  }
}

function saveHermesSessionId(topicId: string, sessionId: string): void {
  let data: Record<string, string> = {};
  try {
    data = JSON.parse(fs.readFileSync(HERMES_SESSIONS_FILE, 'utf8')) as Record<string, string>;
  } catch {
    // File doesn't exist yet — start fresh.
  }
  data[topicId] = sessionId;
  fs.mkdirSync(path.dirname(HERMES_SESSIONS_FILE), { recursive: true });
  fs.writeFileSync(HERMES_SESSIONS_FILE, JSON.stringify(data), 'utf8');
}

/** Resolve the absolute path to the `lh` binary to avoid PATH issues in child processes. */
function resolveLhPath(): string {
  try {
    return execFileSync('which', ['lh'], { encoding: 'utf8' }).trim();
  } catch {
    return 'lh';
  }
}

export interface RunHeteroTaskParams {
  agentId?: string;
  agentType: RemoteHeterogeneousAgentType;
  cwd?: string;
  operationId: string;
  parentOperationId?: string;
  platformAgentId?: string;
  prompt: string;
  taskId: string;
  topicId: string;
  /**
   * Workspace id seeded by the server when the dispatched topic lives in a
   * workspace. Threaded into auto-notify calls (as `X-Workspace-Id`) and into
   * the spawned child's `LOBEHUB_WORKSPACE_ID` env so its own `lh notify`
   * shells inherit the same scope.
   */
  workspaceId?: string;
}

export interface CancelHeteroTaskParams {
  /**
   * The run's agent type, sent by servers that know it. It decides whether the
   * process table can prove an untracked run gone; absent (an older server),
   * the answer stays unconfirmed.
   */
  heteroType?: string;
  signal?: HeterogeneousAgentCancellationSignal;
  taskId: string;
}

export interface CancelHeteroTaskResult extends HeterogeneousAgentCancellationResult {
  taskId: string;
}

export interface CancelHeteroTaskNotFoundResult {
  message: string;
  success: false;
}

/**
 * The answer for an operation neither registry tracks, settled from the OS
 * process table. `reason` matches the desktop app's answer for the same case,
 * so the server reads both clients the same way.
 */
export interface CancelUntrackedHeteroTaskResult {
  exited: boolean;
  message?: string;
  pids?: number[];
  reason: 'lookup_failed' | 'not_found' | 'orphan_alive' | 'orphan_terminated';
  signal?: HeterogeneousAgentCancellationSignal;
  success: boolean;
  taskId: string;
}

/**
 * Process groups of directly spawned platform agents (OpenClaw, Hermes) whose
 * leader already closed. The leader's close removes the registry entry, but a
 * detached tool child can outlive it in the same group, and `ps` cannot tie
 * that child to the operation (it is not an `lh hetero exec` wrapper). Kept as
 * long as `agentRunRegistry` keeps an exited wrapper, so a stop retried within
 * that window still reaches the group.
 */
const closedPlatformGroups = new Map<string, number>();
const CLOSED_GROUP_RETENTION_MS = 300_000;

function rememberClosedPlatformGroup(taskId: string, pid: number) {
  if (process.platform === 'win32') return;
  closedPlatformGroups.set(taskId, pid);
  setTimeout(() => {
    if (closedPlatformGroups.get(taskId) === pid) closedPlatformGroups.delete(taskId);
  }, CLOSED_GROUP_RETENTION_MS).unref();
}

const CANCEL_GRACE_MS = 2000;
const CANCEL_FORCE_MS = 3000;
const PROCESS_GROUP_POLL_MS = 50;

async function sendAutoNotify(
  topicId: string,
  taskId: string,
  text: string,
  agentId?: string,
  operationId?: string,
  workspaceId?: string,
): Promise<void> {
  try {
    const client = await getTrpcClient(workspaceId);
    await client.agentNotify.notify.mutate({
      agentId,
      content: text,
      operationId,
      role: 'assistant',
      topicId,
    });
  } catch (err) {
    log.error('Failed to send auto-notify:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Signal remote hetero task termination to the server so it can publish
 * `agent_runtime_end`, close the frontend subscription, and fire the run's
 * lifecycle hooks (task lifecycle + IM bot callback).
 *
 * Pass `error` to finalize the run as FAILED (non-zero process exit), or
 * `cancelled` to finalize it as INTERRUPTED (signal exit). Omit both for a clean
 * completion (the agent already sent its final message via `lh notify`).
 */
async function sendTerminalSignal(
  topicId: string,
  agentId?: string,
  operationId?: string,
  workspaceId?: string,
  error?: { message: string; type?: string },
  cancelled = false,
): Promise<void> {
  try {
    const client = await getTrpcClient(workspaceId);
    await client.agentNotify.notify.mutate({
      agentId,
      content: '',
      done: true,
      operationId,
      ...(cancelled ? { cancelled: true } : {}),
      ...(error ? { error } : {}),
      role: 'assistant',
      topicId,
    });
  } catch (err) {
    log.error('Failed to send terminal signal:', err instanceof Error ? err.message : String(err));
  }
}

/**
 * Build the notify protocol injected into the first message of a new hetero-agent session.
 * Tells the agent how to push updates back to the LobeHub user via `lh notify`.
 */
function buildNotifyProtocol(lhPath: string, topicId: string): string {
  return (
    `## Context: This task was dispatched by ${CLI_PRODUCT_NAME}\n\n` +
    `This conversation / task was sent to you by the **${CLI_PRODUCT_NAME} platform** on behalf of a user. You are running as a background agent; the user is waiting for your response inside the ${CLI_PRODUCT_NAME} chat interface.\n\n` +
    `**When to call notify**: any time you have something meaningful to tell the user — a key finding, a decision you made, a result, a question, or your final answer. Think of it as speaking directly to the user in the chat window.\n\n` +
    `**What to hide**: internal work details such as tool call sequences, file reads, intermediate command output, retries, or low-level reasoning steps. The user cares about outcomes and insights, not your step-by-step mechanics.\n\n` +
    `## Sending messages back to the user\n\n` +
    `Use the \`${lhPath} notify\` command. All your updates appear as a **single message bubble** in the UI — create it once and update it in place.\n\n` +
    `**Step 1 — Open the bubble on your first meaningful update** (captures the messageId):\n` +
    `\`\`\`\n` +
    `MSG_ID=$(${lhPath} notify --topic ${topicId} --role assistant --content "Starting..." --json | grep -o '"messageId":"[^"]*"' | cut -d'"' -f4)\n` +
    `\`\`\`\n\n` +
    `**Step 2 — Update the same bubble as you make progress**:\n` +
    `\`\`\`\n` +
    `${lhPath} notify --topic ${topicId} --role assistant --message-id "$MSG_ID" --content "Still working..."\n` +
    `\`\`\`\n\n` +
    `**Step 3 — Replace with your complete, final response when done**:\n` +
    `\`\`\`\n` +
    `${lhPath} notify --topic ${topicId} --role assistant --message-id "$MSG_ID" --content "<your full response here>"\n` +
    `\`\`\`\n\n` +
    `Rules:\n` +
    `- Always use \`--json\` on the first call and capture \`messageId\` from the output.\n` +
    `- Always pass \`--message-id\` on every subsequent call so updates overwrite the same bubble.\n` +
    `- Write what matters to the user — not implementation steps or internal tool calls.\n` +
    `- Call notify at least once when the task is done, even if there were no intermediate updates.`
  );
}

export async function runHeteroTask(params: RunHeteroTaskParams): Promise<string> {
  const {
    agentId,
    agentType,
    cwd,
    operationId,
    parentOperationId,
    platformAgentId,
    prompt,
    taskId,
    topicId,
    workspaceId,
  } = params;
  const workDir = cwd || process.cwd();
  const lhPath = resolveLhPath();
  // A connector may run inside another agent's conversation. Never reuse that identity.
  const inheritedEnv = { ...process.env };
  for (const key of [
    'LOBEHUB_AGENT_ID',
    'LOBEHUB_ASSISTANT_MESSAGE_ID',
    'LOBEHUB_TASK_ID',
    'LOBEHUB_WORKSPACE_ID',
  ]) {
    delete inheritedEnv[key];
  }
  // Propagate workspace scope into the spawned child so its own `lh notify`
  // invocations (and any grandchildren it shells out) inherit the same scope
  // via getTrpcClient → resolveWorkspaceId.
  const childEnv: NodeJS.ProcessEnv = {
    ...inheritedEnv,
    ...(agentId && { LOBEHUB_AGENT_ID: agentId }),
    LOBEHUB_OPERATION_ID: operationId,
    LOBEHUB_TOPIC_ID: topicId,
    ...(workspaceId && { LOBEHUB_WORKSPACE_ID: workspaceId }),
  };
  const sessionKey = parentOperationId ? operationId : topicId;

  if (agentType === 'openclaw') {
    const runtime = await resolveRemotePlatformRuntime('openclaw', childEnv);
    if (!runtime.available) {
      throw new Error('OpenClaw executable not found');
    }

    // openclaw agent --local is one-shot: each invocation processes one message and exits.
    // The --session-id links turns into the same conversation history on disk.
    const openclawAgent = platformAgentId?.trim() || process.env.OPENCLAW_AGENT_ID || 'main';

    // Always inject the notify protocol so openclaw knows how to report results
    // back to the LobeHub UI — even if the previous turn failed and the session
    // history was not cleanly committed.
    const enrichedPrompt = `${prompt}\n\n${buildNotifyProtocol(lhPath, topicId)}`;
    const openclawArgs = [
      'agent',
      '--agent',
      openclawAgent,
      '--session-id',
      sessionKey,
      '--message',
      enrichedPrompt,
      '--local',
    ];
    const spawnPlan = await runtime.prepareSpawn(openclawArgs);

    // Top-level turns reuse one topic session and replace an older process. Group
    // members intentionally share a topic, so isolate them by operation instead.
    // openclaw serialises session writes; a concurrent process holding the session
    // lock will cause the new one to exit with code 1.
    for (const existing of listTasks()) {
      if (
        existing.agentType === 'openclaw' &&
        (existing.taskId === taskId ||
          (!parentOperationId && !existing.parentOperationId && existing.topicId === topicId))
      ) {
        try {
          process.kill(existing.pid, 'SIGTERM');
        } catch {
          // Already exited — nothing to do.
        }
        removeTask(existing.taskId);
      }
    }

    const child = spawn(spawnPlan.command, spawnPlan.args, {
      cwd: workDir,
      detached: true,
      env: spawnPlan.env,
      stdio: 'ignore',
    });

    const pid = child.pid;
    if (pid === undefined) {
      throw new Error('Failed to get PID for openclaw process');
    }
    child.unref();

    child.on('error', (err) => {
      log.error(`Failed to start openclaw process: ${err.message}`);
      removeTask(taskId);
      void sendAutoNotify(
        topicId,
        taskId,
        `Failed to run OpenClaw Platform Agent: ${err.message}. Please make sure 'openclaw' is installed and available in the PATH.`,
        agentId,
      ).finally(() => sendDoneSignal(topicId, agentId));
    });

    saveTask({
      agentId,
      agentType,
      operationId,
      parentOperationId,
      pid,
      startedAt: new Date().toISOString(),
      taskId,
      topicId,
      workspaceId,
    });
    log.info(`OpenClaw task started: taskId=${taskId} pid=${pid} agent=${openclawAgent}`);

    // On exit: notify the server so it can close the frontend gateway WS subscription.
    // - Failed exit (non-zero code, no signal): write an error bubble AND finalize
    //   the run as failed so the owning task is marked failed.
    // - Cancelled (killed by signal, e.g. interruptTask): write a notice + a plain
    //   terminal signal — cancellation is not a failure.
    // - Clean exit (code=0, no signal): openclaw already sent its final message via
    //   `lh notify`; just send a terminal signal to publish `agent_runtime_end`.
    child.on('close', (code, signal) => {
      if (getTask(taskId)?.pid !== pid) return;
      removeTask(taskId);
      rememberClosedPlatformGroup(taskId, pid);
      if (code !== 0 || signal !== null) {
        const cancelled = signal !== null;
        const text = cancelled
          ? `Task cancelled (signal: ${signal})`
          : `Task failed (exit code: ${code})`;
        // Write the notice bubble first, THEN signal terminal (sequential).
        // Fire-and-forget both, but ensure the terminal signal is always sent.
        void sendAutoNotify(topicId, taskId, text, agentId, operationId, workspaceId).finally(() =>
          sendTerminalSignal(
            topicId,
            agentId,
            operationId,
            workspaceId,
            cancelled ? undefined : { message: text, type: 'HeteroProcessError' },
            cancelled,
          ),
        );
      } else {
        // Clean exit — openclaw already sent its final message; just signal done.
        void sendTerminalSignal(topicId, agentId, operationId, workspaceId);
      }
    });

    return JSON.stringify({ pid, taskId });
  }

  if (agentType === 'hermes') {
    const runtime = await resolveRemotePlatformRuntime('hermes', childEnv);
    if (!runtime.available) {
      throw new Error('Hermes executable not found');
    }

    // Resume the previous session for this topic if one exists.
    const existingSessionId = getHermesSessionId(sessionKey);
    const hermesArgs: string[] = ['chat', '--query', prompt, '--quiet', '--accept-hooks'];
    if (existingSessionId) {
      hermesArgs.push('--resume', existingSessionId);
    }
    const spawnPlan = await runtime.prepareSpawn(hermesArgs);

    // Preserve parallel group members; only top-level turns replace the previous
    // topic process, while an exact task retry replaces itself.
    for (const existing of listTasks()) {
      if (
        existing.agentType === 'hermes' &&
        (existing.taskId === taskId ||
          (!parentOperationId && !existing.parentOperationId && existing.topicId === topicId))
      ) {
        try {
          process.kill(existing.pid, 'SIGTERM');
        } catch {
          // Already exited — nothing to do.
        }
        removeTask(existing.taskId);
      }
    }

    // Hermes keeps stdout response-only in --quiet mode and prints the final
    // session_id to stderr so callers can resume the session on the next turn.
    const child = spawn(spawnPlan.command, spawnPlan.args, {
      cwd: workDir,
      detached: true,
      env: spawnPlan.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const pid = child.pid;
    if (pid === undefined) throw new Error('Failed to get PID for hermes process');
    child.unref();

    child.on('error', (err) => {
      log.error(`Failed to start hermes process: ${err.message}`);
      removeTask(taskId);
      void sendAutoNotify(
        topicId,
        taskId,
        `Failed to run Hermes Platform Agent: ${err.message}. Please make sure 'hermes' is installed and available in the PATH.`,
        agentId,
      ).finally(() => sendDoneSignal(topicId, agentId));
    });

    saveTask({
      agentId,
      agentType,
      operationId,
      parentOperationId,
      pid,
      startedAt: new Date().toISOString(),
      taskId,
      topicId,
      workspaceId,
    });
    log.info(`Hermes task started: taskId=${taskId} pid=${pid}`);

    let stderr = '';
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('close', (code, signal) => {
      if (getTask(taskId)?.pid !== pid) return;
      removeTask(taskId);
      rememberClosedPlatformGroup(taskId, pid);

      if (code !== 0 || signal !== null) {
        const cancelled = signal !== null;
        const text = cancelled
          ? `Task cancelled (signal: ${signal})`
          : `Task failed (exit code: ${code})`;
        void sendAutoNotify(topicId, taskId, text, agentId, operationId, workspaceId).finally(() =>
          sendTerminalSignal(
            topicId,
            agentId,
            operationId,
            workspaceId,
            cancelled ? undefined : { message: text, type: 'HeteroProcessError' },
            cancelled,
          ),
        );
        return;
      }

      // Diagnostics may precede the final ID, and context compaction can rotate
      // it, so persist the last complete session_id line emitted this turn.
      const sessionId = parseHermesSessionId(stderr);
      const response = stdout.trim();

      if (sessionId) saveHermesSessionId(sessionKey, sessionId);

      if (response) {
        void sendAutoNotify(topicId, taskId, response, agentId, operationId, workspaceId).finally(
          () => sendTerminalSignal(topicId, agentId, operationId, workspaceId),
        );
      } else {
        void sendTerminalSignal(topicId, agentId, operationId, workspaceId);
      }
    });

    return JSON.stringify({ pid, taskId });
  }

  throw new Error(`Unsupported agentType: ${agentType as string}`);
}

function isUnixProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function waitForUnixProcessGroupExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isUnixProcessGroupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(PROCESS_GROUP_POLL_MS);
  }

  return true;
}

async function killWindowsProcessTree(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.once('error', () => resolve(false));
    killer.once('exit', (code) => resolve(code === 0));
  });
}

/**
 * Cancels an operation that neither in-memory registry knows about.
 *
 * Use when:
 * - The run already exited and its registry entry expired, so a repeated stop
 *   has nothing left to signal.
 * - The connect daemon restarted after dispatching `lh hetero exec` (for
 *   example after crashing on a full disk): the registries are empty, but a
 *   detached wrapper, or a native agent or tool that outlived it, may still be
 *   running.
 *
 * Expects:
 * - `taskId` is the operation id passed as `--operation-id` to the wrapper and
 *   exported as `LOBEHUB_OPERATION_ID` to the native agent and its tools.
 *
 * Returns:
 * - `exited: true` only when the OS shows no process of the operation, or
 *   after every orphaned group has exited and a second lookup finds none left.
 * - `exited: false` when an orphan survives SIGKILL or the process table
 *   cannot be read, so the server never settles a run with a live writer.
 * - The legacy unconfirmed answer when nothing can prove the run gone: on
 *   Windows (no process-group lookup), and for a run that is not a local
 *   `lh hetero exec` wrapper (or of unknown type) whose group this daemon no
 *   longer remembers. Platform agents are spawned directly, so the process
 *   table cannot tie a survivor to the operation (e.g. after a restart).
 */
async function cancelUntrackedHeteroTask(
  taskId: string,
  signal: HeterogeneousAgentCancellationSignal,
  heteroType: string | undefined,
): Promise<CancelHeteroTaskNotFoundResult | CancelUntrackedHeteroTaskResult> {
  const notFound = { message: `No task found with taskId: ${taskId}`, success: false } as const;
  if (process.platform === 'win32') return notFound;

  // A platform agent's group that outlived its leader; its exit is not over
  // until the whole group is gone.
  const closedGroup = closedPlatformGroups.get(taskId);
  const provableByProcessTable = !!heteroType && isLocalHeterogeneousType(heteroType);
  if (closedGroup === undefined && !provableByProcessTable) return notFound;

  const lookupFailed = (err: unknown): CancelUntrackedHeteroTaskResult => {
    log.warn(
      `Could not inspect running processes for ${taskId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      exited: false,
      message: `Could not inspect running processes for taskId: ${taskId}`,
      reason: 'lookup_failed',
      success: false,
      taskId,
    };
  };

  /** Live groups of the run: the remembered platform group plus any the OS ties to it. */
  const lookup = async (): Promise<number[]> => {
    const groups = new Set<number>();
    if (closedGroup !== undefined && isUnixProcessGroupAlive(closedGroup)) groups.add(closedGroup);
    if (provableByProcessTable) {
      for (const pgid of await findOperationProcessGroups(taskId)) groups.add(pgid);
    }
    return [...groups];
  };

  /** Signals one group and escalates to SIGKILL; true once the group is gone. */
  const terminate = async (pgid: number, firstSignal: NodeJS.Signals): Promise<boolean> => {
    try {
      process.kill(-pgid, firstSignal);
    } catch (err) {
      // Gone between the lookup and the signal; any other failure (EPERM)
      // leaves a writer we could not reach.
      return (err as NodeJS.ErrnoException).code === 'ESRCH';
    }
    if (firstSignal === 'SIGKILL') return waitForUnixProcessGroupExit(pgid, CANCEL_FORCE_MS);
    if (await waitForUnixProcessGroupExit(pgid, CANCEL_GRACE_MS)) return true;
    try {
      process.kill(-pgid, 'SIGKILL');
    } catch {
      // The group exited between the bounded wait and escalation.
    }
    return waitForUnixProcessGroupExit(pgid, CANCEL_FORCE_MS);
  };

  let pids: number[];
  try {
    pids = await lookup();
  } catch (err) {
    return lookupFailed(err);
  }

  // Once the group is confirmed gone its id may be reused; never signal it again.
  const forgetClosedGroup = () => {
    if (closedPlatformGroups.get(taskId) === closedGroup) closedPlatformGroups.delete(taskId);
  };

  if (pids.length === 0) {
    forgetClosedGroup();
    return { exited: true, reason: 'not_found', success: true, taskId };
  }

  log.warn(`Terminating orphaned process groups for ${taskId}: ${pids.join(', ')}`);
  // Each wrapper leads a detached group shared by its native agent and tools.
  let exited = (await Promise.all(pids.map((pgid) => terminate(pgid, signal)))).every(Boolean);

  if (exited) {
    // A live wrapper is matched without reading environments, so groups it
    // detached itself (e.g. the Codex app-server) are only visible once it is
    // gone. Confirm nothing of the run is left before reporting the exit.
    let remaining: number[];
    try {
      remaining = (await lookup()).filter((pgid) => !pids.includes(pgid));
    } catch (err) {
      return lookupFailed(err);
    }
    if (remaining.length > 0) {
      log.warn(`Terminating remaining process groups for ${taskId}: ${remaining.join(', ')}`);
      pids = [...pids, ...remaining];
      exited = (await Promise.all(remaining.map((pgid) => terminate(pgid, 'SIGKILL')))).every(
        Boolean,
      );
    }
  }
  if (exited) forgetClosedGroup();

  return {
    exited,
    pids,
    reason: exited ? 'orphan_terminated' : 'orphan_alive',
    signal,
    success: exited,
    taskId,
  };
}

export async function cancelHeteroTask(
  params: CancelHeteroTaskParams,
): Promise<
  CancelHeteroTaskNotFoundResult | CancelHeteroTaskResult | CancelUntrackedHeteroTaskResult
> {
  const { heteroType, signal = 'SIGINT', taskId } = params;
  markAgentRunStopRequested(taskId);
  const entry = getTask(taskId);

  if (!entry) {
    const local = await cancelAgentRun(taskId, signal);
    if (local) return { ...local, signal, taskId };
    return cancelUntrackedHeteroTask(taskId, signal, heteroType);
  }

  // Kill the whole process group so the CLI wrapper, its inherited-group agent,
  // and tool subprocesses all receive the signal. `detached: true` at wrapper
  // spawn time made this negative-PID signal safe for the connect daemon. On
  // Windows there is no process-group signal, so use `taskkill /T /F`.
  if (process.platform === 'win32') {
    const exited = await killWindowsProcessTree(entry.pid);
    return { exited, pid: entry.pid, signal, taskId };
  }

  try {
    process.kill(-entry.pid, signal);
  } catch (err) {
    const processGone = (err as NodeJS.ErrnoException).code === 'ESRCH';
    log.warn(
      `Failed to send ${signal} to pid ${entry.pid}: ${err instanceof Error ? err.message : String(err)}`,
    );
    if (!processGone) return { exited: false, pid: entry.pid, signal, taskId };

    // Process already exited — exit handler won't fire; clean up manually.
    removeTask(taskId);
    // A platform agent (OpenClaw, Hermes) reports through `lh notify`, so its
    // run needs this closing message. A gateway-dispatched CLI run streams into
    // its own assistant message, which a notify would overwrite; the server's
    // stop settles that run on this confirmation alone.
    if (isRemoteHeterogeneousType(entry.agentType)) {
      await sendAutoNotify(
        entry.topicId,
        taskId,
        'Task already completed or cancelled',
        entry.agentId,
        entry.operationId,
        entry.workspaceId,
      );
    }
    return { exited: true, pid: entry.pid, signal, taskId };
  }

  let exited = await waitForUnixProcessGroupExit(
    entry.pid,
    signal === 'SIGKILL' ? CANCEL_FORCE_MS : CANCEL_GRACE_MS,
  );
  if (!exited && signal !== 'SIGKILL') {
    try {
      process.kill(-entry.pid, 'SIGKILL');
    } catch {
      // The complete process group exited between the bounded wait and escalation.
    }
    exited = await waitForUnixProcessGroupExit(entry.pid, CANCEL_FORCE_MS);
  }

  return { exited, pid: entry.pid, signal, taskId };
}
