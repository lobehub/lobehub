import type { ToolRunResult } from '@lobechat/agent-runtime';
import {
  observeCommandOutput,
  settleShellBackgroundTask,
  type ShellBackgroundTask,
} from '@lobechat/tool-runtime';
import debug from 'debug';

import type { MessageModel } from '@/database/models/message';

const log = debug('lobe-server:agent-runtime:async-shell');

export interface DeferredShellResult {
  content: string | null;
  error?: { message: string; type?: string };
  executionTimeMs?: number;
  state?: Record<string, unknown>;
  success: boolean;
  toolCallId: string;
}

/**
 * The `afterToolCall` gate a deferred completion goes through. Typed by shape
 * rather than by the runtime's own signature so this module keeps depending on
 * nothing but the models it writes.
 */
export type DeferredShellResultControl = (input: {
  operationId?: string;
  preserveUsage?: boolean;
  result: ToolRunResult;
  toolMessageId: string;
}) => Promise<{ blocked: boolean; cancelled: boolean; result: ToolRunResult }>;

/**
 * Size-limits a completed result the way the synchronous path does
 * (`archiveToolResultIfNeeded`): over the limit, the full text is archived when
 * the run can page it and the model gets a window plus a notice.
 */
export type DeferredShellResultArchive = (input: {
  agentId?: string;
  canReadArchive: boolean;
  content: string;
  maxLength?: number;
  toolCallId: string;
  topicId?: string;
  workspaceId?: string;
}) => Promise<string>;

export interface AsyncShellResultDeps {
  /** Unset in tests that do not exercise the size limit. */
  archiveResult?: DeferredShellResultArchive;
  /**
   * A late device result never travels back through `ServerToolTransport`, so
   * this path has to run the same controls before the answer reaches history.
   */
  controlCompletedToolResult: DeferredShellResultControl;
  /**
   * The parked operation's own placeholder for a call: `pendingToolMessageIds`
   * on its paused state. `undefined` while the pause has not persisted yet (or
   * the operation is no longer parked); the lookup then falls back to the call
   * id.
   */
  findParkedToolMessageId: (operationId: string, toolCallId: string) => Promise<string | undefined>;
  /** Scoped to the run's user/workspace: lookups and the backfill share one scope. */
  messageModel: Pick<
    MessageModel,
    'findMessagePlugin' | 'findMessagePluginByToolCallId' | 'updateToolMessage'
  >;
  /**
   * Override for {@link PLACEHOLDER_WAIT}, used by tests to keep the wait
   * instant. Production callers leave it out.
   */
  placeholderWait?: { attempts: number; intervalMs: number };
  /** Barrier + single-fire CAS + re-dispatch of the parked step. */
  tryResumeParentFromAsyncTool: (
    params: { parentOperationId: string },
    options?: { knownFulfilledMessageId?: string; scheduleVerifyOnHold?: boolean },
  ) => Promise<boolean>;
}

/** The placeholder state written by `parkAsyncShell`. */
interface AsyncShellPluginState {
  asyncShell?: {
    archive?: {
      agentId?: string;
      canReadArchive?: boolean;
      maxLength?: number;
      topicId?: string;
      workspaceId?: string;
    };
    commandId?: string;
    /** The run that parked on this row (absent on rows parked before it was recorded). */
    operationId?: string;
    startedAt?: string;
    timeoutMs?: number;
  };
  backgroundTask?: ShellBackgroundTask;
  status?: string;
}

export interface CompleteDeferredShellParams {
  /** Operation the parked step belongs to (the gateway's operation id). */
  operationId: string;
  /**
   * Why the placeholder is being closed. `timeout` comes from the scheduled
   * deadline, not from the device: the command may still be running there, so
   * the text has to say so instead of claiming a failure that did not happen.
   */
  reason?: 'device_result' | 'timeout';
  result: DeferredShellResult;
}

export type CompleteDeferredShellOutcome =
  | { handled: false; reason: 'not_deferred_shell' }
  /**
   * The completion itself is fine, but its placeholder never showed up. Only
   * reachable when a device reports a command it already saw start, so the
   * caller must keep the result instead of acknowledging it away.
   */
  | { handled: false; reason: 'placeholder_missing' }
  /**
   * The placeholder this operation parked on is gone: the row its paused state
   * names no longer exists, or the write could not match it any more (deleted
   * with its message or topic, or no longer in this run's scope). Permanent — a
   * resend can never land, so the caller must stop the delivery instead of
   * asking for it again.
   */
  | { handled: false; reason: 'placeholder_gone' }
  | { handled: true; resumed: boolean };

/**
 * The command outlived its deadline. Say what is actually true: the run was
 * parked and gave up waiting — not that the command failed. The shell id lets
 * the model check on it (or kill it) instead of assuming the work was undone.
 */
const timeoutContent = (commandId?: string, timeoutMs?: number): string => {
  const minutes = Math.round((timeoutMs ?? 0) / 60_000) || undefined;
  const waited = minutes ? `${minutes} minutes` : 'the configured wait';
  const shell = commandId ? ` (shell_id: ${commandId})` : '';
  return (
    `Command did not finish within ${waited}${shell}. ` +
    'It may still be running on the device — use getCommandOutput to check on it, or killCommand to stop it.'
  );
};

/** What the model sees when the command produced no text of its own. */
const synthesizeContent = (result: DeferredShellResult): string => {
  if (result.content && result.content.trim().length > 0) return result.content;

  const exitCode = (result.state as { exitCode?: unknown } | undefined)?.exitCode;
  if (typeof exitCode === 'number' && exitCode !== 0) {
    return `Command failed with exit code ${exitCode}.`;
  }
  return result.error ? `Command failed: ${result.error.message}` : 'Command completed.';
};

/**
 * How long a completion keeps looking for its placeholder before it is taken to
 * belong to something else.
 *
 * The device starts `watchDeferredShell` as soon as it has sent the running
 * receipt, while the server writes the placeholder only after that receipt has
 * come back through `dispatchClientTool`. A command that ends quickly can
 * therefore report completion before the row exists — and that report is the
 * only copy of its answer. Poll briefly for it rather than declaring the result
 * foreign on the first miss.
 */
const PLACEHOLDER_WAIT = { attempts: 6, intervalMs: 250 };

type PlaceholderLookup =
  | { found: true; plugin: { id: string; state?: unknown } }
  | { found: false; reason: 'placeholder_gone' | 'placeholder_missing' };

const findPlaceholder = async (
  deps: AsyncShellResultDeps,
  operationId: string,
  toolCallId: string,
): Promise<PlaceholderLookup> => {
  // `tool_call_id` is provider-supplied and not unique — even one user can have
  // two parked shells with the same id. The parked state names this
  // operation's own row, so use it whenever the pause has persisted.
  const parkedId = await deps.findParkedToolMessageId(operationId, toolCallId);
  if (parkedId) {
    const plugin = await deps.messageModel.findMessagePlugin(parkedId);
    // The park wrote this row before pausing, so a miss is a deletion, not a
    // race: nothing will ever take this answer.
    return plugin ? { found: true, plugin } : { found: false, reason: 'placeholder_gone' };
  }

  const { attempts, intervalMs } = deps.placeholderWait ?? PLACEHOLDER_WAIT;

  for (let attempt = 0; ; attempt++) {
    // Before the pause persists, fall back to the call id — but only to a row
    // this operation parked: the id can repeat even within one scope, and
    // another live shell's placeholder must never take this answer. Until it
    // shows up the caller keeps the result (`placeholder_missing` → resend),
    // by which time the pause has usually persisted.
    const plugin = await deps.messageModel.findMessagePluginByToolCallId(toolCallId, {
      stateContains: { asyncShell: { operationId } },
    });
    if (plugin) return { found: true, plugin };
    if (attempt >= attempts) return { found: false, reason: 'placeholder_missing' };

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
};

/**
 * Finish a shell command that outlived its tool call.
 *
 * The device reports the command's completion long after the dispatching step
 * ended, so there is no BLPOP waiter: the operation is parked, and its
 * placeholder tool message is waiting for this write. Backfilling it and then
 * resuming the parked operation is exactly the path the sub-agent bridge uses,
 * which is why the barrier, the single-fire CAS and the verify watchdog are all
 * reused here rather than re-implemented.
 *
 * Returns `handled: false` for a result that is not ours (a normal synchronous
 * tool result racing the queue path, `not_deferred_shell`) or for one whose
 * placeholder has not been written yet (`placeholder_missing`). The two are not
 * interchangeable: the first can be dropped, the second is the only copy of the
 * command's answer and the caller has to keep it. `placeholder_gone` means the
 * placeholder was deleted before the write landed: nothing can take the answer
 * any more, so the caller acknowledges it as permanently undeliverable.
 */
export async function completeDeferredShell(
  deps: AsyncShellResultDeps,
  { operationId, reason = 'device_result', result }: CompleteDeferredShellParams,
): Promise<CompleteDeferredShellOutcome> {
  const lookup = await findPlaceholder(deps, operationId, result.toolCallId);
  if (!lookup.found) return { handled: false, reason: lookup.reason };
  const { plugin } = lookup;

  const pluginState = plugin.state as AsyncShellPluginState | null;
  if (!pluginState?.asyncShell) return { handled: false, reason: 'not_deferred_shell' };

  const exitCode = (result.state as { exitCode?: unknown } | undefined)?.exitCode;
  const timedOut = reason === 'timeout';
  const failed =
    timedOut ||
    result.success === false ||
    result.error !== undefined ||
    (typeof exitCode === 'number' && exitCode !== 0);

  const content = timedOut
    ? timeoutContent(pluginState.asyncShell.commandId, pluginState.asyncShell.timeoutMs)
    : synthesizeContent(result);

  const completed: ToolRunResult = {
    content,
    error:
      result.error ??
      (timedOut
        ? { message: 'Command did not finish within its wait window.', type: 'timeout' }
        : undefined),
    executionTime: result.executionTimeMs,
    state: {
      // The device's own command state (stdout/stderr/output files) is what the
      // tool card renders; the park's bookkeeping and the outcome win over it.
      ...result.state,
      commandId: pluginState.asyncShell.commandId,
      ...pluginState,
      error: result.error,
      exitCode,
      finishedAt: new Date().toISOString(),
      status: failed ? 'error' : 'completed',
      ...(pluginState.backgroundTask &&
        !timedOut && {
          backgroundTask: settleShellBackgroundTask(pluginState.backgroundTask, {
            ...observeCommandOutput({ ...result.state, error: result.error?.message }),
            running: false,
          }),
        }),
    },
    success: !failed,
  };

  // Run the configured `afterToolCall` policy before the answer is persisted.
  // This completion bypasses `ServerToolTransport`, so nothing has evaluated a
  // result policy on it yet: without this the raw device output would land in
  // history and be handed to the model even when that policy denies or replaces
  // it. `subAgentBridge` runs the same gate for its deferred results.
  const controlled = await deps.controlCompletedToolResult({
    operationId,
    preserveUsage: true,
    result: completed,
    // The policy inspects the parked call's arguments, not this completion.
    toolMessageId: plugin.id,
  });

  // Same order as the synchronous path: controls first, then the size limit, so
  // a policy sees the whole output and history never holds more than the limit.
  const archive = pluginState.asyncShell.archive;
  const persistedContent =
    !controlled.blocked && deps.archiveResult && archive && controlled.result.content
      ? await deps.archiveResult({
          agentId: archive.agentId,
          canReadArchive: archive.canReadArchive === true,
          content: controlled.result.content,
          maxLength: archive.maxLength,
          toolCallId: result.toolCallId,
          topicId: archive.topicId,
          workspaceId: archive.workspaceId,
        })
      : controlled.result.content;

  const backfill = await deps.messageModel.updateToolMessage(plugin.id, {
    content: persistedContent,
    pluginError: controlled.result.error ?? null,
    pluginState: controlled.result.state,
    onlyIfEmpty: true,
    ...(controlled.blocked && { replacePluginState: true }),
  });

  if (backfill.notFound) {
    // The row the scoped lookup just returned no longer matches the write: it
    // was deleted in between (with its message or topic), or its topic left
    // this run's scope. Retrying cannot change either, so report it instead of
    // throwing — a throw becomes a 5xx,
    // and the device would keep resending the same result until it expires.
    console.warn(
      `async shell: tool message ${plugin.id} is gone, dropping the result (op=${operationId}, tool=${result.toolCallId})`,
    );
    return { handled: false, reason: 'placeholder_gone' };
  }

  if (!backfill.success) {
    // A transient failure (the write threw, e.g. a database timeout).
    // Leave the operation parked: the verify watchdog and the caller's retry
    // both need the placeholder unchanged, and a partial write would look
    // fulfilled to the barrier.
    throw new Error(
      `async shell: failed to backfill tool message ${plugin.id} (op=${operationId}, tool=${result.toolCallId})`,
    );
  }

  // `applied: false` means an earlier answer (the device result or the expiry)
  // already filled the placeholder; this one changed nothing.
  log(
    'shell %s: op=%s tool=%s message=%s exit=%s blocked=%s',
    backfill.applied ? 'completed' : 'already answered, ignored',
    operationId,
    result.toolCallId,
    plugin.id,
    String(exitCode),
    String(controlled.blocked),
  );

  const resumed = await deps.tryResumeParentFromAsyncTool(
    { parentOperationId: operationId },
    { knownFulfilledMessageId: plugin.id, scheduleVerifyOnHold: true },
  );

  return { handled: true, resumed };
}
