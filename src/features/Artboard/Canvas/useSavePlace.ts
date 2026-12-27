import { useCallback, useEffect, useRef } from 'react';

import { isSamePlace, type SavedPlace } from './place';
import { usePlaceStorage } from './PlaceStorage';

/** Also keeps a long session under Safari's limit of 100 address changes per 30 seconds. */
export const SAVE_IDLE_MS = 300;

/**
 * Writes the canvas's place down once it has come to rest. Call the returned function
 * on every change: it only restarts a timer, so a pan or a zoom never waits for a write.
 * `capture` returns `undefined` while the canvas is still held.
 */
export const useSavePlace = (capture: () => SavedPlace | null | undefined) => {
  const storage = usePlaceStorage();
  const captureRef = useRef(capture);
  captureRef.current = capture;
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const last = useRef<SavedPlace | null>(null);

  useEffect(() => {
    last.current = storage?.read() ?? null;
    return () => clearTimeout(timer.current);
  }, [storage]);

  return useCallback(() => {
    if (!storage) return;
    const save = () => {
      const place = captureRef.current();
      if (place === undefined) {
        timer.current = setTimeout(save, SAVE_IDLE_MS);
        return;
      }
      if (isSamePlace(place, last.current)) return;
      last.current = place;
      storage.write(place);
    };
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_IDLE_MS);
  }, [storage]);
};
