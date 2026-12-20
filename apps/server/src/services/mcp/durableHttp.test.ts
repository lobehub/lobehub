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
async function run(resume?: McpContinuation, userId = 'local') {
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
      signal: AbortSignal.timeout(3000),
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
    let updated = false;
    fixture = await startDurableServer(({ method }) => {
      if (method === 'tools/call') return { resultType: 'task', ...task('working') };
      if (method === 'tasks/update') {
        updated = true;
        return {};
      }
      return updated
        ? {
            ...task('completed'),
            result: { resultType: 'complete', content: [{ type: 'text', text: 'task completed' }] },
          }
        : { ...task('input_required'), inputRequests: { question: challenge() } };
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
});
