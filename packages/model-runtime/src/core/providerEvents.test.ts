// @vitest-environment node
import { Stream } from '@anthropic-ai/sdk/streaming';
import { Stream as OpenAIStream } from 'openai/streaming';
import { describe, expect, it, vi } from 'vitest';

import { LobeAnthropicAI } from '../providers/anthropic';
import { LobeCloudflareAI } from '../providers/cloudflare';
import { LobeGithubCopilotAI } from '../providers/githubCopilot';
import { LobeGoogleAI } from '../providers/google';
import { LobeHuggingFaceAI } from '../providers/huggingface';
import { LobeOpenAI } from '../providers/openai';
import type { ChatMethodOptions } from '../types';
import { observeProviderEvents, withProviderEvents } from './providerEvents';

const encoder = new TextEncoder();
const PING = 'event: ping\ndata: {"type":"ping"}\n\n';
const frame = (event: { type: string }) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

describe('observeProviderEvents', () => {
  const read = async (...chunks: Uint8Array[]) => {
    const onEvent = vi.fn();
    const source = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const text = await new Response(source.pipeThrough(observeProviderEvents(onEvent))).text();
    return { heard: onEvent.mock.calls.length, text };
  };

  it.each(['\n', '\r\n', '\r'])(
    'tells of lines and leaves comments out, cut anywhere, with lines ending in %j',
    async (end) => {
      const sent = ': a\ndata: 1\n\n: b\n\n:\ndata: 2: \n: é\n\n\nid: 3\n\ndata:é';
      const expected = {
        // Lines with something in them, and an end.
        heard: 7,
        text: 'data: 1\n\n\ndata: 2: \n\n\nid: 3\n\ndata:é'.replaceAll('\n', end),
      };
      const bytes = encoder.encode(sent.replaceAll('\n', end));

      for (let at = 0; at <= bytes.length; at++) {
        expect(await read(bytes.slice(0, at), bytes.slice(at))).toEqual(expected);
      }
      expect(await read(...[...bytes].map((byte) => Uint8Array.of(byte)))).toEqual(expected);
    },
  );

  it('waits for the end of a comment', async () => {
    expect(await read(encoder.encode(': keep'))).toEqual({ heard: 0, text: '' });
    expect(await read(encoder.encode(': keep'), encoder.encode('alive\n'))).toEqual({
      heard: 1,
      text: '',
    });
  });

  it('is not told of blank lines', async () => {
    expect((await read(encoder.encode('\n\n\r\n\n'))).heard).toBe(0);
  });
});

describe('withProviderEvents', () => {
  it.each([
    ['Anthropic', Stream],
    ['OpenAI', OpenAIStream],
  ])('tells of what the stream of the %s SDK leaves out', async (_, Sdk) => {
    const stop = { type: 'message_stop' };
    const response = new Response(`: a\n${frame(stop)}: b\n\n`);
    const onEvent = vi.fn();
    const stream = Sdk.fromSSEResponse<unknown>(response, new AbortController());
    const events: unknown[] = [];

    for await (const event of withProviderEvents(stream, response, onEvent)) events.push(event);

    expect(events).toEqual([stop]);
    expect(onEvent).toHaveBeenCalledTimes(4);
  });

  it('passes a lost connection on as it is', async () => {
    const lost = new TypeError('terminated');
    const response = new Response(
      new ReadableStream({ pull: (controller) => controller.error(lost) }),
    );
    const stream = Stream.fromSSEResponse(response, new AbortController());

    const watched = withProviderEvents(stream, response, () => {});
    const events = watched[Symbol.asyncIterator]();

    await expect(events.next()).rejects.toBe(lost);
  });

  it('leaves the stream alone that nobody watches, or that is not from the SDK', () => {
    const response = new Response(PING);
    const stream = Stream.fromSSEResponse(response, new AbortController());
    const other = new ReadableStream();

    expect(withProviderEvents(stream, response, undefined)).toBe(stream);
    expect(withProviderEvents(stream, undefined, () => {})).toBe(stream);
    expect(withProviderEvents(other, response, () => {})).toBe(other);
  });
});

describe('onProviderEvent', () => {
  const claude = [
    { message: { content: [], id: 'msg', usage: { input_tokens: 1 } }, type: 'message_start' },
    { type: 'ping' },
    { delta: { text: 'Hello', type: 'text_delta' }, index: 0, type: 'content_block_delta' },
    { delta: { stop_reason: 'end_turn' }, type: 'message_delta', usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(frame);
  const chat = [
    'data: {"id":"c","choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\n',
    'data: {"id":"c","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
    'data: [DONE]\n\n',
  ];
  const responses = [
    { delta: 'Hello', item_id: 'i', type: 'response.output_text.delta' },
    { response: { id: 'r', status: 'completed' }, type: 'response.completed' },
  ].map(frame);
  const gemini = [
    'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hello"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"role":"model","parts":[]},"finishReason":"STOP"}]}\n\n',
  ];
  const copilot = () =>
    new LobeGithubCopilotAI({ bearerToken: 'test', bearerTokenExpiresAt: Date.now() + 1e7 });

  const cases: Record<string, { answer: string[]; create: () => any; model: string }> = {
    'anthropic': {
      answer: claude,
      create: () => new LobeAnthropicAI({ apiKey: 'test' }),
      model: 'claude-sonnet-4-5',
    },
    'cloudflare': {
      answer: ['data: {"response":"Hello"}\n\n', 'data: [DONE]\n\n'],
      create: () => new LobeCloudflareAI({ apiKey: 'test', baseURLOrAccountID: 'account' }),
      model: 'm',
    },
    'copilot chat': { answer: chat, create: copilot, model: 'm' },
    'copilot claude': { answer: claude, create: copilot, model: 'claude-sonnet-4-5' },
    'copilot responses': { answer: responses, create: copilot, model: 'gpt-5-codex' },
    'google': {
      answer: gemini,
      create: () => new LobeGoogleAI({ apiKey: 'test' }),
      model: 'gemini-2.5-pro',
    },
    'huggingface': {
      answer: chat,
      create: () => new LobeHuggingFaceAI({ apiKey: 'test', baseURL: 'https://hf.test/models' }),
      model: 'm',
    },
    'openai chat': {
      answer: chat,
      create: () => new LobeOpenAI({ apiKey: 'test' }),
      model: 'gpt-4o-mini',
    },
    'openai responses': {
      answer: responses,
      create: () => new LobeOpenAI({ apiKey: 'test' }),
      model: 'gpt-5-codex',
    },
  };

  const ask = async (
    { create, model }: (typeof cases)[string],
    sent: string[],
    options: ChatMethodOptions,
  ) => {
    const fetching = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(sent.join(''), {
          headers: { 'Content-Type': 'text/event-stream', 'request-id': 'req' },
        }),
    );
    try {
      const response: Response = await create().chat(
        { messages: [{ content: 'Hi', role: 'user' }], model },
        options,
      );
      // How fast the answer came is different each time, and so are some of the ids.
      const text = (await response.text())
        .replaceAll(/id: output_speed\n.*\n.*\n\n/g, '')
        .replaceAll(/id: chat_.*\n/g, '');
      const [url, init] = fetching.mock.calls[0];
      const headers = Object.fromEntries(new Headers(init!.headers));
      return { request: { body: init!.body, headers, url: String(url) }, text };
    } finally {
      fetching.mockRestore();
    }
  };

  it.each(Object.entries(cases))(
    '%s sends the same request and answer with it, and with comments',
    async (_, provider) => {
      const { answer } = provider;
      const onProviderEvent = vi.fn();
      const recorded: NonNullable<ChatMethodOptions['diagnostics']> = {};
      const plain: NonNullable<ChatMethodOptions['diagnostics']> = {};

      const watched = await ask(
        provider,
        // A comment right before an event, one with a blank line, and one at the end.
        [...answer.map((event) => `: keepalive\n${event}: keepalive\n\n`), ': keepalive\n'],
        { diagnostics: recorded, onProviderEvent },
      );

      expect(watched).toEqual(await ask(provider, answer, { diagnostics: plain }));
      expect(recorded.providerRequest?.payload).toEqual(plain.providerRequest?.payload);
      expect(watched.text).toContain('data: "Hello"');
      expect(watched.text).not.toMatch(/ping|keepalive/);

      const lines = answer.join('').split('\n').filter(Boolean).length;
      const comments = answer.length * 2 + 1;
      expect(onProviderEvent).toHaveBeenCalledTimes(lines + comments);
    },
  );
});
