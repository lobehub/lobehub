import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTweetPreview } from './tweet';

const redis = vi.hoisted(() => ({ client: null as any }));
vi.mock('@/server/services/redis/client', () => ({
  getRedisServiceClient: async () => redis.client,
}));

const fetchMock = vi.fn();
const store = new Map<string, string>();

const user = {
  is_blue_verified: true,
  name: 'Ding',
  profile_image_url_https: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg',
  screen_name: 'dingyi',
};

const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  store.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  redis.client = {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    },
  };
});

describe('getTweetPreview', () => {
  it('maps the post, its links, pictures and the post it quotes', async () => {
    answer({
      __typename: 'Tweet',
      conversation_count: 1,
      created_at: '2026-12-04T03:55:04.000Z',
      entities: {
        media: [{ url: 'https://t.co/pic' }],
        urls: [
          {
            display_url: 'github.com/a',
            expanded_url: 'https://github.com/a',
            url: 'https://t.co/gh',
          },
          {
            display_url: 'x.com/b/status/9',
            expanded_url: 'https://x.com/b/status/9',
            url: 'https://t.co/quote',
          },
        ],
      },
      favorite_count: 9,
      id_str: '10',
      mediaDetails: [
        {
          media_url_https: 'https://pbs.twimg.com/media/a.jpg',
          original_info: { height: 900, width: 960 },
          type: 'photo',
        },
      ],
      quoted_tweet: {
        created_at: '2026-12-03T13:44:12.000Z',
        id_str: '9',
        text: 'A &amp; B',
        user,
      },
      text: 'Skills：https://t.co/gh\n\nnpx a &lt;b&gt; https://t.co/quote https://t.co/pic',
      user,
    });

    expect(await getTweetPreview('10')).toEqual({
      author: {
        avatar: 'https://pbs.twimg.com/profile_images/1/a_200x200.jpg',
        handle: 'dingyi',
        name: 'Ding',
        verified: true,
      },
      createdAt: '2026-12-04T03:55:04.000Z',
      id: '10',
      images: [
        { height: 900, isVideo: false, url: 'https://pbs.twimg.com/media/a.jpg', width: 960 },
      ],
      likeCount: 9,
      quoted: expect.objectContaining({ id: '9', images: [], text: [{ text: 'A & B' }] }),
      replyCount: 1,
      text: [
        { text: 'Skills：' },
        { text: 'github.com/a', url: 'https://github.com/a' },
        { text: '\n\nnpx a <b>' },
      ],
      url: 'https://x.com/dingyi/status/10',
    });
  });

  it('asks X once for a post that is gone', async () => {
    answer({ __typename: 'TweetTombstone' });

    expect(await getTweetPreview('11')).toBeNull();
    expect(await getTweetPreview('11')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not remember a failed read', async () => {
    answer({}, 500);
    answer({}, 404);

    await expect(getTweetPreview('12')).rejects.toThrow('500');
    expect(await getTweetPreview('12')).toBeNull();
  });
});
