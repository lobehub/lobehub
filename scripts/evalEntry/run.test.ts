// @vitest-environment node
import superjson from 'superjson';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { result, run } from './run';

const state = { apiKey: 'sk-lh-0000000000000000', url: 'http://lobehub' };

const stubApi = (answers: Record<string, unknown[] | unknown>) => {
  const calls: { input: any; path: string }[] = [];
  vi.stubGlobal('fetch', async (target: string, init?: RequestInit) => {
    const url = new URL(target);
    if (url.pathname === '/api/version') return Response.json({ version: '9.9.9' });
    const path = url.pathname.replace('/trpc/lambda/', '');
    const body = (init?.body as string) ?? url.searchParams.get('input')!;
    calls.push({ input: superjson.deserialize(JSON.parse(body)), path });
    const known = answers[path];
    const answer = Array.isArray(known) ? known.shift() : known;
    if (answer instanceof Error) return new Response(answer.message, { status: 500 });
    return Response.json({ result: { data: superjson.serialize(answer ?? {}) } });
  });
  return calls;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('run', () => {
  it('connects the MCP servers, asks the question and waits until the agent is done', async () => {
    const calls = stubApi({
      'agent.createAgent': { agentId: 'agt_1' },
      'aiAgent.execAgent': { operationId: 'op_1', success: true, topicId: 'tpc_1' },
      'aiAgent.getOperationStatus': [
        { currentState: { status: 'running' } },
        { currentState: { status: 'done' }, isCompleted: true },
      ],
      'connector.create': { id: 'con_1' },
    });
    const save = vi.fn();

    await run(
      {
        instruction: 'Hi',
        maxSteps: 60,
        mcpServers: [{ name: 'gmail', url: 'http://gmail/mcp' }],
        model: 'm',
        provider: 'p',
        tools: ['lobe-cloud-sandbox', 'gmail'],
      },
      state,
      save,
    );

    expect(calls.map(({ path }) => path)).toEqual([
      'connector.create',
      'connector.syncTools',
      'agent.createAgent',
      'aiAgent.execAgent',
      'aiAgent.getOperationStatus',
      'aiAgent.getOperationStatus',
    ]);
    expect(calls[2].input.config).toMatchObject({
      model: 'm',
      plugins: ['lobe-cloud-sandbox', 'gmail'],
      provider: 'p',
    });
    expect(calls[2].input.config.chatConfig).toBeUndefined();
    expect(calls[3].input.maxSteps).toBe(60);
    expect(save).toHaveBeenCalledWith({
      ...state,
      operationId: 'op_1',
      tables: [],
      topicId: 'tpc_1',
    });
  });

  it('works on the machine of the task when local-system is switched on', async () => {
    const calls = stubApi({
      'agent.createAgent': { agentId: 'agt_1' },
      'aiAgent.execAgent': { operationId: 'op_1', success: true, topicId: 'tpc_1' },
      'aiAgent.getOperationStatus': { currentState: { status: 'done' }, isCompleted: true },
    });
    const api = globalThis.fetch;
    vi.stubGlobal('fetch', async (target: string, init?: RequestInit) =>
      target === 'http://127.0.0.1:9603/system-info'
        ? Response.json({ hostname: 'main', systemInfo: { workingDirectory: '/app' } })
        : api(target, init),
    );

    await run(
      { instruction: 'Hi', model: 'm', provider: 'p', tools: ['lobe-local-system'] },
      state,
      vi.fn(),
    );

    const input = (path: string) => calls.find((call) => call.path === path)?.input;
    expect(input('device.updateDevice')).toEqual({
      defaultCwd: '/app',
      deviceId: 'eval-local-system',
    });
    expect(input('agent.createAgent').config.agencyConfig).toEqual({ executionTarget: 'local' });
    expect(input('aiAgent.execAgent').localDeviceId).toBe('eval-local-system');
  });

  it('passes toolMode, searchMode and systemPrompt to agent.createAgent', async () => {
    const calls = stubApi({
      'agent.createAgent': { agentId: 'agt_1' },
      'aiAgent.execAgent': { operationId: 'op_1', success: true, topicId: 'tpc_1' },
      'aiAgent.getOperationStatus': { currentState: { status: 'done' }, isCompleted: true },
    });

    await run(
      {
        instruction: 'Hi',
        model: 'm',
        provider: 'p',
        searchMode: 'off',
        systemPrompt: 'Be concise.',
        toolMode: 'custom',
        tools: ['lobe-cloud-sandbox'],
      },
      state,
      vi.fn(),
    );

    expect(calls.find((call) => call.path === 'agent.createAgent')?.input.config).toMatchObject({
      chatConfig: { searchMode: 'off', toolMode: 'custom' },
      systemRole: 'Be concise.',
    });
  });

  it('stops waiting when the run is abandoned, which does not count as completed', async () => {
    const calls = stubApi({
      'agent.createAgent': { agentId: 'agt_1' },
      'aiAgent.execAgent': { operationId: 'op_1', success: true, topicId: 'tpc_1' },
      'aiAgent.getOperationStatus': {
        currentState: { status: 'abandoned' },
        hasError: true,
        isCompleted: false,
      },
    });

    await run({ instruction: 'Hi', model: 'm', provider: 'p' }, state, vi.fn());

    expect(calls.filter(({ path }) => path === 'aiAgent.getOperationStatus')).toHaveLength(1);
  });

  it('says why a run did not start', async () => {
    stubApi({
      'agent.createAgent': { agentId: 'agt_1' },
      'aiAgent.execAgent': { error: 'no key', operationId: 'op_1', success: false },
    });

    await expect(
      run({ instruction: 'Hi', model: 'm', provider: 'p' }, state, vi.fn()),
    ).rejects.toThrow('The run did not start: no key');
  });
});

describe('result', () => {
  it('reads every page of the conversation into the trajectory', async () => {
    const message = (id: string, role: string, parentId: string | null) => ({
      content: id,
      createdAt: new Date(0),
      id,
      parentId,
      role,
      toolCallId: null,
      usage: null,
    });
    const topic = { agentId: 'agt_1', id: 'tpc_1', title: 'T' };
    const calls = stubApi({
      'aiAgent.getOperationStatus': { currentState: { status: 'done', stepCount: 1 } },
      'topic.getTopicTranscript': [
        { items: [message('a', 'user', null)], topic, total: 3 },
        {
          items: [
            message('b', 'assistant', 'a'),
            // a sub-agent's, which the export would refuse
            { ...message('c', 'user', 'a'), threadId: 'thd_1' },
          ],
          topic,
          total: 3,
        },
      ],
    });
    const read = vi.fn(async () => ({ tasks: [{ id: 'task_1' }] }));

    const { status, tables, trajectory, version } = await result(
      { ...state, operationId: 'op_1', tables: ['tasks'], topicId: 'tpc_1' },
      read,
    );

    expect(status).toBe('done');
    expect(version).toBe('9.9.9');
    expect(read).toHaveBeenCalledWith(['tasks']);
    expect(tables).toEqual({ tasks: [{ id: 'task_1' }] });
    expect(trajectory.agent.version).toBe('9.9.9');
    expect(trajectory.steps.map((step) => step.message)).toEqual(['a', 'b']);
    expect(calls.filter(({ path }) => path === 'topic.getTopicTranscript')[1].input.offset).toBe(1);
  });
});
