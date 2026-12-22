// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TinyFishImpl } from './index';

const createMockResponse = (body: object, ok = true, status = 200, statusText = 'OK') =>
  ({
    ok,
    status,
    statusText,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  }) as unknown as Response;

const makeTinyFishResponse = (results: object[], query = 'test') => ({
  page: 0,
  query,
  results,
  total_results: results.length,
});

const getRequestUrl = () => new URL(vi.mocked(fetch).mock.calls[0][0] as string);

describe('TinyFishImpl', () => {
  let impl: TinyFishImpl;

  beforeEach(() => {
    impl = new TinyFishImpl();
    vi.stubGlobal('fetch', vi.fn());
    process.env.TINYFISH_API_KEY = 'test-tinyfish-api-key';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete process.env.TINYFISH_API_KEY;
  });

  describe('query', () => {
    it('should return mapped results for a successful query', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        createMockResponse(
          makeTinyFishResponse(
            [
              {
                position: 1,
                site_name: 'example.com',
                snippet: 'Example snippet',
                title: 'Example Title',
                url: 'https://example.com/page',
              },
              {
                position: 2,
                site_name: 'another.com',
                snippet: 'Another snippet',
                title: 'Another Result',
                url: 'https://another.com/article',
              },
            ],
            'test query',
          ),
        ),
      );

      const result = await impl.query('test query');

      expect(result.query).toBe('test query');
      expect(result.resultNumbers).toBe(2);
      expect(result.results[0]).toMatchObject({
        category: 'general',
        content: 'Example snippet',
        engines: ['tinyfish'],
        parsedUrl: 'example.com',
        score: 1,
        title: 'Example Title',
        url: 'https://example.com/page',
      });
      expect(result.results[1].score).toBe(0.5);
    });

    it('should return empty results when results are missing', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse({ query: 'empty' }));

      const result = await impl.query('empty');

      expect(result.resultNumbers).toBe(0);
      expect(result.results).toEqual([]);
    });

    it('should send a GET request with the query and API key header', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('hello world');

      const [, init] = vi.mocked(fetch).mock.calls[0];
      const url = getRequestUrl();
      expect(url.origin).toBe('https://api.search.tinyfish.ai');
      expect(url.searchParams.get('query')).toBe('hello world');
      expect(init).toMatchObject({
        headers: { 'X-API-Key': 'test-tinyfish-api-key' },
        method: 'GET',
      });
    });

    it('should send an empty API key header when the key is not set', async () => {
      delete process.env.TINYFISH_API_KEY;
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('test');

      expect(vi.mocked(fetch).mock.calls[0][1]).toMatchObject({ headers: { 'X-API-Key': '' } });
    });

    it.each([
      ['day', '1440'],
      ['week', '10080'],
      ['month', '43200'],
      ['year', '525600'],
    ])('should map %s to recency_minutes=%s', async (searchTimeRange, minutes) => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('test', { searchTimeRange });

      expect(getRequestUrl().searchParams.get('recency_minutes')).toBe(minutes);
    });

    it('should not set recency_minutes for anytime', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('test', { searchTimeRange: 'anytime' });

      expect(getRequestUrl().searchParams.has('recency_minutes')).toBe(false);
    });

    it('should search news and label results as news', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        createMockResponse(makeTinyFishResponse([{ title: 'N', url: 'https://news.com/a' }])),
      );

      const result = await impl.query('test', { searchCategories: ['general', 'news'] });

      expect(getRequestUrl().searchParams.get('domain_type')).toBe('news');
      expect(result.results[0].category).toBe('news');
    });

    it('should search research papers for the science category', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('test', { searchCategories: ['science'] });

      expect(getRequestUrl().searchParams.get('domain_type')).toBe('research_paper');
    });

    it.each([
      ['day', '2026'],
      ['month', '2025'],
      ['year', '2025'],
    ])(
      'should filter research papers by publication year for %s',
      async (searchTimeRange, year) => {
        vi.useFakeTimers({ now: new Date('2026-01-15T00:00:00Z'), toFake: ['Date'] });
        vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

        await impl.query('test', { searchCategories: ['science'], searchTimeRange });

        const { searchParams } = getRequestUrl();
        expect(searchParams.get('domain_type')).toBe('research_paper');
        expect(searchParams.has('recency_minutes')).toBe(false);
        expect(searchParams.get('pub_year_min')).toBe(year);
      },
    );

    it('should not set domain_type for unsupported categories', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      await impl.query('test', { searchCategories: ['images', 'videos'] });

      expect(getRequestUrl().searchParams.has('domain_type')).toBe(false);
    });

    it('should throw SERVICE_UNAVAILABLE when fetch throws a network error', async () => {
      vi.mocked(fetch).mockRejectedValueOnce(new Error('Network error'));

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to TinyFish.',
      });
    });

    it('should throw SERVICE_UNAVAILABLE when response is not ok', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        createMockResponse({ detail: 'Unauthorized' }, false, 401, 'Unauthorized'),
      );

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'TinyFish request failed: Unauthorized',
      });
    });

    it('should throw INTERNAL_SERVER_ERROR when response JSON parsing fails', async () => {
      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
      } as unknown as Response);

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse TinyFish response.',
      });
    });

    it('should include costTime in the response', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeTinyFishResponse([])));

      const result = await impl.query('test');

      expect(typeof result.costTime).toBe('number');
    });
  });
});
