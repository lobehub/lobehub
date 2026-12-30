import { useCallback, useSyncExternalStore } from 'react';

import { xtermManager } from '@/features/ChatTerminal/xtermManager';

/**
 * The live grid of `sessionId` as `cols × rows`, following every fit; empty
 * without a session. A string, so an unchanged size is the same snapshot.
 */
export const useTerminalSize = (sessionId?: string): string => {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!sessionId) return () => {};
      const off = xtermManager.onSessionResize((id) => {
        if (id === sessionId) notify();
      });
      return () => {
        off();
      };
    },
    [sessionId],
  );

  return useSyncExternalStore(subscribe, () => {
    const size = sessionId ? xtermManager.getSize(sessionId) : undefined;
    return size ? `${size.cols} × ${size.rows}` : '';
  });
};
