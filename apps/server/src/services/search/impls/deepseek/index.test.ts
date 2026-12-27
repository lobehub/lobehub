// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildDeepSeekQuery, DeepSeekImpl } from './index';

const createMockResponse = (body: object, ok = true, status = 200, statusText = 'OK') =>
  ({
    ok,
    status,
    statusText,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  }) as unknown as Response;

const getRequestBody = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);

describe('DeepSeekImpl', () => {
  let impl: DeepSeekImpl;

  beforeEach(() => {
    impl = new DeepSeekImpl();
    vi.stubGlobal('fetch', vi.fn());
    process.env.DEEPSEEK_SEARCH_API_KEY = 'test-search-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete process.env.DEEPSEEK_SEARCH_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
  });

  it('should opt into automatic search engine selection', () => {
    expect(new DeepSeekImpl().useAutoSearchEngineSelection).toBe(true);
    expect(new DeepSeekImpl().imageSearchModes).toEqual(['text_to_image', 'image_to_image']);
  });

  it('should advertise image search modes only when an API key is configured', () => {
    delete process.env.DEEPSEEK_SEARCH_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;

    expect(new DeepSeekImpl().imageSearchModes).toEqual([]);

    process.env.DEEPSEEK_API_KEY = 'model-key';
    expect(new DeepSeekImpl().imageSearchModes).toEqual(['text_to_image', 'image_to_image']);
  });

  it('should call the search endpoint and map results', async () => {
    vi.mocked(fetch).mockResolvedValue(
      createMockResponse({
        results: [
          {
            authority: 3,
            content: '',
            date: '2026-10-16T16:00:00+00:00',
            rerank_score: 2.2,
            site_icon: null,
            site_name: 'Hugging Face',
            snippet: 'Short snippet',
            summary: 'Longer summary for the model',
            title: 'DeepSeek-V4',
            url: 'https://huggingface.co/collections/deepseek-ai/deepseek-v4',
          },
          { snippet: 'Only snippet', url: 'https://example.com/a' },
        ],
      }),
    );

    const result = await impl.query('DeepSeek V4');

    expect(fetch).toHaveBeenCalledWith(
      'https://api.deepseek.com/v1/tools/search',
      expect.objectContaining({
        headers: { 'Authorization': 'Bearer test-search-key', 'Content-Type': 'application/json' },
        method: 'POST',
      }),
    );
    expect(getRequestBody()).toEqual({ count: 10, need_content: false, query: 'DeepSeek V4' });
    expect(result.query).toBe('DeepSeek V4');
    expect(result.resultNumbers).toBe(2);
    expect(result.results).toEqual([
      {
        category: 'general',
        content: 'Longer summary for the model',
        engines: ['deepseek'],
        parsedUrl: 'huggingface.co',
        publishedDate: '2026-10-16T16:00:00+00:00',
        score: 2.2,
        title: 'DeepSeek-V4',
        url: 'https://huggingface.co/collections/deepseek-ai/deepseek-v4',
      },
      {
        category: 'general',
        content: 'Only snippet',
        engines: ['deepseek'],
        parsedUrl: 'example.com',
        publishedDate: undefined,
        score: 0,
        title: '',
        url: 'https://example.com/a',
      },
    ]);
  });

  it('should fall back to the DeepSeek model provider key', async () => {
    delete process.env.DEEPSEEK_SEARCH_API_KEY;
    process.env.DEEPSEEK_API_KEY = 'model-key';
    vi.mocked(fetch).mockResolvedValue(createMockResponse({ results: [] }));

    const result = await impl.query('test');

    expect(vi.mocked(fetch).mock.calls[0][1]!.headers).toMatchObject({
      Authorization: 'Bearer model-key',
    });
    expect(result.resultNumbers).toBe(0);
  });

  it('should throw SERVICE_UNAVAILABLE on non-ok responses', async () => {
    vi.mocked(fetch).mockResolvedValue(
      createMockResponse(
        { error: { message: 'Authentication Fails', type: 'authentication_error' } },
        false,
        401,
        'Unauthorized',
      ),
    );

    await expect(impl.query('test')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: 'DeepSeek search failed (HTTP 401): Authentication Fails',
    });
  });

  it('should throw SERVICE_UNAVAILABLE when the request cannot be sent', async () => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('fetch failed'));

    await expect(impl.query('test')).rejects.toBeInstanceOf(TRPCError);
    await expect(impl.query('test')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it('should send the time range as an after: operator', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'));
    vi.mocked(fetch).mockResolvedValue(createMockResponse({ results: [] }));

    await impl.query('news', { searchTimeRange: 'week' });

    expect(getRequestBody().query).toBe('news after:2026-10-13');
  });

  it('should send a text-to-image request without image or time-range operators', async () => {
    vi.mocked(fetch).mockResolvedValue(createMockResponse({ results: [] }));

    await impl.query('a'.repeat(140), {
      searchCategories: ['images'],
      searchTimeRange: 'week',
    });

    expect(getRequestBody()).toEqual({
      count: 10,
      need_content: false,
      query: 'a'.repeat(128),
      type: 'text_to_image',
    });
  });

  it('should reject an empty text-to-image query', async () => {
    await expect(impl.query('   ', { searchCategories: ['images'] })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Text-to-image search requires a non-empty query.',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should send an image-to-image request with url, region, and optional supporting query', async () => {
    vi.mocked(fetch).mockResolvedValue(createMockResponse({ results: [] }));

    await impl.query('red fox', {
      image: {
        region: { x_max: 0.8, x_min: 0.2, y_max: 0.9, y_min: 0.1 },
        url: 'https://example.com/fox.png',
      },
      searchTimeRange: 'week',
    });

    expect(getRequestBody()).toEqual({
      count: 10,
      image: {
        region: { x_max: 0.8, x_min: 0.2, y_max: 0.9, y_min: 0.1 },
        url: 'https://example.com/fox.png',
      },
      need_content: false,
      query: 'red fox',
      type: 'image_to_image',
    });
  });

  it('should omit a blank supporting query and send base64 inside the image object', async () => {
    vi.mocked(fetch).mockResolvedValue(createMockResponse({ results: [] }));

    await impl.query('   ', { image: { base64: 'abc123' } });

    expect(getRequestBody()).toEqual({
      count: 10,
      image: { base64: 'abc123' },
      need_content: false,
      type: 'image_to_image',
    });
  });

  it('should reject an image-to-image request without image data', async () => {
    await expect(impl.query('', { image: {} })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Image-to-image search requires image.url or image.base64.',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('should map image search results and tolerate object-array content', async () => {
    vi.mocked(fetch).mockResolvedValue(
      createMockResponse({
        results: [
          {
            content: [{ text: 'ignored', type: 'text' }],
            date: '2026-12-01',
            image: {
              image_alt: 'Fallback alt',
              originurl: 'https://cdn.example.com/original.png',
              thumbnail_url: null,
              url: 'https://search-image.deepseeksvc.com/display.png',
            },
            rerank_score: 2.5,
            snippet: 'Image snippet',
            summary: 'Image summary',
            title: 'Source page title',
            url: 'https://example.com/source',
          },
          {
            image: { originurl: 'https://cdn.example.com/origin-only.png' },
            summary: 'Image summary fallback',
            url: 'https://example.com/second',
          },
        ],
      }),
    );

    const result = await impl.query('fox', { image: { url: 'https://example.com/ref.png' } });

    expect(result.results).toEqual([
      {
        category: 'images',
        content: 'Image summary',
        engines: ['deepseek'],
        imageAlt: 'Fallback alt',
        imgSrc: 'https://search-image.deepseeksvc.com/display.png',
        parsedUrl: 'example.com',
        publishedDate: '2026-12-01',
        score: 2.5,
        title: 'Source page title',
        url: 'https://example.com/source',
      },
      {
        category: 'images',
        content: 'Image summary fallback',
        engines: ['deepseek'],
        imgSrc: 'https://cdn.example.com/origin-only.png',
        parsedUrl: 'example.com',
        publishedDate: undefined,
        score: 0,
        title: '',
        url: 'https://example.com/second',
      },
    ]);
  });

  it('should keep the text search branch unchanged', async () => {
    vi.mocked(fetch).mockResolvedValue(
      createMockResponse({
        results: [
          {
            image: { image_alt: 'Ignored in text search' },
            snippet: 'Short snippet',
            summary: 'Longer summary',
            title: 'Web result',
            url: 'https://example.com/web',
          },
        ],
      }),
    );

    const result = await impl.query('web query');

    expect(result.results).toEqual([
      {
        category: 'general',
        content: 'Longer summary',
        engines: ['deepseek'],
        parsedUrl: 'example.com',
        publishedDate: undefined,
        score: 0,
        title: 'Web result',
        url: 'https://example.com/web',
      },
    ]);
  });

  it('should not fail when a result has an invalid URL', async () => {
    vi.mocked(fetch).mockResolvedValue(
      createMockResponse({
        results: [
          { summary: 'Invalid', title: 'Bad', url: 'not a valid url' },
          { summary: 'Valid', title: 'Good', url: 'https://example.com/good' },
        ],
      }),
    );

    const result = await impl.query('web query');

    expect(result.results).toEqual([
      expect.objectContaining({ parsedUrl: '', title: 'Bad', url: 'not a valid url' }),
      expect.objectContaining({
        parsedUrl: 'example.com',
        title: 'Good',
        url: 'https://example.com/good',
      }),
    ]);
  });
});

describe('buildDeepSeekQuery', () => {
  it('should keep short queries and ignore anytime', () => {
    expect(buildDeepSeekQuery('  hello world  ', { searchTimeRange: 'anytime' })).toBe(
      'hello world',
    );
  });

  it('should truncate long queries to the 128 character limit', () => {
    const query = buildDeepSeekQuery('搜'.repeat(200));

    expect(Array.from(query)).toHaveLength(128);
  });

  it('should keep the time range operator when truncating', () => {
    const query = buildDeepSeekQuery('a'.repeat(200), { searchTimeRange: 'day' });

    expect(query).toHaveLength(128);
    expect(query).toMatch(/ after:\d{4}-\d{2}-\d{2}$/);
  });

  it('should truncate by Unicode code point without splitting emoji', () => {
    expect(Array.from(buildDeepSeekQuery('🦊'.repeat(140)))).toHaveLength(128);
  });
});
