import debug from 'debug';

import { BaseProcessor } from '../base/BaseProcessor';
import type { Message, MessageToolCall, PipelineContext, ProcessorOptions } from '../types';
import { sanitizeToolCallArguments } from '../utils/sanitizeToolCallArguments';
import { toEpochMs } from '../utils/toEpochMs';

declare module '../types' {
  interface PipelineContextMetadataOverrides {
    /** Deferred results delivered as a later message because a turn already saw them pending. */
    lateToolResults?: number;
    supportTools?: boolean;
    toolCallProcessed?: number;
    toolCallsConverted?: number;
    toolMessagesConverted?: number;
  }
}

const log = debug('context-engine:processor:ToolCallProcessor');

export interface ToolCallConfig {
  /** Function to generate tool calling name */
  genToolCallingName?: (identifier: string, apiName: string, type?: string) => string;
  /** Function to check if function calling is supported */
  isCanUseFC?: (model: string, provider: string) => boolean;
  /** Model name */
  model: string;
  /** Provider name */
  provider: string;
}

/**
 * Tool Call Processor
 * Responsible for converting ChatMessage format tool calls to OpenAI format
 */
/**
 * Stand-in for a deferred tool result that has not been delivered yet. Worded
 * so the model neither reports the call as empty nor re-runs it.
 */
export const PENDING_TOOL_RESULT_CONTENT =
  'This call is still running in the background and has not returned a result yet. It is not an empty result: its output will be delivered to the turn that started it. Do not repeat the call; tell the user it is still in progress if they ask for it.';

/**
 * Stand-in for a call parked on a human intervention (an approval card or an
 * in-app form such as the secure credential form) that the user has not
 * answered. Such a row is persisted with empty content; a new turn that reaches
 * it — typically from a surface that cannot show the card, like a bot channel
 * or the CLI — would otherwise read it as an empty result.
 */
export const AWAITING_USER_TOOL_RESULT_CONTENT =
  'This call is waiting for the user to answer its approval or form in the LobeHub app and has no result yet. It is not an empty result. The user may be on a surface that cannot show it, such as a chat channel or the CLI. Do not repeat the call or assume it succeeded; tell the user it is waiting for them in the LobeHub app.';

/**
 * Stand-in for an intervention that was dismissed (aborted or rejected) without
 * a result text, e.g. when the user sent a new message instead of answering.
 */
export const DISMISSED_TOOL_RESULT_CONTENT =
  'This call was dismissed before the user answered its approval or form, so it produced no result. It is not an empty result. Do not assume it succeeded; ask the user before calling it again.';

export class ToolCallProcessor extends BaseProcessor {
  readonly name = 'ToolCallProcessor';

  constructor(
    private config: ToolCallConfig,
    options: ProcessorOptions = {},
  ) {
    super(options);
  }

  protected async doProcess(context: PipelineContext): Promise<PipelineContext> {
    const clonedContext = this.cloneContext(context);

    const supportTools = this.config.isCanUseFC
      ? this.config.isCanUseFC(this.config.model, this.config.provider)
      : true;

    let processedCount = 0;
    let toolCallsConverted = 0;
    let toolMessagesConverted = 0;

    // Placeholder rows a later turn already sent, mapped to where their result goes.
    const lateDeliveries = this.findLateDeliveries(clonedContext.messages);
    const lateResults: { before?: number; message: Message }[] = [];

    // Process tool calls for each message
    for (let i = 0; i < clonedContext.messages.length; i++) {
      const message = clonedContext.messages[i];

      try {
        const isLate = lateDeliveries.has(i);
        const updatedMessage = isLate
          ? this.processToolMessage(message, supportTools, true)
          : await this.processMessage(message, supportTools);
        if (isLate) {
          lateResults.push({
            before: lateDeliveries.get(i),
            message: this.lateResultMessage(message),
          });
        }

        if (updatedMessage !== message) {
          processedCount++;
          clonedContext.messages[i] = updatedMessage;

          // Count converted tool calls and tool messages
          if (message.role === 'assistant' && message.tools) {
            toolCallsConverted += message.tools.length;
          }
          if (message.role === 'tool') {
            toolMessagesConverted++;
          }

          log(`Processed message ${message.id}, role: ${message.role}`);
        }
      } catch (error) {
        log.extend('error')(`Error processing tool call in message ${message.id}: ${error}`);
        // Continue processing other messages
      }
    }

    if (lateResults.length > 0) {
      const ordered: Message[] = [];
      for (const [index, message] of clonedContext.messages.entries()) {
        for (const late of lateResults) if (late.before === index) ordered.push(late.message);
        ordered.push(message);
      }
      for (const late of lateResults) if (late.before === undefined) ordered.push(late.message);
      clonedContext.messages = ordered;
    }

    // Update metadata
    clonedContext.metadata.lateToolResults = lateResults.length;
    clonedContext.metadata.toolCallProcessed = processedCount;
    clonedContext.metadata.toolCallsConverted = toolCallsConverted;
    clonedContext.metadata.toolMessagesConverted = toolMessagesConverted;
    clonedContext.metadata.supportTools = supportTools;

    log(
      `Tool call processing completed, processed ${processedCount} messages, converted ${toolCallsConverted} tool calls, ${toolMessagesConverted} tool messages, ${lateResults.length} late results`,
    );

    return this.markAsExecuted(clonedContext);
  }

  /**
   * Process tool calls for a single message
   */
  private async processMessage(message: any, supportTools: boolean): Promise<any> {
    switch (message.role) {
      case 'assistant': {
        return this.processAssistantMessage(message, supportTools);
      }

      case 'tool': {
        return this.processToolMessage(message, supportTools, this.isPendingToolResult(message));
      }

      default: {
        return message;
      }
    }
  }

  /**
   * Process tool calls in assistant message
   */
  private processAssistantMessage(message: any, supportTools: boolean): any {
    // Check if there are tool calls
    const hasTools = message.tools && message.tools.length > 0;
    const hasEmptyToolCalls = message.tool_calls && message.tool_calls.length === 0;

    if (!supportTools || (!hasTools && hasEmptyToolCalls)) {
      // If tools not supported or only has empty tool calls, return regular message (remove tool-related properties)

      const { tools, tool_calls, ...messageWithoutTools } = message;
      return messageWithoutTools;
    }

    if (!hasTools) {
      // If no tools but has other tool call properties, only remove tools
      return message;
    }

    // Convert tools to tool_calls format.
    // Sanitize `arguments` as a last line of defense against historical messages
    // whose tool_calls arguments are invalid JSON (e.g. persisted before the
    // server-side sanitizer landed, or produced by an older client). Strict
    // providers like NVIDIA NIM otherwise 400 on the entire request. See .
    const tool_calls = message.tools.map((tool: any): MessageToolCall => ({
      function: {
        arguments: sanitizeToolCallArguments(tool.arguments),
        name: this.config.genToolCallingName
          ? this.config.genToolCallingName(tool.identifier, tool.apiName, tool.type)
          : `${tool.identifier}.${tool.apiName}`,
      },
      id: tool.id,
      thoughtSignature: tool.thoughtSignature,
      type: 'function',
    }));

    return { ...message, tool_calls };
  }

  /**
   * Process tool message. `pending` renders the row as still running.
   */
  private processToolMessage(message: any, supportTools: boolean, pending: boolean): any {
    // `pending` forces the still-running note for a row a later turn already sent that way;
    // otherwise an empty row gets the placeholder its state calls for.
    const content = pending
      ? PENDING_TOOL_RESULT_CONTENT
      : (this.getPlaceholderContent(message) ?? message.content);

    if (!supportTools) {
      // If tools not supported, convert tool message to user message
      return {
        ...message,
        content,
        name: undefined,
        plugin: undefined,
        role: 'user',
        tool_call_id: undefined,
      };
    }

    return {
      ...message,
      content,
      name: this.toolNameOf(message),
      // Keep tool_call_id for association
    };
  }

  private toolNameOf(message: any): string | undefined {
    if (!message.plugin) return undefined;
    return this.config.genToolCallingName
      ? this.config.genToolCallingName(
          message.plugin.identifier,
          message.plugin.apiName,
          message.plugin.type,
        )
      : `${message.plugin.identifier}.${message.plugin.apiName}`;
  }

  /**
   * Deferred rows whose result was backfilled after a later turn had already
   * run with the row pending, each mapped to the index its result is delivered
   * before (undefined: the end).
   *
   * Every step of that turn sent {@link PENDING_TOOL_RESULT_CONTENT} in the
   * row's place, and the provider cache holds it there. Rewriting the row in
   * place re-sends everything after it uncached on the next step, so the row
   * keeps its pending note and the result is delivered where it arrived: right
   * after the last message created no later than `pluginState.finishedAt`
   * (list order breaks ties). The step that first sees the result has it at
   * its tail; every message created afterwards lands after it, so each request
   * only appends — a user message sent after the result arrived included.
   * Placement reads only persisted timestamps (the completion writes
   * `finishedAt`; flattened assistant-group rows carry their own `createdAt`),
   * so every later request reproduces it.
   *
   * Context injected at send time is skipped: its `createdAt` is the send time.
   */
  private findLateDeliveries(messages: Message[]): Map<number, number | undefined> {
    const deliveries = new Map<number, number | undefined>();

    for (const [index, message] of messages.entries()) {
      if (message.role !== 'tool' || this.isPendingToolResult(message)) continue;
      const finishedAt = toEpochMs(message.pluginState?.finishedAt);
      if (finishedAt === undefined) continue;

      let sentPending = false;
      let lastArrivedBefore = index;
      for (let next = index + 1; next < messages.length; next++) {
        const later = messages[next];
        if (
          later.meta?.systemInjection === true ||
          later.meta?.virtualLastUser === true ||
          later.meta?.injectType !== undefined
        ) {
          continue;
        }
        const createdAt = toEpochMs(later.createdAt);
        if (createdAt === undefined || createdAt > finishedAt) continue;
        lastArrivedBefore = next;
        if (later.role === 'user' && createdAt < finishedAt) sentPending = true;
      }

      const before = lastArrivedBefore + 1;
      if (sentPending) deliveries.set(index, before < messages.length ? before : undefined);
    }

    return deliveries;
  }

  /** The late result of a deferred call, as a message after the turns that saw it pending. */
  private lateResultMessage(message: any): Message {
    const name = this.toolNameOf(message);
    const open =
      `<background_tool_result${name ? ` name="${name}"` : ''} tool_call_id="${message.tool_call_id}">\n` +
      'This background call has finished; earlier messages showed it as still running. Its result:';
    const close = '</background_tool_result>';

    return {
      content:
        typeof message.content === 'string'
          ? `${open}\n${message.content}\n${close}`
          : [{ text: open, type: 'text' }, ...message.content, { text: close, type: 'text' }],
      createdAt: message.pluginState?.finishedAt,
      id: `${message.id}-late-result`,
      role: 'user',
    };
  }

  /**
   * Text for an empty tool row whose result has not been produced, so the model
   * never reads the slot as an empty result (`<empty_content>`):
   * - A deferred tool (callSubAgent, callAgent, group members) persists an
   *   empty placeholder with `pluginState.status: 'pending'` and parks its turn
   *   until the result is backfilled.
   * - A call parked on a human intervention persists an empty row with
   *   `pluginIntervention.status: 'pending'` until the user answers; a dismissed
   *   one can stay empty with `aborted` / `rejected`.
   * A NEW user turn on the same topic can run in the meantime.
   */
  private isPendingToolResult(message: any): boolean {
    return this.getPlaceholderContent(message) === PENDING_TOOL_RESULT_CONTENT;
  }

  private getPlaceholderContent(message: any): string | undefined {
    const isEmpty =
      message.content === undefined ||
      message.content === null ||
      (typeof message.content === 'string' && !message.content.trim());
    if (!isEmpty) return;

    if (message.pluginState?.status === 'pending') return PENDING_TOOL_RESULT_CONTENT;

    switch (message.pluginIntervention?.status) {
      case 'pending': {
        return AWAITING_USER_TOOL_RESULT_CONTENT;
      }
      case 'aborted':
      case 'rejected': {
        return DISMISSED_TOOL_RESULT_CONTENT;
      }
    }
  }

  /**
   * Validate tool call format
   */
  private validateToolCall(tool: any): boolean {
    return !!(tool && tool.id && tool.identifier && tool.apiName && tool.arguments);
  }

  /**
   * Validate tool message format
   */
  private validateToolMessage(message: any): boolean {
    return !!(message && message.tool_call_id && message.content !== undefined);
  }
}
