export type VideoFrameSlot = 'imageUrl' | 'endImageUrl';

export const createFrameUploadTracker = () => {
  const pending = new Map<VideoFrameSlot, symbol>();

  return {
    invalidate: (slot: VideoFrameSlot) => {
      pending.delete(slot);
    },
    track: (slot: VideoFrameSlot, apply: (url: string) => void) => {
      const token = Symbol(slot);
      pending.set(slot, token);

      return (url: string) => {
        if (pending.get(slot) !== token) return;

        pending.delete(slot);
        apply(url);
      };
    },
  };
};
