import { formatPatch, structuredPatch } from 'diff';

import type { InterventionAnswer } from '../../../askUser';
import type { HeteroErrorKind } from '../../../errors/specs';
import { imagePlaceholder } from '../../../imageEcho';
import type {
  HeterogeneousAgentEvent,
  HeterogeneousTerminalErrorData,
  StepCompleteData,
  StreamStartData,
  ToolCallPayload,
  ToolResultData,
  ToolStateChunkData,
  UsageData,
} from '../../../types';
import { CODEX_COMMAND_OUTPUT_MAX_LENGTH, truncateCodexCommandOutput } from '../commandOutput';
import { isCodexCapacityError } from '../errors';
import { CODEX_PROPOSED_PLAN_API_NAME, type CodexProposedPlanState } from '../planMode';
import { toTurnUsageFromCumulative } from '../usage';
import type {
  AgentMessageDeltaNotification,
  CodexErrorInfo,
  CommandExecutionOutputDeltaNotification,
  ErrorNotification,
  FileChangePatchUpdatedNotification,
  FileUpdateChange,
  ItemCompletedNotification,
  ItemStartedNotification,
  McpToolCallProgressNotification,
  ReasoningSummaryTextDeltaNotification,
  ReasoningTextDeltaNotification,
  ThreadItem,
  ThreadTokenUsageUpdatedNotification,
  TokenUsageBreakdown,
  TurnCompletedNotification,
  TurnError,
  TurnPlanUpdatedNotification,
  TurnStartedNotification,
} from './protocol';
import type { PlanDeltaNotification } from './protocol/experimental/v2/PlanDeltaNotification';

const CODEX_IDENTIFIER = 'codex';

type CommandItem = Extract<ThreadItem, { type: 'commandExecution' }>;
type AgentMessageItem = Extract<ThreadItem, { type: 'agentMessage' }>;
type ReasoningItem = Extract<ThreadItem, { type: 'reasoning' }>;
type FileChangeItem = Extract<ThreadItem, { type: 'fileChange' }>;
type McpToolItem = Extract<ThreadItem, { type: 'mcpToolCall' }>;
type DynamicToolItem = Extract<ThreadItem, { type: 'dynamicToolCall' }>;
type CollabToolItem = Extract<ThreadItem, { type: 'collabAgentToolCall' }>;
type WebSearchItem = Extract<ThreadItem, { type: 'webSearch' }>;
type ImageGenerationItem = Extract<ThreadItem, { type: 'imageGeneration' }>;
type PlanItem = Extract<ThreadItem, { type: 'plan' }>;
type ToolItem =
  | CollabToolItem
  | CommandItem
  | DynamicToolItem
  | FileChangeItem
  | ImageGenerationItem
  | McpToolItem
  | WebSearchItem;

interface StreamedOutput {
  prefix: string;
  totalLength: number;
  truncated: boolean;
}

interface PlanState {
  id: string;
  items: Array<{ status: 'completed' | 'processing' | 'todo'; text: string }>;
}

interface CodexErrorClassification {
  code?: 'auth_required' | 'overloaded' | 'rate_limit';
  httpStatusCode?: number;
  kind: HeteroErrorKind;
}

const isToolItem = (item: ThreadItem): item is ToolItem =>
  item.type === 'collabAgentToolCall' ||
  item.type === 'commandExecution' ||
  item.type === 'dynamicToolCall' ||
  item.type === 'fileChange' ||
  item.type === 'imageGeneration' ||
  item.type === 'mcpToolCall' ||
  item.type === 'webSearch';

const stringify = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const toApiName = (item: ToolItem): string => {
  switch (item.type) {
    case 'collabAgentToolCall': {
      return 'collab_tool_call';
    }
    case 'commandExecution': {
      return 'command_execution';
    }
    case 'dynamicToolCall': {
      return 'dynamic_tool_call';
    }
    case 'fileChange': {
      return 'file_change';
    }
    case 'imageGeneration': {
      return 'image_output';
    }
    case 'mcpToolCall': {
      return 'mcp_tool_call';
    }
    case 'webSearch': {
      return 'web_search';
    }
  }
};

const toToolPayload = (item: ToolItem): ToolCallPayload => ({
  apiName: toApiName(item),
  arguments: JSON.stringify(
    item.type === 'imageGeneration'
      ? {}
      : item.type === 'commandExecution'
        ? { command: item.command }
        : item.type === 'mcpToolCall'
          ? { arguments: item.arguments, server: item.server, tool: item.tool }
          : item,
  ),
  id: item.id,
  identifier: CODEX_IDENTIFIER,
  type: 'default',
});

const toGitDiffPath = (prefix: 'a' | 'b', filePath: string): string =>
  filePath.startsWith('/') ? `${prefix}${filePath}` : `${prefix}/${filePath}`;

// App-server sends raw content for add/delete and headerless hunks for update.
// Normalize both forms to the complete single-file patch expected by PatchDiff.
const toCompleteFileDiff = (change: FileUpdateChange): string => {
  const sourcePath = toGitDiffPath('a', change.path);
  const destinationPath = toGitDiffPath(
    'b',
    change.kind.type === 'update' && change.kind.move_path ? change.kind.move_path : change.path,
  );
  const gitHeader = `diff --git ${sourcePath} ${destinationPath}`;

  if (change.kind.type === 'add' || change.kind.type === 'delete') {
    const patch = structuredPatch(
      change.kind.type === 'add' ? '/dev/null' : sourcePath,
      change.kind.type === 'delete' ? '/dev/null' : destinationPath,
      change.kind.type === 'delete' ? change.diff : '',
      change.kind.type === 'add' ? change.diff : '',
    );
    return `${gitHeader}\n${formatPatch(patch)}`;
  }

  const movePath = change.kind.move_path;
  const moveSuffix = movePath ? `\n\nMoved to: ${movePath}` : '';
  const hunks =
    moveSuffix && change.diff.endsWith(moveSuffix)
      ? change.diff.slice(0, -moveSuffix.length)
      : change.diff;

  return [gitHeader, `--- ${sourcePath}`, `+++ ${destinationPath}`, hunks]
    .filter(Boolean)
    .join('\n');
};

const toFileChangeState = (changes: FileUpdateChange[]) => ({
  changes: changes.map((change) => ({
    diffText: toCompleteFileDiff(change),
    kind: change.kind.type === 'update' && change.kind.move_path ? 'rename' : change.kind.type,
    path: change.path,
  })),
});

const toMcpContent = (item: McpToolItem): string => {
  if (item.error) return item.error.message;
  if (!item.result) return '';
  return item.result.content
    .map((content) => {
      if (typeof content === 'string') return content;
      if (content && typeof content === 'object' && 'text' in content) {
        return typeof content.text === 'string' ? content.text : stringify(content);
      }
      return stringify(content);
    })
    .filter(Boolean)
    .join('\n\n');
};

const IMAGE_MEDIA_TYPE_BY_BASE64_PREFIX: Array<[prefix: string, mediaType: string]> = [
  ['iVBORw0KGgo', 'image/png'],
  ['/9j/', 'image/jpeg'],
  ['R0lGOD', 'image/gif'],
  ['UklGR', 'image/webp'],
];

const sniffBase64ImageMediaType = (data: string): string =>
  IMAGE_MEDIA_TYPE_BY_BASE64_PREFIX.find(([prefix]) => data.startsWith(prefix))?.[1] ?? 'image/png';

const toImageGenerationFailureContent = (failure: ImageGenerationItem['failure']): string => {
  if (failure?.type !== 'usageLimitExceeded') return 'Image generation failed.';
  const resetsAt = failure.resetsAt
    ? ` Resets at ${new Date(failure.resetsAt * 1000).toISOString()}.`
    : '';
  return `Image generation failed: usage limit exceeded.${resetsAt}`;
};

const toImageGenerationResult = (item: ImageGenerationItem, success: boolean): ToolResultData => {
  const revisedPrompt = item.revisedPrompt ? { revisedPrompt: item.revisedPrompt } : {};
  if (!success) {
    return {
      content: toImageGenerationFailureContent(item.failure),
      isError: true,
      pluginState: { failure: item.failure, ...revisedPrompt },
      toolCallId: item.id,
    };
  }
  const mediaType = sniffBase64ImageMediaType(item.result);
  return {
    content: imagePlaceholder(mediaType),
    isError: false,
    pluginState: {
      images: [{ data: item.result, mediaType, name: 'codex-generated-image' }],
      ...revisedPrompt,
    },
    toolCallId: item.id,
  };
};

const getWebSearchQuery = (item: WebSearchItem): string => {
  if (item.query) return item.query;
  if (item.action?.type === 'search') {
    return item.action.query || item.action.queries?.[0] || '';
  }
  return '';
};

const isSuccessful = (item: ToolItem): boolean => {
  switch (item.type) {
    case 'commandExecution': {
      return item.status === 'completed' && (item.exitCode === null || item.exitCode === 0);
    }
    case 'dynamicToolCall': {
      return item.status === 'completed' && item.success !== false;
    }
    case 'mcpToolCall': {
      return item.status === 'completed' && !item.error;
    }
    case 'webSearch': {
      return true;
    }
    case 'imageGeneration': {
      return item.status === 'completed' && !item.failure && !!item.result;
    }
    default: {
      return item.status === 'completed';
    }
  }
};

const toToolResult = (item: ToolItem): ToolResultData => {
  const success = isSuccessful(item);

  switch (item.type) {
    case 'imageGeneration': {
      return toImageGenerationResult(item, success);
    }
    case 'commandExecution': {
      const output = truncateCodexCommandOutput(item.aggregatedOutput ?? '');
      return {
        content: output.output,
        isError: !success,
        pluginState: {
          ...(item.exitCode === null ? {} : { exitCode: item.exitCode }),
          isBackground: false,
          ...(output.truncated
            ? {
                omittedOutputCharacters: output.omittedCharacters,
                originalOutputLength: output.originalLength,
                outputTruncated: true,
              }
            : {}),
          // `stdout` is the canonical field (see `getRunCommandStdout`);
          // also writing `output` stored the same text twice.
          stdout: output.output,
          success,
        },
        toolCallId: item.id,
      };
    }
    case 'fileChange': {
      return {
        content: success ? 'File changes applied.' : 'File changes failed.',
        isError: !success,
        pluginState: toFileChangeState(item.changes),
        toolCallId: item.id,
      };
    }
    case 'mcpToolCall': {
      return {
        content: toMcpContent(item),
        isError: !success,
        pluginState: {
          arguments: item.arguments,
          error: item.error,
          result: item.result,
          server: item.server,
          status: item.status,
          tool: item.tool,
        },
        toolCallId: item.id,
      };
    }
    case 'webSearch': {
      return {
        content: 'Completed web_search.',
        isError: false,
        pluginState: {
          action: item.action,
          query: getWebSearchQuery(item),
          results: item.results,
          status: 'completed',
        },
        toolCallId: item.id,
      };
    }
    case 'dynamicToolCall': {
      const content = item.contentItems
        ?.map((entry) => (entry.type === 'inputText' ? entry.text : stringify(entry)))
        .join('\n\n');
      return {
        content: content || `${item.tool} ${success ? 'completed' : 'failed'}.`,
        isError: !success,
        pluginState: {
          arguments: item.arguments,
          contentItems: item.contentItems,
          namespace: item.namespace,
          status: item.status,
          success: item.success,
          tool: item.tool,
        },
        toolCallId: item.id,
      };
    }
    case 'collabAgentToolCall': {
      return {
        content: `${item.tool} ${success ? 'completed' : 'failed'}.`,
        isError: !success,
        pluginState: {
          agents_states: item.agentsStates,
          prompt: item.prompt,
          receiver_thread_ids: item.receiverThreadIds,
          sender_thread_id: item.senderThreadId,
          status: item.status,
          tool: item.tool,
        },
        toolCallId: item.id,
      };
    }
  }
};

const toUsage = (usage: TokenUsageBreakdown): UsageData | undefined => {
  const totalInputTokens = Math.max(usage.inputTokens, usage.cachedInputTokens);
  const totalOutputTokens = usage.outputTokens;
  if (totalInputTokens + totalOutputTokens === 0) return;

  return {
    inputCachedTokens: usage.cachedInputTokens || undefined,
    inputCacheMissTokens: Math.max(0, totalInputTokens - usage.cachedInputTokens),
    inputWriteCacheTokens: usage.cacheWriteInputTokens || undefined,
    outputReasoningTokens: usage.reasoningOutputTokens || undefined,
    outputTextTokens: Math.max(0, totalOutputTokens - usage.reasoningOutputTokens),
    totalInputTokens,
    totalOutputTokens,
    totalTokens: usage.totalTokens || totalInputTokens + totalOutputTokens,
  };
};

const classifyCodexError = (
  info: CodexErrorInfo | null,
  message: string,
): CodexErrorClassification => {
  if (typeof info === 'object' && info) {
    if ('activeTurnNotSteerable' in info) return { kind: 'agent_failed' };
    const connection =
      'httpConnectionFailed' in info
        ? info.httpConnectionFailed
        : 'responseStreamConnectionFailed' in info
          ? info.responseStreamConnectionFailed
          : 'responseStreamDisconnected' in info
            ? info.responseStreamDisconnected
            : info.responseTooManyFailedAttempts;
    return {
      code: 'overloaded',
      ...(connection.httpStatusCode === null ? {} : { httpStatusCode: connection.httpStatusCode }),
      kind: 'network_drop',
    };
  }

  switch (info) {
    case 'sessionBudgetExceeded':
    case 'usageLimitExceeded': {
      return { code: 'rate_limit', kind: 'usage_limit' };
    }
    case 'internalServerError':
    case 'serverOverloaded': {
      return { code: 'overloaded', kind: 'server_overloaded' };
    }
    case 'unauthorized': {
      return { code: 'auth_required', kind: 'auth_required' };
    }
    case 'badRequest':
    case 'contextWindowExceeded':
    case 'cyberPolicy': {
      return { kind: 'invalid_request' };
    }
    default: {
      if (isCodexCapacityError(message)) {
        return { code: 'overloaded', kind: 'server_overloaded' };
      }
      return { kind: 'agent_failed' };
    }
  }
};

/** Direct app-server v2 notification → unified heterogeneous event adapter. */
export class CodexAppServerAdapter {
  private currentAgentMessageItemId?: string;
  private currentModel?: string;
  private currentTurnId?: string;
  private readonly sessionId?: string;
  private hasTextInCurrentStep = false;
  private hasToolActivity = false;
  private lastCumulativeUsage?: UsageData;
  private latestCumulativeUsage?: UsageData;
  private latestPlan?: PlanState;
  private readonly pendingTools = new Map<string, ToolCallPayload>();
  private readonly streamedAgentText = new Map<string, string>();
  private readonly streamedCommandOutput = new Map<string, StreamedOutput>();
  /** Plan-mode plans (`item/plan/delta`) streamed so far, by item id. */
  private readonly streamedPlans = new Map<string, string>();
  private readonly streamedReasoning = new Set<string>();
  private readonly toolStateSequence = new Map<string, number>();
  private stepToolCalls: ToolCallPayload[] = [];
  private started = false;
  /** A steered message was read; the next visible output opens a new step. */
  private steerStepPending = false;
  private stepIndex: number;
  private terminal = false;

  constructor(
    options: {
      initialCumulativeUsage?: UsageData;
      initialModel?: string;
      initialStepIndex?: number;
      sessionId?: string;
    } = {},
  ) {
    this.currentModel = options.initialModel;
    this.lastCumulativeUsage = options.initialCumulativeUsage;
    this.sessionId = options.sessionId;
    this.stepIndex = options.initialStepIndex ?? 0;
  }

  get cumulativeUsage(): UsageData | undefined {
    return this.latestCumulativeUsage ?? this.lastCumulativeUsage;
  }

  get nextStepIndex(): number {
    return this.stepIndex + 1;
  }

  startUserInput(toolCallId: string, args: unknown): HeterogeneousAgentEvent[] {
    const payload: ToolCallPayload = {
      apiName: 'askUserQuestion',
      arguments: JSON.stringify(args),
      id: toolCallId,
      identifier: CODEX_IDENTIFIER,
      type: 'default',
    };
    this.hasToolActivity = true;
    this.pendingTools.set(toolCallId, payload);
    return this.startLateTool(payload);
  }

  completeUserInput(toolCallId: string, answer: InterventionAnswer): HeterogeneousAgentEvent[] {
    if (!this.pendingTools.delete(toolCallId)) return [];
    return [
      this.makeEvent('tool_result', {
        content: JSON.stringify(answer.cancelled ? { cancelled: true } : (answer.result ?? {})),
        isError: false,
        pluginState: answer.cancelled ? undefined : { askUserAnswers: answer.result },
        toolCallId,
      } satisfies ToolResultData),
      this.makeEvent('tool_end', { isSuccess: true, toolCallId }),
    ];
  }

  configureModel(model: string): HeterogeneousAgentEvent[] {
    if (model === this.currentModel) return [];
    this.currentModel = model;
    return [this.makeEvent('step_complete', this.turnMetadata())];
  }

  adapt(method: string, rawParams: unknown): HeterogeneousAgentEvent[] {
    if (this.terminal) return [];

    switch (method) {
      case 'turn/started': {
        return this.handleTurnStarted(rawParams as TurnStartedNotification);
      }
      case 'item/started': {
        return this.handleItemStarted(rawParams as ItemStartedNotification);
      }
      case 'item/completed': {
        return this.handleItemCompleted(rawParams as ItemCompletedNotification);
      }
      case 'item/agentMessage/delta': {
        return this.handleAgentMessageDelta(rawParams as AgentMessageDeltaNotification);
      }
      case 'item/reasoning/summaryTextDelta': {
        return this.handleReasoningDelta(rawParams as ReasoningSummaryTextDeltaNotification);
      }
      case 'item/reasoning/textDelta': {
        return this.handleReasoningDelta(rawParams as ReasoningTextDeltaNotification);
      }
      case 'item/commandExecution/outputDelta': {
        return this.handleCommandOutput(rawParams as CommandExecutionOutputDeltaNotification);
      }
      case 'item/fileChange/patchUpdated': {
        return this.handleFileChangeUpdate(rawParams as FileChangePatchUpdatedNotification);
      }
      case 'item/mcpToolCall/progress': {
        return this.handleMcpProgress(rawParams as McpToolCallProgressNotification);
      }
      case 'turn/plan/updated': {
        return this.handlePlanUpdated(rawParams as TurnPlanUpdatedNotification);
      }
      case 'item/plan/delta': {
        return this.handleProposedPlanDelta(rawParams as PlanDeltaNotification);
      }
      case 'thread/tokenUsage/updated': {
        const { tokenUsage } = rawParams as ThreadTokenUsageUpdatedNotification;
        const cumulativeUsage = toUsage(tokenUsage.total);
        if (!this.lastCumulativeUsage && !this.latestCumulativeUsage && tokenUsage.last) {
          // A resumed thread without saved cumulative usage (connected devices
          // have no local rollout to read) would otherwise report its whole
          // history as this turn. Reconstruct the baseline from the first request.
          this.lastCumulativeUsage = toTurnUsageFromCumulative(
            cumulativeUsage,
            toUsage(tokenUsage.last),
          );
        }
        this.latestCumulativeUsage = cumulativeUsage;
        return [];
      }
      case 'error': {
        return this.handleError(rawParams as ErrorNotification);
      }
      case 'turn/completed': {
        return this.handleTurnCompleted(rawParams as TurnCompletedNotification);
      }
      default: {
        return [];
      }
    }
  }

  flush(): HeterogeneousAgentEvent[] {
    return this.drainPendingTools();
  }

  /** A crashed transport cannot recover its in-flight turn, but the thread remains resumable. */
  interruptForTransportFailure(): HeterogeneousAgentEvent[] {
    return this.completeTurn('interrupted');
  }

  private handleTurnStarted(params: TurnStartedNotification): HeterogeneousAgentEvent[] {
    if (this.started) return [];
    this.started = true;
    this.currentTurnId = params.turn.id;
    return [
      this.makeEvent(
        'stream_start',
        this.streamStartData({
          messageId: params.turn.id,
          newStep: this.stepIndex > 0 || undefined,
        }),
      ),
    ];
  }

  private handleItemStarted({ item }: ItemStartedNotification): HeterogeneousAgentEvent[] {
    if (item.type === 'userMessage') return this.handleSteeredUserMessage(item);
    if (item.type === 'plan') return this.startProposedPlan(item);
    if (!isToolItem(item)) return [];
    const opening = this.openStepAfterSteer();
    this.hasToolActivity = true;
    const payload = toToolPayload(item);
    this.pendingTools.set(item.id, payload);
    this.stepToolCalls.push(payload);
    return [
      ...opening,
      this.makeEvent('stream_chunk', {
        chunkType: 'tools_calling',
        toolsCalling: [...this.stepToolCalls],
      }),
      this.makeEvent('tool_start', { toolCallId: item.id }),
    ];
  }

  /**
   * A message the host steered into the running turn (`turn/steer`): its
   * `clientId` names the delivery, so the host writes it into the
   * conversation. What the model does next answers it, in a step of its own.
   */
  private handleSteeredUserMessage(item: { clientId?: string | null }): HeterogeneousAgentEvent[] {
    if (!this.started || !item.clientId) return [];
    this.steerStepPending = true;
    return [this.makeEvent('step_complete', { phase: 'user_message', uuid: item.clientId })];
  }

  /** Close the step a steer interrupted, so the answer to it opens a new one. */
  private openStepAfterSteer(): HeterogeneousAgentEvent[] {
    if (!this.steerStepPending) return [];
    this.steerStepPending = false;
    this.hasToolActivity = true;
    return this.prepareVisibleContent('');
  }

  private handleItemCompleted({ item }: ItemCompletedNotification): HeterogeneousAgentEvent[] {
    if (item.type === 'agentMessage') {
      const message = item as AgentMessageItem;
      const streamed = this.streamedAgentText.get(message.id);
      this.streamedAgentText.delete(message.id);
      if (streamed !== undefined) {
        const remainder = message.text.startsWith(streamed)
          ? message.text.slice(streamed.length)
          : '';
        return remainder ? this.emitText(message.id, remainder) : [];
      }
      return message.text ? this.emitText(message.id, message.text) : [];
    }
    if (item.type === 'plan') return this.completeProposedPlan(item);
    if (item.type === 'reasoning') {
      const reasoningItem = item as ReasoningItem;
      if (this.streamedReasoning.delete(reasoningItem.id)) return [];
      const reasoning = [...reasoningItem.summary, ...reasoningItem.content]
        .filter(Boolean)
        .join('\n\n');
      return reasoning ? this.emitReasoning(reasoningItem.id, reasoning) : [];
    }
    if (!isToolItem(item)) return [];

    this.streamedCommandOutput.delete(item.id);
    const payload = this.pendingTools.get(item.id) ?? toToolPayload(item);
    const events = this.pendingTools.has(item.id) ? [] : this.startLateTool(payload);
    this.pendingTools.delete(item.id);
    const result = toToolResult(item);
    const success = isSuccessful(item);
    events.push(
      this.makeEvent('tool_result', result),
      this.makeEvent('tool_end', {
        isSuccess: success,
        payload: { toolCalling: payload },
        result: {
          content: result.content,
          success,
          ...(result.pluginState ? { state: result.pluginState } : {}),
        },
        toolCallId: item.id,
      }),
    );
    return events;
  }

  private handleAgentMessageDelta(
    params: AgentMessageDeltaNotification,
  ): HeterogeneousAgentEvent[] {
    this.streamedAgentText.set(
      params.itemId,
      `${this.streamedAgentText.get(params.itemId) ?? ''}${params.delta}`,
    );
    return params.delta ? this.emitText(params.itemId, params.delta) : [];
  }

  private handleReasoningDelta(
    params: ReasoningSummaryTextDeltaNotification | ReasoningTextDeltaNotification,
  ): HeterogeneousAgentEvent[] {
    if (!params.delta) return [];
    this.streamedReasoning.add(params.itemId);
    return this.emitReasoning(params.itemId, params.delta);
  }

  private handleCommandOutput(
    params: CommandExecutionOutputDeltaNotification,
  ): HeterogeneousAgentEvent[] {
    if (!params.delta || !this.pendingTools.has(params.itemId)) return [];
    const previous = this.streamedCommandOutput.get(params.itemId) ?? {
      prefix: '',
      totalLength: 0,
      truncated: false,
    };
    const remaining = Math.max(0, CODEX_COMMAND_OUTPUT_MAX_LENGTH - previous.prefix.length);
    const prefix = previous.prefix + params.delta.slice(0, remaining);
    const totalLength = previous.totalLength + params.delta.length;
    const truncated = totalLength > prefix.length;
    this.streamedCommandOutput.set(params.itemId, { prefix, totalLength, truncated });
    if (previous.truncated) return [];

    const output = truncated
      ? `${prefix}\n\n[Output truncated: ${totalLength - prefix.length} characters omitted. Original length: ${totalLength} characters]`
      : prefix;
    return [
      this.toolState(params.itemId, {
        isBackground: false,
        stdout: output,
      }),
    ];
  }

  private handleFileChangeUpdate(
    params: FileChangePatchUpdatedNotification,
  ): HeterogeneousAgentEvent[] {
    return this.pendingTools.has(params.itemId)
      ? [this.toolState(params.itemId, toFileChangeState(params.changes))]
      : [];
  }

  private handleMcpProgress(params: McpToolCallProgressNotification): HeterogeneousAgentEvent[] {
    return this.pendingTools.has(params.itemId)
      ? [this.toolState(params.itemId, { message: params.message, status: 'inProgress' })]
      : [];
  }

  /**
   * A plan-mode plan (`ThreadItem { type: 'plan' }`) shows as a `proposed_plan`
   * tool: `item/plan/delta` only streams its text, the completed item is the
   * plan of record (Codex does not promise the deltas add up to it).
   */
  private startProposedPlan(item: PlanItem): HeterogeneousAgentEvent[] {
    if (this.pendingTools.has(item.id)) return [];
    const opening = this.openStepAfterSteer();
    const payload: ToolCallPayload = {
      apiName: CODEX_PROPOSED_PLAN_API_NAME,
      arguments: '{}',
      id: item.id,
      identifier: CODEX_IDENTIFIER,
      type: 'default',
    };
    this.hasToolActivity = true;
    this.pendingTools.set(item.id, payload);
    this.stepToolCalls.push(payload);
    this.streamedPlans.set(item.id, item.text ?? '');
    return [
      ...opening,
      this.makeEvent('stream_chunk', {
        chunkType: 'tools_calling',
        toolsCalling: [...this.stepToolCalls],
      }),
      this.makeEvent('tool_start', { toolCallId: item.id }),
    ];
  }

  private handleProposedPlanDelta(params: PlanDeltaNotification): HeterogeneousAgentEvent[] {
    if (!params.delta || !this.pendingTools.has(params.itemId)) return [];
    const text = `${this.streamedPlans.get(params.itemId) ?? ''}${params.delta}`;
    this.streamedPlans.set(params.itemId, text);
    return [
      this.toolState(params.itemId, {
        plan: { completed: false, text },
      } satisfies CodexProposedPlanState),
    ];
  }

  private completeProposedPlan(item: PlanItem): HeterogeneousAgentEvent[] {
    this.streamedPlans.delete(item.id);
    const payload = this.pendingTools.get(item.id) ?? {
      apiName: CODEX_PROPOSED_PLAN_API_NAME,
      arguments: '{}',
      id: item.id,
      identifier: CODEX_IDENTIFIER,
      type: 'default' as const,
    };
    const events = this.pendingTools.has(item.id) ? [] : this.startLateTool(payload);
    this.pendingTools.delete(item.id);
    const pluginState: CodexProposedPlanState = { plan: { completed: true, text: item.text } };
    events.push(
      this.makeEvent('tool_result', {
        content: item.text,
        isError: false,
        pluginState,
        toolCallId: item.id,
      } satisfies ToolResultData),
      this.makeEvent('tool_end', {
        isSuccess: true,
        payload: { toolCalling: payload },
        result: { content: item.text, state: pluginState, success: true },
        toolCallId: item.id,
      }),
    );
    return events;
  }

  private handlePlanUpdated(params: TurnPlanUpdatedNotification): HeterogeneousAgentEvent[] {
    const id = `turn-plan-${params.turnId}`;
    let foundProcessing = false;
    const plan: PlanState = {
      id,
      items: params.plan.map(({ status, step }) => {
        if (status === 'completed') return { status: 'completed', text: step };
        if (!foundProcessing && status === 'inProgress') {
          foundProcessing = true;
          return { status: 'processing', text: step };
        }
        return { status: 'todo', text: step };
      }),
    };
    const events: HeterogeneousAgentEvent[] = [];
    if (!this.latestPlan) {
      const payload: ToolCallPayload = {
        apiName: 'todo_list',
        arguments: JSON.stringify({ items: plan.items }),
        id,
        identifier: CODEX_IDENTIFIER,
        type: 'default',
      };
      this.pendingTools.set(id, payload);
      this.stepToolCalls.push(payload);
      this.hasToolActivity = true;
      events.push(
        this.makeEvent('stream_chunk', {
          chunkType: 'tools_calling',
          toolsCalling: [...this.stepToolCalls],
        }),
        this.makeEvent('tool_start', { toolCallId: id }),
      );
    }
    this.latestPlan = plan;
    events.push(
      this.toolState(id, { todos: { items: plan.items, updatedAt: new Date().toISOString() } }),
    );
    return events;
  }

  private handleError(params: ErrorNotification): HeterogeneousAgentEvent[] {
    if (params.willRetry) {
      return [this.makeEvent('stream_retry', { message: params.error.message })];
    }
    return this.terminalError(params.error);
  }

  private handleTurnCompleted({ turn }: TurnCompletedNotification): HeterogeneousAgentEvent[] {
    if (turn.status === 'failed') {
      return this.terminalError(
        turn.error ?? {
          additionalDetails: null,
          codexErrorInfo: null,
          message: 'Codex execution failed',
        },
      );
    }
    if (turn.status !== 'completed' && turn.status !== 'interrupted') return [];

    return this.completeTurn(turn.status);
  }

  private completeTurn(status: 'completed' | 'interrupted'): HeterogeneousAgentEvent[] {
    if (this.terminal) return [];
    this.terminal = true;
    const events = [
      ...(status === 'completed' ? this.completePlan() : []),
      ...this.drainPendingTools(),
    ];
    const usage = toTurnUsageFromCumulative(this.latestCumulativeUsage, this.lastCumulativeUsage);
    if (usage || this.currentModel) {
      events.push(this.makeEvent('step_complete', this.turnMetadata(usage)));
    }
    if (this.started) {
      events.push(this.makeEvent('stream_end', {}), this.makeEvent('visible_output_end', {}));
    }
    events.push(
      this.makeEvent(
        'agent_runtime_end',
        status === 'interrupted' ? { reason: 'interrupted' } : {},
      ),
    );
    return events;
  }

  private emitText(itemId: string, content: string): HeterogeneousAgentEvent[] {
    const events = this.prepareVisibleContent(itemId);
    const chunk =
      this.hasTextInCurrentStep && itemId !== this.currentAgentMessageItemId
        ? `\n\n${content}`
        : content;
    this.currentAgentMessageItemId = itemId;
    this.hasTextInCurrentStep = true;
    events.push(this.makeEvent('stream_chunk', { chunkType: 'text', content: chunk }));
    return events;
  }

  private emitReasoning(itemId: string, reasoning: string): HeterogeneousAgentEvent[] {
    const events = this.prepareVisibleContent(itemId);
    events.push(this.makeEvent('stream_chunk', { chunkType: 'reasoning', reasoning }));
    return events;
  }

  private prepareVisibleContent(_itemId: string): HeterogeneousAgentEvent[] {
    if (this.steerStepPending) return this.openStepAfterSteer();
    if (!this.hasToolActivity) return [];
    this.hasToolActivity = false;
    this.stepIndex += 1;
    this.stepToolCalls = [];
    this.hasTextInCurrentStep = false;
    this.currentAgentMessageItemId = undefined;
    return [
      this.makeEvent('stream_end', {}),
      this.makeEvent('stream_start', this.streamStartData({ newStep: true })),
    ];
  }

  private startLateTool(payload: ToolCallPayload): HeterogeneousAgentEvent[] {
    this.stepToolCalls.push(payload);
    return [
      this.makeEvent('stream_chunk', {
        chunkType: 'tools_calling',
        toolsCalling: [...this.stepToolCalls],
      }),
      this.makeEvent('tool_start', { toolCallId: payload.id }),
    ];
  }

  private completePlan(): HeterogeneousAgentEvent[] {
    const plan = this.latestPlan;
    if (!plan || !this.pendingTools.has(plan.id)) return [];
    this.pendingTools.delete(plan.id);
    const pluginState = {
      todos: {
        items: plan.items.map((item) => ({ ...item, status: 'completed' })),
        updatedAt: new Date().toISOString(),
      },
    };
    return [
      this.makeEvent('tool_result', {
        content: 'Todo list completed.',
        pluginState,
        toolCallId: plan.id,
      } satisfies ToolResultData),
      this.makeEvent('tool_end', { isSuccess: true, toolCallId: plan.id }),
    ];
  }

  private drainPendingTools(): HeterogeneousAgentEvent[] {
    const events = [...this.pendingTools.keys()].map((toolCallId) =>
      this.makeEvent('tool_end', { isSuccess: false, toolCallId }),
    );
    this.pendingTools.clear();
    return events;
  }

  private terminalError(error: TurnError): HeterogeneousAgentEvent[] {
    if (this.terminal) return [];
    this.terminal = true;
    const classification = classifyCodexError(error.codexErrorInfo, error.message);
    const details = {
      ...(error.additionalDetails ? { additionalDetails: error.additionalDetails } : {}),
      ...(error.codexErrorInfo ? { codexErrorInfo: error.codexErrorInfo } : {}),
      ...(classification.httpStatusCode === undefined
        ? {}
        : { httpStatusCode: classification.httpStatusCode }),
      kind: classification.kind,
    };
    const events = this.drainPendingTools();
    if (this.started) {
      events.push(this.makeEvent('stream_end', {}), this.makeEvent('visible_output_end', {}));
    }
    events.push(
      this.makeEvent('error', {
        agentType: CODEX_IDENTIFIER,
        clearEchoedContent: true,
        ...(classification.code ? { code: classification.code } : {}),
        details,
        error: error.message,
        message: error.message,
        stderr: error.message,
      } satisfies HeterogeneousTerminalErrorData),
    );
    return events;
  }

  private toolState(toolCallId: string, pluginState: Record<string, unknown>) {
    const snapshotSeq = (this.toolStateSequence.get(toolCallId) ?? 0) + 1;
    this.toolStateSequence.set(toolCallId, snapshotSeq);
    return this.makeEvent('stream_chunk', {
      chunkType: 'tool_state',
      pluginState,
      snapshotMode: 'replace',
      snapshotSeq,
      toolCallId,
    } satisfies ToolStateChunkData);
  }

  private turnMetadata(usage?: UsageData): StepCompleteData {
    return {
      ...(this.currentModel ? { model: this.currentModel } : {}),
      phase: 'turn_metadata',
      provider: CODEX_IDENTIFIER,
      ...(usage ? { usage } : {}),
    };
  }

  private streamStartData(extra: Record<string, unknown> = {}): StreamStartData {
    return {
      ...(this.currentTurnId ? { codexTurnId: this.currentTurnId } : {}),
      ...(this.currentModel ? { model: this.currentModel } : {}),
      provider: CODEX_IDENTIFIER,
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      ...extra,
    };
  }

  private makeEvent(type: HeterogeneousAgentEvent['type'], data: unknown): HeterogeneousAgentEvent {
    return { data, stepIndex: this.stepIndex, timestamp: Date.now(), type };
  }
}
