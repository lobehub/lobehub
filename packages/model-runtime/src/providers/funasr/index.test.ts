// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { providerRuntimeMap } from '../../runtimeMap';
import { LobeFunASRAI } from './index';

describe('LobeFunASRAI', () => {
  it('requires an explicit endpoint even when the provider is enabled', () => {
    expect(providerRuntimeMap[ModelProvider.FunASR]).toBe(LobeFunASRAI);
    for (const baseURL of [undefined, '', '   ']) {
      expect(() => new LobeFunASRAI({ baseURL })).toThrow(
        expect.objectContaining({ errorType: 400 }),
      );
    }
  });

  it('uses a configured endpoint without an API key', () => {
    const runtime = new LobeFunASRAI({ baseURL: 'https://speech.example.com/v1' });

    expect(runtime.baseURL).toBe('https://speech.example.com/v1');
    expect(runtime.client.apiKey).toBe('funasr-local');
  });

  it('transcribes a file without forwarding an unrelated API key', async () => {
    const requests: Request[] = [];
    const runtime = new LobeFunASRAI({
      apiKey: 'unrelated-test-key',
      baseURL: 'https://speech.example.com/v1',
      fetch: async (input, init) => {
        // The SDK probes a custom fetch for FormData support before uploading.
        if (input === 'data:,') return new Response();

        requests.push(new Request(input, init));

        return Response.json({ text: 'hello' });
      },
    });

    const result = await runtime.transcribe({
      file: new Blob(['test audio'], { type: 'audio/wav' }),
      fileName: 'sample.wav',
      language: 'en',
      model: 'sensevoice',
    });

    expect(result).toEqual({ text: 'hello' });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.url).toBe('https://speech.example.com/v1/audio/transcriptions');
    expect(request.method).toBe('POST');
    expect(request.headers.get('Authorization')).toBe('Bearer funasr-local');

    const data = await request.formData();
    expect(data.get('model')).toBe('sensevoice');
    expect(data.get('language')).toBe('en');
    expect((data.get('file') as File).name).toBe('sample.wav');
    expect(await (data.get('file') as File).text()).toBe('test audio');
  });
});
