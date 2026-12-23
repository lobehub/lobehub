// @vitest-environment node
import type { ToolActivationPlan } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ChatCompletionTool, OpenAIChatMessage } from '../../../types';
import { LobeDeepSeekAnthropicAI, LobeDeepSeekOpenAI } from '../index';
import { anthropicBaseURL, defaultOpenAIBaseURL } from './testUtils';

const fn = (name: string): ChatCompletionTool => ({
  function: {
    description: `${name} tool`,
    name,
    parameters: { properties: { q: { type: 'string' } }, type: 'object' },
  },
  type: 'function',
});

const activator = fn('lobe-activator____activateTools');
const search = fn('lobe-web-browsing____search');
const notion = fn('notion____createPage____mcp');

const baseSystem = 'You are a helpful assistant.';
const searchDocs = '\n\n<search_docs>Use search for fresh facts.</search_docs>';
const notionDocs = '\n\n<notion_docs>Pages need a title.</notion_docs>';

const activationCall = (id: string, tool: string): OpenAIChatMessage => ({
  content: '',
  role: 'assistant',
  tool_calls: [
    {
      function: {
        arguments: JSON.stringify({ identifiers: [tool] }),
        name: activator.function.name,
      },
      id,
      type: 'function',
    },
  ],
});

interface Step {
  messages: OpenAIChatMessage[];
  plan?: ToolActivationPlan;
  tools: ChatCompletionTool[];
}

const buildRun = (): Step[] => {
  const turn1: OpenAIChatMessage[] = [
    { content: baseSystem, role: 'system' },
    { content: 'Find the release notes and file them in Notion.', role: 'user' },
  ];
  const searchResult = 'Activated lobe-web-browsing.';
  const notionResult = 'Activated notion.';
  const history2 = (system: string): OpenAIChatMessage[] => [
    { content: system, role: 'system' },
    turn1[1],
    activationCall('call_activate_search', 'lobe-web-browsing'),
    { content: searchResult, role: 'tool', tool_call_id: 'call_activate_search' },
  ];
  const history3 = (system: string): OpenAIChatMessage[] => [
    ...history2(system),
    {
      content: '',
      role: 'assistant',
      tool_calls: [
        {
          function: { arguments: '{"q":"release notes"}', name: search.function.name },
          id: 'call_search',
          type: 'function',
        },
      ],
    },
    { content: 'Release notes: ...', role: 'tool', tool_call_id: 'call_search' },
    activationCall('call_activate_notion', 'notion'),
    { content: notionResult, role: 'tool', tool_call_id: 'call_activate_notion' },
  ];

  const searchPlan = {
    callId: 'call_activate_search',
    content: `${searchResult}${searchDocs}`,
    toolNames: [search.function.name],
  };

  return [
    { messages: turn1, tools: [activator] },
    {
      messages: history2(baseSystem + searchDocs),
      plan: {
        results: [searchPlan],
        system: { original: searchDocs, replacement: '', start: baseSystem.length },
      },
      tools: [activator, search],
    },
    {
      messages: history3(baseSystem + searchDocs + notionDocs),
      plan: {
        results: [
          searchPlan,
          {
            callId: 'call_activate_notion',
            content: `${notionResult}${notionDocs}`,
            toolNames: [notion.function.name],
          },
        ],
        system: {
          original: searchDocs + notionDocs,
          replacement: '',
          start: baseSystem.length,
        },
      },
      tools: [activator, search, notion],
    },
  ];
};

const closedStream = () =>
  new ReadableStream({
    start(controller) {
      controller.close();
    },
  });

interface WireRequest {
  messages: any[];
  system?: unknown;
  tools?: any[];
}

const runSteps = async (runtime: { chat: (...args: any[]) => Promise<Response> }) => {
  for (const step of buildRun()) {
    const response = await runtime.chat(
      {
        messages: step.messages,
        model: 'deepseek-v4-flash',
        stream: true,
        tools: step.tools,
      } as any,
      step.plan ? { toolActivationPlan: step.plan } : undefined,
    );
    await response.text();
  }
};

const captureOpenAI = async (options: Record<string, unknown> = {}) => {
  const runtime = new LobeDeepSeekOpenAI({
    apiKey: 'test',
    baseURL: defaultOpenAIBaseURL,
    ...options,
  });
  const create = vi
    .spyOn((runtime as any).client.chat.completions, 'create')
    .mockImplementation(async () => closedStream() as never);
  await runSteps(runtime);
  return create.mock.calls.map(([request]) => request as WireRequest);
};

const captureAnthropic = async (options: Record<string, unknown> = {}) => {
  const runtime = new LobeDeepSeekAnthropicAI({
    apiKey: 'test',
    baseURL: anthropicBaseURL,
    ...options,
  });
  const create = vi
    .spyOn((runtime as any).client.messages, 'create')
    .mockImplementation((() => Promise.resolve(closedStream())) as never);
  await runSteps(runtime);
  return create.mock.calls.map(([request]) => request as WireRequest);
};

const withoutCacheMarkers = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (key, v) => (key === 'cache_control' ? undefined : v)));

const toolNames = (request: WireRequest) =>
  (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name);

const expectStablePrefix = (requests: WireRequest[]) => {
  for (let index = 1; index < requests.length; index++) {
    const previous = withoutCacheMarkers(requests[index - 1]);
    const current = withoutCacheMarkers(requests[index]);
    expect(current.tools).toEqual(previous.tools);
    expect(current.system).toEqual(previous.system);
    expect(current.messages.slice(0, previous.messages.length)).toEqual(previous.messages);
  }
};

const captures = { anthropic: captureAnthropic, openai: captureOpenAI } as const;
const relays = {
  anthropic: 'https://relay.example.com/anthropic',
  openai: 'https://relay.example.com/v1',
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(['openai', 'anthropic'] as const)('DeepSeek %s tool anchoring', (route) => {
  it('keeps tools and the system prompt fixed and declares activated tools in their results', async () => {
    const requests = await captures[route]();

    expect(requests).toHaveLength(3);
    expectStablePrefix(requests);
    for (const request of requests) expect(toolNames(request)).toEqual([activator.function.name]);

    const wire = JSON.stringify(requests.at(-1));
    expect(wire).toContain(search.function.name);
    expect(wire).toContain(notion.function.name);
    expect(wire).toContain('search_docs');
    expect(wire).not.toContain('toolsAdded');
  });

  it('keeps every tool in the top-level list on a relay endpoint', async () => {
    const requests = await captures[route]({ baseURL: relays[route] });

    expect(requests.map(toolNames)).toEqual([
      [activator.function.name],
      [activator.function.name, search.function.name],
      [activator.function.name, search.function.name, notion.function.name],
    ]);
  });

  it('lets the operator turn anchoring off', async () => {
    vi.stubEnv('DEEPSEEK_TOOL_ANCHORING', '0');

    const requests = await captures[route]();

    expect(toolNames(requests.at(-1)!)).toEqual([
      activator.function.name,
      search.function.name,
      notion.function.name,
    ]);
  });

  it('lets the operator opt a relay in', async () => {
    vi.stubEnv('DEEPSEEK_TOOL_ANCHORING', '1');

    const requests = await captures[route]({ baseURL: relays[route] });

    expectStablePrefix(requests);
    expect(toolNames(requests.at(-1)!)).toEqual([activator.function.name]);
  });

  it('lets one channel opt its relay in without the env', async () => {
    const requests = await captures[route]({ baseURL: relays[route], toolResultAnchoring: 'on' });

    expectStablePrefix(requests);
    expect(toolNames(requests.at(-1)!)).toEqual([activator.function.name]);
  });

  it('lets one channel opt out while the env opts every relay in', async () => {
    vi.stubEnv('DEEPSEEK_TOOL_ANCHORING', '1');

    const requests = await captures[route]({ baseURL: relays[route], toolResultAnchoring: 'off' });

    expect(toolNames(requests.at(-1)!)).toEqual([
      activator.function.name,
      search.function.name,
      notion.function.name,
    ]);
  });
});
