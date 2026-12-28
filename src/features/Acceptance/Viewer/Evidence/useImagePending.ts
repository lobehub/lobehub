import { useState } from 'react';

/** Whether the picture at `src` is still on its way. A failed one is settled too. */
export const useImagePending = (src: string) => {
  const [settled, setSettled] = useState<string>();
  return { pending: settled !== src, settle: () => setSettled(src) };
};
