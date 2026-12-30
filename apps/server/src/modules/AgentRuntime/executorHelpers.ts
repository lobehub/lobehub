import {
  type AgentState,
  selectUserInterventionConfig,
  type ToolRunResult,
} from '@lobechat/agent-runtime';
import { LobeActivatorIdentifier } from '@lobechat/builtin-tool-activator';
import { dispatchWorkRegistrationIntent } from '@lobechat/builtin-tools/workRegistration';
import { getSubAgentChatConfigOverride, resolveSubAgentModel } from '@lobechat/const';
import { type OperationToolSet } from '@lobechat/context-engine';
import { type ToolType } from '@lobechat/observability-otel/modules/agent-runtime';
import {
  type ChatToolPayload,
  type LobeAgentConfig,
  RequestTrigger,
  type WorkAccessScope,
  type WorkRegistrationIntent,
} from '@lobechat/types';
import debug from 'debug';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { WorkModel } from '@/database/models/work';
import { type LobeChatDatabase } from '@/database/type';
import {
  controlDeferredToolResult,
  loadDurableToolResultHooks,
} from '@/server/services/agentRuntime/hooks/deferredToolResultControl';
import { FileService } from '@/server/services/file';
import {
  type ServerAgentMemberRunner,
  type ServerSubAgentRunner,
  type ToolExecutionResultResponse,
} from '@/server/services/toolExecution';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';
import { buildWorkVersionCumulativeUsage } from '@/utils/workCumulativeUsage';

import { type RuntimeExecutorContext } from './context';
import { resolveRunActiveDeviceId } from './executors/resolveRunActiveDeviceId';

export const log = debug('lobe-server:agent-runtime:streaming-executors');
export const timing = debug('lobe-server:agent-runtime:timing');

// Tool pricing configuration (USD per call)
export const TOOL_PRICING: Record<string, number> = {
  'lobe-web-browsing/craw': 0,
  'lobe-web-browsing/search': 0,
};

export const TOOL_MAX_RETRIES = 2;

export const GEN_AI_FUNCTION_TOOL_TYPE: ToolType = 'function';

/**
 * Models occasionally select a member by its displayed name even though group
 * management actions require its persisted agent id. Accept an exact display
 * name only when it resolves unambiguously within this operation's snapshot.
 */
export const resolveGroupMemberId = (
  requestedAgentId: string,
  agentMap: Record<string, { name: string }> | undefined,
): string => {
  if (!agentMap || requestedAgentId in agentMap) return requestedAgentId;

  const matches = Object.entries(agentMap).filter(([, member]) => member.name === requestedAgentId);
  return matches.length === 1 ? matches[0][0] : requestedAgentId;
};

export const archiveRuntimeToolResult = async (
  result: ToolExecutionResultResponse,
  {
    agentId,
    apiName,
    canReadArchive,
    identifier,
    limit,
    serverDB,
    toolCallId,
    topicId,
    userId,
    workspaceId,
  }: {
    agentId?: string | null;
    apiName: string;
    canReadArchive?: boolean;
    identifier?: string;
    limit?: number;
    serverDB: LobeChatDatabase;
    toolCallId?: string;
    topicId?: string | null;
    userId?: string;
    workspaceId?: string;
  },
): Promise<ToolExecutionResultResponse> => {
  const archive = await archiveToolResultIfNeeded({
    agentId,
    apiName,
    canReadArchive,
    content: result.content,
    identifier,
    limit,
    serverDB,
    toolCallId,
    topicId,
    userId,
    workspaceId,
  });

  return archive.content === result.content ? result : { ...result, content: archive.content };
};

/**
 * Persist a Work version from the executor's registration intent, stamping the
 * tool call's cumulative cost/usage onto the row at insert time. Replaces the
 * old "register cost-less in the executor, back-fill cost later" two-step: the
 * executor now only resolves the intent, and the runtime writes it once here,
 * after `accumulateTool` has computed the cumulative cost.
 *
 * Thin server wrapper around the shared {@link dispatchWorkRegistrationIntent}:
 * builds `WorkModel`-backed ports (all five, incl. `deleteDocumentWork`) and
 * per-call provenance, then delegates all branch logic.
 *
 * Best-effort: any failure is swallowed so Work bookkeeping never breaks the
 * tool result. Runs AFTER `tool_end` publishes (cost is known only then), so
 * the Work row becomes durable slightly later than the tool_end event — the
 * conversation view self-heals from the tool message metadata; the works
 * sidebar refresh gap is tracked as a follow-up.
 */
export const registerWorkFromIntent = async ({
  accessScope,
  agentId,
  intent,
  rootOperationId,
  serverDB,
  sourceMessageId,
  sourceToolCallId,
  sourceToolIdentifier,
  sourceToolName,
  state,
  threadId,
  topicId,
  userId,
  workspaceId,
}: {
  /**
   * Agent Share boundary the Work is registered under (see
   * `resolveRunWorkAccessScope`); omitted = ordinary creator scope.
   */
  accessScope?: WorkAccessScope;
  agentId?: string | null;
  intent: WorkRegistrationIntent;
  rootOperationId?: string;
  serverDB: LobeChatDatabase;
  sourceMessageId?: string;
  sourceToolCallId?: string;
  /** Tool/plugin identifier supplied by the runtime event that produced this version. */
  sourceToolIdentifier: string;
  /** Runtime event's concrete tool name; skills may override it with their own toolName. */
  sourceToolName: string;
  state: Pick<AgentState, 'cost' | 'usage'>;
  threadId?: string | null;
  topicId?: string;
  userId?: string;
  workspaceId?: string;
}) => {
  if (!userId) return;

  const cumulative = buildWorkVersionCumulativeUsage({ cost: state.cost, usage: state.usage });

  try {
    const workModel = new WorkModel(serverDB, userId, workspaceId, accessScope);

    await dispatchWorkRegistrationIntent(
      intent,
      {
        deleteDocumentWork: (params) => workModel.deleteDocumentWork(params),
        deleteTaskWork: (params) => workModel.deleteTaskWork(params),
        handleSkillToolResult: (params) => workModel.handleSkillToolResult(params),
        registerArtboard: (params) => workModel.registerArtboard(params),
        registerCanvas: (params) => workModel.registerCanvas(params),
        registerDocument: (params) => workModel.registerDocument(params),
        registerTask: (params) => workModel.registerTask(params),
      },
      {
        agentId,
        ...cumulative,
        messageId: sourceMessageId,
        rootOperationId,
        threadId,
        toolCallId: sourceToolCallId,
        toolIdentifier: sourceToolIdentifier,
        toolName: sourceToolName,
        topicId,
      },
    );
  } catch (error) {
    log('registerWorkFromIntent failed for toolCallId=%s: %O', sourceToolCallId, error);
  }
};

// Builds a postProcessUrl callback that resolves keys in file-backed fields
// (imageList, videoList, fileList) to externally accessible URLs. Must be
// passed to every messageModel.query() call whose output is later fed to the
// LLM — otherwise the provider layer receives raw keys like
// `files/user_xxx/icon.png` and rejects them.
//
// FileService is constructed lazily so environments without S3 config (unit
// tests) don't fail at context-build time; failure returns undefined, which
// leaves URLs as raw keys — same behavior as before this helper existed.
export const buildPostProcessUrl = (
  ctx: Pick<RuntimeExecutorContext, 'serverDB' | 'userId' | 'workspaceId'>,
) => {
  if (!ctx.userId || !ctx.serverDB) return undefined;
  let fileService: FileService | undefined;
  try {
    fileService = new FileService(ctx.serverDB, ctx.userId, ctx.workspaceId);
  } catch {
    return undefined;
  }
  return (path: string | null, file: { id?: string | null }) =>
    fileService!.getFileAccessUrl({ id: file.id, url: path });
};

/**
 * Build the per-tool-call server virtual sub-agent runner injected into the tool
 * execution context. Closes over the current tool payload + parent message so
 * the `callSubAgent` server tool can fork a child op without re-deriving the
 * message anchor (which it cannot do correctly from its own context).
 *
 * The runner creates the pending placeholder tool message that anchors the
 * isolation thread (so the UI shows a loading state and the completion bridge
 * has a message to backfill), then kicks off the child op asynchronously and
 * returns immediately. Returns `undefined` when virtual sub-agent execution is
 * not available (no `execVirtualSubAgent` callback, or missing agent/topic
 * context).
 */
export const buildServerVirtualSubAgentRunner = (
  ctx: RuntimeExecutorContext,
  state: AgentState,
  chatToolPayload: ChatToolPayload,
  parentMessageId: string,
  /**
   * The row this tool call already owns — set when the call went through human
   * approval, whose intervention row is then executed in place. The sub-agent
   * must report into that row: a second placeholder left the approved row empty
   * forever, so the parent's barrier never cleared and it was never resumed.
   */
  existingToolMessageId?: string,
): ServerSubAgentRunner | undefined => {
  // Share-visitor runs never get a sub-agent runner: the child run spawned
  // here does not thread the parent's shareGate, so it would execute with the
  // creator's full unrestricted tool surface. Same fail-closed stance as
  // `ServerSubAgentTransport` and the `isShareBlockedBuiltinDispatch` gate.
  if (ctx.agentShareVisitor) return undefined;
  const execVirtualSubAgent = ctx.execVirtualSubAgent;
  if (!execVirtualSubAgent) return undefined;

  const agentId = state.origin?.agentId;
  const topicId = ctx.topicId ?? state.origin?.topicId;
  if (!agentId || !topicId) return undefined;

  const parentAgentConfig = state.world?.agent as LobeAgentConfig | undefined;
  // The model the parent run ACTUALLY uses. `world.agent` alone is not
  // enough: when a run continues a topic whose model was switched, execAgent
  // keeps the topic-pinned model only in `modelRuntimeConfig` while the
  // world config retains the agent default.
  const parentEffectiveModel = state.modelRuntimeConfig ?? parentAgentConfig;
  // The device the parent run executes on. The child re-resolves its own
  // execution plan, and without this it falls back to the agent-level
  // `boundDeviceId` — whichever machine last picked "this device" — so with two
  // desktops online the parent and the child land on different machines. An
  // anonymous `callSubAgent` clone requests this device outright; a named
  // `callAgent` target only takes it as its `local` device, keeping its own
  // execution target.
  const parentDeviceId = resolveRunActiveDeviceId(state);
  // A child forked inside an eval attempt stays inside that attempt's sandbox:
  // same session clock, same tool forwarding and Memory scope, same step cap,
  // same choice on replaying reasoning.
  const preserveThinkingOverride = state.world?.agent?.preserveThinkingOverride;
  const parentEval =
    state.origin?.trigger === RequestTrigger.Eval
      ? {
          ...(state.world?.eval && { context: state.world.eval }),
          ...(state.maxSteps && { maxSteps: state.maxSteps }),
          ...(preserveThinkingOverride !== undefined && { preserveThinkingOverride }),
          ...(state.plan?.eval && { runtime: state.plan.eval }),
        }
      : undefined;

  const cancelVirtualSubAgent = ctx.cancelVirtualSubAgent;

  return {
    ...(cancelVirtualSubAgent && {
      cancel: ({ subAgentId }) => cancelVirtualSubAgent({ agentId, threadId: subAgentId, topicId }),
    }),
    run: async ({
      agentId: targetAgentId,
      background,
      description,
      instruction,
      subAgentId,
      timeout,
    }) => {
      // This runner serves two tools, and only one of them may swap the model:
      //   - `callSubAgent` names no agent, so the child is an anonymous clone of
      //     the parent — it takes the parent's `agencyConfig.subagent` override,
      //     or follows the parent's effective (topic-pinned) model when none is
      //     configured.
      //   - `callAgent` names an existing agent, which carries a model the user
      //     configured on it. Overriding that would discard a deliberate choice,
      //     the same way forcing a group member onto the sub-agent default would.
      // Resolved here at the spawn site so the execution side never has to
      // re-derive it from the parent config.
      const subAgentModel = targetAgentId
        ? undefined
        : resolveSubAgentModel(parentAgentConfig?.agencyConfig?.subagent, parentEffectiveModel);
      // Thinking / reasoning-effort overrides configured for the sub-agent
      // model; same callSubAgent-only carve-out as the model above.
      const subAgentChatConfig = targetAgentId
        ? undefined
        : getSubAgentChatConfigOverride(parentAgentConfig?.agencyConfig?.subagent);

      // 1. Create (or, after approval, reuse) the pending placeholder tool message (mirrors the normal
      //    tool-message shape in call_tool) that anchors the isolation thread
      //    and renders a loading state until the bridge backfills it.
      // `background` is written before the child starts so the completion bridge
      // can never see this row without it, however fast the child finishes. The
      // sender is who the answer will be delivered as: the named target, or the
      // parent itself for an anonymous clone.
      const pendingState = {
        ...(background && {
          background: true,
          sender: { agentId: targetAgentId ?? agentId, name: description },
        }),
        status: 'pending',
        ...(subAgentId && { threadId: subAgentId }),
      };
      if (existingToolMessageId) {
        await ctx.messageModel.updatePluginState(existingToolMessageId, pendingState);
      }
      const placeholder = existingToolMessageId
        ? { id: existingToolMessageId }
        : await ctx.messageModel.create({
            agentId,
            content: '',
            groupId: state.origin?.groupId ?? undefined,
            parentId: parentMessageId,
            plugin: chatToolPayload as any,
            // A continued sub-agent already has its thread, so the card can link to
            // it while the new turn is still running.
            pluginState: pendingState,
            role: 'tool',
            threadId: state.origin?.threadId,
            tool_call_id: chatToolPayload.id,
            topicId,
          });

      const dropPlaceholder = async () => {
        try {
          // Runtime placeholder cleanup — also valid inside an agent-share
          // visitor topic, hence the explicit opt-in.
          await ctx.messageModel.deleteMessage(placeholder.id, { includeShareVisitor: true });
        } catch (error) {
          log(
            'buildServerVirtualSubAgentRunner: failed to clean up placeholder %s: %O',
            placeholder.id,
            error,
          );
        }
      };

      // 2. Fork the virtual child op anchored to the placeholder. The virtual
      //    entry marks the child as `isSubAgent` and registers the completion
      //    bridge that backfills this tool message and resumes the parent op.
      const result = (await execVirtualSubAgent({
        agentId: targetAgentId ?? agentId,
        background,
        // The child works for the same IM sender as its parent, so it keeps the
        // parent's bot conversation context (device policy, message tools).
        botContext: state.principal?.actor?.bot,
        chatConfig: subAgentChatConfig,
        deviceId: targetAgentId ? undefined : parentDeviceId,
        ...(parentEval && { eval: parentEval }),
        groupId: state.origin?.groupId ?? undefined,
        instruction,
        localDeviceId: parentDeviceId,
        model: subAgentModel?.model,
        parentMessageId: placeholder.id,
        parentOperationId: ctx.operationId,
        provider: subAgentModel?.provider,
        // Marks the thread as a sub-agent (the right panel, the thread portal).
        sourceToolCallId: chatToolPayload.id,
        threadId: subAgentId,
        timeout,
        title: description,
        topicId,
      }).catch(async (error: unknown) => {
        // The caller stores the error as the result of this call. The placeholder
        // would stay in front of it, and the model reads an empty one as a call
        // that still runs. A stop has settled the row already, so it keeps it.
        if (!existingToolMessageId && !ctx.abortSignal?.aborted) await dropPlaceholder();
        throw error;
      })) as
        | {
            error?: string;
            operationId?: string;
            steered?: boolean;
            success?: boolean;
            threadId?: string;
          }
        | undefined;

      // 3. If the child op never started, no completion bridge will fire — parking
      //    the parent on it would hang forever. Drop the placeholder and signal
      //    `started: false` (with the underlying reason) so callSubAgent surfaces
      //    an inline tool error instead.
      if (!result?.success) {
        // A reused approval row is the call's own result slot: the runtime writes
        // this failure into it, so it must not be deleted.
        if (existingToolMessageId) {
          return {
            error: result?.error,
            started: false,
            subOperationId: result?.operationId,
            threadId: '',
          };
        }
        await dropPlaceholder();
        return {
          error: result?.error,
          started: false,
          subOperationId: result?.operationId,
          threadId: '',
        };
      }

      // The instruction steered the still-running sub-agent: this call's row
      // only holds the receipt. It must not read as a running background call
      // (those count against the limit and wait for delivery) — the running
      // call's own row reports the result.
      if (result.steered) {
        await ctx.messageModel
          .updatePluginState(placeholder.id, {
            background: false,
            status: 'completed',
            steered: true,
            threadId: result.threadId,
          })
          .catch((error: unknown) =>
            log(
              'buildServerVirtualSubAgentRunner: failed to settle steer receipt %s: %O',
              placeholder.id,
              error,
            ),
          );
        return {
          started: true,
          steered: true,
          subOperationId: result.operationId,
          threadId: result.threadId ?? '',
          toolMessageId: placeholder.id,
        };
      }

      // A background parent never parks, so its card has no other way to link
      // the running thread. Only `threadId` is patched: the merge leaves the
      // `status` key to the completion bridge, which may already have written it.
      if (background && result.threadId && !subAgentId) {
        await ctx.messageModel
          .updatePluginState(placeholder.id, { threadId: result.threadId })
          .catch((error: unknown) =>
            log(
              'buildServerVirtualSubAgentRunner: failed to link thread on %s: %O',
              placeholder.id,
              error,
            ),
          );
      }

      return {
        started: true,
        subOperationId: result?.operationId,
        threadId: result?.threadId ?? '',
        toolMessageId: placeholder.id,
      };
    },
  };
};

/**
 * Build the per-tool "call agent member" runner for the group orchestration
 * server tool (`builtin-group-management`). Mirrors {@link buildServerVirtualSubAgentRunner}
 * but for group members: it owns the group tool message (the parked tool call)
 * and the per-member anchors that drive the K=N member barrier.
 *
 * For each `agentMember.run(...)` it:
 *   1. creates the group tool placeholder (`tool_call_id` = the group-management
 *      call id) stamped with the barrier target + finish disposition;
 *   2. for a single member uses that placeholder as the member anchor; for
 *      multiple members creates one child anchor per member under it;
 *   3. forks each member via `ctx.execGroupMember` (in-group or isolated);
 *   4. backfills anchors for members that failed to start so the barrier can
 *      still complete, and tears everything down when none started.
 *
 * Returns `undefined` when group-member execution is unavailable (no
 * `execGroupMember` callback, or missing agent/topic/group context).
 */
export const buildServerAgentMemberRunner = (
  ctx: RuntimeExecutorContext,
  state: AgentState,
  chatToolPayload: ChatToolPayload,
  parentMessageId: string,
  /**
   * The call's own pending tool row when it resumes after a human approval
   * (`call_tool` with `skipCreateToolMessage`, where `parentMessageId` is that
   * row). Reused as the group tool message instead of writing a second row
   * with the same `tool_call_id` under it.
   */
  existingToolMessageId?: string,
): ServerAgentMemberRunner | undefined => {
  // Same share-visitor fail-close as `buildServerVirtualSubAgentRunner`:
  // member runs would not inherit the parent's shareGate.
  if (ctx.agentShareVisitor) return undefined;
  const execGroupMember = ctx.execGroupMember;
  if (!execGroupMember) return undefined;

  const agentId = state.origin?.agentId;
  const topicId = ctx.topicId ?? state.origin?.topicId;
  const groupId = state.origin?.groupId ?? undefined;
  if (!agentId || !topicId || !groupId) return undefined;

  return {
    run: async ({ members, mode, onComplete, disableTools, state: extraState, timeout }) => {
      const agentMap = (
        state.world?.group as { agentMap?: Record<string, { name: string }> } | undefined
      )?.agentMap;
      const resolvedMembers = members.map((member) => ({
        ...member,
        agentId: resolveGroupMemberId(member.agentId, agentMap),
      }));
      const expectedMembers = resolvedMembers.length;
      if (expectedMembers === 0) return { started: false, startedCount: 0 };

      // In-group multi-member actions (broadcast) render as an AgentCouncil: each
      // member speaks DIRECTLY under the group tool message and the UI groups them
      // into one parallel-streaming block. This mirrors the client broadcast tree
      // (`metadata.agentCouncil` + member messages parented to the tool message),
      // so it reuses the same conversation-flow council path. No per-member receipt
      // anchors — the member barrier counts completed member messages instead.
      const isCouncil = mode === 'in_group' && expectedMembers > 1;

      // 1. Group tool placeholder — the parked tool call the supervisor op waits
      //    on. Stamped with the barrier target + finish disposition so the resume
      //    path (and verify watchdog) resolve resume-vs-finish on their own.
      const existingToolMessage = existingToolMessageId
        ? await ctx.messageModel.findById(existingToolMessageId)
        : undefined;
      // The supervisor assistant message owning this tool call. An approved
      // call resumes with its own tool row as the parent, so step up from it.
      const supervisorMessageId = existingToolMessage?.parentId ?? parentMessageId;
      const groupTool = existingToolMessage
        ? { id: existingToolMessage.id }
        : await ctx.messageModel.create({
            agentId,
            content: '',
            groupId,
            ...(isCouncil && {
              metadata: { agentCouncil: true },
            }),
            parentId: parentMessageId,
            plugin: chatToolPayload as any,
            pluginState: { ...extraState, expectedMembers, onComplete, status: 'pending' },
            role: 'tool',
            threadId: state.origin?.threadId,
            tool_call_id: chatToolPayload.id,
            topicId,
          });
      const anchorIds: string[] = [];
      // A reused approved row is the call's own record — the caller writes
      // the inline error into it, so only drop what this run created.
      const dropPlaceholders = async () => {
        for (const id of new Set([...anchorIds, groupTool.id])) {
          if (id === existingToolMessage?.id) continue;
          try {
            // Runtime placeholder cleanup — see the sub-agent runner above.
            await ctx.messageModel.deleteMessage(id, { includeShareVisitor: true });
          } catch (error) {
            log('buildServerAgentMemberRunner: cleanup failed for %s: %O', id, error);
          }
        }
      };
      try {
        if (existingToolMessage) {
          await ctx.messageModel.updatePluginState(groupTool.id, {
            ...extraState,
            expectedMembers,
            onComplete,
            status: 'pending',
          });
          if (isCouncil)
            await ctx.messageModel.updateMetadata(groupTool.id, { agentCouncil: true });
        }

        // 2. Per-member anchors. A single member collapses onto the group tool
        //    message; multiple members each get a child anchor under it. These
        //    anchors drive the K=N completion barrier; for councils the member
        //    responses themselves attach to the group tool message (see
        //    execAgentMember), so the UI groups them while the anchors stay
        //    barrier-only and are filtered out of the council member set.
        if (expectedMembers === 1) {
          anchorIds.push(groupTool.id);
        } else {
          for (let i = 0; i < expectedMembers; i += 1) {
            const memberToolCallId = `${chatToolPayload.id}::m${i}`;
            const anchor = await ctx.messageModel.create({
              agentId,
              content: '',
              groupId,
              // Lets the reader hide the anchor and the tool card show this member's progress.
              metadata: { groupMemberAnchor: { agentId: resolvedMembers[i].agentId, index: i } },
              parentId: groupTool.id,
              plugin: { ...(chatToolPayload as any), id: memberToolCallId },
              pluginState: { status: 'pending' },
              role: 'tool',
              threadId: state.origin?.threadId,
              tool_call_id: memberToolCallId,
              topicId,
            });
            anchorIds.push(anchor.id);
          }
        }
      } catch (error) {
        // Nobody has started yet. As in the sub-agent runner, the rows must not
        // stay in front of the error, unless a stop has settled them.
        if (!ctx.abortSignal?.aborted) await dropPlaceholders();
        throw error;
      }

      // 3. Fork members.
      let startedCount = 0;
      const startErrors: string[] = [];
      const failedAnchorIds: string[] = [];
      await Promise.all(
        resolvedMembers.map(async (member, i) => {
          const anchorMessageId = anchorIds[i];
          try {
            const result = await execGroupMember({
              agentId: member.agentId,
              anchorMessageId,
              // Members act for the supervisor's IM sender, like a sub-agent.
              botContext: state.principal?.actor?.bot,
              disableTools,
              expectedMembers,
              groupId,
              groupToolMessageId: groupTool.id,
              instruction: member.instruction,
              title: member.title,
              mode,
              onComplete,
              parentOperationId: ctx.operationId,
              // The supervisor assistant message owning this tool call — council
              // members parent their response here (siblings of the council tool).
              supervisorMessageId,
              timeout,
              topicId,
              userInterventionConfig: selectUserInterventionConfig(state),
            });
            if (result?.started) {
              startedCount += 1;
              // The tool card follows an isolated member's progress by polling
              // its thread, which it can only find through the anchor until the
              // member finishes. Best-effort: the run proceeds either way.
              if (result.threadId) {
                await ctx.messageModel
                  .updatePluginState(anchorMessageId, { threadId: result.threadId })
                  .catch((error) =>
                    log(
                      'buildServerAgentMemberRunner: failed to stamp thread on anchor: %O',
                      error,
                    ),
                  );
              }
              return;
            }
            if (result?.error) startErrors.push(result.error);
          } catch (error) {
            startErrors.push(String(error));
            log(
              'buildServerAgentMemberRunner: member %s failed to start: %O',
              member.agentId,
              error,
            );
          }
          // Member failed to start — its completion bridge will never fire, so
          // backfill the anchor as errored to keep the K=N barrier reachable.
          try {
            const result: ToolRunResult = {
              content: `Agent member "${member.agentId}" failed to start.`,
              state: { status: 'error' },
              success: false,
            };
            const controlled =
              ctx.hookDispatcher && ctx.userId
                ? await controlDeferredToolResult(
                    {
                      dispatcher: ctx.hookDispatcher,
                      loadState: (id) =>
                        id === ctx.operationId
                          ? Promise.resolve(state)
                          : (ctx.loadAgentState?.(id) ?? Promise.resolve(null)),
                      loadDurableHooks: (id) =>
                        loadDurableToolResultHooks(
                          new AgentOperationModel(ctx.serverDB, ctx.userId!, ctx.workspaceId),
                          id,
                        ),
                      messageModel: ctx.messageModel,
                      userId: ctx.userId,
                      workspaceId: ctx.workspaceId,
                    },
                    {
                      contextToolMessageId: groupTool.id,
                      operationId: ctx.operationId,
                      toolMessageId: anchorMessageId,
                      result,
                    },
                  )
                : { blocked: false, result };
            const saved = await ctx.messageModel.updateToolMessage(anchorMessageId, {
              content: controlled.result.content,
              pluginError: controlled.result.error ?? null,
              pluginState: controlled.result.state,
              onlyIfEmpty: true,
              ...(controlled.blocked && { replacePluginState: true }),
            });
            if (!saved.success) throw new Error('Failed to persist member startup failure');
            failedAnchorIds.push(anchorMessageId);
          } catch (error) {
            log(
              'buildServerAgentMemberRunner: failed to mark anchor %s as errored: %O',
              anchorMessageId,
              error,
            );
          }
        }),
      );

      // None started — no bridge will ever fire, so tear down the placeholders
      // and let the caller surface an inline tool error instead of parking.
      if (startedCount === 0) {
        await dropPlaceholders();
        return { errors: startErrors, started: false, startedCount: 0 };
      }

      // A sibling may complete while the failed member waits on its result hook.
      // Recheck after publishing the last startup receipt so local mode cannot
      // strand the group waiting for a callback that will never arrive.
      if (failedAnchorIds.length)
        await ctx.onGroupMemberResult?.({
          anchorMessageId: failedAnchorIds[0],
          expectedMembers,
          groupToolMessageId: groupTool.id,
          parentOperationId: ctx.operationId,
        });
      return { started: true, startedCount };
    },
  };
};

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const isOperationInterrupted = async (ctx: RuntimeExecutorContext) => {
  // The sentinel survives stale in-flight state writes and is cheaper than loading the state blob.
  if (ctx.isInterrupted) return ctx.isInterrupted(ctx.operationId);
  if (!ctx.loadAgentState) return false;

  try {
    const latestState = await ctx.loadAgentState(ctx.operationId);
    return latestState?.status === 'interrupted';
  } catch (error) {
    console.error('[RuntimeExecutors] Failed to load operation state for retry guard:', error);
    return false;
  }
};

export const buildToolDiscoveryConfig = (
  operationToolSet: OperationToolSet,
  enabledToolIds: string[],
) => {
  const enabledToolSet = new Set(enabledToolIds);

  if (!enabledToolSet.has(LobeActivatorIdentifier)) return undefined;

  const availableTools = Object.entries(operationToolSet.manifestMap)
    .filter(([identifier]) => !enabledToolSet.has(identifier))
    .map(([identifier, manifest]) => ({
      description: manifest.meta?.description || '',
      identifier,
      name: manifest.meta?.title || identifier,
    }));

  if (availableTools.length === 0) return undefined;

  return { availableTools };
};
