import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getCacheScope, isScopeTrusted } from '@/libs/swr/useCacheScope';

import { refreshExpiredTopicCover } from './refreshExpiredTopicCover';

vi.mock('@/libs/swr/useCacheScope', () => ({
  getCacheScope: vi.fn(),
  isScopeTrusted: vi.fn(),
}));

const topicId = 'generation-topic';
const signedUrl = (date: string) =>
  `https://storage.example.com/cover.webp?X-Amz-Date=${date}&X-Amz-Expires=7200&X-Amz-Signature=test`;
const expired = signedUrl('20261130T010000Z');
const fresh = signedUrl('20261130T020000Z');
const now = new Date('2026-11-30T03:00:00Z');

function createTopics(coverUrl = expired) {
  const refreshGenerationTopics = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const generationTopics = [{ coverUrl, createdAt: now, id: topicId, updatedAt: now }];
  const getState = () => ({ generationTopics, refreshGenerationTopics });
  return { getState, refreshGenerationTopics };
}

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(now.getTime());
  vi.mocked(getCacheScope).mockReturnValue('user:workspace');
  vi.mocked(isScopeTrusted).mockReturnValue(true);
});

afterEach(() => vi.restoreAllMocks());

describe('refreshExpiredTopicCover', () => {
  it('refreshes the affected image and video lists independently and coalesces repeated errors', async () => {
    const image = createTopics();
    const video = createTopics();
    const otherScope = createTopics();
    let finishImage!: () => void;
    image.refreshGenerationTopics.mockReturnValue(
      new Promise((resolve) => (finishImage = resolve)),
    );

    const inFlight = refreshExpiredTopicCover('image', image.getState, topicId, expired);
    const duplicate = refreshExpiredTopicCover('image', image.getState, topicId, expired);
    await refreshExpiredTopicCover('video', video.getState, topicId, expired);
    vi.mocked(getCacheScope).mockReturnValue('user:other-workspace');
    await refreshExpiredTopicCover('image', otherScope.getState, topicId, expired);
    finishImage();
    await Promise.all([inFlight, duplicate]);

    expect(image.refreshGenerationTopics).toHaveBeenCalledTimes(1);
    expect(video.refreshGenerationTopics).toHaveBeenCalledTimes(1);
    expect(otherScope.refreshGenerationTopics).toHaveBeenCalledTimes(1);
  });

  it.each([fresh, 'https://storage.example.com/cover.webp', 'local-cover.webp'])(
    'leaves a failing cover alone when it is not an expired signed URL (%s)',
    async (url) => {
      const store = createTopics(url);
      await refreshExpiredTopicCover('video', store.getState, topicId, url);
      expect(store.refreshGenerationTopics).not.toHaveBeenCalled();
    },
  );

  it('ignores an old image error after the store has replaced its cover', async () => {
    const store = createTopics(fresh);
    await refreshExpiredTopicCover('video', store.getState, topicId, expired);
    expect(store.refreshGenerationTopics).not.toHaveBeenCalled();
  });

  it('limits retries to one per signed cover and keeps other objects and scopes independent', async () => {
    const attempt = { current: undefined as string | undefined };
    const store = createTopics();
    const retry = (url: string) => {
      store.getState().generationTopics[0].coverUrl = url;
      return refreshExpiredTopicCover('music', store.getState, topicId, url, attempt);
    };

    await retry(expired);
    await retry(expired.replace('Signature=test', 'Signature=renewed'));
    expect(store.refreshGenerationTopics).toHaveBeenCalledTimes(1);

    const replacement = expired.replace('cover.webp', 'other.webp');
    await retry(replacement);
    vi.mocked(getCacheScope).mockReturnValue('user:other-workspace');
    await retry(replacement);
    expect(store.refreshGenerationTopics).toHaveBeenCalledTimes(3);
  });

  it('waits for a trusted scope', async () => {
    vi.mocked(isScopeTrusted).mockReturnValue(false);
    const store = createTopics();
    await refreshExpiredTopicCover('video', store.getState, topicId, expired);
    expect(store.refreshGenerationTopics).not.toHaveBeenCalled();
  });

  it('allows another cover error to refresh the list after a request fails', async () => {
    const store = createTopics();
    const error = new Error('fetch failed');
    store.refreshGenerationTopics.mockRejectedValueOnce(error);

    await expect(refreshExpiredTopicCover('video', store.getState, topicId, expired)).rejects.toBe(
      error,
    );
    await refreshExpiredTopicCover('video', store.getState, topicId, expired);
    expect(store.refreshGenerationTopics).toHaveBeenCalledTimes(2);
  });
});
