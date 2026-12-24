// @vitest-environment node
import { inspect } from 'node:util';

import { AgentRuntimeErrorType } from '@lobechat/types';
import createDebug from 'debug';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getModelPricing } from '../../utils/getModelPricing';
import {
  ANIWAFFLE_MAX_INPUT_CHARACTERS,
  type AniwaffleSpeechOptions,
  createAniwaffleSpeech,
  normalizeAniwaffleBaseURL,
} from './createSpeech';

vi.mock('../../utils/getModelPricing', () => ({ getModelPricing: vi.fn() }));

const options: AniwaffleSpeechOptions = {
  apiKey: 'waffle-test-key',
  baseURL: 'https://aniwaffle.com',
  provider: 'aniwaffle',
};

const MONO = 'waffle:0.1-preview';
const STEREO = 'waffle:0.1-stereo-preview';
const VOICE = 'builtin_voice_068';
const AAC = new Uint8Array([0xff, 0xf1, 0x50, 0x80]);

/** Half a second of a 440 Hz sine as 16-bit little-endian PCM, the same in every channel. */
const sinePcm = (channels: 1 | 2, rate: number) => {
  const pcm = Buffer.alloc((rate / 2) * channels * 2);
  for (let i = 0; i < pcm.length / 2; i++) {
    const seconds = Math.floor(i / channels) / rate;
    pcm.writeInt16LE(Math.round(8000 * Math.sin(2 * Math.PI * 440 * seconds)), i * 2);
  }
  return new Uint8Array(pcm);
};

/** Bitrate, sample rate and channels from the first MPEG-1/2 Layer III frame header. */
const readMp3Header = (audio: ArrayBuffer) => {
  const mp3 = Buffer.from(audio);
  expect(mp3[0]).toBe(0xff);
  // Frame sync, then Layer III.
  expect(mp3[1] & 0xe6).toBe(0xe2);
  const mpeg1 = (mp3[1] & 0x18) === 0x18;
  const kbps = mpeg1
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

  return {
    channels: mp3[3] >> 6 === 3 ? 1 : 2,
    kbps: kbps[mp3[2] >> 4],
    sampleRate: [44_100, 48_000, 32_000][(mp3[2] >> 2) & 3] / (mpeg1 ? 1 : 2),
  };
};

const audioResponse = (body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) =>
  new Response(body, { headers, status: 200 });

const pcmResponse = (channels: 1 | 2, rate = 48_000) =>
  audioResponse(sinePcm(channels, rate), {
    'content-type': `audio/pcm;rate=${rate};channels=${channels}`,
    'x-audio-channels': String(channels),
    'x-audio-format': `pcm_${rate}`,
  });

/** What Aniwaffle answers: audio in the format the request names. */
const answer = async (_url: string, init: RequestInit) => {
  const format: string = JSON.parse(init.body as string).output_format;
  return format.startsWith('pcm_')
    ? pcmResponse(1, Number(format.slice(4)))
    : audioResponse(AAC, { 'content-type': 'audio/aac', 'x-audio-format': format });
};

const errorResponse = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' },
    status,
  });

const lastRequest = (fetchMock: ReturnType<typeof vi.fn>) => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return {
    body: JSON.parse(init.body as string),
    headers: init.headers as Record<string, string>,
    url,
  };
};

describe('normalizeAniwaffleBaseURL', () => {
  it('defaults to the global host and accepts a trailing /v1', () => {
    expect(normalizeAniwaffleBaseURL()).toBe('https://aniwaffle.com');
    expect(normalizeAniwaffleBaseURL(' https://jp.aniwaffle.com/v1/ ')).toBe(
      'https://jp.aniwaffle.com',
    );
  });
});

describe('createAniwaffleSpeech', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(answer);
    vi.stubGlobal('fetch', fetchMock);
    vi.mocked(getModelPricing).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('asks for 24 kHz PCM by default and returns MP3', async () => {
    const result = await createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options);

    expect(lastRequest(fetchMock).body.output_format).toBe('pcm_24000');
    expect(result.format).toBe('mp3');
    expect(readMp3Header(result.audio)).toEqual({ channels: 1, kbps: 128, sampleRate: 24_000 });
  });

  it("posts to /v1/tts and returns Waffle's AAC as is when asked for it", async () => {
    const onUsage = vi.fn();
    const result = await createAniwaffleSpeech(
      { input: 'こんにちは', model: MONO, params: { format: 'aac' }, voice: VOICE },
      { ...options, onUsage },
    );

    const { body, headers, url } = lastRequest(fetchMock);
    expect(url).toBe('https://aniwaffle.com/v1/tts');
    expect(headers.Authorization).toBe('Bearer waffle-test-key');
    expect(headers['X-Aniwaffle-Client']).toBe('lobehub/1');
    expect(body).toEqual({
      model: MONO,
      output_format: 'aac_44100_128',
      text: 'こんにちは',
      voice_id: VOICE,
    });
    expect(new Uint8Array(result.audio)).toEqual(AAC);
    expect(result).toMatchObject({ format: 'aac', usage: { inputCharacters: 5 } });
    expect(onUsage).toHaveBeenCalledWith({ inputCharacters: 5 });
  });

  it.each([
    ['0.000307', 0.000_307],
    ['0.000000', 0],
  ])('reports the charge from X-Cost-Usd: %s', async (header, cost) => {
    fetchMock.mockResolvedValueOnce(audioResponse(AAC, { 'x-cost-usd': header }));
    const onProviderReportedCost = vi.fn();

    const result = await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, params: { format: 'aac' }, voice: VOICE },
      { ...options, onProviderReportedCost },
    );

    expect(onProviderReportedCost).toHaveBeenCalledExactlyOnceWith(cost);
    // Server-side only: the charge stays out of the usage returned to clients.
    expect(result.usage).toEqual({ inputCharacters: 2 });
  });

  it('reports no charge when Aniwaffle returns none', async () => {
    const onProviderReportedCost = vi.fn();

    await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, params: { format: 'aac' }, voice: VOICE },
      { ...options, onProviderReportedCost },
    );

    expect(onProviderReportedCost).not.toHaveBeenCalled();
  });

  it('replaces a service-filled default voice of another vendor with the Aniwaffle default', async () => {
    await createAniwaffleSpeech(
      { input: 'Hi', model: 'routed-alias', voice: 'alloy', voiceIsDefault: true },
      { ...options, modelIdMapping: { 'routed-alias': MONO } },
    );

    expect(lastRequest(fetchMock).body).toMatchObject({ model: MONO, voice_id: VOICE });
  });

  it('keeps a card default that is an Aniwaffle voice and falls back on a blank voice', async () => {
    await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, voice: 'builtin_voice_067', voiceIsDefault: true },
      options,
    );
    expect(lastRequest(fetchMock).body.voice_id).toBe('builtin_voice_067');

    await createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: '  ' }, options);
    expect(lastRequest(fetchMock).body.voice_id).toBe(VOICE);
  });

  it('keeps a voice the caller chose, such as a cloned one', async () => {
    await createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: 'voice_my_clone' }, options);

    expect(lastRequest(fetchMock).body.voice_id).toBe('voice_my_clone');
  });

  it('lets the caller name another client, whatever the case of the header', async () => {
    await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, voice: VOICE },
      { ...options, headers: { 'x-aniwaffle-client': 'my-app/2' } },
    );

    const { headers } = lastRequest(fetchMock);
    expect(new Headers(headers).get('X-Aniwaffle-Client')).toBe('my-app/2');
  });

  it('counts the characters it sends', async () => {
    const result = await createAniwaffleSpeech(
      { input: '[Hi] 🐈', model: MONO, voice: VOICE },
      options,
    );

    expect(lastRequest(fetchMock).body.text).toBe('\\[Hi] 🐈');
    expect(result.usage).toEqual({ inputCharacters: 7 });
  });

  it('reports the usage before the charge', async () => {
    fetchMock.mockResolvedValueOnce(audioResponse(AAC, { 'x-cost-usd': '0.000307' }));
    const calls: string[] = [];

    await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, params: { format: 'aac' }, voice: VOICE },
      {
        ...options,
        onProviderReportedCost: async () => void calls.push('cost'),
        onUsage: async () => void calls.push('usage'),
      },
    );

    expect(calls).toEqual(['usage', 'cost']);
  });

  it.each([
    ['direct', MONO, options],
    ['through a mapped alias', 'my-alias', { ...options, modelIdMapping: { 'my-alias': MONO } }],
  ])('accepts 4,096 characters and rejects 4,097, %s', async (_, model, runtimeOptions) => {
    // Code points, so an emoji counts once.
    const input = '🐈'.repeat(ANIWAFFLE_MAX_INPUT_CHARACTERS);

    await createAniwaffleSpeech({ input, model, voice: VOICE }, runtimeOptions);
    expect(lastRequest(fetchMock).body.text).toBe(input);

    // Counted as given: the extra character is trimmed before sending.
    await expect(
      createAniwaffleSpeech({ input: `${input}\n`, model, voice: VOICE }, runtimeOptions),
    ).rejects.toMatchObject({
      error: { message: expect.stringContaining('4097 characters; the limit is 4096') },
      errorType: AgentRuntimeErrorType.ProviderBizError,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('sends the emotion as a Waffle span', async () => {
    await createAniwaffleSpeech(
      { input: 'やった！', model: MONO, params: { emotion: 'happy' }, voice: VOICE },
      options,
    );

    expect(lastRequest(fetchMock).body.text).toBe('<happy>やった！</happy>');
  });

  it('wraps 48 kHz PCM in a WAV header with the delivered channel count', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse(2));

    const result = await createAniwaffleSpeech(
      { input: 'Hi', model: STEREO, params: { format: 'wav', sampleRate: 48_000 }, voice: VOICE },
      options,
    );

    expect(lastRequest(fetchMock).body.output_format).toBe('pcm_48000');
    const wav = Buffer.from(result.audio);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.readUInt16LE(22)).toBe(2);
    expect(wav.readUInt32LE(24)).toBe(48_000);
    expect(wav.subarray(44).equals(sinePcm(2, 48_000))).toBe(true);
    expect(result.format).toBe('wav');
  });

  it('encodes Waffle Stereo PCM to MP3 by default', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse(2, 24_000));

    const result = await createAniwaffleSpeech(
      { input: 'Hi', model: STEREO, voice: VOICE },
      options,
    );

    expect(lastRequest(fetchMock).body.output_format).toBe('pcm_24000');
    expect(result.format).toBe('mp3');
    expect(readMp3Header(result.audio)).toEqual({ channels: 2, kbps: 128, sampleRate: 24_000 });
  });

  it.each([24_000, 44_100, 48_000])('returns raw PCM at %d Hz when asked', async (sampleRate) => {
    const result = await createAniwaffleSpeech(
      { input: 'Hi', model: MONO, params: { format: 'pcm', sampleRate }, voice: VOICE },
      options,
    );

    expect(lastRequest(fetchMock).body.output_format).toBe(`pcm_${sampleRate}`);
    expect(Buffer.from(result.audio).equals(sinePcm(1, sampleRate))).toBe(true);
  });

  it.each([
    ['the headers over the requested rate', MONO, { 'x-audio-format': 'pcm_44100' }, 1, 44_100],
    [
      'the content type when a proxy strips the headers',
      MONO,
      { 'content-type': 'audio/pcm; rate=48000; channels=2' },
      2,
      48_000,
    ],
    ['the model when nothing is reported', STEREO, {}, 2, 24_000],
  ])('takes the PCM layout from %s', async (_, model, headers, channels, sampleRate) => {
    fetchMock.mockResolvedValueOnce(
      audioResponse(sinePcm(2, 24_000), headers as Record<string, string>),
    );

    const { audio } = await createAniwaffleSpeech(
      { input: 'Hi', model, params: { format: 'wav' }, voice: VOICE },
      options,
    );

    const wav = Buffer.from(audio);
    expect([wav.readUInt16LE(22), wav.readUInt32LE(24)]).toEqual([channels, sampleRate]);
  });

  describe('rejects before calling Aniwaffle', () => {
    it.each([
      [
        'aac on Waffle Stereo, which is PCM only',
        { model: STEREO, params: { format: 'aac' as const } },
      ],
      [
        'aac at a rate other than 44.1 kHz',
        { params: { format: 'aac' as const, sampleRate: 48_000 } },
      ],
      ['an emotion Waffle has no tag for', { params: { emotion: 'calm' } }],
      ['a parameter Waffle does not take', { params: { speed: 1.2 } }],
      [
        'a format it cannot make, for a model without a card',
        { model: 'waffle:next', params: { format: 'opus' as const } },
      ],
      ...[0, 16_000, Number.NaN].map((sampleRate): [string, object] => [
        `a sample rate of ${sampleRate}, for a model without a card`,
        { model: 'waffle:next', params: { format: 'wav' as const, sampleRate } },
      ]),
    ])('%s', async (_, override) => {
      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE, ...override }, options),
      ).rejects.toMatchObject({ errorType: AgentRuntimeErrorType.ProviderBizError });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('checks a mapped alias against the card of the model it stands for', async () => {
      await expect(
        createAniwaffleSpeech(
          { input: 'Hi', model: 'alias', params: { format: 'aac' }, voice: VOICE },
          { ...options, modelIdMapping: { alias: STEREO } },
        ),
      ).rejects.toMatchObject({ errorType: AgentRuntimeErrorType.ProviderBizError });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('maps upstream errors', () => {
    it.each([
      [400, AgentRuntimeErrorType.ProviderBizError],
      [401, AgentRuntimeErrorType.InvalidProviderAPIKey],
      [402, AgentRuntimeErrorType.InsufficientQuota],
      [403, AgentRuntimeErrorType.PermissionDenied],
      [429, AgentRuntimeErrorType.RateLimitExceeded],
      [503, AgentRuntimeErrorType.ProviderBizError],
    ])('HTTP %d → %s with the Waffle code and detail', async (status, errorType) => {
      fetchMock.mockResolvedValueOnce(errorResponse(status, { code: 'some_code', detail: 'nope' }));

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
      ).rejects.toMatchObject({
        error: { message: `Aniwaffle API error (${status}): some_code: nope`, status },
        errorType,
        provider: 'aniwaffle',
      });
    });

    it('uses the status text for a body that is not from Aniwaffle', async () => {
      for (const body of ['<html>bad gateway</html>', '{"detail":"proxy says no"}', 'null']) {
        fetchMock.mockResolvedValueOnce(
          new Response(body, { status: 502, statusText: 'Bad Gateway' }),
        );

        await expect(
          createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
        ).rejects.toMatchObject({
          error: { message: 'Aniwaffle API error (502): Bad Gateway', status: 502 },
        });
      }
    });

    it('cuts a long detail to 500 characters', async () => {
      fetchMock.mockResolvedValueOnce(errorResponse(400, { code: 'c', detail: 'x'.repeat(900) }));

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
      ).rejects.toMatchObject({
        error: { message: `Aniwaffle API error (400): c: ${'x'.repeat(500)}` },
      });
    });

    it('replaces control characters in what upstream wrote', async () => {
      fetchMock.mockResolvedValueOnce(
        errorResponse(400, { code: 'c', detail: 'a\r\n\u001B[31mb' }),
      );

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
      ).rejects.toMatchObject({ error: { message: 'Aniwaffle API error (400): c: a [31mb' } });
    });

    it.each(['text/html; charset=utf-8', 'application/json'])(
      'refuses a 200 that holds %s instead of audio',
      async (type) => {
        fetchMock.mockResolvedValueOnce(audioResponse(AAC, { 'content-type': type }));

        await expect(
          createAniwaffleSpeech(
            { input: 'Hi', model: MONO, params: { format: 'aac' }, voice: VOICE },
            options,
          ),
        ).rejects.toMatchObject({
          error: { message: 'Aniwaffle returned something other than audio' },
        });
      },
    );

    it.each([
      ['PCM for AAC, by the content type', 'aac', { 'content-type': 'audio/pcm;rate=24000' }],
      ['PCM for AAC, by the format header', 'aac', { 'x-audio-format': 'pcm_24000' }],
      ['AAC for PCM, by the content type', 'mp3', { 'content-type': 'audio/aac' }],
      ['AAC for PCM, by the format header', 'wav', { 'x-audio-format': 'aac_44100_128' }],
      ['MP3 for PCM', 'pcm', { 'content-type': 'audio/mpeg' }],
      [
        'a format header that contradicts a right content type',
        'mp3',
        { 'content-type': 'audio/pcm', 'x-audio-format': 'aac_44100_128' },
      ],
    ] as const)('refuses %s, and reports no usage', async (_, format, headers) => {
      const onProviderReportedCost = vi.fn();
      const onUsage = vi.fn();
      fetchMock.mockResolvedValueOnce(audioResponse(AAC, { ...headers, 'x-cost-usd': '0.1' }));

      await expect(
        createAniwaffleSpeech(
          { input: 'Hi', model: MONO, params: { format }, voice: VOICE },
          { ...options, onProviderReportedCost, onUsage },
        ),
      ).rejects.toMatchObject({
        error: { message: expect.stringContaining('another audio format than the requested') },
        errorType: AgentRuntimeErrorType.ProviderBizError,
      });
      expect(onUsage).not.toHaveBeenCalled();
      expect(onProviderReportedCost).not.toHaveBeenCalled();
    });

    it('takes audio whose headers a proxy stripped', async () => {
      fetchMock.mockResolvedValueOnce(audioResponse(AAC));

      const result = await createAniwaffleSpeech(
        { input: 'Hi', model: MONO, params: { format: 'aac' }, voice: VOICE },
        options,
      );
      expect(new Uint8Array(result.audio)).toEqual(AAC);
    });

    it('refuses PCM that ends inside a frame', async () => {
      fetchMock.mockResolvedValueOnce(
        audioResponse(sinePcm(2, 24_000).slice(0, -2), { 'x-audio-channels': '2' }),
      );

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: STEREO, voice: VOICE }, options),
      ).rejects.toMatchObject({ error: { message: 'Aniwaffle returned incomplete audio' } });
    });

    it('fails on an empty 200 instead of returning silent audio', async () => {
      fetchMock.mockResolvedValueOnce(audioResponse(new Uint8Array()));

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
      ).rejects.toMatchObject({ error: { message: 'Aniwaffle returned empty audio' } });
    });

    describe('keeps an abort an abort', () => {
      it('passes the signal to fetch and rethrows its abort', async () => {
        const controller = new AbortController();
        fetchMock.mockImplementationOnce(
          (_url, { signal }: RequestInit) =>
            new Promise((_, reject) => {
              signal!.addEventListener('abort', () => reject(signal!.reason));
            }),
        );

        const speech = createAniwaffleSpeech(
          { input: 'Hi', model: MONO, voice: VOICE },
          { ...options, signal: controller.signal },
        );
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
        expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
        controller.abort();

        await expect(speech).rejects.toBe(controller.signal.reason);
        expect(controller.signal.reason.name).toBe('AbortError');
      });

      it('while the MP3 is encoded, and reports no usage', async () => {
        const controller = new AbortController();
        const onUsage = vi.fn();
        // 20 seconds, so the encoder yields to the event loop on its way. The abort comes once
        // the whole body is there.
        const response = audioResponse(new Uint8Array(20 * 48_000));
        const body = await response.arrayBuffer();
        response.arrayBuffer = async () => {
          setTimeout(() => controller.abort(), 0);
          return body;
        };
        fetchMock.mockResolvedValueOnce(response);

        const error = await createAniwaffleSpeech(
          { input: 'Hi', model: MONO, voice: VOICE },
          { ...options, onUsage, signal: controller.signal },
        ).catch((error_) => error_);
        expect(error).toBe(controller.signal.reason);
        expect(error.name).toBe('AbortError');
        expect(onUsage).not.toHaveBeenCalled();
      });

      it('while the body of a failed response is read', async () => {
        const controller = new AbortController();
        // A 400 whose body never ends until the request is aborted.
        const body = new ReadableStream({
          start: (stream) =>
            controller.signal.addEventListener('abort', () =>
              stream.error(controller.signal.reason),
            ),
        });
        fetchMock.mockResolvedValueOnce(new Response(body, { status: 400 }));

        const speech = createAniwaffleSpeech(
          { input: 'Hi', model: MONO, voice: VOICE },
          { ...options, signal: controller.signal },
        );
        setTimeout(() => controller.abort(), 10);

        const error = await speech.catch((error_) => error_);
        expect(error).toBe(controller.signal.reason);
        expect(error.name).toBe('AbortError');
      });
    });

    describe('never repeats the API key', () => {
      const KEY = 'awp_marker_5f3a9c';
      let printed: string[];

      beforeEach(() => {
        printed = [];
        createDebug.enable('lobe-tts:aniwaffle');
        vi.spyOn(createDebug, 'log').mockImplementation((...args) => {
          printed.push(args.map((arg) => inspect(arg, { depth: 9 })).join(' '));
        });
      });

      afterEach(() => {
        createDebug.disable();
        vi.restoreAllMocks();
      });

      it('prints the status and the code of an error, and nothing else upstream wrote', async () => {
        fetchMock.mockResolvedValueOnce(
          errorResponse(400, { code: 'text_invalid', detail: 'You wrote: my secret' }),
        );
        await fail(KEY);

        // The format string, then its two values.
        expect(printed.find((line) => line.includes('tts error'))).toMatch(
          /tts error: status=%s code=%s' 400 'text_invalid'$/,
        );
        expect(printed.join('\n')).not.toContain('secret');
      });

      const fail = async (apiKey: string) => {
        const error = await createAniwaffleSpeech(
          { input: 'Hi', model: MONO, voice: VOICE },
          { ...options, apiKey },
        ).catch((error_) => error_);

        // The debug line was printed, and neither it nor any part of the error has the key.
        expect(printed.join('\n')).toContain('tts error');
        expect(printed.join('\n')).not.toContain(KEY);
        expect(inspect(error, { depth: 9, showHidden: true })).not.toContain(KEY);
        expect(JSON.stringify(error)).not.toContain(KEY);
        return error;
      };

      it('from the fields of an Aniwaffle error', async () => {
        fetchMock.mockResolvedValueOnce(
          errorResponse(401, {
            code: 'unauthorized',
            detail: `Unknown key ${KEY}.`,
            extra: KEY,
            request_id: `req-${KEY}`,
          }),
        );

        expect(await fail(KEY)).toEqual({
          error: {
            code: 'unauthorized',
            message: 'Aniwaffle API error (401): unauthorized: Unknown key [redacted].',
            request_id: 'req-[redacted]',
            status: 401,
          },
          errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
          provider: 'aniwaffle',
        });
      });

      it('from a plain-text 502', async () => {
        fetchMock.mockResolvedValueOnce(errorResponse(502, `Authorization: Bearer ${KEY}`));

        expect((await fail(KEY)).error.message).toBe('Aniwaffle API error (502): request failed');
      });

      it.each(['\n', '\u0000', 'あ', ' '])('that cannot be a header value: %j', async (char) => {
        expect(await fail(`${KEY}${char}x`)).toMatchObject({
          error: {
            message: 'The Aniwaffle API key contains a character that is not allowed in a key',
          },
          errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
        });
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('from a failed connection, of which only the code is kept', async () => {
        fetchMock.mockRejectedValueOnce(
          new TypeError(`fetch failed for ${KEY}`, {
            cause: Object.assign(new Error(`connect ${KEY}`), { code: 'ECONNREFUSED' }),
          }),
        );
        expect((await fail(KEY)).error).toEqual({
          code: 'ECONNREFUSED',
          message: 'Aniwaffle request failed (ECONNREFUSED)',
        });

        fetchMock.mockRejectedValueOnce(new Error(KEY));
        expect((await fail(KEY)).error).toEqual({ message: 'Aniwaffle request failed' });
      });
    });

    it('rethrows aborts as is', async () => {
      const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
      fetchMock.mockRejectedValueOnce(abort);

      await expect(
        createAniwaffleSpeech({ input: 'Hi', model: MONO, voice: VOICE }, options),
      ).rejects.toBe(abort);
    });
  });
});
