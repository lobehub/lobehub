// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type VideoSeek } from '../../videoTimestamp';
import { useVideoSeek } from './useVideoSeek';

afterEach(() => vi.restoreAllMocks());

const setup = () => {
  const video = document.createElement('video');
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  const { result, rerender } = renderHook(
    ({ fileId, seek }: { fileId: string; seek?: VideoSeek }) =>
      useVideoSeek(fileId, '/lesson.webm', seek),
    { initialProps: { fileId: 'a' } as { fileId: string; seek?: VideoSeek } },
  );
  result.current.current = video;
  return { play, rerender, video };
};

describe('useVideoSeek', () => {
  it('waits for metadata, seeks with two seconds of context and supports repeated clicks', () => {
    const { play, rerender, video } = setup();
    rerender({ fileId: 'a', seek: { startTime: 122.5 } });
    expect(play).not.toHaveBeenCalled();
    Object.defineProperty(video, 'readyState', { value: 1 });
    Object.defineProperty(video, 'duration', { value: 200 });
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(video.currentTime).toBe(120.5);
    rerender({ fileId: 'a', seek: { startTime: 1 } });
    expect(video.currentTime).toBe(0);
    video.currentTime = 10;
    rerender({ fileId: 'a', seek: { startTime: 1 } });
    expect(video.currentTime).toBe(0);
    expect(play).toHaveBeenCalledTimes(3);
  });

  it('does not autoplay a normal preview or apply a pending jump to a different file', () => {
    const { play, rerender, video } = setup();
    rerender({ fileId: 'a', seek: { startTime: 10 } });
    rerender({ fileId: 'b' });
    video.dispatchEvent(new Event('loadedmetadata'));
    expect(play).not.toHaveBeenCalled();
  });
});
