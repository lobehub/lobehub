export type VideoFrameSlot = 'imageUrl' | 'endImageUrl';

export const createFrameUploadTracker = () => {
  const pending = new Map<VideoFrameSlot, { cancel?: () => void }>();

  const invalidate = (slot: VideoFrameSlot) => {
    const previous = pending.get(slot);
    pending.delete(slot);
    previous?.cancel?.();
  };

  return {
    invalidate,
    track: (slot: VideoFrameSlot, apply: (url: string) => void, cancel?: () => void) => {
      invalidate(slot);
      const token = { cancel };
      pending.set(slot, token);

      return (url: string) => {
        if (pending.get(slot) !== token) return;

        pending.delete(slot);
        apply(url);
      };
    },
  };
};
