import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BlockedPageError,
  CrawlerNotConfiguredError,
  NetworkConnectionError,
  PageNotFoundError,
} from '../../utils/errorType';
import { serpapi } from '../serpapi';

const apiKey = 'fixture+secret&key';
const markdown = '# Example\n\nThis is a test markdown content with enough length to pass. '.repeat(3);
const url = 'https://example.com/post?q=one&lang=en';
const options = { filterOptions: {} };

describe('serpapi crawler', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubEnv('SERPAPI_API_KEY', apiKey);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('should extract Markdown and page metadata', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        markdown,
        page_information: { final_url: url, language: 'en', title: 'Example' },
        search_metadata: { status: 'Success' },
      }),
    );

    await expect(serpapi(url, options)).resolves.toEqual({
      content: markdown,
      contentType: 'text',
      length: markdown.length,
      siteName: 'example.com',
      title: 'Example',
      url,
    });

    const request = new Request(...fetchMock.mock.calls[0]);
    const endpoint = new URL(request.url);
    expect(request.method).toBe('GET');
    expect(endpoint.origin + endpoint.pathname).toBe('https://serpapi.com/search.json');
    expect(Object.fromEntries(endpoint.searchParams)).toEqual({
      api_key: apiKey,
      engine: 'extract',
      url,
    });
  });

  it('should return undefined for short content', async () => {
    fetchMock.mockResolvedValue(Response.json({ markdown: 'Too short.' }));

    await expect(serpapi(url, options)).resolves.toBeUndefined();
  });

  it('should identify a challenge from the page title even when its content is short', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        markdown: 'Please wait.',
        page_information: { final_url: url, language: 'en', title: 'Just a moment...' },
      }),
    );

    await expect(serpapi(url, options)).rejects.toThrow(BlockedPageError);
  });

  it('should throw PageNotFoundError for HTTP 404', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404, statusText: 'Not Found' }));

    await expect(serpapi(url, options)).rejects.toThrow(PageNotFoundError);
  });

  it('should preserve HTTP failure details without disclosing the key', async () => {
    fetchMock.mockResolvedValue(
      new Response(`Invalid credential: api_key=${encodeURIComponent(apiKey)}`, {
        status: 403,
        statusText: 'Forbidden',
      }),
    );

    await expect(serpapi(url, options)).rejects.toMatchObject({
      message:
        'SerpApi request failed with status 403: Forbidden. Response: Invalid credential: api_key=[REDACTED]',
      status: 403,
    });
  });

  it('should redact credentials echoed in a non-JSON response', async () => {
    fetchMock.mockResolvedValue(new Response(`Not JSON: api_key=${encodeURIComponent(apiKey)}`));

    await expect(serpapi(url, options)).rejects.toThrow(
      'SerpApi returned non-JSON response: Not JSON: api_key=[REDACTED]',
    );
  });

  it('should redact and truncate an API error even when HTTP succeeds', async () => {
    const details = 'Upstream details. '.repeat(20);
    fetchMock.mockResolvedValue(
      Response.json({ error: `Invalid credential: ${apiKey} ${encodeURIComponent(apiKey)}. ${details}`, markdown }),
    );

    await expect(serpapi(url, options)).rejects.toMatchObject({
      message: `SerpApi: Invalid credential: [REDACTED] [REDACTED]. ${details}`.slice(0, 200),
    });
  });

  it('should fail when the upstream status is Error even without a message', async () => {
    fetchMock.mockResolvedValue(Response.json({ markdown, search_metadata: { status: 'Error' } }));

    await expect(serpapi(url, options)).rejects.toThrow('SerpApi extraction failed');
  });

  it('should throw NetworkConnectionError for fetch failures', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    await expect(serpapi(url, options)).rejects.toThrow(NetworkConnectionError);
  });

  it('should redact the key in network error messages, stacks and causes', async () => {
    fetchMock.mockRejectedValue(
      new Error(`Request failed: api_key=${encodeURIComponent(apiKey)}`, {
        cause: new Error(apiKey),
      }),
    );

    const error = await serpapi(url, options).catch((e: Error) => e);

    expect(error).toMatchObject({
      message: 'Request failed: api_key=[REDACTED]',
      stack: expect.not.stringContaining(encodeURIComponent(apiKey)),
    });
    expect(error).not.toHaveProperty('cause');
  });

  it('should not contact SerpApi without a configured key', async () => {
    vi.stubEnv('SERPAPI_API_KEY', undefined);

    await expect(serpapi(url, options)).rejects.toThrow(CrawlerNotConfiguredError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
