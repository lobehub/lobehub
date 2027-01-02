import type { AgentState } from '@lobechat/agent-runtime';
import { getErrorCodeSpec, normalizeChatMessageError } from '@lobechat/model-runtime/errors';

import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';
import { createStreamEventManager } from '@/server/modules/AgentRuntime/factory';
import { InMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';
import type {
  StreamChunkData,
  StreamEvent,
} from '@/server/modules/AgentRuntime/StreamEventManager';
import { assertLegacyTopic } from '@/server/routers/lambda/_helpers/legacyTurnGuard';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { assertCanUseAgentRunConversation } from '@/server/routers/lambda/aiAgent/guards';
import { AgentRuntimeService } from '@/server/services/agentRuntime';
import { AiAgentService } from '@/server/services/aiAgent';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';

import { BaseService } from '../common/base.service';
import type {
  CreateResponseRequest,
  FunctionCallOutputItem,
  InputItem,
  OutputItem,
  ResponseError,
  ResponseObject,
  ResponseStreamEvent,
  ResponseUsage,
  Tool,
} from '../types/responses.type';
import {
  assertCanResumeParkedRun,
  ClientToolResumeError,
  executeResponseRun,
  parkedOnToolsReason,
  pendingFunctionCallItems,
  resolveParkedCallerRun,
  resumeParkedClientTools,
} from './client-tool-resume.responses';

/** Raw runtime errors can contain credentials or provider response bodies. */
const responseError = (error: unknown): ResponseError => {
  if (error instanceof ClientToolResumeError)
    return { code: 'invalid_request_error', message: error.message };

  const { code, type } = normalizeChatMessageError(error);
  let spec = getErrorCodeSpec(String(type));
  // Admission refusals keep their HTTP status as the type and carry the classification in code.
  if (!spec && String(type) === '403' && typeof code === 'string') {
    const refusal = getErrorCodeSpec(code);
    if (refusal?.httpStatus === 403) spec = refusal;
  }
  if (type === 429 || spec?.httpStatus === 429)
    return { code: 'rate_limit_error', message: spec?.description ?? 'Rate limit exceeded.' };
  if (!spec || spec.isFallback)
    return { code: 'server_error', message: 'The request could not be completed.' };

  return {
    code: spec.attribution === 'harness' ? 'server_error' : 'model_error',
    message: spec.description,
  };
};

/**
 * Response API Service
 * Handles OpenResponses protocol request execution via AiAgentService.execAgent
 *
 * The `model` field is treated as an agent ID.
 * Execution is delegated to execAgent (background mode),
 * with executeSync used when synchronous results are needed.
 */
export class ResponsesService extends BaseService {
  private readonly apiKeyId?: string;
  private readonly oauthClientId?: string;

  constructor(
    db: LobeChatDatabase,
    userId: string | null,
    workspaceId?: string,
    caller: { apiKeyId?: string; oauthClientId?: string } = {},
  ) {
    super(db, userId, workspaceId);
    this.apiKeyId = caller.apiKeyId;
    this.oauthClientId = caller.oauthClientId;
  }

  /**
   * Extract hosted builtin tool identifiers from tools array
   */
  private extractHostedToolIds(tools?: Tool[] | null): string[] {
    if (!tools) return [];
    return tools.filter((t) => t.type !== 'function').map((t) => t.type);
  }

  /**
   * Extract function tool definitions from tools array
   */
  private extractFunctionTools(
    tools?: Tool[] | null,
  ): Array<{ description?: string; name: string; parameters?: Record<string, any> }> {
    if (!tools) return [];
    return tools
      .filter((t): t is Tool & { type: 'function' } => t.type === 'function')
      .map((t) => ({
        description: (t as any).description,
        name: (t as any).name,
        parameters: (t as any).parameters,
      }));
  }

  /**
   * Check if input contains function_call_output items (resume flow)
   */
  private hasFunctionCallOutputs(input: string | InputItem[]): boolean {
    if (typeof input === 'string') return false;
    return input.some((item) => item.type === 'function_call_output');
  }

  /**
   * Extract function_call_output items from input
   */
  private extractFunctionCallOutputs(input: string | InputItem[]): FunctionCallOutputItem[] {
    if (typeof input === 'string') return [];
    return input.filter(
      (item): item is FunctionCallOutputItem => item.type === 'function_call_output',
    );
  }

  /**
   * Build a prompt from function_call_output items for the resume flow.
   * Encodes tool results so the LLM can continue the conversation.
   */
  private buildToolResultPrompt(outputs: FunctionCallOutputItem[]): string {
    const parts = outputs.map((o) => `Tool call ${o.call_id} returned: ${o.output}`);
    return parts.join('\n');
  }

  /**
   * Extract a prompt string from OpenResponses input
   */
  private extractPrompt(input: string | InputItem[]): string {
    if (typeof input === 'string') return input;

    // Find the last user message
    for (let i = input.length - 1; i >= 0; i--) {
      const item = input[i];
      if (item.type === 'message' && item.role === 'user') {
        if (typeof item.content === 'string') return item.content;
        return item.content
          .map((part) => {
            if (part.type === 'input_text') return part.text;
            return '';
          })
          .filter(Boolean)
          .join('');
      }
    }

    return '';
  }

  /**
   * Images on the last user message, as attachments for the run's new user turn.
   * `data:` URLs are decoded here; http(s) URLs are fetched by the attachment
   * ingestion, which blocks private addresses. Any other scheme is dropped.
   */
  private extractInputImages(input: string | InputItem[]): InternalExecAgentParams['files'] {
    if (typeof input === 'string') return undefined;

    const message = input.findLast((item) => item.type === 'message' && item.role === 'user');
    if (!message || message.type !== 'message' || typeof message.content === 'string')
      return undefined;

    const files: NonNullable<InternalExecAgentParams['files']> = [];
    for (const part of message.content) {
      if (part.type !== 'input_image' || !part.image_url) continue;
      const name = `image-${files.length + 1}`;
      const data = /^data:([^;,]+)((?:;[^;,]+)*?);base64,(.*)$/s.exec(part.image_url);
      if (data) {
        const buffer = Buffer.from(data[3], 'base64');
        files.push({
          buffer,
          mimeType: data[1],
          name: `${name}.${data[1].split('/')[1] ?? 'bin'}`,
          size: buffer.length,
        });
      } else if (/^https?:\/\//i.test(part.image_url)) {
        files.push({ name, url: part.image_url });
      }
    }
    return files.length > 0 ? files : undefined;
  }

  /**
   * Extract system/developer instructions from input items
   * These are concatenated and used as additional system prompt
   */
  private extractInputInstructions(input: string | InputItem[]): string {
    if (typeof input === 'string') return '';

    const parts: string[] = [];
    for (const item of input) {
      if (item.type === 'message' && (item.role === 'system' || item.role === 'developer')) {
        if (typeof item.content === 'string') {
          parts.push(item.content);
        } else {
          const text = item.content
            .map((part) => {
              if (part.type === 'input_text') return part.text;
              return '';
            })
            .filter(Boolean)
            .join('');
          if (text) parts.push(text);
        }
      }
    }

    return parts.join('\n\n');
  }

  /**
   * Build combined instructions from request params and input items
   */
  private buildInstructions(params: CreateResponseRequest): string | undefined {
    const inputInstructions = this.extractInputInstructions(params.input);
    const requestInstructions = params.instructions ?? '';

    const combined = [inputInstructions, requestInstructions].filter(Boolean).join('\n\n');
    return combined || undefined;
  }

  /**
   * Extract assistant content from AgentState after execution
   */
  private extractAssistantContent(state: AgentState): string {
    if (!state.messages?.length) return '';

    for (let i = state.messages.length - 1; i >= 0; i--) {
      const msg = state.messages[i];
      if (msg.role === 'assistant' && msg.content) {
        return typeof msg.content === 'string' ? msg.content : '';
      }
    }

    return '';
  }

  /**
   * Extract full output items from AgentState messages, including tool calls.
   * Converts assistant tool_calls → function_call items,
   * tool result messages → function_call_output items,
   * and final assistant message → message item.
   */
  private extractOutputItems(
    state: AgentState,
    responseId: string,
  ): { output: OutputItem[]; outputText: string } {
    if (!state.messages?.length) return { output: [], outputText: '' };

    const output: OutputItem[] = [];
    let outputText = '';
    let itemCounter = 0;

    // A failed operation may still hold the conversation from earlier turns.
    let messages = state.messages;
    if (state.status === 'error') {
      const sourceId = state.origin?.sourceMessageId;
      const source = sourceId ? messages.findIndex((msg) => msg.id === sourceId) : -1;
      const start = source >= 0 ? source : messages.findLastIndex((msg) => msg.role === 'user');
      messages = messages.slice(start + 1);
    }

    for (const msg of messages) {
      if (msg.role === 'assistant') {
        const hasToolCalls = msg.tool_calls && msg.tool_calls.length > 0;

        // Emit message item for assistant text content (even when tool_calls are present)
        const content = typeof msg.content === 'string' ? msg.content : '';
        if (content) {
          outputText = content;
          output.push({
            content: [
              { annotations: [], logprobs: [], text: content, type: 'output_text' as const },
            ],
            id: `msg_${responseId}_${itemCounter++}`,
            role: 'assistant' as const,
            status: 'completed' as const,
            type: 'message' as const,
          });
        }

        // Handle tool_calls from assistant
        if (hasToolCalls) {
          for (const toolCall of msg.tool_calls) {
            // Decode internal tool name format back to display name
            const fnName = this.decodeToolName(toolCall.function?.name ?? '');
            output.push({
              arguments: toolCall.function?.arguments ?? '{}',
              call_id: toolCall.id ?? `call_${itemCounter}`,
              id: `fc_${responseId}_${itemCounter++}`,
              name: fnName,
              status: 'completed' as const,
              type: 'function_call' as const,
            });
          }
        }
      } else if (msg.role === 'tool') {
        output.push({
          call_id: msg.tool_call_id ?? '',
          id: `fco_${responseId}_${itemCounter++}`,
          output: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content),
          status: 'completed' as const,
          type: 'function_call_output' as const,
        });
      }
    }

    return { output, outputText };
  }

  /**
   * Decode internal tool name format to display name.
   * - lobe-client-fn____get_weather → get_weather
   * - lobe-cloud-sandbox____executeCode → lobe-cloud-sandbox/executeCode
   * - my-plugin____myApi____mcp → my-plugin/myApi (legacy 3-segment still tolerated)
   */
  private decodeToolName(rawName: string): string {
    const SEPARATOR = '____';
    if (rawName.startsWith(`lobe-client-fn${SEPARATOR}`)) {
      return rawName.slice(`lobe-client-fn${SEPARATOR}`.length);
    }
    const parts = rawName.split(SEPARATOR);
    if (parts.length >= 2) {
      // parts[0] = identifier, parts[1] = apiName, parts[2+] = type (ignored for display)
      return `${parts[0]}/${parts[1]}`;
    }
    return rawName;
  }

  /**
   * Extract usage from AgentState
   */
  private extractUsage(state: AgentState): ResponseUsage {
    const tokens = state.usage?.llm?.tokens;
    return {
      input_tokens: tokens?.input ?? 0,
      input_tokens_details: { cached_tokens: tokens?.cachedInput ?? 0 },
      output_tokens: tokens?.output ?? 0,
      total_tokens: tokens?.total ?? 0,
    };
  }

  /**
   * Authorize a run before anything is created or read, mirroring the tRPC
   * `aiAgent.execAgent` chain: workspace `message:create` capability (denies a
   * viewer), `use` on the agent and every parent group, and `use` on the
   * conversation a `previous_response_id` continues.
   *
   * The topic lookup fails closed on ids the caller cannot see at all: in
   * personal mode `TopicModel` only resolves the caller's own rows, and in
   * workspace mode — where every member's topic is readable — the resource
   * guard still has to pass, so a colleague's private conversation cannot be
   * pulled into context or written back.
   */
  async assertRunAuthorized(params: CreateResponseRequest): Promise<void> {
    const permission = await this.resolveOperationPermission('MESSAGE_CREATE');
    if (!permission.isPermitted) {
      throw this.createAuthorizationError(
        permission.message || 'No permission to create a response',
      );
    }

    const previousTopicId = params.previous_response_id
      ? this.extractTopicIdFromResponseId(params.previous_response_id)
      : null;
    let previousTopic: Awaited<ReturnType<TopicModel['findById']>>;
    if (previousTopicId) {
      previousTopic = await new TopicModel(this.db, this.userId, this.workspaceId).findById(
        previousTopicId,
      );
      if (!previousTopic) {
        throw this.createNotFoundError('The previous response was not found');
      }
    }

    await assertCanUseWorkspaceAgent({
      agentId: params.model,
      db: this.db,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });
    await assertCanUseAgentRunConversation({
      db: this.db,
      topicId: previousTopicId,
      userId: this.userId,
      workspaceId: this.workspaceId,
    });

    // A request carrying tool outputs resumes the run parked on this topic,
    // which executes the parked operation's agent — not `params.model`. Check
    // that agent here too, so its denial is an HTTP refusal instead of a
    // `status: "failed"` body or an SSE event on an already-opened stream.
    if (previousTopicId && this.extractFunctionCallOutputs(params.input).length > 0) {
      const parked = await resolveParkedCallerRun({
        agentRuntimeService: new AgentRuntimeService(this.db, this.userId, {
          queueService: null,
          workspaceId: this.workspaceId,
        }),
        db: this.db,
        topicId: previousTopicId,
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
      if (parked) {
        await assertCanResumeParkedRun({
          db: this.db,
          run: parked,
          userId: this.userId,
          workspaceId: this.workspaceId,
        });
        // A run that is not over ends on its engine, whatever the topic was switched to.
        return;
      }
    }

    if (previousTopic) await assertLegacyTopic(this.db, previousTopic.id);
  }

  /**
   * Start the run a request asks for. Function call outputs for a run parked on
   * the caller's tools resume that same run; anything else creates a new
   * operation (model field = agent id) without auto-start.
   */
  private async startRun(
    params: CreateResponseRequest,
    options: { agentRuntimeService: AgentRuntimeService; stream: boolean },
  ): Promise<{ operationId: string; resumed?: boolean; topicId?: string }> {
    // Resolve topicId from previous_response_id for multi-turn
    const previousTopicId = params.previous_response_id
      ? this.extractTopicIdFromResponseId(params.previous_response_id)
      : null;
    const functionCallOutputs = this.extractFunctionCallOutputs(params.input);
    const isResumeFlow = functionCallOutputs.length > 0 && !!previousTopicId;

    if (params.strict_tool_resume && !isResumeFlow) {
      throw new ClientToolResumeError(
        'Strict tool resume requires previous_response_id and function_call_output items.',
      );
    }

    if (isResumeFlow) {
      const resumed = await resumeParkedClientTools({
        agentRuntimeService: options.agentRuntimeService,
        db: this.db,
        outputs: functionCallOutputs,
        topicId: previousTopicId,
        userId: this.userId,
        workspaceId: this.workspaceId,
      });
      if (resumed) return { ...resumed, resumed: true, topicId: previousTopicId };
      if (params.strict_tool_resume) {
        throw new ClientToolResumeError(
          'The response is no longer waiting for these tool outputs.',
        );
      }
    }

    const instructions = this.buildInstructions(params);
    // No parked run to hand the outputs to: they become the next turn's prompt.
    const prompt = isResumeFlow
      ? this.buildToolResultPrompt(functionCallOutputs)
      : this.extractPrompt(params.input);
    const files = isResumeFlow ? undefined : this.extractInputImages(params.input);

    this.log('info', 'Creating response via execAgent', {
      hasInstructions: !!instructions,
      isResumeFlow,
      model: params.model,
      previousTopicId,
      prompt: prompt.slice(0, 50),
    });

    const additionalPluginIds = this.extractHostedToolIds(params.tools);
    const functionTools = this.extractFunctionTools(params.tools);
    const aiAgentService = new AiAgentService(this.db, this.userId, {
      workspaceId: this.workspaceId,
    });
    const execResult = await aiAgentService.execAgent({
      additionalPluginIds: additionalPluginIds.length > 0 ? additionalPluginIds : undefined,
      agentId: params.model,
      apiKeyId: this.apiKeyId,
      oauthClientId: this.oauthClientId,
      appContext: previousTopicId ? { topicId: previousTopicId } : undefined,
      autoStart: false,
      exclusivePluginIds: params.tools_mode === 'exclusive' ? additionalPluginIds : undefined,
      files,
      functionTools: functionTools.length > 0 ? functionTools : undefined,
      instructions,
      prompt,
      stream: options.stream,
      trigger: 'openapi',
    });

    if (!execResult.success) {
      throw new Error(execResult.error || 'Failed to create agent operation');
    }

    return { operationId: execResult.operationId, topicId: execResult.topicId };
  }

  /**
   * Create a response (non-streaming)
   * Calls execAgent with autoStart: false, then executeSync to wait for completion
   */
  async createResponse(params: CreateResponseRequest): Promise<ResponseObject> {
    const createdAt = Math.floor(Date.now() / 1000);

    // Kept outside the `try` below: an authorization refusal is an HTTP error,
    // not a `status: "failed"` response object.
    await this.assertRunAuthorized(params);

    try {
      const agentRuntimeService = new AgentRuntimeService(this.db, this.userId, {
        queueService: null,
        workspaceId: this.workspaceId,
      });
      const run = await this.startRun(params, { agentRuntimeService, stream: false });

      // Generate response ID encoding topicId for multi-turn support
      const responseId = this.generateResponseId(run.topicId);

      // 2. Execute synchronously to completion
      const finalState = await executeResponseRun(agentRuntimeService, run);

      // 3. Extract results from final state
      const { output, outputText } = this.extractOutputItems(finalState, responseId);
      const usage = this.extractUsage(finalState);

      const parkedReason = parkedOnToolsReason(finalState);
      const isClientToolInterrupt = !!parkedReason;
      if (isClientToolInterrupt)
        output.push(...pendingFunctionCallItems(finalState, output, responseId));

      const failed = finalState.status === 'error';
      return this.buildResponseObject({
        completedAt: isClientToolInterrupt || failed ? null : Math.floor(Date.now() / 1000),
        createdAt,
        error: failed ? responseError(finalState.error) : undefined,
        id: responseId,
        incompleteDetails: parkedReason ? { reason: parkedReason } : undefined,
        output,
        outputText,
        params,
        status: isClientToolInterrupt ? 'incomplete' : failed ? 'failed' : 'completed',
        usage,
      });
    } catch (error) {
      // Shared-service refusals (resource guards — including the parked-run
      // check inside a resume that raced the preflight) are HTTP errors, not
      // `status: "failed"` response objects.
      if (error instanceof Error && error.name === 'TRPCError') throw error;

      const errorResponseId = this.generateResponseId();
      this.log('error', 'Response creation failed', { error, responseId: errorResponseId });

      return this.buildResponseObject({
        createdAt,
        error: responseError(error),
        id: errorResponseId,
        output: [],
        outputText: '',
        params,
        status: 'failed',
      });
    }
  }

  /**
   * Create a streaming response with real token-level streaming
   * Subscribes to Agent Runtime stream events and converts to OpenResponses SSE events
   */
  async *createStreamingResponse(
    params: CreateResponseRequest,
  ): AsyncGenerator<ResponseStreamEvent> {
    const createdAt = Math.floor(Date.now() / 1000);
    let sequenceNumber = 0;
    // Set once the run has a subscription to release; the `finally` below runs
    // even when the consumer closes this generator early (client disconnect).
    let releaseStream: (() => Promise<void>) | undefined;

    try {
      // Inside the generator the refusal can only degrade to a `response.failed`
      // event; the controller repeats this check before opening SSE so a denied
      // request never sees a 200.
      await this.assertRunAuthorized(params);

      // 1. Run the operation on the gateway-aware stream pipeline, with this
      // generator's own subscription on a private in-memory manager.
      //
      // `execAgent` registers a new operation with the agent-gateway Durable
      // Object (`publishAgentRuntimeInit`), and a run parked on client tools is
      // still registered there; that DO only closes the session on an
      // `agent_runtime_end`. Executing on a
      // manager nothing mirrors leaves the DO holding a run that finished long
      // ago as `running`, so its inactivity watchdog abandons the operation
      // ~10 minutes later — writing an `Operation abandoned: inactivity_watchdog`
      // failure on top of a turn that already succeeded, and handing the API
      // caller an error after the response it already received. Going through
      // `createStreamEventManager` puts every event, terminal included, on the
      // gateway.
      //
      // The events this generator consumes stay push-style from the process that
      // produces them: the subscription hangs off a private in-memory manager
      // rather than taking a second Redis subscriber's connection per streamed
      // request.
      //
      // `deferPushes` matches `AgentRuntimeService`'s own default: without it a
      // `stream_end` / `message_patch` step would block on its gateway HTTP push
      // (up to 5s whenever the gateway is slow). The `finally` below drains what
      // this invocation deferred, which is what the option requires.
      const localStreamManager = new InMemoryStreamEventManager();
      const streamEventManager = createStreamEventManager({
        deferPushes: true,
        inner: localStreamManager,
      });
      const agentRuntimeService = new AgentRuntimeService(this.db, this.userId, {
        queueService: null,
        streamEventManager,
        workspaceId: this.workspaceId,
      });

      // 2. Start the run (before generating responseId so we have topicId)
      const run = await this.startRun(params, { agentRuntimeService, stream: true });
      const operationId = run.operationId;

      // Generate response ID encoding topicId for multi-turn support
      const responseId = this.generateResponseId(run.topicId);

      const response = this.buildResponseObject({
        createdAt,
        id: responseId,
        output: [],
        outputText: '',
        params,
        status: 'in_progress',
      });

      // Emit response.created + response.in_progress
      yield { response, sequence_number: sequenceNumber++, type: 'response.created' as const };
      yield {
        response,
        sequence_number: sequenceNumber++,
        type: 'response.in_progress' as const,
      };

      // 3. Setup async event queue to bridge push events → pull-based generator
      const eventQueue: StreamEvent[] = [];
      let resolveWaiting: (() => void) | null = null;
      let executionDone = false;

      const unsubscribe = localStreamManager.subscribe(operationId, (events) => {
        eventQueue.push(...events);
        if (resolveWaiting) {
          resolveWaiting();
          resolveWaiting = null;
        }
      });

      // Released in the `finally` below, which also covers this generator being
      // closed early when the API client disconnects mid-stream.
      releaseStream = async () => {
        unsubscribe();
        // Make sure the gateway pushes this invocation issued — including the
        // terminal event that closes the DO session — land before the function
        // can be frozen. Nothing else guarantees an unawaited push survives the
        // end of the request.
        await streamEventManager.drainPushes?.(operationId);
      };

      // Helper to wait for next event batch
      const waitForEvents = (): Promise<void> =>
        new Promise((resolve) => {
          if (eventQueue.length > 0 || executionDone) {
            resolve();
          } else {
            resolveWaiting = resolve;
          }
        });

      // 4. Start execution in background
      let finalState: AgentState | undefined;
      const executionPromise = executeResponseRun(agentRuntimeService, run)
        .then((state) => {
          finalState = state;
        })
        .catch((err) => {
          finalState = { error: err, status: 'error' } as AgentState;
          this.log('error', 'Streaming execution failed', { error: err, responseId });
        })
        .finally(() => {
          executionDone = true;
          if (resolveWaiting) {
            resolveWaiting();
            resolveWaiting = null;
          }
        });

      // 5. Process stream events and emit output items
      let accumulatedText = '';
      let currentOutputIndex = 0;
      let itemCounter = 0;
      let textMessageStarted = false;

      // Track active (in-progress) tool calls for proper incremental streaming
      const activeToolCalls = new Map<
        string,
        { fcItemId: string; name: string; outputIndex: number; prevArguments: string }
      >();
      let currentTextItemId = '';

      // On failure the state can lag behind the stream, or be missing altogether.
      const streamed = { output: [] as OutputItem[], outputText: '' };
      const recordItem = (item: OutputItem) => {
        streamed.output.push(item);
        return item;
      };

      const startTextMessage = function* (seq: { n: number }) {
        if (textMessageStarted) return;
        textMessageStarted = true;
        currentTextItemId = `msg_${responseId}_${itemCounter++}`;
        const item: OutputItem = {
          content: [{ annotations: [], logprobs: [], text: '', type: 'output_text' as const }],
          id: currentTextItemId,
          role: 'assistant' as const,
          status: 'in_progress' as const,
          type: 'message' as const,
        };
        yield {
          item,
          output_index: currentOutputIndex,
          sequence_number: seq.n++,
          type: 'response.output_item.added' as const,
        };
        yield {
          content_index: 0,
          item_id: currentTextItemId,
          output_index: currentOutputIndex,
          part: { annotations: [], logprobs: [], text: '', type: 'output_text' as const },
          sequence_number: seq.n++,
          type: 'response.content_part.added' as const,
        };
      };

      const finishTextMessage = function* (seq: { n: number }, text: string) {
        if (!textMessageStarted) return;
        textMessageStarted = false;
        // A reasoning-only step closes an empty message after the last visible text.
        if (text) streamed.outputText = text;

        yield {
          content_index: 0,
          item_id: currentTextItemId,
          logprobs: [],
          output_index: currentOutputIndex,
          sequence_number: seq.n++,
          text,
          type: 'response.output_text.done' as const,
        };
        yield {
          content_index: 0,
          item_id: currentTextItemId,
          output_index: currentOutputIndex,
          part: { annotations: [], logprobs: [], text, type: 'output_text' as const },
          sequence_number: seq.n++,
          type: 'response.content_part.done' as const,
        };
        yield {
          item: recordItem({
            content: [{ annotations: [], logprobs: [], text, type: 'output_text' as const }],
            id: currentTextItemId,
            role: 'assistant' as const,
            status: 'completed' as const,
            type: 'message' as const,
          }),
          output_index: currentOutputIndex,
          sequence_number: seq.n++,
          type: 'response.output_item.done' as const,
        };
        currentOutputIndex++;
      };

      const finishActiveToolCalls = function* (seq: { n: number }) {
        for (const [callId, tc] of activeToolCalls) {
          yield {
            arguments: tc.prevArguments || '{}',
            item_id: tc.fcItemId,
            output_index: tc.outputIndex,
            sequence_number: seq.n++,
            type: 'response.function_call_arguments.done' as const,
          };
          yield {
            item: recordItem({
              arguments: tc.prevArguments || '{}',
              call_id: callId,
              id: tc.fcItemId,
              name: tc.name,
              status: 'completed' as const,
              type: 'function_call' as const,
            }),
            output_index: tc.outputIndex,
            sequence_number: seq.n++,
            type: 'response.output_item.done' as const,
          };
        }
        if (activeToolCalls.size > 0) {
          currentOutputIndex += activeToolCalls.size;
          activeToolCalls.clear();
        }
      };

      // Shared mutable sequence counter for generators
      const seq = { n: sequenceNumber };

      while (!executionDone || eventQueue.length > 0) {
        await waitForEvents();

        while (eventQueue.length > 0) {
          const event = eventQueue.shift()!;

          if (event.type === 'stream_chunk') {
            const chunk = event.data as StreamChunkData;

            if (chunk.chunkType === 'text' && chunk.content) {
              // Start text message output item if not already started
              yield* startTextMessage(seq);

              accumulatedText += chunk.content;
              yield {
                content_index: 0,
                delta: chunk.content,
                item_id: currentTextItemId,
                logprobs: [],
                output_index: currentOutputIndex,
                sequence_number: seq.n++,
                type: 'response.output_text.delta' as const,
              };
            } else if (chunk.chunkType === 'tools_calling' && chunk.toolsCalling) {
              // Close any open text message before emitting tool calls
              yield* finishTextMessage(seq, accumulatedText);
              accumulatedText = '';

              // Stream tool call deltas incrementally within stable output items
              for (const toolCall of chunk.toolsCalling) {
                const callId = toolCall.id;
                const existing = activeToolCalls.get(callId);

                if (!existing) {
                  // First time seeing this tool call — emit output_item.added
                  const fcItemId = `fc_${responseId}_${itemCounter++}`;
                  const isClientTool = toolCall.identifier === 'lobe-client-fn';
                  const toolDisplayName = isClientTool
                    ? toolCall.apiName
                    : `${toolCall.identifier}/${toolCall.apiName}`;
                  const outputIndex = currentOutputIndex + activeToolCalls.size;

                  activeToolCalls.set(callId, {
                    fcItemId,
                    name: toolDisplayName,
                    outputIndex,
                    prevArguments: '',
                  });

                  yield {
                    item: {
                      arguments: '',
                      call_id: callId,
                      id: fcItemId,
                      name: toolDisplayName,
                      status: 'in_progress' as const,
                      type: 'function_call' as const,
                    } as OutputItem,
                    output_index: outputIndex,
                    sequence_number: seq.n++,
                    type: 'response.output_item.added' as const,
                  };

                  // Emit initial delta if arguments already present
                  if (toolCall.arguments) {
                    activeToolCalls.get(callId)!.prevArguments = toolCall.arguments;
                    yield {
                      delta: toolCall.arguments,
                      item_id: fcItemId,
                      output_index: outputIndex,
                      sequence_number: seq.n++,
                      type: 'response.function_call_arguments.delta' as const,
                    };
                  }
                } else {
                  // Subsequent chunk — compute incremental delta
                  const currentArgs = toolCall.arguments ?? '';
                  const delta = currentArgs.slice(existing.prevArguments.length);

                  if (delta) {
                    existing.prevArguments = currentArgs;
                    yield {
                      delta,
                      item_id: existing.fcItemId,
                      output_index: existing.outputIndex,
                      sequence_number: seq.n++,
                      type: 'response.function_call_arguments.delta' as const,
                    };
                  }
                }
              }
            } else if (chunk.chunkType === 'reasoning' && chunk.reasoning) {
              // Emit reasoning as text delta (within a text message)
              yield* startTextMessage(seq);
            }
          } else if (event.type === 'tool_end') {
            // Finalize any remaining active tool calls before emitting tool output
            yield* finishActiveToolCalls(seq);

            // Emit function_call_output for completed tool execution
            const toolData = event.data as {
              isSuccess: boolean;
              payload: { toolCalling: { id: string } };
              result: { content: string };
            };
            const fcoItemId = `fco_${responseId}_${itemCounter++}`;

            yield {
              item: {
                call_id: toolData.payload.toolCalling.id,
                id: fcoItemId,
                output: toolData.result?.content ?? '',
                status: 'completed' as const,
                type: 'function_call_output' as const,
              } as OutputItem,
              output_index: currentOutputIndex,
              sequence_number: seq.n++,
              type: 'response.output_item.added' as const,
            };
            yield {
              item: recordItem({
                call_id: toolData.payload.toolCalling.id,
                id: fcoItemId,
                output: toolData.result?.content ?? '',
                status: 'completed' as const,
                type: 'function_call_output' as const,
              }),
              output_index: currentOutputIndex,
              sequence_number: seq.n++,
              type: 'response.output_item.done' as const,
            };
            currentOutputIndex++;
          } else if (event.type === 'stream_retry') {
            // LLM retry — discard stale tool call state from the failed attempt
            // so we don't emit phantom function_calls on final flush
            activeToolCalls.clear();
          }
        }
      }

      // Finalize any in-progress tool calls
      yield* finishActiveToolCalls(seq);

      // Close any remaining open text message
      yield* finishTextMessage(seq, accumulatedText);
      sequenceNumber = seq.n;

      // 6. Wait for execution to fully complete
      await executionPromise;

      const failure = finalState?.status === 'error' ? responseError(finalState.error) : null;
      // Failed runs must not fall back to an assistant message from an earlier turn.
      if (!accumulatedText && finalState && !failure) {
        accumulatedText = this.extractAssistantContent(finalState);
      }

      const usage = finalState
        ? this.extractUsage(finalState)
        : { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

      // 7. Prefer the items this request actually emitted on failure.
      const fullOutput =
        failure && streamed.output.length
          ? streamed
          : finalState
            ? this.extractOutputItems(finalState, responseId)
            : { output: [], outputText: accumulatedText };

      // Determine if the agent stopped to wait on tools (the caller's, or a mixed batch)
      const parkedReason = parkedOnToolsReason(finalState);
      const isClientToolInterrupt = !!parkedReason;

      if (isClientToolInterrupt) {
        yield {
          response: {
            ...response,
            completed_at: null,
            incomplete_details: { reason: parkedReason },
            output: fullOutput.output,
            output_text: fullOutput.outputText || accumulatedText,
            status: 'incomplete' as any,
            usage: {
              input_tokens: usage.input_tokens,
              input_tokens_details: {
                cached_tokens: usage.input_tokens_details?.cached_tokens ?? 0,
              },
              output_tokens: usage.output_tokens,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: usage.total_tokens,
            },
          },
          sequence_number: sequenceNumber,
          type: 'response.incomplete' as const,
        };
      } else {
        yield {
          response: {
            ...response,
            completed_at: failure ? null : Math.floor(Date.now() / 1000),
            error: failure,
            output: fullOutput.output,
            output_text: fullOutput.outputText || accumulatedText,
            status: failure ? 'failed' : 'completed',
            usage: {
              input_tokens: usage.input_tokens,
              input_tokens_details: {
                cached_tokens: usage.input_tokens_details?.cached_tokens ?? 0,
              },
              output_tokens: usage.output_tokens,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: usage.total_tokens,
            },
          },
          sequence_number: sequenceNumber,
          type: failure ? 'response.failed' : 'response.completed',
        };
      }
    } catch (error) {
      const errorResponseId = this.generateResponseId();
      this.log('error', 'Streaming response failed', { error, responseId: errorResponseId });

      const errorResponse = this.buildResponseObject({
        createdAt,
        error: responseError(error),
        id: errorResponseId,
        output: [],
        outputText: '',
        params,
        status: 'failed',
      });

      yield {
        response: errorResponse,
        sequence_number: sequenceNumber,
        type: 'response.failed' as const,
      };
    } finally {
      // Runs on the normal path and when the consumer closes this generator
      // early, so a client that disconnects mid-stream still releases the
      // subscription and flushes the gateway pushes it triggered.
      await releaseStream?.();
    }
  }

  /**
   * Generate a response ID.
   * Uses topicId directly as the response ID for multi-turn support.
   * When no topicId is available, generates a random ID.
   */
  private generateResponseId(topicId?: string): string {
    if (topicId) return topicId;

    const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let id = '';
    for (let i = 0; i < 24; i++) {
      id += chars[Math.floor(Math.random() * chars.length)];
    }
    return id;
  }

  /**
   * Extract topicId from a response ID (previous_response_id).
   * Since response ID is the topicId itself, just return it directly.
   */
  private extractTopicIdFromResponseId(responseId: string): string | null {
    return responseId || null;
  }

  private buildResponseObject(opts: {
    completedAt?: number | null;
    createdAt: number;
    error?: ResponseError;
    id: string;
    incompleteDetails?: { reason: string };
    output: OutputItem[];
    outputText: string;
    params: CreateResponseRequest;
    status: ResponseObject['status'];
    usage?: ResponseUsage;
  }): ResponseObject {
    const p = opts.params as Record<string, any>;
    return {
      background: p.background ?? false,
      completed_at: opts.completedAt ?? null,
      created_at: opts.createdAt,
      error: opts.error ?? null,
      frequency_penalty: p.frequency_penalty ?? 0,
      id: opts.id,
      incomplete_details: opts.incompleteDetails ?? null,
      instructions: opts.params.instructions ?? null,
      max_output_tokens: opts.params.max_output_tokens ?? null,
      max_tool_calls: p.max_tool_calls ?? null,
      metadata: opts.params.metadata ?? {},
      model: opts.params.model,
      object: 'response',
      output: opts.output,
      output_text: opts.outputText,
      parallel_tool_calls: opts.params.parallel_tool_calls ?? true,
      presence_penalty: p.presence_penalty ?? 0,
      previous_response_id: opts.params.previous_response_id ?? null,
      prompt_cache_key: p.prompt_cache_key ?? null,
      reasoning: opts.params.reasoning ?? null,
      safety_identifier: p.safety_identifier ?? null,
      service_tier: p.service_tier ?? 'default',
      status: opts.status,
      store: p.store ?? true,
      temperature: opts.params.temperature ?? 1,
      text: { format: { type: 'text' } },
      tool_choice: opts.params.tool_choice ?? 'auto',
      tools: opts.params.tools?.map((t: any) => ({ ...t, strict: t.strict ?? null })) ?? [],
      top_logprobs: p.top_logprobs ?? 0,
      top_p: opts.params.top_p ?? 1,
      truncation:
        opts.params.truncation && typeof opts.params.truncation === 'object'
          ? opts.params.truncation.type
          : (opts.params.truncation ?? 'disabled'),
      usage: {
        input_tokens: opts.usage?.input_tokens ?? 0,
        input_tokens_details: {
          cached_tokens: opts.usage?.input_tokens_details?.cached_tokens ?? 0,
        },
        output_tokens: opts.usage?.output_tokens ?? 0,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: opts.usage?.total_tokens ?? 0,
      },
      user: opts.params.user ?? null,
    } as any;
  }
}
