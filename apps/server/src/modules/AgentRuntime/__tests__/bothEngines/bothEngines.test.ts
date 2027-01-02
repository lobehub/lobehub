// @vitest-environment node
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

import type {
  AgentInstruction,
  AgentInstructionCallLlm,
  AgentRuntimeContext,
  AgentState,
  LLMRetryPolicy,
} from '@lobechat/agent-runtime';
import {
  findCompressionCutIndex,
  GeneralChatAgent,
  getCompressionThreshold,
  getLLMRetryDelayMs,
  shouldRetryLLM,
} from '@lobechat/agent-runtime';
import { createRouterRuntime, ModelRuntime } from '@lobechat/model-runtime';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { serverMessagesEngine } from '@/server/modules/Mecha/ContextEngineering';

import { createServerCallLlmAttempt } from '../../adapters/serverCallLlmAttempt';
import { ServerLLMTransport } from '../../adapters/ServerLLMTransport';
import type { RuntimeExecutorContext } from '../../context';
import { formatErrorForState } from '../../formatErrorForState';
import approval from './approval.json';
import compression from './compression.json';
import context from './context.json';
import continuation from './continuation.json';
import failure from './failure.json';
import requests from './requests.json';
import retry from './retry.json';
import stop from './stop.json';

/**
 * A few cases that the engine in TypeScript and the one in Go (`go/internal/agentruntime`) both have to pass:
 * `go/internal/parity/bothengines` reads the same files. They stand for each kind of rule and do not
 * replace the tests of either engine.
 *
 * `UPDATE_ENGINE_CASES=1` writes the answers of this engine into the files. Do that only
 * together with the same change in Go, whose test fails otherwise.
 */
interface CaseFile {
  cases: { input: any; name: string; output: any }[];
  go: string;
  typescript: string;
}

const CLOCK = new Date('2026-03-04T05:06:07.089Z');
/** As the JSON files hold it, without `undefined`. */
// oxlint-disable-next-line unicorn/prefer-structured-clone
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value));

const agent = new GeneralChatAgent({ agentConfig: {}, operationId: 'op' } as any);

/** What the agent does after a reply of the model. */
const afterReply = async (calls: any[], sent: any[], state: Record<string, unknown>) => {
  const next = await agent.runner(
    {
      payload: {
        hasToolsCalling: calls.length > 0,
        parentMessageId: 'reply',
        result: { content: '', tool_calls: sent },
        toolsCalling: calls,
      },
      phase: 'llm_result',
    } as unknown as AgentRuntimeContext,
    { messages: [], ...state } as unknown as AgentState,
  );
  return [next].flat() as AgentInstruction[];
};

const VERDICTS: Record<string, string> = {
  call_tool: 'run',
  request_human_approve: 'ask',
  resolve_blocked_tools: 'reject',
};

/** How long the run waits before each time it asks a model again after this error. */
const waitsAfter = (provider: string, error: any) => {
  const policy: LLMRetryPolicy = new ServerLLMTransport({
    operationId: 'op',
    stepIndex: 0,
  } as RuntimeExecutorContext).retryPolicy;
  const { kind } = policy.classifyError(error);
  const waits: number[] = [];
  for (
    let attempt = 1;
    shouldRetryLLM(kind, attempt, policy.resolveRetryBudget(provider, error));
    attempt++
  )
    waits.push(getLLMRetryDelayMs(attempt));
  return waits;
};

interface VendorAnswer {
  body?: unknown;
  broken?: boolean;
  events?: string[];
  status?: number;
}

/**
 * A vendor that gives these answers in turn, the last one again and again. It ends each, or drops
 * the connection.
 */
const listen = async (...replies: VendorAnswer[]) => {
  const sent: string[] = [];
  const server = createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request.setEncoding('utf8')) text += chunk;
    const {
      body,
      broken,
      events = [],
      status,
    } = replies[Math.min(sent.length, replies.length - 1)];
    sent.push(text);
    if (status) {
      response.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
      response.end(JSON.stringify(body));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    response.write(events.map((event) => `${event}\n\n`).join(''), () => {
      if (!broken) response.end();
      // What was sent has to arrive first.
      else setTimeout(() => response.destroy(), 50);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => server.close(),
    sent,
  };
};

/** What the run keeps of a model call that failed. */
const failedCall = async (
  modelRuntime: Pick<ModelRuntime, 'chat' | 'handleChatStreamError'>,
  provider: string,
  model: string,
) => {
  const attempt = createServerCallLlmAttempt({
    attempt: 1,
    chatPayload: { messages: [{ content: 'hi', role: 'user' }], model, stream: true },
    ctx: {
      operationId: 'op',
      stepIndex: 0,
      streamManager: {
        publishStreamChunk: async () => 'event',
        publishStreamEvent: async () => 'event',
      },
      userId: 'user',
    } as unknown as RuntimeExecutorContext,
    events: [],
    maxAttempts: 1,
    messageCount: 1,
    model,
    modelRuntime,
    onFirstChunk: () => {},
    operationLogId: 'op:0',
    provider,
    resolved: { promptManifestMap: {}, sourceMap: {}, tools: [] } as any,
  });
  const error = await attempt.execute().then(
    () => undefined,
    (thrown) => thrown,
  );
  if (error === undefined) return { answered: true };
  const { body, ...stored } = formatErrorForState(error, { configuredProvider: provider });
  // A stack names files of this engine.
  const { stack: _stack, ...rest } = (body ?? {}) as { stack?: string };
  return { stored: { ...stored, body: rest }, waits: waitsAfter(provider, error) };
};

const answers: Record<string, (input: any) => unknown> = {
  approval: async ({ arguments: args, call, rule, user }) => {
    const [identifier, apiName] = call.split('/');
    const [instruction, ...more] = await afterReply(
      [{ apiName, arguments: JSON.stringify(args), id: 'call', identifier, type: 'builtin' }],
      [],
      {
        operationToolSet: {
          manifestMap: { [identifier]: { api: [{ humanIntervention: rule, name: apiName }] } },
        },
        principal: { policy: { userIntervention: user } },
        userInterventionConfig: user,
      },
    );
    expect(more).toEqual([]);
    return VERDICTS[instruction.type];
  },

  compression: async ({ rows, window }) => {
    const compressing = new GeneralChatAgent({
      agentConfig: {},
      compressionConfig: { enabled: true, maxWindowToken: window },
      operationId: 'op',
    } as any);
    const call = (await compressing.runner(
      {
        payload: { parentMessageId: 'user' },
        phase: 'user_input',
      } as unknown as AgentRuntimeContext,
      { messages: rows } as unknown as AgentState,
    )) as AgentInstructionCallLlm;
    const { keepRecentTokens = 0, ...budget } = call.payload.compressionBudget!;
    return {
      keepRecentTokens,
      summarized: rows
        .slice(0, findCompressionCutIndex(rows, keepRecentTokens))
        .filter(({ role }: { role: string }) => role !== 'compressedGroup')
        .map(({ id }: { id: string }) => id),
      threshold: getCompressionThreshold(budget),
    };
  },

  context: async ({ capabilities, deletedSources, revokedSources = [], ...input }) => {
    const among = (sources: string[]) => async (ids: string[]) =>
      ids.filter((id) => sources.includes(id));
    const { messages, metadata } = await serverMessagesEngine({
      ...input,
      capabilities: Object.fromEntries(
        Object.entries(capabilities).map(([name, can]) => [name, () => can]),
      ),
      ...(input.contextReplay && {
        contextReplay: {
          ...input.contextReplay,
          // A host from before this question does not know which ones were deleted.
          ...(deletedSources && { findDeletedSources: among(deletedSources) }),
          validateSources: among(revokedSources),
        },
      }),
    });
    return {
      messages,
      // What a later turn has to be allowed to read before it repeats this context.
      ...(input.contextReplay && {
        sources: (metadata.contextReplaySnapshot as { sourceIds: string[] }).sourceIds,
      }),
    };
  },

  /** Gemini gives a long output in parts, each the answer to a request of its own. */
  continuation: async ({ model, parts }) => {
    const vendor = await listen(...parts);
    try {
      const response = await ModelRuntime.initializeWithProvider('google', {
        apiKey: 'offline',
        baseURL: vendor.baseURL,
      }).chat({ max_tokens: 200_000, messages: [{ content: 'hi', role: 'user' }], model });
      const text = await response.text();
      return {
        events: [...text.matchAll(/^event: (.*)\ndata: (.*)$/gm)]
          .filter(([, type]) => type !== 'speed')
          .map(([, type, data]) => ({ data: JSON.parse(data), type })),
        sent: vendor.sent.map((body) => JSON.parse(body)),
      };
    } finally {
      vendor.close();
    }
  },

  /**
   * The platform's own provider sends a call through a router. A channel of the user has none.
   * `shown` is what the hooks of a deployment add to an error of the platform for its reader.
   */
  failure: async ({ apiType, body, broken, events, model, outputsImages, shown, status }) => {
    const vendor = await listen({ body, broken, events, status });
    const show = (error: unknown) => {
      if (shown) (error as { _responseBody?: unknown })._responseBody = structuredClone(shown);
    };
    const account = { apiKey: 'offline', baseURL: vendor.baseURL };
    const Router = createRouterRuntime({
      id: 'lobehub',
      isImageOutputModel: () => Boolean(outputsImages),
      onRouteAttemptFinished: async () => {},
      routers: [
        { apiType, id: 'router', models: [model], options: [{ ...account, id: 'channel' }] },
      ],
      shouldFallbackChatAttempt: () => false,
    });
    try {
      return {
        ownChannel: await failedCall(
          ModelRuntime.initializeWithProvider(apiType, account),
          apiType,
          model,
        ),
        platform: await failedCall(
          new ModelRuntime(new Router(), { onChatError: show, onChatStreamError: show }),
          'lobehub',
          model,
        ),
      };
    } finally {
      vendor.close();
    }
  },

  requests: async ({ payload, provider }) => {
    let sent: unknown;
    vi.stubGlobal('fetch', async (target: Request | URL | string, init?: RequestInit) => {
      const request = new Request(target, init);
      sent ??= {
        body: JSON.parse(await request.text()),
        method: request.method,
        url: request.url,
      };
      return Response.json({ error: { message: 'recorded' } }, { status: 400 });
    });
    const runtime = ModelRuntime.initializeWithProvider(provider, { apiKey: 'offline' });
    await expect(runtime.chat(payload)).rejects.toBeDefined();
    return sent;
  },

  retry: ({ error, provider }) => ({ waits: waitsAfter(provider, error) }),

  stop: async ({ sent, ...state }) => {
    const steps = await afterReply([], sent, state);
    return steps.map((step) =>
      step.type === 'finish'
        ? { finish: step.reason }
        : { reject: (step as any).payload.blockedReason },
    );
  },
};

const files: Record<string, CaseFile> = {
  approval,
  compression,
  context,
  continuation,
  failure,
  requests,
  retry,
  stop,
};

describe('cases of both agent engines', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: CLOCK, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe.each(Object.entries(files))('%s', (area, { cases, go, typescript }) => {
    it.each(cases)('$name', async ({ input, name, output }) => {
      const answer = roundTrip(await answers[area](structuredClone(input)));

      if (process.env.UPDATE_ENGINE_CASES) {
        const file = path.join(__dirname, `${area}.json`);
        const stored: CaseFile = JSON.parse(readFileSync(file, 'utf8'));
        stored.cases.find((one) => one.name === name)!.output = answer;
        writeFileSync(file, `${JSON.stringify(stored, null, 2)}\n`);
        return;
      }

      expect(
        answer,
        `${typescript} no longer gives what both agent engines have to give. ` +
          `If the change is meant, make it in ${go} as well, then change this case in ${area}.json.`,
      ).toEqual(output);
    });
  });
});
