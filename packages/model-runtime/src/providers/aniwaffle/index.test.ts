// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelRuntime } from '../../core/ModelRuntime';
import { providerRuntimeMap } from '../../runtimeMap';
import { getModelPricing } from '../../utils/getModelPricing';
import { LobeAniwaffleAI } from './index';

vi.mock('../../utils/getModelPricing', () => ({ getModelPricing: vi.fn() }));

const payload = {
  input: 'Hello',
  model: 'waffle:0.1-preview',
  // Returned as received, unlike the MP3 default, so the bytes can be compared.
  params: { format: 'aac' as const },
  voice: 'builtin_voice_068',
};

describe('LobeAniwaffleAI', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getModelPricing).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  describe('constructor', () => {
    it.each([undefined, '', '   '])('throws InvalidProviderAPIKey when the key is %j', (apiKey) => {
      expect(() => new LobeAniwaffleAI({ apiKey })).toThrow(
        expect.objectContaining({ errorType: AgentRuntimeErrorType.InvalidProviderAPIKey }),
      );
    });

    it('defaults to the Aniwaffle API host and accepts the Japan region', () => {
      expect(new LobeAniwaffleAI({ apiKey: 'k' }).baseURL).toBe('https://aniwaffle.com');
      expect(
        new LobeAniwaffleAI({ apiKey: 'k', baseURL: 'https://jp.aniwaffle.com/' }).baseURL,
      ).toBe('https://jp.aniwaffle.com');
    });
  });

  it('synthesizes through the configured host with the trimmed key', async () => {
    const runtime = new LobeAniwaffleAI({
      apiKey: '  awp_key  ',
      baseURL: 'https://jp.aniwaffle.com',
    });

    const result = await runtime.textToSpeech(payload);

    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('https://jp.aniwaffle.com/v1/tts');
    expect(init.headers.Authorization).toBe('Bearer awp_key');
    expect(result.format).toBe('aac');
    expect(result.usage).toEqual({ inputCharacters: 5 });
  });

  it('never sends the key to the default host when the configured address is broken', async () => {
    await new LobeAniwaffleAI({ apiKey: 'k', baseURL: '/v1' }).textToSpeech(payload);

    // Not a URL, so the real `fetch` refuses it.
    expect(fetchMock.mock.calls[0][0]).toBe('/v1/tts');
  });

  it('uses its provider id for pricing, overridable for custom providers', async () => {
    await new LobeAniwaffleAI({ apiKey: 'k', id: 'my-waffle' }).textToSpeech(payload);

    expect(getModelPricing).toHaveBeenCalledWith('waffle:0.1-preview', 'my-waffle', undefined);
  });

  describe('via ModelRuntime', () => {
    it("is registered in the runtime map under 'aniwaffle'", () => {
      expect(providerRuntimeMap.aniwaffle).toBe(LobeAniwaffleAI);
    });

    it("initializes from the provider id 'aniwaffle' instead of falling back to OpenAI", () => {
      const runtime = ModelRuntime.initializeWithProvider('aniwaffle', { apiKey: 'awp_key' });

      expect(runtime['_runtime']).toBeInstanceOf(LobeAniwaffleAI);
    });

    it('rejects initialization without an API key', () => {
      expect(() => ModelRuntime.initializeWithProvider('aniwaffle', {})).toThrow(
        expect.objectContaining({ errorType: AgentRuntimeErrorType.InvalidProviderAPIKey }),
      );
    });

    it('runs textToSpeech end to end and reports usage to the final hook', async () => {
      const onTextToSpeechFinal = vi.fn();
      const runtime = ModelRuntime.initializeWithProvider(
        'aniwaffle',
        { apiKey: 'awp_key' },
        { onTextToSpeechFinal },
      );

      const result = await runtime.textToSpeech(payload, { metadata: { trigger: 'tts' } });

      expect(new Uint8Array(result!.audio)).toEqual(new Uint8Array([1, 2, 3]));
      expect(onTextToSpeechFinal).toHaveBeenCalledWith(
        expect.objectContaining({ usage: { inputCharacters: 5 } }),
        expect.anything(),
      );
    });

    it('reports the charge Aniwaffle returns to the final hook, outside the usage', async () => {
      fetchMock.mockResolvedValueOnce(
        new Response(new Uint8Array([1, 2, 3]), { headers: { 'x-cost-usd': '0.000307' } }),
      );
      const onTextToSpeechFinal = vi.fn();
      const runtime = ModelRuntime.initializeWithProvider(
        'aniwaffle',
        { apiKey: 'awp_key' },
        { onTextToSpeechFinal },
      );

      await runtime.textToSpeech(payload, { metadata: { trigger: 'tts' } });

      expect(onTextToSpeechFinal).toHaveBeenCalledWith(
        expect.objectContaining({ providerReportedCost: 0.000_307, usage: { inputCharacters: 5 } }),
        expect.anything(),
      );
    });

    it('surfaces upstream errors through the error hook instead of failing silently', async () => {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'unauthorized', detail: null }), { status: 401 }),
      );
      const onTextToSpeechError = vi.fn();
      const runtime = ModelRuntime.initializeWithProvider(
        'aniwaffle',
        { apiKey: 'bad' },
        { onTextToSpeechError },
      );

      await expect(runtime.textToSpeech(payload)).rejects.toMatchObject({
        errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
      });
      expect(onTextToSpeechError).toHaveBeenCalledWith(
        expect.objectContaining({ errorType: AgentRuntimeErrorType.InvalidProviderAPIKey }),
        expect.anything(),
      );
    });
  });
});
