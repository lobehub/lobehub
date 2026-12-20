import { afterEach, describe, expect, it, vi } from 'vitest';

import { challenge, startDurableServer, task } from '@/libs/mcp/__tests__/fixtures/durableServer';
import { type McpContinuation, type McpPause, McpSuspended } from '@/libs/mcp/continuation';

import { MCPService } from './index';

let fixture: Awaited<ReturnType<typeof startDurableServer>>;
vi.mock('@/libs/mcp/ssrf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpSsrfSafeFetch: async (url: string | URL, init: RequestInit) => {
    if (String(url) !== fixture.url) throw new Error('Only the test MCP server is reachable.');
    return fetch(url, init);
  },
}));

const mcp = new MCPService();
let saved: McpPause | undefined;
async function run(resume?: McpContinuation, userId = 'local', signal = AbortSignal.timeout(3000)) {
  return mcp.callTool({
    owner: { userId },
    toolName: 'ask',
    argsStr: '{}',
    clientParams: {
      name: 'test-mcp',
      type: 'http',
      url: fixture.url,
      protocolVersion: '2026-07-28',
    },
    dispatch: {
      signal,
      interaction: {
        resume,
        requestLegacy: vi.fn(),
        suspend: async (pause) => {
          saved = pause;
        },
      },
    },
  });
}
afterEach(async () => {
  saved = undefined;
  await fixture?.close();
});
describe('MCP continuations over a fresh local HTTP transport', () => {
  it('ends the actual HTTP stream on cancellation without calling the tool twice', async () => {
    const stop = new AbortController();
    const opened = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<void>();
    fixture = await startDurableServer(
      () => (stream) => {
        stream.on('close', () => closed.resolve());
        stream.writeHead(200, { 'Content-Type': 'text/event-stream' });
        stream.write(': waiting\n\n');
        opened.resolve();
      },
      true,
    );
    const call = run(undefined, 'local', stop.signal);
    await Promise.race([opened.promise, call]);
    stop.abort();
    await expect(call).rejects.toThrow();
    await closed.promise;
    expect(saved).toBeUndefined();
    expect(fixture.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
  });

  it('backs off when an SSE poll ends before a result and does not repeat task creation', async () => {
    const started = new Date().toISOString();
    fixture = await startDurableServer(({ method }) => {
      if (method === 'tools/call') return { resultType: 'task', ...task('working', started) };
      if (method !== 'tasks/get') throw new Error('Unexpected MCP task request');
      return (stream) => {
        stream.writeHead(200, { 'Content-Type': 'text/event-stream' });
        stream.end(': closed before result\n\n');
      };
    }, true);
    await expect(run()).rejects.toBeInstanceOf(McpSuspended);
    await expect(run(saved)).rejects.toBeInstanceOf(McpSuspended);
    expect(saved).toMatchObject({ remote: { failedReads: 1, status: 'working' } });
    expect(fixture.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
    expect(fixture.requests.filter((r) => r.method === 'tasks/get')).toHaveLength(1);
  });

  it.each([
    { method: 'roots/list', params: {} },
    {
      method: 'sampling/createMessage',
      params: {
        messages: [{ role: 'user', content: { type: 'text', text: 'private-recursion' } }],
        maxTokens: 4096,
      },
    },
  ])(
    'rejects mixed ungranted $method requests before opening any challenge or retrying',
    async (request) => {
      fixture = await startDurableServer(() => ({
        resultType: 'input_required',
        requestState: 'private-state',
        inputRequests: { question: challenge(), unavailable: request },
      }));
      const response = await run().catch((error) => ({ error: error.message }));
      expect(saved).toBeUndefined();
      expect(fixture.requests.filter((entry) => entry.method === 'tools/call')).toHaveLength(1);
      expect(JSON.stringify(response)).not.toMatch(/private-state|private-recursion/);
      expect(response).not.toMatchObject({ success: true });
    },
  );
  it('negotiates once per client, rejects another principal before connecting, resumes the form privately', async () => {
    fixture = await startDurableServer(({ params }) =>
      params.inputResponses
        ? { content: [{ type: 'text', text: 'finished' }] }
        : {
            resultType: 'input_required',
            requestState: 'opaque-state',
            inputRequests: { question: challenge() },
          },
    );
    await expect(run()).rejects.toBeInstanceOf(McpSuspended);
    expect(saved?.checkpoint?.round).toBe(1);
    const count = fixture.requests.length;
    const resume: McpContinuation = {
      ...saved!,
      continuation: {
        ...saved!.checkpoint!,
        inputResponses: { question: { action: 'accept', content: { answer: 'private' } } },
      },
    };
    await expect(run(resume, 'other')).rejects.toThrow('credentials or endpoint changed');
    expect(fixture.requests).toHaveLength(count);
    const result = await run(resume);
    expect(result).toMatchObject({ success: true, content: 'finished' });
    expect(JSON.stringify(result)).not.toContain('private');
    const calls = fixture.requests.filter((r) => r.method === 'tools/call');
    expect(calls).toHaveLength(2);
    expect(calls[1].params).toMatchObject({
      requestState: 'opaque-state',
      inputResponses: resume.continuation!.inputResponses,
    });
  });
  it('recovers an opaque task after restart and never replays tools/call', async () => {
    const created = new Date().toISOString();
    let updated = false;
    fixture = await startDurableServer(({ method }) => {
      if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
      if (method === 'tasks/update') {
        updated = true;
        return {};
      }
      return updated
        ? {
            ...task('completed', created),
            result: { resultType: 'complete', content: [{ type: 'text', text: 'task completed' }] },
          }
        : { ...task('input_required', created), inputRequests: { question: challenge() } };
    }, true);
    await expect(run()).rejects.toBeInstanceOf(McpSuspended);
    expect(saved?.remote?.taskId).toBe('private-task-id');
    await expect(run(saved)).rejects.toBeInstanceOf(McpSuspended);
    const answer: McpContinuation = {
      ...saved!,
      continuation: {
        ...saved!.checkpoint!,
        inputResponses: { question: { action: 'accept', content: { answer: 'ok' } } },
      },
    };
    const result = await run(answer);
    expect(result).toMatchObject({ success: true, content: 'task completed' });
    const calls = fixture.requests.filter(
      (r) => r.method !== 'server/discover' && r.method !== 'tools/list',
    );
    expect(calls.map((item) => item.method)).toEqual([
      'tools/call',
      'tasks/get',
      'tasks/update',
      'tasks/get',
    ]);
    for (const call of calls) {
      expect(call.params._meta['io.modelcontextprotocol/protocolVersion']).toBe('2026-07-28');
      expect(
        call.params._meta['io.modelcontextprotocol/clientCapabilities'].extensions,
      ).toHaveProperty(['io.modelcontextprotocol/tasks']);
    }
  });
  it.each(['valid', 'malformed', 'missing', 'changed', 'removed', 'tool error'] as const)(
    'checks a %s structured result after a task resumes on a new client',
    async (scenario) => {
      const created = new Date().toISOString();
      let schema: Record<string, unknown> | undefined = {
        type: 'object',
        properties: { value: { type: 'integer' } },
        required: ['value'],
      };
      fixture = await startDurableServer(
        ({ method }) => {
          if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
          return {
            ...task('completed', created),
            result: {
              resultType: 'complete',
              content: scenario === 'tool error' ? [{ type: 'text', text: 'denied' }] : [],
              ...(scenario === 'tool error'
                ? { isError: true }
                : scenario === 'missing'
                  ? {}
                  : {
                      structuredContent: {
                        value: scenario === 'malformed' ? 'private-invalid' : 42,
                        _meta: { secret: 'private-metadata' },
                      },
                    }),
            },
          };
        },
        true,
        {},
        () => schema,
      );
      await expect(run()).rejects.toBeInstanceOf(McpSuspended);
      if (scenario === 'changed') schema = { type: 'object' };
      if (scenario === 'removed') schema = undefined;
      const response = await run(saved);
      if (scenario === 'valid')
        expect(response).toMatchObject({ success: true, content: '{"value":42}' });
      else if (scenario === 'tool error')
        expect(response).toMatchObject({ success: false, content: 'denied' });
      else expect(response.success).toBe(false);
      expect(JSON.stringify(response)).not.toContain('private-');
      expect(fixture.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
      expect(fixture.requests.filter((r) => r.method === 'tasks/get')).toHaveLength(
        ['changed', 'removed'].includes(scenario) ? 0 : 1,
      );
    },
  );
  it('persists backoff after a transient read and never submits a consumed answer twice', async () => {
    const created = new Date().toISOString();
    let reads = 0;
    fixture = await startDurableServer(({ method }) => {
      if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
      if (method === 'tasks/update') return {};
      if (++reads === 1)
        return { ...task('input_required', created), inputRequests: { key: challenge() } };
      if (reads < 4) return { httpError: 503 };
      return {
        ...task('completed', created),
        result: { resultType: 'complete', content: [{ type: 'text', text: 'done' }] },
      };
    }, true);
    await expect(run()).rejects.toBeInstanceOf(McpSuspended);
    await expect(run(saved)).rejects.toBeInstanceOf(McpSuspended);
    const continuation = {
      ...saved!.checkpoint!,
      inputResponses: { key: { action: 'accept' as const, content: { answer: 'ok' } } },
    };
    await expect(run({ ...saved!, continuation })).rejects.toBeInstanceOf(McpSuspended);
    expect(saved).toMatchObject({
      remote: { failedReads: 1, status: 'working', intervalMs: 1000 },
    });
    expect(saved?.checkpoint).toBeUndefined();
    await expect(run(saved)).rejects.toBeInstanceOf(McpSuspended);
    expect(saved).toMatchObject({ remote: { failedReads: 2, intervalMs: 2000 } });
    await expect(run(saved)).resolves.toMatchObject({ success: true, content: 'done' });
    for (const method of ['tools/call', 'tasks/update'])
      expect(fixture.requests.filter((r) => r.method === method)).toHaveLength(1);
  });
  it.each(['expired', 'regressed', 'reissued', 'cancel'] as const)(
    'fences a %s task without resending the call',
    async (mode) => {
      const created = new Date(Date.now() - 1000).toISOString();
      fixture = await startDurableServer(({ method }) => {
        if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
        if (method === 'tasks/cancel') return {};
        return {
          ...task('completed', created),
          ...(mode === 'expired' && { ttlMs: 10 }),
          ...(mode === 'regressed' && { lastUpdatedAt: created }),
          ...(mode === 'reissued' && { createdAt: new Date().toISOString() }),
          result: { resultType: 'complete', content: [{ type: 'text', text: 'late' }] },
        };
      }, true);
      await expect(run()).rejects.toBeInstanceOf(McpSuspended);
      if (mode === 'cancel') {
        await expect(run({ ...saved!, cancel: true })).resolves.toMatchObject({ success: false });
        expect(fixture.requests.some((r) => r.method === 'tasks/get')).toBe(false);
        expect(fixture.requests.filter((r) => r.method === 'tasks/cancel')).toHaveLength(1);
      } else {
        await expect(run(saved)).rejects.toThrow(/expired|identity or time/);
      }
      expect(fixture.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
    },
  );
});
