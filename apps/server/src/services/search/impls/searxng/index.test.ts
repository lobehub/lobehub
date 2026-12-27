// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toolsEnv } from '@/envs/tools';

import { SearXNGClient } from './client';
import { hetongxue } from './fixtures/searXNG';
import { SearXNGImpl } from './index';

vi.mock('@/envs/tools', () => ({
  toolsEnv: {
    SEARXNG_URL: 'https://demo.com',
  },
}));

describe('SearXNGImpl', () => {
  beforeEach(() => {
    vi.mocked(toolsEnv).SEARXNG_URL = 'https://demo.com';
  });

  it('advertises text-to-image search only while a SearXNG URL is configured', () => {
    expect(new SearXNGImpl().imageSearchModes).toEqual(['text_to_image']);

    vi.mocked(toolsEnv).SEARXNG_URL = undefined;
    expect(new SearXNGImpl().imageSearchModes).toEqual([]);
  });

  describe('query', () => {
    it('搜索结果超过10个', async () => {
      vi.spyOn(SearXNGClient.prototype, 'search').mockResolvedValueOnce(hetongxue);

      const searchImpl = new SearXNGImpl();
      const results = await searchImpl.query('何同学');

      // Assert
      expect(results.results.length).toEqual(43);
    });

    it('maps image results and falls back to thumbnail_src and parsed_url', async () => {
      const searchSpy = vi.spyOn(SearXNGClient.prototype, 'search').mockResolvedValueOnce({
        answers: [],
        corrections: [],
        infoboxes: [],
        number_of_results: 2,
        query: 'red fox wallpaper',
        results: [
          {
            category: 'images',
            content: '',
            engine: 'google images',
            engines: ['google images'],
            img_src: 'https://images.example.com/fox-full.jpg',
            parsed_url: ['https', 'images.example.com', '/fox', '', '', ''],
            positions: [1],
            score: 3,
            template: 'default.html',
            thumbnail: '',
            thumbnail_src: 'https://images.example.com/fox-thumb.jpg',
            title: 'Red fox',
            url: 'https://images.example.com/fox',
          },
          {
            category: 'images',
            content: 'A fox with an invalid source URL',
            engine: 'bing images',
            engines: ['bing images'],
            img_src: 'https://cdn.example.com/fox-2.jpg',
            parsed_url: ['https', 'bing.example.com', '/images', '', '', ''],
            positions: [2],
            score: 2,
            template: 'default.html',
            thumbnail: null,
            thumbnail_src: null,
            title: 'Fox (invalid source URL)',
            url: 'not a valid url',
          },
        ],
        suggestions: [],
        unresponsive_engines: [],
      });

      const results = await new SearXNGImpl().query('red fox wallpaper', {
        searchCategories: ['images'],
      });

      expect(searchSpy).toHaveBeenCalledWith('red fox wallpaper', {
        categories: ['images'],
        engines: undefined,
        time_range: undefined,
      });
      expect(results.results[0]).toMatchObject({
        content: '',
        imgSrc: 'https://images.example.com/fox-full.jpg',
        parsedUrl: 'images.example.com',
        thumbnail: 'https://images.example.com/fox-thumb.jpg',
      });
      expect(results.results[1]).toMatchObject({
        imgSrc: 'https://cdn.example.com/fox-2.jpg',
        parsedUrl: 'bing.example.com',
      });
      expect(results.results[1].thumbnail).toBeUndefined();
    });
  });
});
