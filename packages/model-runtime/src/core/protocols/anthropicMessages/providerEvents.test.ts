// @vitest-environment node
import { Stream } from '@anthropic-ai/sdk/streaming';
import { describe, expect, it, vi } from 'vitest';

import { LobeAnthropicAI } from '../../../providers/anthropic';
import { LobeGithubCopilotAI } from '../../../providers/githubCopilot';
import type { ChatMethodOptions } from '../../../types';
import { withProviderEvents } from './providerEvents';

const encoder = new TextEncoder();
const PING = 'event: ping\ndata: {"type":"ping"}\n\n';
const frame = (event: { type: string }) =>
  `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

const read = async (chunks: Uint8Array[]) => {
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
  );
  const onEvent = vi.fn();
  const stream = Stream.fromSSEResponse<unknown>(response, new AbortController());
  const events: unknown[] = [];
  for await (const event of withProviderEvents(stream, response, onEvent)) events.push(event);
  return { events, heard: onEvent.mock.calls.length };
};

describe('withProviderEvents', () => {
  const stop = { type: 'message_stop' };

  it('tells of a ping, which the stream leaves out', async () => {
    expect(await read([encoder.encode(PING + frame(stop) + PING)])).toEqual({
      events: [stop],
      heard: 3,
    });
  });

  it('does not tell of comments and other lines without an event', async () => {
    const noise = ': keep-alive\n\n:\n\n\n\nid: 1\n\nretry: 5\n\n: event: ping\n\n';

    expect(await read([encoder.encode(noise)])).toEqual({ events: [], heard: 0 });
  });

  it.each(['\n', '\r\n', '\r'])(
    'reads events cut anywhere, with lines ending in %j',
    async (end) => {
      const text = encoder.encode(
        `: event: ping\n\n${PING}: a\n${frame(stop)}: é\n\n`.replaceAll('\n', end),
      );
      for (let at = 1; at < text.length; at++) {
        expect(await read([text.slice(0, at), text.slice(at)])).toEqual({
          events: [stop],
          heard: 2,
        });
      }
      expect((await read([...text].map((byte) => Uint8Array.of(byte)))).events).toEqual([stop]);
    },
  );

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
  const answer = [
    { message: { content: [], id: 'msg', usage: { input_tokens: 1 } }, type: 'message_start' },
    { delta: { text: 'Hello', type: 'text_delta' }, index: 0, type: 'content_block_delta' },
    { delta: { stop_reason: 'end_turn' }, type: 'message_delta', usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(frame);

  const runtimes = {
    anthropic: () => new LobeAnthropicAI({ apiKey: 'test' }),
    githubcopilot: () =>
      new LobeGithubCopilotAI({ bearerToken: 'test', bearerTokenExpiresAt: Date.now() + 1e7 }),
  };

  it.each(Object.entries(runtimes))(
    '%s sends the same request and answer with it',
    async (_, create) => {
      const chat = async (options: ChatMethodOptions) => {
        const fetching = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
          new Response([PING, ...answer, ': keep-alive\n\n', PING].join(''), {
            headers: { 'Content-Type': 'text/event-stream', 'request-id': 'req' },
          }),
        );
        try {
          const response = await create().chat(
            { messages: [{ content: 'Hi', role: 'user' }], model: 'claude-sonnet-4-5' },
            options,
          );
          // How fast the answer came is different each time.
          const text = (await response.text()).replaceAll(/id: output_speed\n.*\n.*\n\n/g, '');
          const [url, init] = fetching.mock.calls[0];
          const headers = Object.fromEntries(new Headers(init!.headers));
          return { request: { body: init!.body, headers, url }, text };
        } finally {
          fetching.mockRestore();
        }
      };
      const onProviderEvent = vi.fn();

      const watched = await chat({ diagnostics: {}, onProviderEvent });

      expect(watched).toEqual(await chat({ diagnostics: {} }));
      expect(watched.text).toContain('data: "Hello"');
      expect(watched.text).not.toContain('ping');
      expect(onProviderEvent).toHaveBeenCalledTimes(answer.length + 2);
    },
  );
});
