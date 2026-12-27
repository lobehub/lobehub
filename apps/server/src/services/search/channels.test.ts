import { afterEach, describe, expect, it, vi } from 'vitest';

import { toolsEnv } from '@/envs/tools';

import { DEFAULT_CRAWLER_IMPLS, resolveOrderedChannels, SearchService } from './index';

vi.mock('./impls');
vi.mock('@/envs/tools', () => ({
  toolsEnv: {
    CRAWL_CONCURRENCY: undefined,
    CRAWLER_IMPLS: '',
    CRAWLER_RETRY: undefined,
    SEARCH_PROVIDERS: '',
  },
}));

afterEach(() => {
  vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
  vi.mocked(toolsEnv).CRAWLER_IMPLS = '';
});

describe('resolveOrderedChannels', () => {
  it('should return the enabled order untouched when no user order is given', () => {
    expect(resolveOrderedChannels(undefined, ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
    expect(resolveOrderedChannels([], ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('should keep only enabled ids in the user order', () => {
    expect(resolveOrderedChannels(['c', 'a'], ['a', 'b', 'c'])).toEqual(['c', 'a']);
  });

  it('should drop unknown / disabled ids from the user order', () => {
    expect(resolveOrderedChannels(['x', 'b', 'y'], ['a', 'b', 'c'])).toEqual(['b']);
  });

  it('should fall back to the enabled order when intersection is empty', () => {
    expect(resolveOrderedChannels(['x', 'y'], ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });
});

describe('DEFAULT_CRAWLER_IMPLS', () => {
  it('should stay in sync with DEFAULT_CRAWL_IMPLS from @lobechat/web-crawler', async () => {
    // The local copy is an intentional duplicate to avoid eagerly importing
    // the crawler module graph; this guards against the two drifting apart.
    const { DEFAULT_CRAWL_IMPLS } = await vi.importActual<{ DEFAULT_CRAWL_IMPLS: string[] }>(
      '@lobechat/web-crawler',
    );

    expect(DEFAULT_CRAWLER_IMPLS).toEqual(DEFAULT_CRAWL_IMPLS);
  });
});

describe('getAvailableChannels', () => {
  it('should return enabled channels in env default order', () => {
    vi.mocked(toolsEnv).SEARCH_PROVIDERS = 'searxng,exa,brave';
    vi.mocked(toolsEnv).CRAWLER_IMPLS = 'jina,naive';

    expect(SearchService.getAvailableChannels()).toEqual({
      crawlerImpls: [{ id: 'jina' }, { id: 'naive' }],
      searchProviders: [{ id: 'searxng' }, { id: 'exa' }, { id: 'brave' }],
    });
  });

  it('should fall back to Crawler default impls when CRAWLER_IMPLS is empty', () => {
    vi.mocked(toolsEnv).SEARCH_PROVIDERS = 'searxng';
    vi.mocked(toolsEnv).CRAWLER_IMPLS = '';

    expect(SearchService.getAvailableChannels()).toEqual({
      crawlerImpls: [{ id: 'jina' }, { id: 'naive' }, { id: 'search1api' }, { id: 'browserless' }],
      searchProviders: [{ id: 'searxng' }],
    });
  });

  it('should fall back to the runtime default provider when SEARCH_PROVIDERS is empty', () => {
    vi.mocked(toolsEnv).SEARCH_PROVIDERS = '';
    vi.mocked(toolsEnv).CRAWLER_IMPLS = 'jina';

    // Matches the runtime default (single SearXNG provider) so the settings
    // page never reports "no channels available" while search still works.
    expect(SearchService.getAvailableChannels()).toEqual({
      crawlerImpls: [{ id: 'jina' }],
      searchProviders: [{ id: 'searxng' }],
    });
  });
});
