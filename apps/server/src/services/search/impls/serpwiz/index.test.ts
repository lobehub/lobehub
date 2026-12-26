// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SerpWizImpl } from './index';

const createMockResponse = (body: object, ok = true, status = 200, statusText = 'OK') =>
  ({
    ok,
    status,
    statusText,
    json: vi.fn().mockResolvedValue(body),
    text: vi.fn().mockResolvedValue(JSON.stringify(body)),
  }) as unknown as Response;

const makeSerpWizResponse = (results: object[]) => ({
  search_term: 'test',
  results,
  ads: [],
  top_stories: [],
  next_page: 2,
});

describe('SerpWizImpl', () => {
  let impl: SerpWizImpl;

  beforeEach(() => {
    impl = new SerpWizImpl();
    vi.stubGlobal('fetch', vi.fn());
    process.env.SERPWIZ_API_KEY = 'test-serpwiz-api-key';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SERPWIZ_API_KEY;
  });

  describe('query', () => {
    it('should return mapped results for a successful query', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(
        createMockResponse(
          makeSerpWizResponse([
            {
              position: 1,
              rank: 1,
              title: 'Example Title',
              url: 'https://example.com/page',
              description: 'Example description',
              date: 'Dec 1, 2026',
            },
            {
              position: 2,
              rank: 2,
              title: 'Another Result',
              url: 'https://another.com/page',
              description: 'Another description',
            },
          ]),
        ),
      );

      const result = await impl.query('test query');

      expect(result.query).toBe('test query');
      expect(result.resultNumbers).toBe(2);
      expect(result.results[0]).toMatchObject({
        title: 'Example Title',
        url: 'https://example.com/page',
        content: 'Example description',
        engines: ['serpwiz'],
        category: 'general',
        score: 1,
        parsedUrl: 'example.com',
        publishedDate: 'Dec 1, 2026',
      });
      expect(result.results[1].publishedDate).toBeUndefined();
    });

    it('should return empty results when results is missing', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse({ search_term: 'x' }));

      const result = await impl.query('empty query');

      expect(result.resultNumbers).toBe(0);
      expect(result.results).toHaveLength(0);
    });

    it.each([
      ['day', 'qdr%3Ad'],
      ['week', 'qdr%3Aw'],
      ['month', 'qdr%3Am'],
      ['year', 'qdr%3Ay'],
    ])('should map %s time range to tbs', async (range, expected) => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeSerpWizResponse([])));

      await impl.query('test', { searchTimeRange: range as any });

      const url = vi.mocked(fetch).mock.calls[0][0] as string;
      expect(url).toContain(`tbs=${expected}`);
    });

    it('should not include tbs for anytime time range', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeSerpWizResponse([])));

      await impl.query('test', { searchTimeRange: 'anytime' });

      const url = vi.mocked(fetch).mock.calls[0][0] as string;
      expect(url).not.toContain('tbs=');
    });

    it('should send a GET request with the query and API key', async () => {
      vi.mocked(fetch).mockResolvedValueOnce(createMockResponse(makeSerpWizResponse([])));

      await impl.query('my search query');

      const [url, options] = vi.mocked(fetch).mock.calls[0] as [string, RequestInit];
      expect(url).toContain('https://api.serpwiz.com/v1/google/search?');
      expect(url).toContain('q=my+search+query');
      expect(options.method).toBe('GET');
      expect((options.headers as Record<string, string>)['X-API-Key']).toBe(
        'test-serpwiz-api-key',
      );
    });

    it('should throw SERVICE_UNAVAILABLE when fetch throws a network error', async () => {
      vi.mocked(fetch).mockRejectedValue(new Error('Network error'));

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'Failed to connect to SerpWiz.',
      });
    });

    it('should throw SERVICE_UNAVAILABLE when response is not ok', async () => {
      vi.mocked(fetch).mockResolvedValue(
        createMockResponse(
          { error: { code: 'invalid_api_key', message: 'Invalid API key' } },
          false,
          401,
          'Unauthorized',
        ),
      );

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        message: 'SerpWiz request failed: Unauthorized',
      });
    });

    it('should throw INTERNAL_SERVER_ERROR when response JSON parsing fails', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: true,
        status: 200,
        json: vi.fn().mockRejectedValue(new Error('Invalid JSON')),
        text: vi.fn().mockResolvedValue('invalid json'),
      } as unknown as Response);

      await expect(impl.query('test')).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Failed to parse SerpWiz response.',
      });
    });
  });
});
