import { describe, expect, it, vi } from 'vitest';

import { createFrameUploadTracker } from './frameUploadTracker';

describe('createFrameUploadTracker', () => {
  it('does not restore an end frame removed while its replacement was uploading', () => {
    const tracker = createFrameUploadTracker();
    const apply = vi.fn();
    const complete = tracker.track('endImageUrl', apply);

    tracker.invalidate('endImageUrl');
    complete('stale');

    expect(apply).not.toHaveBeenCalled();
  });

  it('ignores a superseded upload that finishes before its replacement', () => {
    const tracker = createFrameUploadTracker();
    const apply = vi.fn();
    const stale = tracker.track('endImageUrl', apply);
    const fresh = tracker.track('endImageUrl', apply);

    stale('stale');
    expect(apply).not.toHaveBeenCalled();

    fresh('new');
    expect(apply).toHaveBeenCalledExactlyOnceWith('new');
  });

  it('lets the latest replacement win without affecting another frame', () => {
    const tracker = createFrameUploadTracker();
    const applyStart = vi.fn();
    const applyEnd = vi.fn();
    const completeStart = tracker.track('imageUrl', applyStart);
    const staleEnd = tracker.track('endImageUrl', applyEnd);
    const freshEnd = tracker.track('endImageUrl', applyEnd);

    freshEnd('new');
    staleEnd('stale');
    completeStart('start');

    expect(applyEnd).toHaveBeenCalledExactlyOnceWith('new');
    expect(applyStart).toHaveBeenCalledExactlyOnceWith('start');
  });
});
