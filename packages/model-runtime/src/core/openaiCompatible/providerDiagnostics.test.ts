import { describe, expect, it } from 'vitest';

import {
  initializeOpenAIDiagnostics,
  recordOpenAIChatCompletionChunk,
  recordOpenAIChatCompletionResponse,
  recordOpenAIResponseMetadata,
  recordOpenAIResponseStreamEvent,
} from './providerDiagnostics';

const createDiagnostics = () =>
  initializeOpenAIDiagnostics({
    apiMode: 'chat_completions',
    diagnostics: {} as any,
    endpoint: 'https://example.test/v1/chat/completions',
    payload: {},
    sentAt: Date.now(),
  })!;

describe('providerDiagnostics choices guard', () => {
  // OpenAI-compatible proxies send keep-alive / usage-only / error frames whose
  // `choices` is absent or null. Diagnostics is observability — it must never be
  // what fails the request.
  const malformed = [
    ['absent', {}],
    ['null', { choices: null }],
    ['an object', { choices: { 0: {} } }],
    ['a string', { choices: '' }],
  ] as const;

  it.each(malformed)('survives a stream chunk whose choices is %s', (_label, shape) => {
    const diagnostics = createDiagnostics();

    expect(() =>
      recordOpenAIChatCompletionChunk(diagnostics, { id: 'c1', ...shape } as any),
    ).not.toThrow();
  });

  it.each(malformed)('survives a completion whose choices is %s', async (_label, shape) => {
    const diagnostics = createDiagnostics();

    await expect(
      recordOpenAIChatCompletionResponse(diagnostics, { id: 'c1', ...shape } as any),
    ).resolves.not.toThrow();
  });

  it('still records content from a well-formed chunk', () => {
    const diagnostics = createDiagnostics();

    recordOpenAIChatCompletionChunk(diagnostics, {
      choices: [{ delta: { content: 'hello' }, index: 0 }],
      id: 'c1',
    } as any);

    expect(diagnostics.textChars).toBe(5);
    expect(diagnostics.hasNonWhitespaceText).toBe(true);
  });
});

describe('providerDiagnostics refusals', () => {
  const expectRefusalText = (diagnostics: ReturnType<typeof createDiagnostics>) => {
    expect(diagnostics.textChars).toBe(3);
    expect(diagnostics.hasNonWhitespaceText).toBe(true);
    expect(diagnostics.firstNonWhitespaceOutputAt).toBeDefined();
  };

  it.each([
    ['response.refusal.delta', { delta: 'No.' }],
    ['response.refusal.done', { refusal: 'No.' }],
  ])('counts %s as text', (type, content) => {
    const diagnostics = createDiagnostics();

    recordOpenAIResponseStreamEvent(diagnostics, { ...content, type } as any);

    expectRefusalText(diagnostics);
  });

  it.each([null, '', 'No.'])('counts a chat chunk refusal once when content is %j', (content) => {
    const diagnostics = createDiagnostics();

    recordOpenAIChatCompletionChunk(diagnostics, {
      choices: [{ delta: { content, refusal: 'No.' }, index: 0 }],
      id: 'c1',
    } as any);

    expectRefusalText(diagnostics);
  });

  it('counts the refusal of a non-streaming chat completion', async () => {
    const diagnostics = createDiagnostics();

    await recordOpenAIChatCompletionResponse(diagnostics, {
      choices: [{ index: 0, message: { content: null, refusal: 'No.' } }],
      id: 'c1',
    } as any);

    expectRefusalText(diagnostics);
  });
});

describe('providerDiagnostics response ids', () => {
  it('keeps the request id a lobebase gateway answers with', () => {
    const diagnostics = createDiagnostics();

    recordOpenAIResponseMetadata(diagnostics, {
      response: new Response(null, { headers: { 'x-lobebase-request-id': 'req_lb_1' } }),
    } as any);

    expect(diagnostics.requestId).toBe('req_lb_1');
    expect(diagnostics.headers).toEqual(
      expect.objectContaining({ 'x-lobebase-request-id': 'req_lb_1' }),
    );
  });
});
