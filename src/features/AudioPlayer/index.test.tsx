import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FALLBACK_DELAY } from '@/components/Skeleton/Delayed';
import { HANDOVER_WINDOW, isSkeletonHandover } from '@/components/Skeleton/skeletonHandover';

import AudioPlayer from './index';

vi.mock('./useAudioElementSource', () => ({ useAudioElementSource: vi.fn() }));
vi.mock('./useWaveform', () => ({ useWaveform: () => [0.5, 0.8] }));

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('AudioPlayer loading', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Leaves behind the handover window of the test before.
    vi.advanceTimersByTime(HANDOVER_WINDOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never makes the skeletons mounted after it skip their delay', () => {
    const { container } = render(<AudioPlayer url={'/clip.mp3'} />);
    wait(FALLBACK_DELAY + HANDOVER_WINDOW);
    expect(isSkeletonHandover()).toBe(false);

    const audio = container.querySelector('audio')!;
    Object.defineProperty(audio, 'duration', { value: 3 });
    fireEvent.loadedMetadata(audio);
    wait(HANDOVER_WINDOW);
    expect(isSkeletonHandover()).toBe(false);
  });

  it('does not register a skeleton when the length is known from the start', () => {
    render(<AudioPlayer durationMs={3000} url={'/clip.mp3'} />);
    wait(FALLBACK_DELAY + HANDOVER_WINDOW);
    expect(isSkeletonHandover()).toBe(false);
  });

  it('shows the time only once the length is known', () => {
    const { container, queryByText } = render(<AudioPlayer url={'/clip.mp3'} />);
    wait(FALLBACK_DELAY);
    expect(queryByText('0:00')).toBeNull();

    const audio = container.querySelector('audio')!;
    Object.defineProperty(audio, 'duration', { value: 3 });
    fireEvent.loadedMetadata(audio);
    expect(queryByText('0:03')).not.toBeNull();
  });
});
