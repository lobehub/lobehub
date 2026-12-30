import { afterEach, describe, expect, it, vi } from 'vitest';

import { LobeGoogleAI } from './index';

describe('Google request transport', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists models through the same transport and preserves cancellation and headers', async () => {
    const fallback = vi.fn(() => {
      throw new Error('Unexpected default transport');
    });
    vi.stubGlobal('fetch', fallback);
    const transport = vi.fn().mockResolvedValue(Response.json({ models: [] }));
    const runtime = new LobeGoogleAI({
      apiKey: 'test-key',
      baseURL: 'https://gateway.example',
      defaultHeaders: { 'x-test': 'forwarded' },
      fetch: transport,
    });
    const { signal } = new AbortController();
    await runtime.models({ signal });
    expect(fallback).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe('https://gateway.example/v1beta/models');
    expect(init.signal).toBe(signal);
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe('test-key');
    expect(new Headers(init.headers).get('x-test')).toBe('forwarded');
  });

  it('uses the configured fetch for both streaming and non-streaming generation', async () => {
    const fallback = vi.fn(() => {
      throw new Error('Unexpected default transport');
    });
    vi.stubGlobal('fetch', fallback);
    const result = { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' } }] };
    const transport = vi
      .fn()
      .mockResolvedValueOnce(Response.json(result))
      .mockResolvedValueOnce(
        new Response('data: ' + JSON.stringify(result) + '\n\n', {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    const runtime = new LobeGoogleAI({
      apiKey: 'test-key',
      baseURL: 'https://gateway.example',
      defaultHeaders: { 'x-test': 'forwarded' },
      fetch: transport,
    });
    const models = runtime['client'].models;
    const params = { contents: 'hello', model: 'gemini-2.5-flash' };
    expect((await models.generateContent(params)).text).toBe('ok');
    const stream = await models.generateContentStream(params);
    expect((await stream.next()).value.text).toBe('ok');
    expect(fallback).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
    for (const [url, init] of transport.mock.calls) {
      expect(new URL(url).origin).toBe('https://gateway.example');
      expect(new Headers(init.headers).get('x-test')).toBe('forwarded');
    }
  });

  it('listens to the provider through the configured fetch', async () => {
    const fallback = vi.fn(() => {
      throw new Error('Unexpected default transport');
    });
    vi.stubGlobal('fetch', fallback);
    const answer = { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' } }] };
    const transport = vi.fn().mockResolvedValue(
      new Response(`: keepalive\ndata: ${JSON.stringify(answer)}\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    const onProviderEvent = vi.fn();
    const runtime = new LobeGoogleAI({
      apiKey: 'test-key',
      baseURL: 'https://gateway.example',
      defaultHeaders: { 'x-test': 'forwarded' },
      fetch: transport,
    });
    const response = await runtime.chat(
      { messages: [{ content: 'hello', role: 'user' }], model: 'gemini-2.5-flash' },
      { onProviderEvent },
    );
    expect(await response.text()).toContain('data: "ok"');
    expect(onProviderEvent).toHaveBeenCalledTimes(2);
    expect(fallback).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0];
    expect(new URL(url).origin).toBe('https://gateway.example');
    expect(new Headers(init.headers).get('x-test')).toBe('forwarded');
  });
});
