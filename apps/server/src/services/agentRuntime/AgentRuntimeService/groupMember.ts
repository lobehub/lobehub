import debug from 'debug';

import {
  extractTextFromMessage,
  findLastAssistantMessage,
  normalizeCompletionMessages,
} from '../CompletionLifecycle';
import {
  type AgentExecutionResult,
  type GroupActionMemberBridgeParams,
  type GroupMemberTimeoutParams,
} from '../types';
import { scheduleRunWatchdog } from './runWatchdog';
import type { AgentRuntimeServiceContext } from './types';
import { formatErrorForMetadata, formatSubAgentErrorReason } from './utils';

const log = debug('lobe-server:agent-runtime-service');

/**
 * The supervisor's anchor (or group tool) message is not visible in the
 * caller's scope: deleted, or in the recycle bin with its topic. Retrying the
 * same report cannot change that, unlike a failed write.
 */
export class GroupMemberAnchorNotFoundError extends Error {
  constructor(
    readonly messageId: string,
    readonly parentOperationId: string,
  ) {
    super(
      `Group-member bridge: supervisor message ${messageId} for parent ${parentOperationId} not found`,
    );
    this.name = 'GroupMemberAnchorNotFoundError';
  }
}

/** What this module reads off the service. */
export type GroupMemberDeps = Pick<
  AgentRuntimeServiceContext,
  | 'agentOperationModel'
  | 'baseURL'
  | 'completeGroupActionMember'
  | 'completeGroupMemberBarrier'
  | 'controlCompletedToolResult'
  | 'coordinator'
  | 'countFulfilledMemberAnchors'
  | 'interruptOperation'
  | 'maybeScheduleAsyncToolVerify'
  | 'messageModel'
  | 'queueService'
  | 'resolveLastAssistantContentFromThread'
  | 'resolveLastAssistantMessageFromDB'
  | 'serverDB'
  | 'tryResumeParentFromAsyncTool'
>;

/**
 * The completion bridge of a group member run: from its runtime snapshot
 * while it lives, else from the durable copy recorded on the operation row
 * at start. Undefined for any run that is not a group member.
 */
export async function loadGroupMemberBridge(
  deps: GroupMemberDeps,
  operationId: string,
): Promise<
  | {
      agentId: string;
      bridge: Omit<GroupActionMemberBridgeParams, 'operationId' | 'reason'>;
      groupId?: string;
      threadId?: string;
      topicId?: string;
    }
  | undefined
> {
  const state = await deps.coordinator.loadAgentState(operationId);
  if (state) {
    const origin = state.origin;
    const bridge = state.host?.hooks?.find((hook) => hook.id === 'group-member-bridge')?.webhook
      ?.body as Omit<GroupActionMemberBridgeParams, 'operationId' | 'reason'> | undefined;
    if (origin?.lineage?.orchestrationRole !== 'member' || !origin.agentId || !bridge) {
      return undefined;
    }
    return {
      agentId: origin.agentId,
      bridge,
      groupId: origin.groupId ?? undefined,
      threadId: origin.threadId ?? undefined,
      topicId: origin.topicId ?? undefined,
    };
  }

  const row = await deps.agentOperationModel.findById(operationId);
  const bridge = (row?.metadata as Record<string, unknown> | null | undefined)
    ?.groupMemberBridge as
    Omit<GroupActionMemberBridgeParams, 'operationId' | 'reason'> | undefined;
  if (!row?.agentId || !bridge) return undefined;
  return {
    agentId: row.agentId,
    bridge,
    groupId: row.chatGroupId ?? undefined,
    threadId: row.threadId ?? undefined,
    topicId: row.topicId ?? undefined,
  };
}

/**
 * Count fulfilled member anchors under a group-management tool call — child
 * `role: 'tool'` messages whose content is non-empty or whose pluginState is
 * terminal. The K=N member barrier for broadcast / executeAgentTasks: the
 * group tool message is only backfilled (satisfying the parked op's
 * single-tool barrier) once this reaches the expected member count.
 */
export async function countFulfilledMemberAnchors(
  deps: GroupMemberDeps,
  groupToolMessageId: string,
): Promise<number> {
  const children = await deps.serverDB.query.messages.findMany({
    where: (m, { and, eq }) => and(eq(m.parentId, groupToolMessageId), eq(m.role, 'tool')),
  });
  let fulfilled = 0;
  for (const child of children) {
    if (child.content && child.content.length > 0) {
      fulfilled += 1;
      continue;
    }
    const plugin = await deps.serverDB.query.messagePlugins.findFirst({
      where: (mp, { eq }) => eq(mp.id, child.id),
    });
    const pluginState = plugin?.state as { status?: string } | null;
    if (pluginState?.status === 'completed' || pluginState?.status === 'error') fulfilled += 1;
  }
  return fulfilled;
}

/**
 * The group tool result once every member of a multi-member action is done.
 *
 * Per-member anchors answer `<callId>::m<i>`, an id no assistant tool call
 * carries, so the context engine drops them as orphan tool messages: only the
 * group tool message reaches the supervisor's next LLM turn. For
 * `executeAgentTasks` that message must therefore carry every member's answer
 * (same shape as the client orchestrator's batch result) — a bare "all
 * completed" receipt left the supervisor without any result, and it kept
 * re-dispatching the same tasks to get one.
 */
export async function formatGroupMemberResults(
  deps: Pick<GroupMemberDeps, 'serverDB'>,
  groupToolMessageId: string,
  expectedMembers: number,
): Promise<string> {
  const receipt = `All ${expectedMembers} agent members completed.`;
  const children = await deps.serverDB.query.messages.findMany({
    where: (m, { and, eq }) => and(eq(m.parentId, groupToolMessageId), eq(m.role, 'tool')),
  });

  const results: { content: string; index: number; title: string }[] = [];
  for (const child of children) {
    const plugin = await deps.serverDB.query.messagePlugins.findFirst({
      where: (mp, { eq }) => eq(mp.id, child.id),
    });
    if (plugin?.apiName !== 'executeAgentTasks') return receipt;

    const index = Number(plugin.toolCallId?.match(/::m(\d+)$/)?.[1]);
    if (!Number.isInteger(index)) continue;

    let task: { agentId?: string; title?: string } | undefined;
    try {
      task = JSON.parse(plugin.arguments || '{}')?.tasks?.[index];
    } catch {
      task = undefined;
    }
    results.push({
      content: child.content || 'Agent member completed without a textual answer.',
      index,
      title: task?.title || task?.agentId || `Task ${index + 1}`,
    });
  }
  if (results.length === 0) return receipt;

  return results
    .sort((a, b) => a.index - b.index)
    .map(({ content, index, title }) => `${index + 1}. ${title}\n${content}`)
    .join('\n\n');
}

/**
 * Completion bridge for the group orchestration "call agent member" path
 * (`lobe-group-management`: speak / broadcast / delegate / executeAgentTask(s)).
 * Mirrors {@link completeSubAgentBridge} but enforces a K=N member barrier:
 *
 *   1. Backfill this member's anchor tool message (in_group → a short receipt,
 *      since the member already spoke in the shared group conversation;
 *      isolated → the member's final answer from its hidden thread).
 *   2. Multi-member actions: hold until every member anchor is fulfilled, then
 *      backfill the supervisor's group tool message so the parked op's
 *      single-tool barrier passes. Single-member actions collapse the anchor
 *      onto the group tool call, so step 1 already satisfies the barrier.
 *   3. Barrier-check + CAS resume/finish the parked supervisor via
 *      `tryResumeParentFromAsyncTool` (finish disposition read from the group
 *      tool message's pluginState).
 *
 * THROWS on infra failure of any backfill so the queue-mode callback returns
 * non-2xx and QStash redelivers — backfills are idempotent and the resume is
 * CAS-guarded, so redelivery is safe.
 */
export async function completeGroupActionMember(
  deps: GroupMemberDeps,
  params: GroupActionMemberBridgeParams,
): Promise<boolean> {
  const {
    anchorMessageId,
    expectedMembers,
    groupToolMessageId,
    mode,
    operationId,
    parentOperationId,
    reason,
    threadId,
  } = params;
  const failed = reason === 'error' || reason === 'interrupted' || reason === 'timeout';

  // Members answer to the supervisor's approval mode, so a member can park on
  // a tool that needs the user's approval. That segment fires `onComplete`
  // (so the approval surfaces), but the member has not answered yet: leave its
  // anchor pending and the supervisor parked. The approval continuation
  // inherits this bridge hook and reports the member's real outcome.
  if (reason === 'waiting_for_human') {
    log(
      '[%s] group-member bridge: member parked for human approval, holding parent %s',
      operationId,
      parentOperationId,
    );
    return false;
  }

  const finalState =
    params.finalState ?? (await deps.coordinator.loadAgentState(operationId)) ?? undefined;

  log(
    '[%s] group-member bridge → parent %s (mode: %s, reason: %s, %d members)',
    operationId,
    parentOperationId,
    mode,
    reason,
    expectedMembers,
  );

  // 1. Backfill this member's anchor.
  // The member's textual answer is only read in delegate mode below; a state
  // loaded via the fallback above arrives without `messages` (dropped from
  // the persisted Redis blob — see AgentStateManager.serializeStateForPersist),
  // so resolve the original final leaf from the DB when we actually need it.
  // Keeping the original row preserves the exact content/metadata pairing
  // that conversation-flow display grouping intentionally aggregates.
  let lastAssistant: unknown;
  if (!failed && mode !== 'in_group' && finalState && !Array.isArray(finalState.messages)) {
    try {
      lastAssistant = await deps.resolveLastAssistantMessageFromDB(finalState);
    } catch (error) {
      console.error(
        '[%s] group-member bridge: failed to resolve final assistant from DB: %O',
        operationId,
        error,
      );
    }
  }
  const messages = Array.isArray(finalState?.messages) ? finalState.messages : [];
  lastAssistant ??= findLastAssistantMessage(normalizeCompletionMessages(messages));
  let lastAssistantContent = extractTextFromMessage(lastAssistant);

  // Gated on `!finalState`, not merely an empty `lastAssistantContent` —
  // see the identical guard (and its full rationale) in
  // `completeSubAgentBridge`. A real final state whose last turn is
  // legitimately textless must keep the stub below, not risk surfacing a
  // stale earlier reply from the thread's own history. `!finalState` is
  // exactly the heterogeneous-isolated-member case this fallback exists
  // for: it never populates `finalState` at all.
  if (!failed && mode !== 'in_group' && !finalState && threadId) {
    try {
      lastAssistantContent = await deps.resolveLastAssistantContentFromThread(threadId);
    } catch (error) {
      console.error(
        '[%s] group-member bridge: failed to resolve content from thread %s: %O',
        operationId,
        threadId,
        error,
      );
    }
  }
  const agentLabel = (finalState?.origin?.agentId as string | undefined) ?? 'member';
  const memberErrorReason = failed ? formatSubAgentErrorReason(finalState?.error) : undefined;
  const anchorContent = failed
    ? memberErrorReason
      ? `Agent member did not complete (${reason}): ${memberErrorReason}`
      : `Agent member did not complete (${reason}).`
    : mode === 'in_group'
      ? `Agent ${agentLabel} responded in the group.`
      : lastAssistantContent || 'Agent member completed without a textual answer.';

  const { result: completed, blocked } = await deps.controlCompletedToolResult({
    preserveUsage: true,
    contextToolMessageId: groupToolMessageId,
    operationId: parentOperationId,
    toolMessageId: anchorMessageId,
    result: {
      content: anchorContent,
      success: !failed,
      error: failed ? formatErrorForMetadata(finalState?.error) : undefined,
      state: {
        model: finalState?.modelRuntimeConfig?.model,
        status: failed ? 'error' : 'completed',
        threadId,
        // The child's spend rides on this anchor row so the parent's usage tray can
        // account for it. The tray sums per-MESSAGE usage, and the child's own
        // assistant messages live in an isolation thread the parent never loads —
        // this row is the only place the child's cost surfaces in the parent's own
        // message list.
        totalCost: finalState?.cost?.total,
        totalInputTokens: finalState?.usage?.llm?.tokens?.input,
        totalOutputTokens: finalState?.usage?.llm?.tokens?.output,
        totalToolCalls: finalState?.usage?.tools?.totalCalls,
        totalTokens: finalState?.usage?.llm?.tokens?.total,
      },
    },
  });
  const anchorBackfill = await deps.messageModel.updateToolMessage(anchorMessageId, {
    content: completed.content,
    pluginError: completed.error ?? null,
    pluginState: completed.state,
    onlyIfEmpty: true,
    ...(blocked && { replacePluginState: true }),
  });
  if (!anchorBackfill.success) {
    if (anchorBackfill.notFound) {
      throw new GroupMemberAnchorNotFoundError(anchorMessageId, parentOperationId);
    }
    throw new Error(
      `Group-member bridge: failed to backfill anchor ${anchorMessageId} for parent ${parentOperationId}`,
    );
  }

  return deps.completeGroupMemberBarrier({
    anchorMessageId,
    expectedMembers,
    groupToolMessageId,
    parentOperationId,
  });
}

/** Shared by a child's completion and a member that failed before an operation existed. */
export async function completeGroupMemberBarrier(
  deps: GroupMemberDeps,
  {
    anchorMessageId,
    expectedMembers,
    groupToolMessageId,
    parentOperationId,
  }: Pick<
    GroupActionMemberBridgeParams,
    'anchorMessageId' | 'expectedMembers' | 'groupToolMessageId' | 'parentOperationId'
  >,
): Promise<boolean> {
  // 2. K=N member barrier (multi-member actions only — single-member actions
  //    use the group tool call itself as the anchor, already backfilled above).
  if (expectedMembers > 1 && anchorMessageId !== groupToolMessageId) {
    const fulfilled = await deps.countFulfilledMemberAnchors(groupToolMessageId);
    if (fulfilled < expectedMembers) {
      log(
        '[%s] group-member barrier %d/%d, holding parent %s',
        parentOperationId,
        fulfilled,
        expectedMembers,
        parentOperationId,
      );
      const parentState = await deps.coordinator.loadAgentState(parentOperationId);
      if (parentState) {
        await deps.maybeScheduleAsyncToolVerify(parentOperationId, parentState, {
          scheduleVerifyOnHold: true,
        });
      }
      return false;
    }

    // All members done — backfill the group tool call so the parked op's
    // single-tool barrier ([groupTool]) passes. Idempotent across racing
    // last-committers; the resume/finish CAS guarantees one transition.
    const { result: groupResult, blocked: groupBlocked } = await deps.controlCompletedToolResult({
      operationId: parentOperationId,
      toolMessageId: groupToolMessageId,
      result: {
        content: await formatGroupMemberResults(deps, groupToolMessageId, expectedMembers),
        state: { expectedMembers, status: 'completed' },
        success: true,
      },
    });
    const groupBackfill = await deps.messageModel.updateToolMessage(groupToolMessageId, {
      content: groupResult.content,
      pluginError: groupResult.error ?? null,
      pluginState: groupResult.state,
      onlyIfEmpty: true,
      ...(groupBlocked && {
        replacePluginState: true,
      }),
    });
    if (!groupBackfill.success) {
      if (groupBackfill.notFound) {
        throw new GroupMemberAnchorNotFoundError(groupToolMessageId, parentOperationId);
      }
      throw new Error(
        `Group-member bridge: failed to backfill group tool ${groupToolMessageId} for parent ${parentOperationId}`,
      );
    }
  }

  // 3. Barrier + CAS + resume/finish the parked supervisor op.
  return deps.tryResumeParentFromAsyncTool({ parentOperationId }, { scheduleVerifyOnHold: true });
}

/**
 * Schedule the group-member timeout watchdog. Fired `delayMs` after the member
 * op is forked; if the member hasn't finished by then, the watchdog interrupts
 * it and bridges a `timeout` completion so the parked supervisor doesn't wait
 * forever. No-op when the queue is disabled or the timeout is non-positive.
 */
export async function scheduleGroupMemberTimeout(
  deps: GroupMemberDeps,
  params: GroupMemberTimeoutParams,
  delayMs: number,
): Promise<void> {
  await scheduleRunWatchdog(deps, {
    delayMs,
    operationId: params.memberOperationId,
    payload: { groupMemberTimeout: params },
  });
}

/**
 * Enforce a group member's timeout. No-op if the member already reached a
 * terminal state (its own completion bridge handles that). Otherwise interrupt
 * the member and bridge a `timeout` completion — backfilling its anchor and
 * resuming/finishing the parked supervisor via the K=N barrier. The member's
 * own interrupt bridge may also fire; both are idempotent (anchor rewrite +
 * CAS-guarded resume).
 */
export async function handleGroupMemberTimeout(
  deps: GroupMemberDeps,
  params: GroupMemberTimeoutParams,
): Promise<AgentExecutionResult> {
  const state = await deps.coordinator.loadAgentState(params.memberOperationId);
  const status = state?.status as string | undefined;
  if (!state || status === 'done' || status === 'error' || status === 'interrupted') {
    log(
      '[%s] group-member timeout: member already terminal (%s), no-op',
      params.memberOperationId,
      status,
    );
    return { nextStepScheduled: false, state: {}, success: true };
  }

  log(
    '[%s] group-member timeout fired, interrupting + bridging timeout to parent %s',
    params.memberOperationId,
    params.parentOperationId,
  );
  await deps.interruptOperation(params.memberOperationId);

  const resumed = await deps.completeGroupActionMember({
    anchorMessageId: params.anchorMessageId,
    expectedMembers: params.expectedMembers,
    finalState: state,
    groupToolMessageId: params.groupToolMessageId,
    mode: params.mode,
    onComplete: params.onComplete,
    operationId: params.memberOperationId,
    parentOperationId: params.parentOperationId,
    reason: 'timeout',
  });

  return { nextStepScheduled: resumed, state: {}, success: true };
}
