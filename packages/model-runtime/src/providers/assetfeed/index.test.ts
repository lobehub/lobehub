// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LobeAssetFeedAI, params } from './index';

describe('LobeAssetFeedAI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('targets the AssetFeed models API', () => {
    expect(params.provider).toBe(ModelProvider.AssetFeed);
    const instance = new LobeAssetFeedAI({ apiKey: 'test_api_key' });
    expect(instance['client'].baseURL).toBe('https://api.assetfeed.com/api/v1/models');
  });

  it('sends embeddings requests with the OpenAI payload shape (mocked HTTP)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ embedding: [0.1, 0.2], index: 0, object: 'embedding' }],
          model: 'assetfeed/assetfeed-embed-v1',
          object: 'list',
          usage: { prompt_tokens: 2, total_tokens: 2 },
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const instance = new LobeAssetFeedAI({ apiKey: 'test_api_key' });

    const result = await instance.embeddings({
      dimensions: 512,
      input: ['hello'],
      model: 'assetfeed/assetfeed-embed-v1',
    });

    expect(result).toEqual([[0.1, 0.2]]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.assetfeed.com/api/v1/models/embeddings');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer test_api_key');
    expect(JSON.parse(init.body)).toMatchObject({
      dimensions: 512,
      input: ['hello'],
      model: 'assetfeed/assetfeed-embed-v1',
    });
  });
});
