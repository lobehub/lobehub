import { setImmediate } from 'node:timers/promises';

import {
  Client,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  type Transport,
} from '@modelcontextprotocol/client';
import { DispatchError } from '@modelcontextprotocol/ext-tasks/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { task } from './__tests__/fixtures/durableServer';
import {
  type McpContinuation,
  type McpInteraction,
  McpSuspended,
  McpTaskExpired,
  type RemoteTask,
} from './continuation';
import { callWithTasks, mcpTasksExtension } from './tasks';

type Wire = Parameters<Transport['send']>[0];
type Request = Extract<Wire, { id: number | string; method: string }>;
type Options = Parameters<Transport['send']>[1];
const protocol = '2026-07-28';
const binding = 'local-peer';
const answer: NonNullable<McpContinuation['continuation']> = {
  inputRequired: { resultType: 'input_required', requestState: 'opaque' },
  inputResponses: { question: { action: 'decline' } },
  round: 1,
};
const complete = { resultType: 'complete', content: [{ type: 'text', text: 'done' }] };

function report(status: string) {
  return { resultType: 'complete', ...task(status, new Date().toISOString()) };
}

function resume(overrides: Partial<RemoteTask> = {}): McpContinuation {
  return {
    binding,
    remote: {
      expiresAt: Date.now() + 60_000,
      intervalMs: 500,
      status: 'working',
      taskId: 'private-task-id',
      ...overrides,
    },
  };
}

// Leave the SDK session adapter, request framing and response schemas intact.
// Only the negotiation result and the peer at the other end are synthetic.
function peer() {
  const client = new Client({ name: 'test', version: '1.0' });
  const era = vi.spyOn(client, 'getProtocolEra').mockReturnValue('modern');
  const version = vi.spyOn(client, 'getNegotiatedProtocolVersion').mockReturnValue(protocol);
  const capabilities = vi.spyOn(client, 'getServerCapabilities').mockReturnValue({
    extensions: { [mcpTasksExtension]: {} },
  });
  const originalMessage = vi.fn<NonNullable<Transport['onmessage']>>();
  const originalClose = vi.fn();
  client.onclose = originalClose;
  const originalRequest = client.fallbackRequestHandler;
  const originalNotification = client.fallbackNotificationHandler;
  const requests: Request[] = [];
  const receive = vi.fn<(request: Request, options: Options) => void>();
  const transport: Transport = {
    close: vi.fn(),
    hasPerRequestStream: true,
    onmessage: originalMessage,
    send: async (message, options) => {
      if (!('method' in message && 'id' in message)) throw new Error('Expected a request');
      requests.push(message);
      receive(message, options);
    },
    start: vi.fn(),
  };
  const deliver = (message: Wire) => transport.onmessage?.(message);
  const reply = (id: Request['id'], result: Record<string, unknown>) =>
    deliver({ jsonrpc: '2.0', id, result });
  const controller = new AbortController();
  const suspend = vi.fn<McpInteraction['suspend']>(async () => {});
  const onProgress = vi.fn();
  const call = (state?: McpContinuation) =>
    callWithTasks(
      client,
      transport,
      binding,
      {
        interaction: { requestLegacy: vi.fn(), resume: state, suspend },
        onProgress,
        signal: controller.signal,
      },
      'ask',
      { question: 'test' },
    );
  const released = () => {
    expect(transport.onmessage).toBe(originalMessage);
    expect(client.onclose).toBe(originalClose);
    expect(client.fallbackRequestHandler).toBe(originalRequest);
    expect(client.fallbackNotificationHandler).toBe(originalNotification);
  };
  return {
    call,
    capabilities,
    client,
    controller,
    deliver,
    era,
    onProgress,
    originalClose,
    originalMessage,
    receive,
    released,
    reply,
    requests,
    suspend,
    version,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('MCP task transport', () => {
  it('isolates correlated replies and numeric progress when a later dispatch reuses the client', async () => {
    const p = peer();
    p.receive.mockImplementationOnce(({ id }) => {
      p.reply(id, complete);
      p.reply(id, { ...report('working'), resultType: 'task' });
    });
    await expect(p.call()).resolves.toEqual(complete);
    p.released();

    const first = p.requests[0];
    expect(first).toEqual({
      id: expect.any(String),
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        name: 'ask',
        arguments: { question: 'test' },
        _meta: {
          'io.modelcontextprotocol/protocolVersion': protocol,
          'io.modelcontextprotocol/clientInfo': { name: 'lobehub-mcp-client', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {
            elicitation: { form: {}, url: {} },
            extensions: { [mcpTasksExtension]: {} },
          },
          'progressToken': first.id,
        },
      },
    });

    const progress = (progressToken: Request['id']) => ({
      jsonrpc: '2.0' as const,
      method: 'notifications/progress',
      params: { message: 'private', progress: 1, total: 3, progressToken },
    });
    const stale = {
      jsonrpc: '2.0' as const,
      id: first.id,
      result: { resultType: 'complete', content: [] },
    };
    p.receive.mockImplementationOnce(({ id }) => {
      p.deliver(stale);
      p.deliver(progress(first.id));
      p.deliver({ jsonrpc: '2.0', id, method: 'ping' });
      p.deliver(progress(id));
      p.reply(id, { ...report('completed'), result: complete });
    });
    await expect(p.call(resume())).resolves.toEqual(complete);
    const second = p.requests[1];
    expect(p.requests).toHaveLength(2);
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({
      method: 'tasks/get',
      params: { taskId: 'private-task-id', _meta: { progressToken: second.id } },
    });
    expect(p.originalMessage.mock.calls.map(([message]) => message)).toEqual([
      stale,
      progress(first.id),
      { jsonrpc: '2.0', id: second.id, method: 'ping' },
    ]);
    expect(p.onProgress.mock.calls).toEqual([[{ progress: 1, total: 3 }]]);
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it.each(['legacy', 'unnegotiated', 'missing extension', 'unknown extension'])(
    'fails closed on %s without sending a task or falling back to tools/call',
    async (mode) => {
      const p = peer();
      if (mode === 'legacy') p.era.mockReturnValue('legacy');
      if (mode === 'unnegotiated') p.version.mockReturnValue(undefined);
      if (mode === 'missing extension') p.capabilities.mockReturnValue({});
      if (mode === 'unknown extension')
        p.capabilities.mockReturnValue({ extensions: { [mcpTasksExtension]: { generation: 3 } } });
      await expect(p.call(resume())).rejects.toThrow(/protocol|negotiation/);
      expect(p.requests).toHaveLength(0);
      p.released();
    },
  );

  it('does not dispatch after cancellation', async () => {
    const p = peer();
    p.controller.abort();
    await expect(p.call()).rejects.toThrow();
    expect(p.requests).toHaveLength(0);
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it('rejects an input challenge embedded inside an already completed task', async () => {
    const p = peer();
    p.receive.mockImplementation(({ id }) =>
      p.reply(id, {
        ...report('completed'),
        result: { resultType: 'input_required', requestState: 'opaque' },
      }),
    );
    await expect(p.call(resume())).rejects.toThrow();
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it.each(['tools/call', 'tasks/get'])(
    'does not return continuation data on a complete %s',
    async (method) => {
      const p = peer();
      const leaked = { ...complete, requestState: 'opaque', inputResponses: answer.inputResponses };
      p.receive.mockImplementation(({ id }) => {
        p.reply(id, method === 'tasks/get' ? { ...report('completed'), result: leaked } : leaked);
      });
      await expect(p.call(method === 'tasks/get' ? resume() : undefined)).rejects.toThrow(
        'Invalid completed',
      );
      expect(p.suspend).not.toHaveBeenCalled();
      p.released();
    },
  );

  it('cancels a silent read at the dispatch deadline and checkpoints only the next read', async () => {
    vi.useFakeTimers();
    try {
      const p = peer();
      const pending = p
        .call(resume({ expiresAt: Date.now() + 90_000 }))
        .catch((err: unknown) => err);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await pending).toBeInstanceOf(McpSuspended);
      expect(p.receive.mock.calls[0][1]?.requestSignal?.aborted).toBe(true);
      expect(p.suspend).toHaveBeenCalledWith({
        binding,
        remote: expect.objectContaining({ failedReads: 1 }),
      });
      expect(vi.getTimerCount()).toBe(0);
      p.released();
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the HTTP request when the caller cancels during dispatch', async () => {
    const p = peer();
    p.receive.mockImplementation(() => p.controller.abort());
    await expect(p.call(resume())).rejects.toThrow();
    expect(p.requests).toHaveLength(1);
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
    expect(p.receive.mock.calls[0][1]?.requestSignal?.aborted).toBe(true);
  });

  it.each(['request stream', 'client'])(
    'releases a pending read when the %s closes before a reply',
    async (event) => {
      const p = peer();
      p.receive.mockImplementation((_, options) => {
        if (event === 'client') p.client.onclose?.();
        else options?.onRequestStreamEnd?.();
      });
      let reason: unknown;
      const pending = p.call(resume()).catch((error: unknown) => {
        reason = error;
      });
      try {
        // Closing a known-dead stream must not wait for the 60 s request timeout.
        await setImmediate();
        expect(reason).toBeInstanceOf(McpSuspended);
        expect(p.suspend).toHaveBeenCalledWith({
          binding,
          remote: expect.objectContaining({ failedReads: 1 }),
        });
        expect(p.requests).toHaveLength(1);
        if (event === 'client') expect(p.originalClose).toHaveBeenCalledOnce();
      } finally {
        p.controller.abort();
        await pending;
        p.released();
      }
    },
  );
});

describe('MCP task checkpoints', () => {
  it('cancels an input wait without sending its answers or making a follow-up read', async () => {
    const p = peer();
    p.receive.mockImplementation(({ id }) => p.reply(id, { resultType: 'complete' }));
    await expect(
      p.call({ ...resume({ status: 'input_required' }), cancel: true, continuation: answer }),
    ).resolves.toEqual({ content: [], isError: true });
    expect(p.requests).toEqual([
      expect.objectContaining({
        method: 'tasks/cancel',
        params: { taskId: 'private-task-id', _meta: expect.any(Object) },
      }),
    ]);
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it.each(['tasks/cancel', 'tasks/update'])(
    'rejects an unexpected enhanced response to %s before polling',
    async (method) => {
      const p = peer();
      p.receive.mockImplementation(({ id }) =>
        p.reply(id, { resultType: 'input_required', requestState: 'opaque' }),
      );
      await expect(
        p.call({
          ...resume({ status: 'input_required' }),
          cancel: method === 'tasks/cancel',
          continuation: answer,
        }),
      ).rejects.toThrow();
      expect(p.requests.map((r) => r.method)).toEqual([method]);
      expect(p.suspend).not.toHaveBeenCalled();
      p.released();
    },
  );

  it('does not poll an unanswered challenge or cancel an expired task', async () => {
    const p = peer();
    await expect(p.call(resume({ status: 'input_required' }))).rejects.toThrow(
      'Missing MCP task input',
    );
    await expect(
      p.call({ ...resume({ expiresAt: Date.now() }), cancel: true }),
    ).rejects.toBeInstanceOf(McpTaskExpired);
    expect(p.requests).toHaveLength(0);
    p.released();
  });

  it.each([
    { status: 'unknown' },
    { status: 'working', taskId: 'other' },
    { status: 'completed', result: { content: [] } },
    { status: 'input_required' },
  ])('rejects malformed or unrelated $status reads', async (fields) => {
    const p = peer();
    p.receive.mockImplementation(({ id }) => p.reply(id, { ...report('working'), ...fields }));
    await expect(p.call(resume())).rejects.toThrow();
    expect(p.requests.map((r) => r.method)).toEqual(['tasks/get']);
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it.each(['cancelled', 'failed'])('hides peer details on a $0 terminal task', async (status) => {
    const p = peer();
    p.receive.mockImplementation(({ id }) =>
      p.reply(id, {
        ...report(status),
        statusMessage: 'opaque',
        error: { code: 1, message: 'private' },
      }),
    );
    await expect(p.call(resume())).resolves.toEqual({
      content: [{ type: 'text', text: 'Remote MCP task did not complete.' }],
      isError: true,
    });
    expect(p.suspend).not.toHaveBeenCalled();
    p.released();
  });

  it('checkpoints at most once per poll, resets failed reads and never widens the existing deadline', async () => {
    const p = peer();
    const expiresAt = Date.now() + 30_000;
    const current = { ...report('working'), pollIntervalMs: 4200, ttlMs: null };
    p.receive.mockImplementation(({ id }) => p.reply(id, current));
    await expect(p.call(resume({ expiresAt, failedReads: 4, round: 2 }))).rejects.toBeInstanceOf(
      McpSuspended,
    );
    expect(p.requests).toHaveLength(1);
    expect(p.suspend.mock.calls).toEqual([
      [
        {
          binding,
          remote: {
            taskId: current.taskId,
            status: 'working',
            createdAt: Date.parse(current.createdAt),
            updatedAt: Date.parse(current.lastUpdatedAt),
            expiresAt,
            intervalMs: 4200,
            round: 2,
          },
        },
      ],
    ]);
    p.released();
  });
});

describe('MCP task retry policy', () => {
  const timeout = new SdkError(SdkErrorCode.RequestTimeout, 'timeout');
  const http = (status: number) =>
    new SdkHttpError(SdkErrorCode.ClientHttpNotImplemented, 'HTTP failure', { status });

  it.each([
    { error: http(429), failures: 0, previous: 500, expected: 1000 },
    { error: timeout, failures: 1, previous: 3000, expected: 3000 },
    {
      error: new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
      failures: 4,
      previous: 3000,
      expected: 16_000,
    },
  ])(
    'schedules a single delayed read after $failures prior failures',
    async ({ error, failures, previous, expected }) => {
      const p = peer();
      const state = resume({ failedReads: failures, intervalMs: previous });
      p.receive.mockImplementation(() => {
        throw error;
      });
      await expect(p.call(state)).rejects.toBeInstanceOf(McpSuspended);
      expect(p.requests.map((r) => r.method)).toEqual(['tasks/get']);
      expect(p.suspend.mock.calls).toEqual([
        [{ binding, remote: { ...state.remote, failedReads: failures + 1, intervalMs: expected } }],
      ]);
      p.released();
    },
  );

  it.each([
    { cause: 'credentials', error: http(401) },
    { cause: 'schema', error: new TypeError('invalid response') },
    { cause: 'attempt limit', error: timeout, failedReads: 5 },
    { cause: 'deadline', error: timeout, intervalMs: 90_000 },
  ])('will not retry a read blocked by $cause', async ({ error, failedReads, intervalMs }) => {
    const p = peer();
    p.receive.mockImplementation(() => {
      throw error;
    });
    await expect(
      p.call(resume({ failedReads, intervalMs: intervalMs ?? 500 })),
    ).rejects.toBeInstanceOf(DispatchError);
    expect(p.suspend).not.toHaveBeenCalled();
    expect(p.requests).toHaveLength(1);
    p.released();
  });

  it.each(['tools/call', 'tasks/update', 'tasks/cancel'])(
    'never replays %s after an ambiguous network failure',
    async (method) => {
      const p = peer();
      p.receive.mockImplementation(() => {
        throw timeout;
      });
      const state =
        method === 'tools/call'
          ? undefined
          : {
              ...resume({ status: 'input_required' }),
              cancel: method === 'tasks/cancel',
              continuation: answer,
            };
      await expect(p.call(state)).rejects.toBeInstanceOf(DispatchError);
      expect(p.requests.map((r) => r.method)).toEqual([method]);
      expect(p.suspend).not.toHaveBeenCalled();
      p.released();
    },
  );

  it('discards remote JSON-RPC error text without re-dispatching', async () => {
    const p = peer();
    p.receive.mockImplementation(({ id }) =>
      p.deliver({ jsonrpc: '2.0', id, error: { code: -32603, message: 'opaque' } }),
    );
    await expect(p.call(resume())).rejects.toMatchObject({
      cause: { message: 'Remote MCP task request rejected.' },
    });
    expect(p.suspend).not.toHaveBeenCalled();
    expect(p.requests).toHaveLength(1);
    p.released();
  });
});
