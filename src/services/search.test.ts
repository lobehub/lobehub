import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toolsClient } from '@/libs/trpc/client';

import { searchService } from './search';

vi.mock('@/libs/trpc/client', () => ({
  toolsClient: {
    search: {
      webSearch: { query: vi.fn() },
      webSearchWithImage: { mutate: vi.fn() },
    },
  },
}));

describe('searchService.webSearch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the GET procedure for plain text searches', async () => {
    const params = { query: 'cats', searchEngines: ['google'] };
    const signal = new AbortController().signal;

    await searchService.webSearch(params, { signal });

    expect(toolsClient.search.webSearch.query).toHaveBeenCalledExactlyOnceWith(params, {
      signal,
    });
    expect(toolsClient.search.webSearchWithImage.mutate).not.toHaveBeenCalled();
  });

  it('uses the POST mutation when a reference image is present', async () => {
    const params = {
      image: { url: 'https://example.com/reference.png' },
      query: 'find this',
    };
    const signal = new AbortController().signal;

    await searchService.webSearch(params, { signal });

    expect(toolsClient.search.webSearchWithImage.mutate).toHaveBeenCalledExactlyOnceWith(params, {
      signal,
    });
    expect(toolsClient.search.webSearch.query).not.toHaveBeenCalled();
  });
});
