import { useLayoutEffect, useState } from 'react';

import { useChatStore } from '@/store/chat';
import type { QueuedMessage } from '@/store/chat/slices/operation/types';

const PROGRESS_MS = 160;
const EXPLANATION_MS = 1200;

// A single Send now moves through queued, preview and continuation bubbles.
// The batch survives those remounts, but a retry has a new batch.
const started = new WeakMap<QueuedMessage[], number>();

export type SteerStopFeedback = 'brief' | 'progress' | 'slow';

const phaseAt = (elapsed: number): SteerStopFeedback => {
  if (elapsed >= EXPLANATION_MS) return 'slow';
  return elapsed >= PROGRESS_MS ? 'progress' : 'brief';
};

export const useSteerStopFeedback = (key?: string): SteerStopFeedback | undefined => {
  const batch = useChatStore((s) => (key ? s.sendingNow[key] : undefined));
  const [feedback, setFeedback] = useState<SteerStopFeedback>(() => {
    const start = batch && started.get(batch);
    return start === undefined ? 'brief' : phaseAt(performance.now() - start);
  });

  useLayoutEffect(() => {
    if (!batch) return;
    const now = performance.now();
    const start = started.get(batch) ?? now;
    started.set(batch, start);
    const elapsed = now - start;
    setFeedback(phaseAt(elapsed));
    if (elapsed >= EXPLANATION_MS) return;

    const progress =
      elapsed < PROGRESS_MS
        ? setTimeout(() => setFeedback('progress'), PROGRESS_MS - elapsed)
        : undefined;
    const explanation = setTimeout(() => setFeedback('slow'), EXPLANATION_MS - elapsed);
    return () => {
      clearTimeout(progress);
      clearTimeout(explanation);
    };
  }, [batch]);

  return batch ? feedback : undefined;
};
