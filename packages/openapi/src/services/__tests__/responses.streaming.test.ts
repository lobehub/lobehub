import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InMemoryStreamEventManager } from '@/server/modules/AgentRuntime/InMemoryStreamEventManager';

import { ResponseObjectSchema } from '../../types/responses.type';
import type * as ResumeModule from '../client-tool-resume.responses';
import { ResponsesService } from '../responses.service';

const {
  assertAgentMock,
  assertConversationMock,
  createStreamEventManagerMock,
  drainPushesMock,
  executeResponseRunMock,
  executeSyncMock,
  execAgentMock,
  findTopicMock,
  resumeParkedClientToolsMock,
} = vi.hoisted(() => ({
  assertAgentMock: vi.fn(),
  assertConversationMock: vi.fn(),
  createStreamEventManagerMock: vi.fn(),
  drainPushesMock: vi.fn(),
  executeResponseRunMock: vi.fn(),
  executeSyncMock: vi.fn(),
  execAgentMock: vi.fn(),
  findTopicMock: vi.fn(),
  resumeParkedClientToolsMock: vi.fn(),
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: createStreamEventManagerMock,
}));
vi.mock('@/server/services/agentRuntime', () => ({
  AgentRuntimeService: class {
    executeSync = executeSyncMock;
  },
}));
vi.mock('@/server/services/aiAgent', () => ({
  AiAgentService: class {
    execAgent = execAgentMock;
  },
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    findById = findTopicMock;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/workspaceAgentGuard', () => ({
  assertCanUseWorkspaceAgent: assertAgentMock,
}));
vi.mock('@/server/routers/lambda/aiAgent/guards', () => ({
  assertCanUseAgentRunConversation: assertConversationMock,
}));
vi.mock('../client-tool-resume.responses', async (importOriginal) => {
  const actual = await importOriginal<typeof ResumeModule>();
  executeResponseRunMock.mockImplementation(actual.executeResponseRun);
  return {
    ...actual,
    executeResponseRun: executeResponseRunMock,
    resumeParkedClientTools: resumeParkedClientToolsMock,
  };
});
vi.mock('../../common/base.service', () => ({
  BaseService: class {
    db: any = null;
    userId = 'user_1';
    workspaceId = 'ws_1';
    constructor() {}
    log() {}
    resolveOperationPermission = vi.fn().mockResolvedValue({ isPermitted: true });
    createAuthorizationError(message: string) {
      return Object.assign(new Error(message), { name: 'AuthorizationError' });
    }
    createNotFoundError(message: string) {
      return Object.assign(new Error(message), { name: 'NotFoundError' });
    }
  },
}));

// Authorization happy path for every test here: these files exercise the run
// and streaming machinery, with `responses.authorization.test.ts` owning the
// denial matrix.
beforeEach(() => {
  assertAgentMock.mockResolvedValue(undefined);
  assertConversationMock.mockResolvedValue(undefined);
  findTopicMock.mockResolvedValue({ id: 'tpc_1' });
});

const buildService = () => new (ResponsesService as any)(null, 'user_1', { workspaceId: 'ws_1' });

/** The private in-memory manager the service took from the factory. */
const subscribedManager = (): InMemoryStreamEventManager =>
  createStreamEventManagerMock.mock.calls[0][0].inner;

const remainingSubscribers = (manager: InMemoryStreamEventManager, operationId: string): number =>
  ((manager as any).subscribers.get(operationId) ?? []).length;

/** Publish one text chunk through the manager, standing in for the runtime. */
const publishChunk = async (operationId: string, content: string) => {
  await subscribedManager().publishStreamChunk(operationId, 0, { chunkType: 'text', content });
};

describe('ResponsesService.createStreamingResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    drainPushesMock.mockResolvedValue(undefined);
    execAgentMock.mockResolvedValue({ operationId: 'op_1', success: true, topicId: 'tpc_1' });
    createStreamEventManagerMock.mockReturnValue({ drainPushes: drainPushesMock });
  });

  const params = { input: 'continue', model: 'agt_1', previous_response_id: 'tpc_1' };
  const history = [
    { content: 'old answer', role: 'assistant' },
    { content: 'continue', id: 'user_turn', role: 'user' },
  ];
  const streamEvents = async () => {
    const events = [];
    for await (const event of buildService().createStreamingResponse(params)) events.push(event);
    return events;
  };

  it.each([
    { body: { tier: 'pro' }, message: /plan/i, stream: false },
    { body: { reason: 'not_onboarded' }, message: /onboarding/i, stream: true },
  ])(
    'reports the classified reason for a 403 (stream=$stream)',
    async ({ body, message, stream }) => {
      const error = { body, message: 'private provider details', type: 403 };
      if (stream) executeSyncMock.mockRejectedValue(error);
      else executeSyncMock.mockResolvedValue({ error, messages: history, status: 'error' });

      const response = stream
        ? (await streamEvents()).at(-1)?.response
        : await buildService().createResponse(params);
      expect(response.error).toEqual({
        code: 'model_error',
        message: expect.stringMatching(message),
      });
      expect(JSON.stringify(response)).not.toContain('private provider details');
    },
  );

  it.each([{ code: 'RateLimitExceeded' }, { code: ['PlanModelNotIncluded'] }])(
    'ignores a mismatched or invalid 403 code ($code)',
    async ({ code }) => {
      executeSyncMock.mockRejectedValue({ code, message: 'private provider details', type: 403 });
      const response = await buildService().createResponse(params);
      expect(response.error).toEqual({
        code: 'server_error',
        message: 'The request could not be completed.',
      });
    },
  );

  it.each([false, true])(
    'reports a failed run without provider details (stream=%s)',
    async (stream) => {
      executeSyncMock.mockResolvedValue({
        error: { body: { message: 'private provider details' }, type: 'InvalidProviderAPIKey' },
        messages: history,
        status: 'error',
      });
      const response = stream
        ? (await streamEvents()).at(-1)?.response
        : await buildService().createResponse(params);

      expect(ResponseObjectSchema.parse(response)).toMatchObject({
        completed_at: null,
        error: { code: 'model_error', message: expect.stringMatching(/API key/i) },
        output: [],
        output_text: '',
        status: 'failed',
      });
      expect(JSON.stringify(response)).not.toContain('private provider details');
    },
  );

  it.each([false, true])(
    'returns just the streamed partial when execution fails (reject=%s)',
    async (reject) => {
      executeSyncMock.mockImplementation(async () => {
        await publishChunk('op_1', 'par');
        await publishChunk('op_1', 'tial');
        const error = { errorType: 'RateLimitExceeded', message: 'private provider details' };
        if (reject) throw error;
        return { error, messages: history, status: 'error' };
      });

      const events = await streamEvents();
      expect(events.filter((event) => event.type === 'response.failed')).toHaveLength(1);
      expect(events.some((event) => event.type === 'response.completed')).toBe(false);
      expect(events.at(-1)?.type).toBe('response.failed');
      const response = ResponseObjectSchema.parse(events.at(-1)?.response);
      expect(response).toMatchObject({
        completed_at: null,
        error: { code: 'rate_limit_error', message: expect.stringMatching(/rate limit/i) },
        output: [{ content: [{ text: 'partial' }], type: 'message' }],
        output_text: 'partial',
        status: 'failed',
      });
      expect(response.output[0]).toEqual(
        events.find((e) => e.type === 'response.output_item.done')?.item,
      );
      expect(JSON.stringify(events)).not.toContain('private provider details');
      expect(drainPushesMock).toHaveBeenCalledWith('op_1');
      expect(remainingSubscribers(subscribedManager(), 'op_1')).toBe(0);
    },
  );

  it.each([
    { answer: 'partial', expected: 'partial', reject: true },
    { answer: '  ', expected: '  ', reject: false },
    { answer: '', expected: 'Checking.', reject: false },
    { answer: '', expected: 'Checking.', reject: true },
  ])(
    'keeps the tool step and the last nonempty text on failure (%j)',
    async ({ answer, expected, reject }) => {
      executeSyncMock.mockImplementation(async () => {
        await publishChunk('op_1', 'Checking.');
        const tool = {
          apiName: 'query',
          arguments: '{}',
          id: 'call_1',
          identifier: 'search',
          type: 'builtin' as const,
        };
        await subscribedManager().publishStreamChunk('op_1', 0, {
          chunkType: 'tools_calling',
          toolsCalling: [tool],
        });
        await subscribedManager().publishStreamEvent('op_1', {
          data: { payload: { toolCalling: tool }, result: { content: 'result' } },
          stepIndex: 1,
          type: 'tool_end',
        });
        await subscribedManager().publishStreamChunk('op_1', 2, {
          chunkType: 'reasoning',
          reasoning: 'private reasoning',
        });
        if (answer)
          await subscribedManager().publishStreamChunk('op_1', 2, {
            chunkType: 'text',
            content: answer,
          });
        const error = { errorType: 429, message: 'private provider details' };
        if (reject) throw error;
        return { error, messages: history, status: 'error' };
      });

      const events = await streamEvents();
      expect(events.at(-1)?.type).toBe('response.failed');
      const response = ResponseObjectSchema.parse(events.at(-1)?.response);
      expect(response).toMatchObject({
        error: { code: 'rate_limit_error', message: 'Rate limit exceeded.' },
        output: [
          { content: [{ text: 'Checking.' }] },
          { call_id: 'call_1', name: 'search/query', type: 'function_call' },
          { call_id: 'call_1', output: 'result', type: 'function_call_output' },
          { content: [{ text: answer }] },
        ],
        output_text: expected,
        status: 'failed',
      });
      expect(response.output).toEqual(
        events.filter((e) => e.type === 'response.output_item.done').map((e) => e.item),
      );
    },
  );

  it('keeps only the current answer when a failed run returns text without deltas', async () => {
    executeSyncMock.mockResolvedValue({
      messages: [
        { content: 'previous', id: 'parent', role: 'assistant' },
        { content: 'current', role: 'assistant' },
      ],
      origin: { sourceMessageId: 'parent' },
      status: 'error',
    });
    expect((await streamEvents()).at(-1)?.response).toMatchObject({
      error: { code: 'server_error', message: 'The request could not be completed.' },
      output: [{ content: [{ text: 'current' }] }],
      output_text: 'current',
    });
  });

  it.each([false, true])('redacts errors before a run starts (stream=%s)', async (stream) => {
    execAgentMock.mockResolvedValue({ error: 'private setup details', success: false });
    const response = stream
      ? (await streamEvents()).at(-1)?.response
      : await buildService().createResponse(params);
    expect(response).toMatchObject({
      completed_at: null,
      error: { code: 'server_error', message: 'The request could not be completed.' },
      status: 'failed',
    });
    expect(executeSyncMock).not.toHaveBeenCalled();
  });

  it.each([
    ['RateLimitExceeded', 'rate_limit_error'],
    ['ContextEnginePipelineError', 'server_error'],
  ])('classifies rejected non-streaming execution (%s)', async (errorType, code) => {
    executeSyncMock.mockRejectedValue({ errorType, message: 'private' });
    const response = await buildService().createResponse(params);
    expect(response).toMatchObject({
      completed_at: null,
      error: { code, message: expect.any(String) },
      status: 'failed',
    });
    expect(JSON.stringify(response)).not.toContain('private');
  });

  it('keeps a streamed tool interruption incomplete', async () => {
    executeSyncMock.mockResolvedValue({
      interruption: { reason: 'client_tool_execution' },
      messages: [
        {
          role: 'assistant',
          tool_calls: [
            { function: { arguments: '{}', name: 'lobe-client-fn____lookup' }, id: 'call_1' },
          ],
        },
      ],
      status: 'waiting_for_async_tool',
    });
    expect((await streamEvents()).at(-1)).toMatchObject({
      response: {
        completed_at: null,
        error: null,
        incomplete_details: { reason: 'client_tool_execution' },
        output: [{ call_id: 'call_1', name: 'lookup', type: 'function_call' }],
        status: 'incomplete',
      },
      type: 'response.incomplete',
    });
  });

  it('starts the run under the API key that asked for the response', async () => {
    executeSyncMock.mockResolvedValue({ messages: [], status: 'done', stepCount: 1 });
    const service = new (ResponsesService as any)(null, 'user_1', 'ws_1', { apiKeyId: 'key_1' });

    for await (const _event of service.createStreamingResponse({ input: 'hello', model: 'agt_1' }));

    expect(execAgentMock).toHaveBeenCalledWith(expect.objectContaining({ apiKeyId: 'key_1' }));
  });

  it('mirrors the run to the gateway while streaming from a private in-memory manager', async () => {
    executeSyncMock.mockImplementation(async () => {
      await publishChunk('op_1', 'hi');
      return { messages: [], status: 'done', stepCount: 1 };
    });

    const events: any[] = [];
    for await (const event of buildService().createStreamingResponse({
      input: 'hello',
      model: 'agt_1',
    })) {
      events.push(event);
    }

    // Regression: `execAgent` registers the operation with the gateway DO, which
    // only closes the session on an `agent_runtime_end`. Running the operation
    // on a manager nothing mirrors left the DO holding a finished run as
    // `running` until its inactivity watchdog abandoned it.
    expect(createStreamEventManagerMock).toHaveBeenCalledTimes(1);
    // Must match `AgentRuntimeService`'s own setup: `deferPushes` keeps a
    // `stream_end` / `message_patch` step from blocking on its gateway HTTP
    // push, and the generator's `finally` drains what was deferred.
    expect(createStreamEventManagerMock).toHaveBeenCalledWith({
      deferPushes: true,
      inner: expect.any(InMemoryStreamEventManager),
    });
    expect(subscribedManager()).toBeInstanceOf(InMemoryStreamEventManager);

    // Streaming still works end to end, from the in-process manager.
    const deltas = events.filter((event) => event.type === 'response.output_text.delta');
    expect(deltas.map((delta) => delta.delta)).toEqual(['hi']);
    expect(events.at(-1)?.type).toBe('response.completed');
    expect(events.at(-1)?.response).toMatchObject({
      completed_at: expect.any(Number),
      error: null,
      output_text: 'hi',
      status: 'completed',
    });

    // The terminal push has to land before the invocation can be frozen.
    expect(drainPushesMock).toHaveBeenCalledWith('op_1');
    // …and the subscription is released with it.
    expect(remainingSubscribers(subscribedManager(), 'op_1')).toBe(0);
  });

  it('releases the subscription and drains pushes when the client disconnects mid-stream', async () => {
    executeSyncMock.mockImplementation(async () => {
      await publishChunk('op_1', 'hi');
      // The run never finishes: the client drops mid-stream instead.
      await new Promise(() => {});
      return { messages: [], status: 'done', stepCount: 1 };
    });

    const generator = buildService().createStreamingResponse({
      input: 'hello',
      model: 'agt_1',
    });

    // Consume up to the first streamed token, then close the generator the way
    // the controller does when its `for await` is abandoned.
    const seen: string[] = [];
    for (let step = 0; step < 10; step += 1) {
      const { done, value } = await generator.next();
      if (done) break;
      seen.push(value.type);
      if (value.type === 'response.output_text.delta') break;
    }
    expect(seen).toContain('response.output_text.delta');

    await generator.return(undefined);

    expect(drainPushesMock).toHaveBeenCalledWith('op_1');
    expect(remainingSubscribers(subscribedManager(), 'op_1')).toBe(0);
  });
});

describe('ResponsesService function call outputs', () => {
  const toolOutputRequest = {
    input: [{ call_id: 'call_1', output: 'sunny', type: 'function_call_output' as const }],
    model: 'agt_1',
    previous_response_id: 'tpc_1',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    createStreamEventManagerMock.mockReturnValue({ drainPushes: drainPushesMock });
    resumeParkedClientToolsMock.mockResolvedValue({ operationId: 'op_parked' });
    executeResponseRunMock.mockResolvedValue({ messages: [], status: 'done', stepCount: 3 });
  });

  // Regression: the outputs started a second run on the topic, which the parked
  // run still held, so every resume failed as "Topic … remained busy".
  it('continues the run parked on the caller tools instead of starting another', async () => {
    const response = await buildService().createResponse(toolOutputRequest);

    expect(resumeParkedClientToolsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        outputs: toolOutputRequest.input,
        topicId: 'tpc_1',
        userId: 'user_1',
      }),
    );
    expect(execAgentMock).not.toHaveBeenCalled();
    expect(executeResponseRunMock).toHaveBeenCalledWith(expect.anything(), {
      operationId: 'op_parked',
      resumed: true,
      topicId: 'tpc_1',
    });
    expect(response).toMatchObject({ id: 'tpc_1', status: 'completed' });
    expect(() => ResponseObjectSchema.parse(response)).not.toThrow();
  });

  it('streams the resumed run on the same response id', async () => {
    const events: any[] = [];
    for await (const event of buildService().createStreamingResponse(toolOutputRequest)) {
      events.push(event);
    }

    expect(execAgentMock).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({ response: { id: 'tpc_1' }, type: 'response.created' });
    expect(events.at(-1)?.type).toBe('response.completed');
    expect(drainPushesMock).toHaveBeenCalledWith('op_parked');
  });

  it('returns the parked call to a non-streaming caller', async () => {
    resumeParkedClientToolsMock.mockResolvedValue(undefined);
    execAgentMock.mockResolvedValue({ operationId: 'op_new', success: true, topicId: 'tpc_2' });
    executeResponseRunMock.mockResolvedValue({
      interruption: { reason: 'client_tool_execution' },
      messages: [],
      pendingToolsCalling: [
        {
          apiName: 'get_weather',
          arguments: '{"city":"Hangzhou"}',
          id: 'call_9',
          identifier: 'lobe-client-fn',
        },
      ],
      status: 'waiting_for_async_tool',
    });

    const response = await buildService().createResponse({ input: 'weather?', model: 'agt_1' });

    expect(response).toMatchObject({
      incomplete_details: { reason: 'client_tool_execution' },
      output: [{ call_id: 'call_9', name: 'get_weather', type: 'function_call' }],
      status: 'incomplete',
    });
    expect(() => ResponseObjectSchema.parse(response)).not.toThrow();
  });

  it('falls back to a new turn when nothing is parked on the topic', async () => {
    resumeParkedClientToolsMock.mockResolvedValue(undefined);
    execAgentMock.mockResolvedValue({ operationId: 'op_new', success: true, topicId: 'tpc_1' });

    await buildService().createResponse(toolOutputRequest);

    expect(execAgentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        appContext: { topicId: 'tpc_1' },
        prompt: 'Tool call call_1 returned: sunny',
      }),
    );
  });

  it.each([false, true])(
    'rejects a stale strict resume without starting a run (stream=%s)',
    async (stream) => {
      resumeParkedClientToolsMock.mockResolvedValue(undefined);
      const params = { ...toolOutputRequest, strict_tool_resume: true };
      const service = buildService();
      let response;
      if (stream) {
        const events = [];
        for await (const event of service.createStreamingResponse(params)) events.push(event);
        expect(events.at(-1)?.type).toBe('response.failed');
        response = events.at(-1)?.response;
      } else {
        response = await service.createResponse(params);
      }
      expect(response).toMatchObject({
        status: 'failed',
        error: { code: 'invalid_request_error' },
      });
      expect(() => ResponseObjectSchema.parse(response)).not.toThrow();
      expect(execAgentMock).not.toHaveBeenCalled();
      expect(executeResponseRunMock).not.toHaveBeenCalled();
    },
  );

  it('requires both a previous response and tool outputs for strict resume', async () => {
    for (const params of [
      { input: 'hello', model: 'agt_1', previous_response_id: 'tpc_1' },
      { input: toolOutputRequest.input, model: 'agt_1' },
    ]) {
      const response = await buildService().createResponse({ ...params, strict_tool_resume: true });
      expect(response).toMatchObject({
        status: 'failed',
        error: { code: 'invalid_request_error' },
      });
    }
    expect(execAgentMock).not.toHaveBeenCalled();
  });

  it('limits hosted discovery to the explicitly declared tools in exclusive mode', async () => {
    const response = await buildService().createResponse({
      input: 'Read the document',
      model: 'agt_1',
      tools: [
        { type: 'lobe-agent-documents' },
        { type: 'function', name: 'read_page', parameters: { type: 'object' } },
      ],
      tools_mode: 'exclusive',
    });
    expect(response.status).toBe('completed');
    expect(() => ResponseObjectSchema.parse(response)).not.toThrow();
    expect(execAgentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        exclusivePluginIds: ['lobe-agent-documents'],
        functionTools: [{ name: 'read_page', parameters: { type: 'object' } }],
      }),
    );
  });
});

describe('ResponsesService non-streaming response object', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    execAgentMock.mockResolvedValue({ operationId: 'op_1', success: true, topicId: 'tpc_9' });
  });

  it('matches the documented OpenResponses object for every output item kind', async () => {
    executeResponseRunMock.mockResolvedValue({
      messages: [
        {
          content: 'Checking.',
          role: 'assistant',
          tool_calls: [{ function: { arguments: '{}', name: 'search____query' }, id: 'call_1' }],
        },
        { content: 'result', role: 'tool', tool_call_id: 'call_1' },
        { content: 'Done.', role: 'assistant' },
      ],
      status: 'done',
      usage: { llm: { tokens: { input: 5, output: 7, total: 12 } } },
    });

    const response = await buildService().createResponse({
      input: 'hi',
      metadata: { source: 'test' },
      model: 'agt_1',
      tool_choice: { name: 'lookup', type: 'function' },
    });

    expect(response.output.map((item: { type: string }) => item.type)).toEqual([
      'message',
      'function_call',
      'function_call_output',
      'message',
    ]);
    expect(response.usage).toMatchObject({ input_tokens: 5, output_tokens: 7, total_tokens: 12 });
    expect(() => ResponseObjectSchema.parse(response)).not.toThrow();
  });

  it('reports the input tokens the provider read from its prompt cache', async () => {
    executeResponseRunMock.mockResolvedValue({
      messages: [{ content: 'Done.', role: 'assistant' }],
      status: 'done',
      usage: { llm: { tokens: { cachedInput: 3, input: 5, output: 7, total: 12 } } },
    });

    const response = await buildService().createResponse({ input: 'hi', model: 'agt_1' });

    expect(response.usage.input_tokens_details).toEqual({ cached_tokens: 3 });
  });
});
