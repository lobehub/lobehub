// @vitest-environment node
import Anthropic from '@anthropic-ai/sdk';
import type { ToolActivationPlan } from '@lobechat/types';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearInlineImageCache } from '../../core/contextBuilders/inlineImageBudget';
import type { ChatCompletionTool, ChatStreamPayload, OpenAIChatMessage } from '../../types';
import * as imageToBase64 from '../../utils/imageToBase64';
import { LobeHubAI } from './index';

// The hosted router config lives outside this repository; each test supplies one channel.
const channel = vi.hoisted(() => ({ current: undefined as Record<string, unknown> | undefined }));

vi.mock('@lobechat/business-model-runtime', () => ({
  lobehubRouterRuntimeOptions: {
    id: 'lobehub',
    routers: async () => {
      const { apiType, ...options } = channel.current!;
      return [{ apiType, id: 'test-router', options: { id: 'test-channel', ...options } }];
    },
  },
}));

const fn = (name: string): ChatCompletionTool => ({
  function: {
    description: `${name} tool`,
    name,
    parameters: { properties: { q: { type: 'string' } }, type: 'object' },
  },
  type: 'function',
});

const activator = fn('lobe-activator____activateTools');
const task = fn('lobe-task____createTask');

const baseSystem = 'You are a helpful assistant.';
const taskDocs = '\n\n<task_docs>Tasks need a title.</task_docs>';
const activationResult = 'Activated lobe-task.';

const userTurn: OpenAIChatMessage = { content: 'Track this as a task.', role: 'user' };
const activationCall: OpenAIChatMessage = {
  content: '',
  role: 'assistant',
  tool_calls: [
    {
      function: {
        arguments: JSON.stringify({ identifiers: ['lobe-task'] }),
        name: activator.function.name,
      },
      id: 'call_activate_task',
      type: 'function',
    },
  ],
};

interface Step {
  messages: OpenAIChatMessage[];
  plan?: ToolActivationPlan;
  tools: ChatCompletionTool[];
}

// Step N calls the activator; step N+1 is the same run after lobe-task was activated. The
// context engine renders the canonical request (tool in `tools`, docs in the system prompt)
// and attaches the plan that lets the transport keep the earlier prefix instead.
const steps: Step[] = [
  {
    messages: [{ content: baseSystem, role: 'system' }, userTurn],
    tools: [activator],
  },
  {
    messages: [
      { content: baseSystem + taskDocs, role: 'system' },
      userTurn,
      activationCall,
      { content: activationResult, role: 'tool', tool_call_id: 'call_activate_task' },
    ],
    plan: {
      results: [
        {
          callId: 'call_activate_task',
          content: `${activationResult}${taskDocs}`,
          toolNames: [task.function.name],
        },
      ],
      system: { original: taskDocs, replacement: '', start: baseSystem.length },
    },
    tools: [activator, task],
  },
];

interface WireRequest {
  messages: any[];
  system?: unknown;
  tools?: any[];
}

const closedStream = () =>
  new ReadableStream({
    start(controller) {
      controller.close();
    },
  });

const captureWire = async (model: string, options: Record<string, unknown>) => {
  channel.current = { apiKey: 'test', ...options };
  const openai = vi
    .spyOn(OpenAI.Chat.Completions.prototype, 'create')
    .mockImplementation((async () => closedStream()) as never);
  const anthropic = vi
    .spyOn(Anthropic.Messages.prototype, 'create')
    .mockImplementation((async () => closedStream()) as never);

  const runtime = new LobeHubAI({ apiKey: 'test' });
  for (const step of steps) {
    const response = await runtime.chat(
      {
        messages: step.messages,
        model,
        stream: true,
        tools: step.tools,
      } satisfies ChatStreamPayload,
      step.plan ? { toolActivationPlan: step.plan } : undefined,
    );
    await response.text();
  }

  return [...openai.mock.calls, ...anthropic.mock.calls].map(
    ([request]) => request as unknown as WireRequest,
  );
};

const withoutCacheMarkers = (value: unknown) =>
  JSON.parse(JSON.stringify(value, (key, v) => (key === 'cache_control' ? undefined : v)));

const toolNames = (request: WireRequest) =>
  (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name);

/** The tools, system prompt and every earlier message of step N reach step N+1 byte for byte. */
const expectStablePrefix = ([stepN, stepN1]: WireRequest[]) => {
  const previous = withoutCacheMarkers(stepN);
  const current = withoutCacheMarkers(stepN1);
  expect(JSON.stringify(current.tools)).toBe(JSON.stringify(previous.tools));
  expect(JSON.stringify(current.system)).toBe(JSON.stringify(previous.system));
  expect(JSON.stringify(current.messages.slice(0, previous.messages.length))).toBe(
    JSON.stringify(previous.messages),
  );
  expect(JSON.stringify(stepN1)).toContain(task.function.name);
};

const relay = 'https://gateway.example.com/v1';

afterEach(() => {
  channel.current = undefined;
  vi.restoreAllMocks();
});

describe('LobeHub tool activation anchoring', () => {
  it.each([
    ['deepseek', 'deepseek-flash'],
    ['deepseek', 'deepseek-v4-flash-vision-exp'],
    ['openai', 'deepseek-flash'],
  ])('keeps the cached prefix when a %s relay channel serves %s', async (apiType, model) => {
    const requests = await captureWire(model, { apiType, baseURL: relay });

    expect(requests).toHaveLength(2);
    expectStablePrefix(requests);
    expect(toolNames(requests[1])).toEqual([activator.function.name]);
  });

  it('lets a channel turn anchoring off for DeepSeek', async () => {
    const requests = await captureWire('deepseek-flash', {
      apiType: 'deepseek',
      baseURL: relay,
      toolResultAnchoring: 'off',
    });

    expect(toolNames(requests[1])).toEqual([activator.function.name, task.function.name]);
  });

  it('keeps every tool in the top-level list for other models by default', async () => {
    const requests = await captureWire('glm-5.3-flash', { apiType: 'zhipu', baseURL: relay });

    expect(toolNames(requests[1])).toEqual([activator.function.name, task.function.name]);
  });

  it.each([
    ['zhipu', 'glm-5.3-flash', relay],
    ['openai', 'kimi-k3.1-pro', relay],
    ['anthropic', 'claude-sonnet-5-5', 'https://relay.example.com'],
  ])('lets a %s channel opt %s into anchoring', async (apiType, model, baseURL) => {
    const requests = await captureWire(model, {
      apiType,
      baseURL,
      toolResultAnchoring: 'on',
    });

    expect(requests).toHaveLength(2);
    expectStablePrefix(requests);
    expect(toolNames(requests[1])).toEqual([activator.function.name]);
  });
});

describe('LobeHub image transport', () => {
  const url = 'https://files.example.com/a.png';
  const sentImage = async (options: Record<string, unknown> = {}) => {
    channel.current = {
      apiKey: 'test',
      apiType: 'anthropic',
      baseURL: 'https://relay.example.com',
      ...options,
    };
    const create = vi
      .spyOn(Anthropic.Messages.prototype, 'create')
      .mockImplementation((async () => closedStream()) as never);
    await new LobeHubAI({ apiKey: 'test' }).chat({
      messages: [{ content: [{ image_url: { url }, type: 'image_url' }], role: 'user' }],
      model: 'claude-sonnet-5-5',
    });
    return (create.mock.calls[0][0].messages[0].content as any[])[0].source;
  };

  beforeEach(() => {
    clearInlineImageCache();
    vi.spyOn(imageToBase64, 'imageUrlToBase64').mockResolvedValue({
      base64: 'QUJD',
      mimeType: 'image/png',
    });
  });

  it('sends images inline unless the channel opts into URLs', async () => {
    expect(await sentImage()).toEqual({ data: 'QUJD', media_type: 'image/png', type: 'base64' });
  });

  it('sends URLs on a channel that opts in', async () => {
    expect(await sentImage({ sendImagesAsBase64: false })).toEqual({ type: 'url', url });
  });
});
