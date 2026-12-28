import { describe, expect, it, vi } from 'vitest';

import { judgeReplay, replayFrozenCall } from './replayFrozenCall';

const target = { label: 'test/model', model: 'model', provider: 'test' };
const tool = {
  type: 'function',
  function: { name: 'readFile', description: 'Read a fixture', parameters: { type: 'object' } },
};
const call = {
  loop: true as const,
  messages: [{ role: 'user', content: 'example' }],
  stepIndex: 2,
  tools: [tool],
};
const connection = (fetcher: typeof fetch) => ({
  fetch: fetcher,
  headers: { 'X-Test': 'fixture' },
  serverUrl: 'https://local.example',
});

describe('replay of a call of the previous engine', () => {
  it('sends the recorded tools and reports only the input and output of the model', async () => {
    const completion = {
      choices: [{ message: { content: '{"score":1}' } }],
      usage: { completion_tokens: 1, prompt_tokens: 5, total_tokens: 6 },
    };
    const fetcher = vi.fn().mockImplementation(async () => Response.json(completion));
    const route = connection(fetcher);
    const tools = [{ ...tool, extra: 1 }];
    const attempt = await replayFrozenCall({
      call: { ...call, loop: undefined, tools },
      connection: route,
      target,
    });
    const judge = await judgeReplay({
      actual: attempt.content,
      connection: route,
      criteria: 'test',
      judgeModel: target,
    });

    expect(JSON.parse(fetcher.mock.calls[0][1].body).tools).toEqual(tools);
    expect(attempt.usage).toEqual({ completionTokens: 1, promptTokens: 5 });
    expect(judge).not.toHaveProperty('usage');
    for (const [, init] of fetcher.mock.calls) expect(init).not.toHaveProperty('redirect');
  });
});

describe('model-only replay', () => {
  it('records the new request and the judge separately, preserving reported zeroes', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: 'ok' } }],
          usage: { input_tokens: 3, output_tokens: 0 },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: '{"score":1}' } }],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        }),
      );
    const route = connection(fetcher);
    const attempt = await replayFrozenCall({ call, connection: route, target });
    const judge = await judgeReplay({
      actual: attempt.content,
      criteria: 'test',
      connection: route,
      judgeModel: { ...target, provider: 'grader' },
      loop: true,
    });
    expect(attempt.usage).toEqual({ promptTokens: 3, completionTokens: 0 });
    expect(judge?.usage).toEqual({ promptTokens: 5, completionTokens: 1, totalTokens: 6 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toBe('https://local.example/webapi/chat/grader');
    expect(fetcher.mock.calls[1][1].redirect).toBe('error');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).not.toHaveProperty('tools');
  });

  it('does not count a provider total as input or output', async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        Response.json({ choices: [], usage: { prompt_tokens: -1, total_tokens: 7 } }),
      );
    const result = await replayFrozenCall({ call, connection: connection(fetcher), target });
    expect(result.usage).toEqual({ totalTokens: 7 });
  });

  it('only sends inert schema fields and generation controls, returning tool calls as data', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          { message: { tool_calls: [{ function: { arguments: '{}', name: 'readFile' } }] } },
        ],
      }),
    );
    const result = await replayFrozenCall({
      target,
      connection: connection(fetcher),
      call: {
        ...call,
        params: {
          temperature: 0,
          apiKey: 'private',
          requestHeaders: { internal: 'secret' },
          responseMode: 'stream',
          responsesTools: [{ type: 'web_search' }],
        },
        tools: [
          {
            ...tool,
            grant: 'private',
            function: { ...tool.function, executor: 'device', dispatchId: 'private' },
          },
        ],
      },
    });
    expect(result.toolCalls).toEqual([{ arguments: '{}', name: 'readFile' }]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://local.example/webapi/chat/test');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { 'X-Test': 'fixture' },
    });
    expect(JSON.parse(init.body)).toEqual({
      messages: call.messages,
      model: 'model',
      stream: false,
      responseMode: 'json',
      temperature: 0,
      tools: [tool],
    });
  });

  it('refuses provider actions before making a request', async () => {
    const fetcher = vi.fn();
    const result = await replayFrozenCall({
      target,
      connection: connection(fetcher),
      call: { ...call, tools: [{ type: 'computer_use' }] },
    });
    expect(result.error).toMatch(/--no-tools/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('drops tool selection and concurrency as well as tools with --no-tools', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ choices: [] }));
    await replayFrozenCall({
      target,
      connection: connection(fetcher),
      withTools: false,
      maxTokens: 88,
      call: {
        ...call,
        params: {
          tools: [tool],
          tool_choice: 'required',
          parallel_tool_calls: true,
          max_completion_tokens: 1,
        },
        tools: [{ type: 'web_search' }],
      },
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      messages: call.messages,
      model: 'model',
      stream: false,
      responseMode: 'json',
      max_completion_tokens: 88,
    });
  });

  it('never uses trace routing metadata as a path outside the chat endpoint', async () => {
    const fetcher = vi.fn();
    const result = await replayFrozenCall({
      target: { ...target, provider: '../other' },
      connection: connection(fetcher),
      call,
    });
    expect(result.error).toMatch(/provider/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
