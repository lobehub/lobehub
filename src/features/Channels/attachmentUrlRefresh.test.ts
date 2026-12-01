import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  freshAttachmentUrl,
  refreshAttachmentUrl,
  resetAttachmentUrlRefresh,
} from './attachmentUrlRefresh';

const { refreshAttachmentUrls } = vi.hoisted(() => ({ refreshAttachmentUrls: vi.fn() }));
vi.mock('@/services/channel', () => ({ channelService: { refreshAttachmentUrls } }));

const expired = (name: string) => `https://s3.example.com/${name}?X-Amz-Date=20261130T000000Z`;
const fresh = (name: string) => `https://s3.example.com/${name}?X-Amz-Date=20261201T000000Z`;
const fileA = { id: 'file_A', url: expired('a.png') };
const fileB = { id: 'file_B', url: expired('b.png') };

/** Lets the batch window pass and the request settle. */
const settle = () => vi.advanceTimersByTimeAsync(100);

describe('Channel attachment URL refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAttachmentUrlRefresh();
    refreshAttachmentUrls.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // A Channel page kept from an earlier fetch carried a URL that had expired by the time the
  // picture first painted: the image stayed broken until the next refetch.
  it('re-signs a failed picture by file id, batching the pictures that fail together', async () => {
    refreshAttachmentUrls.mockResolvedValue([
      { id: 'file_A', url: fresh('a.png') },
      { id: 'file_B', url: fresh('b.png') },
    ]);

    refreshAttachmentUrl('chn_1', fileA.id, fileA.url);
    refreshAttachmentUrl('chn_1', fileB.id, fileB.url);
    refreshAttachmentUrl('chn_1', fileA.id, fileA.url);
    await settle();

    expect(refreshAttachmentUrls).toHaveBeenCalledExactlyOnceWith('chn_1', ['file_A', 'file_B']);
    expect(freshAttachmentUrl(fileA)).toBe(fresh('a.png'));
    expect(freshAttachmentUrl(fileB)).toBe(fresh('b.png'));
  });

  it('does not ask again when the URL it just signed fails too, but does once that one is old', async () => {
    refreshAttachmentUrls.mockResolvedValue([{ id: 'file_A', url: fresh('a.png') }]);
    refreshAttachmentUrl('chn_1', fileA.id, fileA.url);
    await settle();

    // The file itself is unreachable now: asking again would only loop.
    refreshAttachmentUrl('chn_1', fileA.id, fresh('a.png'));
    // Another message still showing the old URL needs no new request either.
    refreshAttachmentUrl('chn_1', fileA.id, fileA.url);
    await settle();
    expect(refreshAttachmentUrls).toHaveBeenCalledTimes(1);

    // A day later the re-signed URL expires in turn.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    refreshAttachmentUrl('chn_1', fileA.id, fresh('a.png'));
    await settle();
    expect(refreshAttachmentUrls).toHaveBeenCalledTimes(2);
  });

  it('keeps the URL the page carried when the server cannot re-sign it', async () => {
    refreshAttachmentUrls.mockRejectedValue(new Error('No procedure found'));

    refreshAttachmentUrl('chn_1', fileA.id, fileA.url);
    await settle();

    expect(freshAttachmentUrl(fileA)).toBe(fileA.url);
  });
});
