import { planAttachmentPreviews, ToolNameResolver } from '@lobechat/context-engine';
import {
  type ChatToolPayload,
  describeLockedDevicePicker,
  type ExtendedHumanInterventionConfig,
  type HumanInterventionConfig,
  type HumanInterventionPolicy,
} from '@lobechat/types';

import { createDefaultGlobalAudits, DEFAULT_SECURITY_BLACKLIST } from '../audit';
import { InterventionChecker } from '../core';
import {
  type Agent,
  type AgentInstruction,
  type AgentInstructionCompressContext,
  type AgentRuntimeContext,
  type AgentState,
  type GeneralAgentCallingToolInstructionPayload,
  type GeneralAgentCallLLMInstructionPayload,
  type GeneralAgentCallLLMResultPayload,
  type GeneralAgentCallToolResultPayload,
  type GeneralAgentCallToolsBatchInstructionPayload,
  type GeneralAgentCompressionRequiredPayload,
  type GeneralAgentCompressionResultPayload,
  type GeneralAgentConfig,
  type HumanAbortPayload,
  type SubAgentResultPayload,
  type SubAgentsBatchResultPayload,
} from '../types';
import {
  buildEmptyArgsToolContent,
  EMPTY_ARGS_TOOL_CONTENT,
  EMPTY_ARGS_TOOL_REASON,
  partitionEmptyArgumentsCalls,
} from '../utils/emptyArgumentsCalls';
import { buildInactiveToolContent, findInactiveToolIdentifier } from '../utils/inactiveToolCalls';
import {
  selectEffectiveToolManifestMap,
  selectOperationToolSet,
  selectRunTools,
} from '../utils/operationToolSet';
import { selectSecurityBlacklist, selectUserInterventionConfig } from '../utils/stateSlots';
import { getCompressionThreshold } from '../utils/tokenCounter';
import { buildToolCallBudgetContent, TOOL_CALL_BUDGET_REASON } from '../utils/toolCallRepeatGuard';
import {
  findCurrentTurnPendingToolMessages,
  isFoldedAssistantGroup,
  pendingToolMessagesFromGroup,
} from './pendingToolMessages';

const TOOL_NOT_ALLOWED_CONTENT =
  'Tool execution blocked because the tool is not allowed in the current execution scope.';
const TOOL_NOT_ALLOWED_REASON = 'tool_not_allowed';
/**
 * Names the offending calls so the model sees what it actually emitted. The
 * name it reads back from its own turn is regenerated from the persisted
 * identifier/apiName pair, which for an unparseable name is not what it typed.
 */
const unresolvedToolContent = (names: string) =>
  `Tool call rejected: no available tool is named ${names}. Copy a name exactly as declared in the tools schema and call it again.`;

/** The remote-device picker; walled off on device-locked runs. */
const REMOTE_DEVICE_IDENTIFIER = 'lobe-remote-device';
const UNRESOLVED_TOOL_REASON = 'tool_name_unresolved';
/**
 * How many consecutive LLM turns may be answered with a rejected tool result
 * for unresolvable tool names before the operation stops retrying. The
 * feedback exists so the model can fix a garbled name; a model that keeps
 * emitting names nothing can match, turn after turn, is stuck, and ending the
 * run beats burning the step budget on it. Any resolved tool call in between
 * resets the count (see `resetUnresolvedToolFeedback`), so an isolated typo
 * late in a long, productive run never ends it.
 */
const UNRESOLVED_TOOL_FEEDBACK_LIMIT = 2;
const UNRESOLVED_TOOL_STOP_NOTE = `Stopped after ${UNRESOLVED_TOOL_FEEDBACK_LIMIT + 1} consecutive replies called tools that do not exist.`;
const PLUGIN_SCHEMA_SEPARATOR = '____';
// Leave 35% of the model window for server-side context engineering (system
// role, knowledge, memories, skills, etc.) and the model's completion. The
// initial 50% threshold still supplies the lower side of the hysteresis band.
const DEFAULT_RECOMPRESSION_THRESHOLD_RATIO = 0.65;

/** Finish reason of a force-finished run, by the limit that started the wrap-up. */
const forceFinishReason = (state: AgentState) =>
  state.forceFinishReason === 'time_limit'
    ? ('timeout' as const)
    : ('max_steps_completed' as const);

const forceFinishLimit = (state: AgentState) =>
  state.forceFinishReason === 'time_limit' ? 'its time limit' : 'max steps';

/**
 * ChatAgent - The "Brain" of the chat agent
 *
 * This agent implements a simple but powerful decision loop:
 * 1. user_input → call_llm (with optional RAG/Search preprocessing)
 * 2. llm_result → check for tool_calls and intervention requirements
 *    - Tools not requiring intervention → call_tools_batch (execute immediately)
 *    - Tools requiring intervention → request_human_approve (wait for approval)
 *    - Mixed (both types) → [call_tools_batch, request_human_approve] (execute safe ones first, then request approval)
 *    - No tool_calls → finish
 * 3. tools_batch_result → call_llm (process tool results)
 *
 */
export class GeneralChatAgent implements Agent {
  private config: GeneralAgentConfig;

  constructor(config: GeneralAgentConfig) {
    this.config = config;
  }

  private getTools(state: AgentState, fallbackTools?: any[]): any[] | undefined {
    return this.config.tools ?? selectRunTools(state) ?? fallbackTools;
  }

  private getAllowedToolNamesPayload() {
    return this.config.allowedToolNames === undefined
      ? {}
      : { allowedToolNames: this.config.allowedToolNames };
  }

  private partitionToolsByAllowList(toolsCalling: ChatToolPayload[]) {
    // An omitted allow-list preserves unrestricted behavior; an explicit empty list blocks all tools.
    if (this.config.allowedToolNames === undefined) {
      return { allowedTools: toolsCalling, blockedTools: [] };
    }

    const allowedToolNames = new Set(this.config.allowedToolNames);
    const toolNameResolver = new ToolNameResolver();
    const allowedTools: ChatToolPayload[] = [];
    const blockedTools: ChatToolPayload[] = [];

    for (const tool of toolsCalling) {
      const toolName = toolNameResolver.generate(tool.identifier, tool.apiName, tool.type);
      (allowedToolNames.has(toolName) ? allowedTools : blockedTools).push(tool);
    }

    return { allowedTools, blockedTools };
  }

  /**
   * Get intervention configuration for a specific tool call
   */
  private getToolInterventionConfig(
    toolCalling: ChatToolPayload,
    state: AgentState,
  ): ExtendedHumanInterventionConfig | undefined {
    const { identifier, apiName } = toolCalling;
    const manifest = selectEffectiveToolManifestMap(state)[identifier];

    if (!manifest) return undefined;

    // Find the specific API in the manifest
    const api = manifest.api?.find((a: any) => a.name === apiName);

    // API-level config takes precedence over tool-level config
    return api?.humanIntervention ?? manifest.humanIntervention;
  }

  private isDynamicInterventionConfig(
    config: ExtendedHumanInterventionConfig | undefined,
  ): config is {
    dynamic: { default?: HumanInterventionPolicy; policy?: HumanInterventionPolicy; type: string };
  } {
    return !!config && typeof config === 'object' && !Array.isArray(config) && 'dynamic' in config;
  }

  private resolveDynamicPolicy(
    config: ExtendedHumanInterventionConfig | undefined,
    toolArgs: Record<string, any>,
    metadata?: Record<string, any>,
  ): Promise<HumanInterventionPolicy | undefined> {
    if (!this.isDynamicInterventionConfig(config)) {
      return Promise.resolve(undefined);
    }

    const { dynamic } = config;
    const resolver = this.config.dynamicInterventionAudits?.[dynamic.type];

    if (!resolver) return Promise.resolve(dynamic.default ?? 'never');

    return Promise.resolve(resolver(toolArgs, metadata)).then((shouldIntervene) =>
      shouldIntervene ? (dynamic.policy ?? 'always') : (dynamic.default ?? 'never'),
    );
  }

  /**
   * Check if tool calls need human intervention
   * Combines user's global config with tool's own config
   * Returns [toolsNeedingIntervention, toolsToExecute]
   */
  private async checkInterventionNeeded(
    toolsCalling: ChatToolPayload[],
    state: AgentState,
  ): Promise<[ChatToolPayload[], ChatToolPayload[]]> {
    const toolsNeedingIntervention: ChatToolPayload[] = [];
    const toolsToExecute: ChatToolPayload[] = [];

    // Get security blacklist for resolver metadata
    const securityBlacklist = selectSecurityBlacklist(state) ?? DEFAULT_SECURITY_BLACKLIST;

    // Resolvers see one flat record: the run ledger plus the facts they audit
    // against — the security blacklist and the plan's working directory (the
    // path-scope audit fences file paths to it).
    const resolverMetadata = {
      ...state.metadata,
      enabledToolIds: [
        ...(selectOperationToolSet(state).enabledToolIds ?? []),
        ...(state.activatedStepTools ?? []).map((activation) => activation.id),
      ],
      securityBlacklist,
      workingDirectory: state.plan?.workingDirectory,
    };

    // Get user config (default to 'manual' mode)
    const userConfig = selectUserInterventionConfig(state) || { approvalMode: 'manual' };
    const { approvalMode, allowList = [] } = userConfig;

    // Global audits: default to security blacklist audit if not provided
    const globalResolvers = this.config.globalInterventionAudits ?? createDefaultGlobalAudits();

    for (const toolCalling of toolsCalling) {
      const { identifier, apiName } = toolCalling;
      const toolKey = `${identifier}/${apiName}`;

      // Parse arguments for intervention checking
      let toolArgs: Record<string, any> = {};
      try {
        toolArgs = JSON.parse(toolCalling.arguments || '{}');
      } catch {
        // Invalid JSON, treat as empty args
      }

      // Phase 1: Run global resolvers (e.g., security blacklist)
      let globalPolicy: HumanInterventionPolicy | undefined;

      // Evaluate every audit and retain the strictest match. Security does not
      // depend on registration order: a preceding `required` match must never
      // hide a later non-bypassable `always` match.
      const policyRank: Record<HumanInterventionPolicy, number> = {
        always: 2,
        never: 0,
        required: 1,
      };
      for (const globalResolver of globalResolvers) {
        if (await globalResolver.resolver(toolArgs, resolverMetadata)) {
          const matchedPolicy = globalResolver.policy ?? 'always';
          if (!globalPolicy || policyRank[matchedPolicy] > policyRank[globalPolicy]) {
            globalPolicy = matchedPolicy;
          }
        }
      }

      // Global `always` is non-bypassable in every interactive mode (headless
      // is converted to a blocked tool result by the runner).
      if (globalPolicy === 'always') {
        toolsNeedingIntervention.push(toolCalling);
        continue;
      }

      // Phase 2.5: Get manifest for later use
      const manifest = selectEffectiveToolManifestMap(state)[identifier];

      // Phase 3: Per-tool dynamic resolver
      const config = this.getToolInterventionConfig(toolCalling, state);
      const isDynamicConfig = this.isDynamicInterventionConfig(config);
      const dynamicPolicy = await this.resolveDynamicPolicy(config, toolArgs, resolverMetadata);
      const staticConfig = isDynamicConfig
        ? undefined
        : (config as HumanInterventionConfig | undefined);
      const staticPolicy = InterventionChecker.shouldIntervene({
        config: staticConfig,
        // Global audits already performed the security pass above. Passing an
        // explicit empty list reuses the canonical rule matcher without
        // re-running the default blacklist or maintaining a divergent matcher.
        securityBlacklist: [],
        toolArgs,
      });

      if (dynamicPolicy !== undefined) {
        if (dynamicPolicy === 'always') {
          toolsNeedingIntervention.push(toolCalling);
          continue;
        }
      } else if (staticPolicy === 'always') {
        toolsNeedingIntervention.push(toolCalling);
        continue;
      }

      // auto-run/headless bypass `required` policies, but never `always`
      // (already handled above).
      if (approvalMode === 'headless' || approvalMode === 'auto-run') {
        toolsToExecute.push(toolCalling);
        continue;
      }

      // A global `required` audit is stronger than a per-tool dynamic `never`.
      // It remains mandatory in manual/allow-list modes; previously the early
      // dynamic branch could silently execute the audited call.
      if (globalPolicy === 'required') {
        toolsNeedingIntervention.push(toolCalling);
        continue;
      }

      if (dynamicPolicy !== undefined) {
        if (dynamicPolicy === 'never') toolsToExecute.push(toolCalling);
        else if (allowList.includes(toolKey)) toolsToExecute.push(toolCalling);
        else toolsNeedingIntervention.push(toolCalling);
        continue;
      }

      // Phase 5.5: Unknown tool guard — require intervention for tools not in manifest
      // Only applies to manual/allow-list modes; auto-run users accept the risk
      if (!manifest) {
        console.warn(
          `[InterventionGuard] Unknown tool "${identifier}/${apiName}" not found in effective toolManifestMap (keys: ${Object.keys(selectEffectiveToolManifestMap(state)).join(', ')}), requiring intervention`,
        );
        toolsNeedingIntervention.push(toolCalling);
        continue;
      }

      // Phase 6: User config is 'allow-list', check if tool is in whitelist
      if (approvalMode === 'allow-list') {
        if (allowList.includes(toolKey)) {
          toolsToExecute.push(toolCalling);
        } else {
          toolsNeedingIntervention.push(toolCalling);
        }
        continue;
      }

      // Phase 7: User config is 'manual' (default), use tool's own config —
      // except for tools the user approved with "don't ask again for similar
      // actions", which joined the allow-list. Calls that must always ask
      // never reach here (handled above).
      if (staticPolicy === 'never' || allowList.includes(toolKey)) {
        toolsToExecute.push(toolCalling);
      } else {
        toolsNeedingIntervention.push(toolCalling);
      }
    }

    return [toolsNeedingIntervention, toolsToExecute];
  }

  /**
   * Extract abort information from current context and state
   * Returns the necessary data to handle abort scenario
   */
  private extractAbortInfo(context: AgentRuntimeContext, state: AgentState) {
    let hasToolsCalling = false;
    let toolsCalling: ChatToolPayload[] = [];
    let parentMessageId = '';
    /**
     * `tool_call_id → existing tool message id` for pending rows the approval
     * pause already wrote. Carried to `resolve_aborted_tools` so it settles
     * those rows instead of inserting duplicates beside them.
     */
    let existingToolMessageIds: Record<string, string> | undefined;

    // Extract abort info based on current phase
    switch (context.phase) {
      case 'llm_result': {
        const payload = context.payload as GeneralAgentCallLLMResultPayload;
        hasToolsCalling = payload.hasToolsCalling || false;
        toolsCalling = payload.toolsCalling || [];
        parentMessageId = payload.parentMessageId;
        break;
      }
      case 'human_abort': {
        // When user cancels during LLM streaming, we enter human_abort phase
        // The payload contains tool calls info if LLM had started returning them
        const payload = context.payload as any;
        hasToolsCalling = payload.hasToolsCalling || false;
        toolsCalling = payload.toolsCalling || [];
        parentMessageId = payload.parentMessageId;
        break;
      }
      case 'tool_result':
      case 'tools_batch_result': {
        const payload = context.payload as GeneralAgentCallToolResultPayload;
        parentMessageId = payload.parentMessageId;
        // Check if there are pending tool messages. Deliberately UN-scoped
        // (unlike the loop guard): an abort must cancel every pending row it
        // can see, including one whose owning assistant isn't in this state
        // snapshot — leaving it pending strands it forever.
        const pendingToolMessages = this.collectPendingToolMessages(state);
        if (pendingToolMessages.length > 0) {
          hasToolsCalling = true;
          toolsCalling = pendingToolMessages.map((m: any) => m.plugin).filter(Boolean);
          existingToolMessageIds = Object.fromEntries(
            pendingToolMessages
              .filter((m: any) => m.plugin?.id && m.id)
              .map((m: any) => [m.plugin.id, m.id]),
          );
        }
        break;
      }
    }

    return { existingToolMessageIds, hasToolsCalling, parentMessageId, toolsCalling };
  }

  /** See {@link findCurrentTurnPendingToolMessages}. */
  private getCurrentTurnPendingToolMessages(state: AgentState): any[] {
    return findCurrentTurnPendingToolMessages(state.messages);
  }

  /**
   * Build the partial-decision parking instruction from authoritative message
   * rows. The plain tool payload intentionally omits renderer-only intervention
   * fields, so correlation travels beside it as a server-only supersession
   * descriptor. A partially stamped or cross-batch set fails closed instead of
   * creating a second independently actionable Review.
   */
  private buildPendingApprovalRepark(pendingToolMessages: any[]): AgentInstruction {
    const parentIds = new Set(
      pendingToolMessages
        .map((message) => message.parentId)
        .filter((parentId): parentId is string => typeof parentId === 'string' && !!parentId),
    );
    if (parentIds.size !== 1) {
      throw new Error('Cannot re-park interventions without one authoritative assistant owner');
    }

    const pendingTools = pendingToolMessages
      .map((message: any) => message.plugin)
      .filter(Boolean) as ChatToolPayload[];
    const previousIdentities = pendingToolMessages.map((message: any) => ({
      batchId: message.pluginIntervention?.batchId,
      operationId: message.pluginIntervention?.operationId,
      toolCallId: message.tool_call_id ?? message.plugin?.id,
    }));
    const hasDurableIdentity = previousIdentities.some(
      ({ batchId, operationId }) => batchId || operationId,
    );
    let supersedes: Extract<AgentInstruction, { type: 'request_human_approve' }>['supersedes'];
    if (hasDurableIdentity) {
      const first = previousIdentities[0];
      if (
        typeof first.batchId !== 'string' ||
        !first.batchId ||
        typeof first.operationId !== 'string' ||
        !first.operationId ||
        previousIdentities.some(
          (identity) =>
            identity.batchId !== first.batchId ||
            identity.operationId !== first.operationId ||
            typeof identity.toolCallId !== 'string' ||
            !identity.toolCallId,
        )
      ) {
        throw new Error('Cannot re-park a partial or mixed durable intervention batch');
      }
      supersedes = {
        batchId: first.batchId,
        operationId: first.operationId,
        toolCallIds: previousIdentities.map(({ toolCallId }) => toolCallId as string),
      };
    }

    return {
      parentMessageId: [...parentIds][0],
      pendingToolsCalling: pendingTools,
      reason: 'Some tools still pending approval',
      skipCreateToolMessage: true,
      ...(supersedes && { supersedes }),
      type: 'request_human_approve',
    };
  }

  /**
   * Every pending tool message visible in `state.messages`, across BOTH shapes
   * and WITHOUT turn scoping.
   *
   * Used by the abort path, whose contract is the inverse of the loop guard's:
   * the guard must ignore stale rows so they can't park the loop forever, while
   * an abort must resolve every pending row it can reach — including one whose
   * owning assistant is absent from this snapshot — or that row stays `pending`
   * with no runtime left to settle it.
   */
  private collectPendingToolMessages(state: AgentState): any[] {
    const messages = (state.messages ?? []) as any[];

    return messages.flatMap((m: any) => {
      if (this.isFoldedAssistantGroup(m)) return this.pendingToolMessagesFromGroup(m);
      if (m.role === 'tool' && m.pluginIntervention?.status === 'pending') return [m];
      return [];
    });
  }

  private isFoldedAssistantGroup(message: any): boolean {
    return isFoldedAssistantGroup(message);
  }

  private pendingToolMessagesFromGroup(group: any): any[] {
    return pendingToolMessagesFromGroup(group);
  }

  /**
   * Find existing compression summary from messages
   * Looks for MessageGroup with type 'compression' and extracts its content
   */
  private findExistingSummary(messages: any[]): string | undefined {
    const compressedGroupSummaries = messages
      .filter(
        (message) =>
          (message.role === 'compressedGroup' || message.messageGroupType === 'compression') &&
          message.content,
      )
      .map((message) => message.content as string);

    if (compressedGroupSummaries.length > 0) return compressedGroupSummaries.join('\n\n');

    // Keep compatibility with the legacy system-message summary representation.
    for (let index = messages.length - 1; index >= 0; index--) {
      const msg = messages[index];
      if (msg.role === 'system' && msg.metadata?.compressionSummary) {
        return msg.content;
      }
    }
    return undefined;
  }

  /**
   * Use hysteresis after the first compression. A freshly compressed context can
   * sit just below the ordinary threshold; applying the same threshold again
   * makes one small tool result trigger another compression before the model can
   * act on it. Keep the initial threshold conservative, then allow the compressed
   * context to grow to a higher watermark before compressing it again.
   */
  private getCompressionThresholdRatio(messages: any[]): number | undefined {
    const initialRatio = this.config.compressionConfig?.thresholdRatio;
    if (!this.findExistingSummary(messages)) return initialRatio;

    const configuredRecompressionRatio = this.config.compressionConfig?.recompressionThresholdRatio;
    if (configuredRecompressionRatio !== undefined) return configuredRecompressionRatio;

    return Math.max(initialRatio ?? 0, DEFAULT_RECOMPRESSION_THRESHOLD_RATIO);
  }

  /**
   * Plan which older attachments should be sent as previews + file ids so
   * attachment text fits under the compression threshold before context
   * engineering runs.
   */
  private planAttachmentPreviewsForBudget(
    messages: any[],
    tools: any[] | undefined,
    state: AgentState,
  ): string[] {
    const threshold = getCompressionThreshold({
      maxWindowToken: this.config.compressionConfig?.maxWindowToken,
      thresholdRatio: this.getCompressionThresholdRatio(messages),
    });
    const { previewFileIds } = planAttachmentPreviews({
      messages,
      threshold,
      tools: state.forceFinish ? undefined : tools,
    });
    return [...previewFileIds];
  }

  private withAttachmentPreviews<T extends object>(
    payload: T,
    attachmentPreviewFileIds: string[],
  ): T {
    return attachmentPreviewFileIds.length > 0 ? { ...payload, attachmentPreviewFileIds } : payload;
  }

  private getCompressionBudgetPayload(messages: any[]) {
    if (this.config.compressionConfig?.enabled === false) {
      return undefined;
    }

    const existingSummary = this.findExistingSummary(messages);
    const thresholdRatio = this.getCompressionThresholdRatio(messages);

    return {
      ...(existingSummary !== undefined && { existingSummary }),
      ...(this.config.compressionConfig?.maxWindowToken !== undefined && {
        maxWindowToken: this.config.compressionConfig.maxWindowToken,
      }),
      ...(thresholdRatio !== undefined && { thresholdRatio }),
    };
  }

  /**
   * Proceed to the next LLM call, forwarding the compression budget so
   * `call_llm` evaluates compression against the post-Context-Engine payload.
   */
  private toLLMCall(
    payload: GeneralAgentCallLLMInstructionPayload,
    state: AgentState,
  ): AgentInstruction {
    const payloadWithAllowedToolNames = {
      ...payload,
      // A resume-seeded placeholder (tool-first resume, client-wait resume) is
      // filled by the first LLM turn whichever phase plans it.
      ...(!payload.assistantMessageId &&
        state.pendingAssistantMessageId && { assistantMessageId: state.pendingAssistantMessageId }),
      ...this.getAllowedToolNamesPayload(),
    };
    const messages = payloadWithAllowedToolNames.messages;
    const attachmentPreviewFileIds = this.planAttachmentPreviewsForBudget(
      messages,
      payloadWithAllowedToolNames.tools,
      state,
    );
    const compressionBudget = this.getCompressionBudgetPayload(messages);

    return {
      payload: this.withAttachmentPreviews(
        {
          ...payloadWithAllowedToolNames,
          ...(compressionBudget && { compressionBudget }),
        },
        attachmentPreviewFileIds,
      ),
      type: 'call_llm',
    };
  }

  /**
   * Handle abort scenario - unified abort handling logic
   */
  private handleAbort(
    context: AgentRuntimeContext,
    state: AgentState,
  ): AgentInstruction | AgentInstruction[] {
    const { existingToolMessageIds, hasToolsCalling, parentMessageId, toolsCalling } =
      this.extractAbortInfo(context, state);

    // If there are pending tool calls, resolve them
    if (hasToolsCalling && toolsCalling.length > 0) {
      return {
        payload: { existingToolMessageIds, parentMessageId, toolsCalling },
        type: 'resolve_aborted_tools',
      };
    }

    // No tools to resolve, directly finish
    return {
      reason: 'user_requested',
      reasonDetail: 'Operation cancelled by user',
      type: 'finish',
    };
  }

  async runner(
    context: AgentRuntimeContext,
    state: AgentState,
  ): Promise<AgentInstruction | AgentInstruction[]> {
    // Unified abort check: if operation is interrupted, handle abort scenario
    // This check is placed before phase handling to ensure consistent abort behavior
    if (state.status === 'interrupted') {
      return this.handleAbort(context, state);
    }

    switch (context.phase) {
      case 'init':
      case 'user_input': {
        // Plan attachment previews ahead of context engineering, and forward
        // the compression budget so `call_llm` decides compression on the final
        // assembled payload rather than raw stored messages.
        const basePayload = context.payload as any;
        const tools = this.getTools(state, basePayload?.tools);
        const attachmentPreviewFileIds = this.planAttachmentPreviewsForBudget(
          state.messages,
          tools,
          state,
        );
        const compressionBudget = this.getCompressionBudgetPayload(state.messages);

        return {
          payload: this.withAttachmentPreviews(
            {
              ...basePayload,
              ...this.getAllowedToolNamesPayload(),
              ...(compressionBudget && { compressionBudget }),
              messages: state.messages,
              tools,
            } as GeneralAgentCallLLMInstructionPayload,
            attachmentPreviewFileIds,
          ),
          type: 'call_llm',
        };
      }

      case 'llm_result': {
        // LLM response received, check if it contains tool calls
        const { hasToolsCalling, overBudgetToolCalls, toolsCalling, parentMessageId, result } =
          context.payload as GeneralAgentCallLLMResultPayload;

        if (hasToolsCalling && toolsCalling && toolsCalling.length > 0) {
          // Reject argument-loss calls before they reach the executor: a
          // parallel batch that lost its arguments would otherwise burn one
          // schema-validation error per call with no hint at the real cause
          // (see EMPTY_ARGS_TOOL_CONTENT). Executable calls in the same batch
          // still run, and the feedback rides the resolve_blocked_tools path
          // so the model sees one rejected tool row per lost call.
          const { emptyArgsCalls, executableCalls } = partitionEmptyArgumentsCalls(
            toolsCalling,
            state,
          );

          const instructions: AgentInstruction[] = [];

          if (emptyArgsCalls.length > 0) {
            instructions.push({
              payload: {
                blockedContent: EMPTY_ARGS_TOOL_CONTENT,
                blockedContentByCallId: Object.fromEntries(
                  emptyArgsCalls.map((call) => [call.id, buildEmptyArgsToolContent(call)]),
                ),
                blockedReason: EMPTY_ARGS_TOOL_REASON,
                parentMessageId,
                toolsCalling: emptyArgsCalls,
              },
              type: 'resolve_blocked_tools',
            } satisfies AgentInstruction);
          }

          // Calls past their API's `maxCallsPerOperation` get a rejected row
          // that tells the model to answer with what it has; the rest of the
          // batch still runs. The finalizer counted the turn and stops the run
          // if the model keeps asking anyway (see `updateToolCallBudget`).
          const budgetLimitByCallId = new Map(
            (overBudgetToolCalls ?? []).map(({ id, limit }) => [id, limit]),
          );
          const overBudgetCalls = executableCalls.filter((call) =>
            budgetLimitByCallId.has(call.id),
          );
          const withinBudgetCalls = executableCalls.filter(
            (call) => !budgetLimitByCallId.has(call.id),
          );

          if (overBudgetCalls.length > 0) {
            instructions.push({
              payload: {
                blockedContentByCallId: Object.fromEntries(
                  overBudgetCalls.map((call) => [
                    call.id,
                    buildToolCallBudgetContent(call, budgetLimitByCallId.get(call.id)!),
                  ]),
                ),
                blockedReason: TOOL_CALL_BUDGET_REASON,
                parentMessageId,
                toolsCalling: overBudgetCalls,
              },
              type: 'resolve_blocked_tools',
            } satisfies AgentInstruction);
          }

          if (withinBudgetCalls.length === 0) return instructions;

          const { allowedTools, blockedTools } = this.partitionToolsByAllowList(withinBudgetCalls);
          // Check which tools need human intervention
          const [toolsNeedingIntervention, toolsToExecute] = await this.checkInterventionNeeded(
            allowedTools,
            state,
          );

          // Execute tools that don't need intervention first
          // These will run immediately before any approval requests
          if (toolsToExecute.length > 0) {
            if (toolsToExecute.length > 1) {
              instructions.push({
                payload: {
                  parentMessageId,
                  toolsCalling: toolsToExecute,
                } as GeneralAgentCallToolsBatchInstructionPayload,
                type: 'call_tools_batch',
              });
            } else {
              instructions.push({
                payload: {
                  parentMessageId,
                  toolCalling: toolsToExecute[0],
                } as GeneralAgentCallingToolInstructionPayload,
                type: 'call_tool',
              });
            }
          }

          // Resolve denied tools before an approval request parks the runtime.
          if (blockedTools.length > 0) {
            instructions.push({
              payload: {
                blockedContent: TOOL_NOT_ALLOWED_CONTENT,
                blockedReason: TOOL_NOT_ALLOWED_REASON,
                parentMessageId,
                toolsCalling: blockedTools,
              },
              type: 'resolve_blocked_tools',
            } satisfies AgentInstruction);
          }

          if (toolsNeedingIntervention.length > 0) {
            const intervention = selectUserInterventionConfig(state);
            if (intervention?.approvalMode === 'headless' || intervention?.unattended) {
              instructions.push({
                payload: {
                  blockedContent:
                    'This run cannot wait for user interaction. Continue in a user-facing conversation to answer questions or approve tools.',
                  blockedReason: 'human_intervention_unavailable',
                  parentMessageId,
                  toolsCalling: toolsNeedingIntervention,
                },
                type: 'resolve_blocked_tools',
              } satisfies AgentInstruction);
            } else {
              instructions.push({
                // Same `parentMessageId` the sibling call_tool / call_tools_batch
                // instructions carry: the assistant message this llm_result just
                // produced. Naming the owner explicitly keeps it resolvable
                // across a step boundary — after rehydration that assistant
                // comes back as an `assistantGroup`, which the executor's
                // role-only fallback scan skips (see `executors/humanApprove.ts`).
                parentMessageId,
                pendingToolsCalling: toolsNeedingIntervention,
                reason: 'human_intervention_required',
                type: 'request_human_approve',
              });
            }
          }

          return instructions;
        }

        // The model asked for tools but not one name resolved — it garbled the
        // `____` separator beyond repair, or named a tool that was never
        // offered. Finishing here would write an empty assistant message and
        // mark the operation `done` while the requested work never ran, which
        // reads as a conversation that just stopped mid-task. Hand the model a
        // rejected tool result instead so it can retry with a real name.
        const rawToolCalls = result?.tool_calls ?? [];
        if (rawToolCalls.length > 0) {
          const namedToolCalls = rawToolCalls.filter((toolCall) => !!toolCall.function?.name);
          const unresolvedNames = namedToolCalls
            .map((toolCall) => toolCall.function.name)
            .join(', ');
          const overFeedbackLimit =
            (state.unresolvedToolFeedbackRounds ?? 0) >= UNRESOLVED_TOOL_FEEDBACK_LIMIT;

          // Past max steps the LLM payload carries no tools at all, so a tool
          // call here is the model ignoring that. The run is already over
          // budget — end it rather than spending more steps on a retry, and
          // keep the names for the dashboards.
          if (state.forceFinish) {
            return {
              reason: forceFinishReason(state),
              reasonDetail: `LLM returned ${rawToolCalls.length} unresolvable tool_calls after ${forceFinishLimit(state)}: ${unresolvedNames || 'unnamed'}`,
              type: 'finish',
            };
          }

          // Nothing addressable to reject (nameless calls): fail the operation
          // so it surfaces as an error instead of a silent `done`.
          if (namedToolCalls.length === 0) {
            throw new Error(
              `LLM returned ${rawToolCalls.length} unresolvable tool_calls: ${unresolvedNames || 'unnamed'}`,
            );
          }

          // A picker call on a locked run is not a typo: the tool was withheld on
          // purpose, and "copy the name exactly" sends the model into a retry
          // loop that ends the operation. Say why and who can switch instead;
          // any other unresolved name in the batch keeps the typo feedback.
          const lockedPickerNote = state.plan?.execution
            ? describeLockedDevicePicker(state.plan.execution)
            : undefined;
          const isPickerCall = (name: string) =>
            name.split(PLUGIN_SCHEMA_SEPARATOR)[0] === REMOTE_DEVICE_IDENTIFIER;
          const allNames = namedToolCalls.map((toolCall) => toolCall.function.name);
          const pickerNames = lockedPickerNote ? allNames.filter(isPickerCall) : [];
          const manifestMap = selectEffectiveToolManifestMap(state);
          const offeredToolNames = new Set<string>(
            (this.getTools(state) ?? [])
              .map((tool: { function?: { name?: string } }) => tool?.function?.name)
              .filter((toolName): toolName is string => !!toolName),
          );
          const activatedToolIds = new Set(
            (state.activatedStepTools ?? []).map((activation) => activation.id),
          );
          const inactive = allNames
            .filter((name) => !pickerNames.includes(name))
            .map((name) => ({
              identifier: findInactiveToolIdentifier(
                name,
                manifestMap,
                offeredToolNames,
                activatedToolIds,
              ),
              name,
            }))
            .filter((call): call is { identifier: string; name: string } => !!call.identifier);
          const inactiveNames = inactive.map((call) => call.name);
          const otherNames = allNames.filter(
            (name) => !pickerNames.includes(name) && !inactiveNames.includes(name),
          );
          const blockedContent = [
            pickerNames.length > 0 &&
              `Tool call rejected: ${pickerNames.join(', ')} is not available in this run. ${lockedPickerNote}`,
            inactive.length > 0 &&
              buildInactiveToolContent(
                inactiveNames,
                inactive.map((call) => call.identifier),
              ),
            otherNames.length > 0 && unresolvedToolContent(otherNames.join(', ')),
          ]
            .filter(Boolean)
            .join('\n\n');

          const rejection = {
            payload: {
              blockedContent: overFeedbackLimit
                ? `${blockedContent}\n\n${UNRESOLVED_TOOL_STOP_NOTE}`
                : blockedContent,
              blockedReason: UNRESOLVED_TOOL_REASON,
              // A rejected tool card shows only its reason code, so the stop
              // note goes on the reply itself, the way the repeat-limit stop
              // reports itself (see `callLlmFinalizer`).
              ...(overFeedbackLimit && { parentNote: UNRESOLVED_TOOL_STOP_NOTE }),
              parentMessageId,
              unresolvedToolNames: true,
              toolsCalling: namedToolCalls.map((toolCall): ChatToolPayload => {
                const [identifier, apiName] = toolCall.function.name.split(PLUGIN_SCHEMA_SEPARATOR);

                return {
                  apiName: apiName ?? identifier,
                  arguments: toolCall.function.arguments,
                  id: toolCall.id,
                  identifier,
                  // A garbled name does not mean a garbled signature: Gemini
                  // 3.x still requires `thoughtSignature` to come back on the
                  // next turn or it 400s, which would kill the retry this
                  // rejection exists to enable.
                  thoughtSignature: toolCall.thoughtSignature,
                  type: 'builtin',
                };
              }),
            },
            type: 'resolve_blocked_tools',
          } satisfies AgentInstruction;

          if (!overFeedbackLimit) return rejection;

          // The model has been told on each of the previous consecutive turns
          // and still names nothing that exists. Stop retrying, but end the
          // run as `done`, not as an error: the work earlier steps produced
          // stays, the rejected rows still answer this turn's calls (so the
          // history stays well-formed for the next operation), and the reason
          // says why the run stopped.
          return [
            rejection,
            {
              reason: UNRESOLVED_TOOL_REASON,
              reasonDetail: `LLM returned ${rawToolCalls.length} unresolvable tool_calls after ${UNRESOLVED_TOOL_FEEDBACK_LIMIT} consecutive rejected rounds: ${unresolvedNames}`,
              type: 'finish',
            },
          ];
        }

        // No tool calls, conversation is complete
        return {
          reason: state.forceFinish ? forceFinishReason(state) : 'completed',
          reasonDetail: state.forceFinish
            ? `Force finish: LLM produced final text response after ${forceFinishLimit(state)}`
            : 'LLM response completed without tool calls',
          type: 'finish',
        };
      }

      case 'tool_result': {
        const { parentMessageId } = context.payload as GeneralAgentCallToolResultPayload;

        // Scope pending check to the current assistant turn so stale
        // `pending` rows from prior turns can never block the loop.
        const pendingToolMessages = this.getCurrentTurnPendingToolMessages(state);

        // If there are pending tools, wait for human approval
        if (pendingToolMessages.length > 0) {
          return this.buildPendingApprovalRepark(pendingToolMessages);
        }

        if (context.stepContext?.hasQueuedMessages) {
          return { reason: 'queued_message_interrupt', type: 'finish' };
        }

        // No pending tools, continue to call LLM with tool results.
        // When this operation resumed by executing a tool first (e.g. the tools
        // activator), reuse the placeholder seeded for that resume so this turn
        // fills it instead of orphaning it (undefined for normal turns).
        return this.toLLMCall(
          {
            assistantMessageId: state.pendingAssistantMessageId,
            messages: state.messages,
            model: this.config.modelRuntimeConfig?.model,
            parentMessageId,
            provider: this.config.modelRuntimeConfig?.provider,
            tools: this.getTools(state),
          } as GeneralAgentCallLLMInstructionPayload,
          state,
        );
      }

      case 'tools_batch_result': {
        const { parentMessageId } = context.payload as GeneralAgentCallToolResultPayload;

        // Scope pending check to the current assistant turn so stale
        // `pending` rows from prior turns can never block the loop.
        const pendingToolMessages = this.getCurrentTurnPendingToolMessages(state);

        // If there are pending tools, wait for human approval
        if (pendingToolMessages.length > 0) {
          return this.buildPendingApprovalRepark(pendingToolMessages);
        }

        // If there are queued user messages, finish early so the queue
        // can be processed as a new operation with full context
        if (context.stepContext?.hasQueuedMessages) {
          return { reason: 'queued_message_interrupt', type: 'finish' };
        }

        // No pending tools, continue to call LLM with tool results.
        // When this operation resumed by executing a tool first (e.g. the tools
        // activator), reuse the placeholder seeded for that resume so this turn
        // fills it instead of orphaning it (undefined for normal turns).
        return this.toLLMCall(
          {
            assistantMessageId: state.pendingAssistantMessageId,
            messages: state.messages,
            model: this.config.modelRuntimeConfig?.model,
            parentMessageId,
            provider: this.config.modelRuntimeConfig?.provider,
            tools: this.getTools(state),
          } as GeneralAgentCallLLMInstructionPayload,
          state,
        );
      }

      case 'sub_agent_result': {
        // Single sub-agent completed, continue to call LLM with result
        const { parentMessageId } = context.payload as SubAgentResultPayload;

        // Same decision point as the batch variant: hand the turn back for
        // queued user messages instead of another model call first.
        if (context.stepContext?.hasQueuedMessages) {
          return { reason: 'queued_message_interrupt', type: 'finish' };
        }

        // Continue to call LLM with the latest state after the sub-agent run.
        return this.toLLMCall(
          {
            messages: state.messages,
            model: this.config.modelRuntimeConfig?.model,
            parentMessageId,
            provider: this.config.modelRuntimeConfig?.provider,
            tools: this.getTools(state),
          } as GeneralAgentCallLLMInstructionPayload,
          state,
        );
      }

      case 'sub_agents_batch_result': {
        // Sub-agents batch completed, continue to call LLM with results
        const { parentMessageId } = context.payload as SubAgentsBatchResultPayload;

        if (context.stepContext?.hasQueuedMessages) {
          return { reason: 'queued_message_interrupt', type: 'finish' };
        }

        // Inject a virtual user message to force the model to summarize or continue.
        // This fixes an issue where some models (e.g., Kimi K2) return empty content
        // when the last message is a sub-agent result, thinking the task is already done.
        const messagesWithPrompt = [
          ...state.messages,
          {
            content:
              'All tasks above have been completed. Please summarize the results or continue with your response following user query language.',
            role: 'user' as const,
          },
        ];

        // Continue to call LLM with the latest state after the sub-agent runs.
        return this.toLLMCall(
          {
            messages: messagesWithPrompt,
            model: this.config.modelRuntimeConfig?.model,
            parentMessageId,
            provider: this.config.modelRuntimeConfig?.provider,
            tools: this.getTools(state),
          } as GeneralAgentCallLLMInstructionPayload,
          state,
        );
      }

      case 'compression_required': {
        const compressionRequiredPayload =
          context.payload as GeneralAgentCompressionRequiredPayload;

        return {
          payload: {
            currentTokenCount: compressionRequiredPayload.currentTokenCount,
            existingSummary:
              compressionRequiredPayload.existingSummary ??
              this.findExistingSummary(compressionRequiredPayload.messages),
            messages: compressionRequiredPayload.messages,
          },
          type: 'compress_context',
        } as AgentInstructionCompressContext;
      }

      case 'compression_result': {
        // Context compression completed, continue to call LLM
        const compressionPayload = context.payload as GeneralAgentCompressionResultPayload;
        const tools = this.getTools(state);

        // A tool-first resume seeds an assistant placeholder that the first
        // post-tool LLM turn must fill. When that turn is large enough to
        // compress first, the compress_context step (not a call_llm) leaves the
        // seed unconsumed, so it reaches here still set — reuse it instead of
        // forcing a new message, otherwise the placeholder is orphaned for
        // exactly the high-context cases that trigger compression.
        //
        // If compression was skipped (no messages to compress), just call LLM.
        // Otherwise, messages have been updated with compressed content, and a
        // normal turn forces a fresh assistant message.
        const seededAssistantMessageId = state.pendingAssistantMessageId;
        const messages = compressionPayload.compressedMessages ?? state.messages;
        // The kept latest user message can still carry more attachment text than
        // the compressed context has room for.
        const attachmentPreviewFileIds = this.planAttachmentPreviewsForBudget(
          messages,
          tools,
          state,
        );

        return {
          payload: this.withAttachmentPreviews(
            {
              ...(seededAssistantMessageId
                ? { assistantMessageId: seededAssistantMessageId }
                : // Force create new assistant message after compression
                  { createAssistantMessage: true }),
              messages,
              model: this.config.modelRuntimeConfig?.model,
              parentMessageId: compressionPayload.parentMessageId,
              provider: this.config.modelRuntimeConfig?.provider,
              tools,
              ...this.getAllowedToolNamesPayload(),
            } as GeneralAgentCallLLMInstructionPayload,
            attachmentPreviewFileIds,
          ),
          type: 'call_llm',
        };
      }

      case 'human_abort': {
        // User aborted the operation
        const { hasToolsCalling, parentMessageId, toolsCalling, reason } =
          context.payload as HumanAbortPayload;

        // If there are pending tool calls, resolve them. No
        // `existingToolMessageIds` here on purpose: this phase is an abort
        // DURING llm streaming, where the calls came off the stream and no tool
        // row has been written yet — the executor must insert.
        if (hasToolsCalling && toolsCalling && toolsCalling.length > 0) {
          return {
            payload: { parentMessageId, toolsCalling },
            type: 'resolve_aborted_tools',
          };
        }

        // No tools to resolve, directly finish
        return { reason: 'user_requested', reasonDetail: reason, type: 'finish' };
      }

      case 'error': {
        // Error occurred, finish execution
        const { error } = context.payload as { error: any };
        return {
          reason: 'error_recovery',
          reasonDetail: error?.message || 'Unknown error occurred',
          type: 'finish',
        };
      }

      default: {
        // Unknown phase, finish execution
        return {
          reason: 'agent_decision',
          reasonDetail: `Unknown phase: ${context.phase}`,
          type: 'finish',
        };
      }
    }
  }
}
