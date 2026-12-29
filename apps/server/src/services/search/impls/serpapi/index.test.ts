// @vitest-environment node
import { inspect } from 'node:util';

import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SerpApiImpl } from './index';

const { logError } = vi.hoisted(() => ({ logError: Object.assign(vi.fn(), { enabled: true }) }));
vi.mock('debug', () => ({ default: () => Object.assign(vi.fn(), { extend: () => logError }) }));

const apiKey = 'serpapi-sentinel+ /&=~';
const encodedKey = encodeURIComponent(apiKey);
const formEncodedKey = new URLSearchParams({ api_key: apiKey }).toString().slice('api_key='.length);
const echoedKey = `${apiKey} ${encodedKey} ${formEncodedKey}`;
const getRequestUrl = () => new URL(String(vi.mocked(fetch).mock.calls[0][0]));

const expectSafeError = async (request: Promise<unknown>, code: string, message: string) => {
  await expect(request).rejects.toBeInstanceOf(TRPCError);
  await expect(request).rejects.toMatchObject({ code, message });
  const error = await request.catch((cause: unknown) => cause);
  const details = inspect(error);
  for (const key of [apiKey, encodedKey, formEncodedKey]) expect(details).not.toContain(key);
};

describe('SerpApiImpl', () => {
  let impl: SerpApiImpl;

  beforeEach(() => {
    logError.mockClear();
    impl = new SerpApiImpl();
    vi.stubEnv('SERPAPI_API_KEY', apiKey);
    vi.stubEnv('SERPAPI_ENGINE', undefined);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('should reject a missing API key without making a request', async () => {
    vi.stubEnv('SERPAPI_API_KEY', undefined);

    await expectSafeError(
      impl.query('coffee'),
      'SERVICE_UNAVAILABLE',
      'SERPAPI_API_KEY is not configured.',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['google_light', 'search_index'])('should map %s organic results', async (engine) => {
    if (engine === 'search_index') vi.stubEnv('SERPAPI_ENGINE', engine);
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        organic_results: [
          {
            date: '2026-11-20',
            link: 'https://example.com/coffee',
            snippet: 'Fresh coffee',
            title: 'Coffee',
          },
          { link: 'https://example.org/tea', title: 'Tea' },
          { title: 'Result without a link' },
        ],
      }),
    );

    const query = 'coffee & tea 日本語';
    const result = await impl.query(query);

    const url = getRequestUrl();
    expect(`${url.origin}${url.pathname}`).toBe('https://serpapi.com/search.json');
    expect(vi.mocked(fetch).mock.calls[0][1]?.method).toBe('GET');
    expect(Object.fromEntries(url.searchParams)).toEqual({ api_key: apiKey, engine, q: query });
    expect(result).toEqual({
      costTime: expect.any(Number),
      query,
      resultNumbers: 2,
      results: [
        {
          category: 'general',
          content: 'Fresh coffee',
          engines: ['serpapi'],
          parsedUrl: 'example.com',
          publishedDate: '2026-11-20',
          score: 1,
          title: 'Coffee',
          url: 'https://example.com/coffee',
        },
        {
          category: 'general',
          content: '',
          engines: ['serpapi'],
          parsedUrl: 'example.org',
          score: 1,
          title: 'Tea',
          url: 'https://example.org/tea',
        },
      ],
    });
  });

  it('should map direct and grouped Google News results', async () => {
    vi.stubEnv('SERPAPI_ENGINE', 'google_news');
    vi.mocked(fetch).mockResolvedValue(
      Response.json({
        news_results: [
          {
            iso_date: '2026-11-20T20:00:00Z',
            link: 'https://example.com/news',
            title: 'Direct article',
          },
          {
            highlight: { link: 'https://example.org/news', title: 'Featured article' },
            stories: [{ link: 'https://example.net/news', title: 'Related article' }],
          },
        ],
      }),
    );

    const result = await impl.query('news');

    expect(getRequestUrl().searchParams.get('engine')).toBe('google_news');
    expect(result.resultNumbers).toBe(3);
    expect(result.results).toMatchObject([
      { category: 'news', publishedDate: '2026-11-20T20:00:00Z', title: 'Direct article' },
      { category: 'news', title: 'Featured article' },
      { category: 'news', title: 'Related article' },
    ]);
  });

  it.each<[string, string, string | null]>([
    ['google_light', 'day', 'd'],
    ['google_light', 'week', 'w'],
    ['google_light', 'month', 'm'],
    ['google', 'year', 'y'],
    ['google', 'anytime', null],
    ['google', 'toString', null],
    ['search_index', 'week', null],
    ['google_news', 'week', null],
  ])('should send the correct time filter for %s and %s', async (engine, searchTimeRange, asQdr) => {
    vi.stubEnv('SERPAPI_ENGINE', engine);
    vi.mocked(fetch).mockResolvedValue(Response.json({ organic_results: [] }));

    await impl.query('news', { searchTimeRange });

    const { searchParams } = getRequestUrl();
    expect(searchParams.get('as_qdr')).toBe(asQdr);
    expect(searchParams.has('tbs')).toBe(false);
  });

  it.each([
    { error: 'No matching pages.', organic_results_state: 'Fully empty' },
    { error: 'No matching pages.', search_information: { organic_results_state: 'Fully empty' } },
    {
      error: "Google hasn't returned any results for this query.",
      search_metadata: { status: 'Success' },
    },
  ])('should return no results for an HTTP 200 empty search (%j)', async (body) => {
    vi.mocked(fetch).mockResolvedValue(Response.json(body));

    await expect(impl.query('no matches')).resolves.toEqual({
      costTime: expect.any(Number),
      query: 'no matches',
      resultNumbers: 0,
      results: [],
    });
  });

  it.each([
    {
      body: { error: `Invalid API key: ${echoedKey}`, search_metadata: { status: 'Success' } },
      reason: 'a top-level error',
    },
    { body: { search_metadata: { status: 'Error' } }, reason: 'an error status' },
    {
      body: { organic_results_state: 'Fully empty', search_metadata: { status: 'Error' } },
      reason: 'an error status with an empty result marker',
    },
  ])('should reject HTTP 200 with $reason', async ({ body }) => {
    vi.mocked(fetch).mockResolvedValue(Response.json(body));

    await expectSafeError(impl.query('test'), 'SERVICE_UNAVAILABLE', 'SerpApi search failed.');
  });

  it.each([401, 500])('should reject HTTP %i without leaking the API key', async (status) => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ error: echoedKey }, { status, statusText: echoedKey }),
    );

    await expectSafeError(
      impl.query('test'),
      'SERVICE_UNAVAILABLE',
      `SerpApi request failed (HTTP ${status}).`,
    );
  });

  it.each([200, 401])('should redact and bound the debug log for HTTP %i errors', async (status) => {
    const details = 'Upstream details. '.repeat(20);
    vi.mocked(fetch).mockImplementationOnce(async (url) =>
      Response.json({ error: `Invalid credential: ${echoedKey}; request: ${url} ${details}` }, { status }),
    );

    const message = status === 200 ? 'SerpApi search failed:' : `SerpApi request failed (HTTP ${status}).`;
    await expect(impl.query('test')).rejects.toBeInstanceOf(TRPCError);

    const errorDetail = `Invalid credential: [REDACTED] [REDACTED] [REDACTED]; request: [REDACTED URL] ${details}`;
    const loggedDetail = status === 200 ? errorDetail : JSON.stringify({ error: errorDetail });
    expect(logError).toHaveBeenCalledExactlyOnceWith('%s', `${message} ${loggedDetail}`.slice(0, 200));
  });

  it('should not retain credentials from a network error or its cause', async () => {
    vi.mocked(fetch).mockImplementationOnce((url) =>
      Promise.reject(new TypeError(`Failed GET ${url}`, { cause: new Error(echoedKey) })),
    );

    await expectSafeError(impl.query('test'), 'SERVICE_UNAVAILABLE', 'Failed to connect to SerpApi.');
  });

  it('should not leak credentials from an invalid JSON response', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(echoedKey));

    await expectSafeError(
      impl.query('test'),
      'INTERNAL_SERVER_ERROR',
      'Failed to parse SerpApi response.',
    );
  });
});
