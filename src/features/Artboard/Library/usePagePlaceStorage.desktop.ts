import { ARTBOARD_BOARD_PARAM } from '@lobechat/types';
import { useMemo, useRef } from 'react';
import { useSearchParams } from 'react-router';

import type { SavedPlace } from '../Canvas/place';
import type { PlaceStorage } from '../Canvas/PlaceStorage';

/**
 * Keeps an artboard page's place for a reload of the window. On desktop a page's address
 * names its tab and its entry under recent pages, so the place stays out of it.
 */
export const usePagePlaceStorage = (artboardId: string | undefined): PlaceStorage => {
  const [params, setParams] = useSearchParams();
  const leaveBoardLink = useRef(() => {});
  leaveBoardLink.current = () => {
    if (!params.has(ARTBOARD_BOARD_PARAM)) return;
    const next = new URLSearchParams(params);
    next.delete(ARTBOARD_BOARD_PARAM);
    setParams(next, { replace: true });
  };

  return useMemo(() => {
    const key = `artboard-place:${artboardId}`;
    return {
      read: () => JSON.parse(sessionStorage.getItem(key) ?? 'null') as SavedPlace | null,
      write: (place) => {
        if (place) sessionStorage.setItem(key, JSON.stringify(place));
        else sessionStorage.removeItem(key);
        // The view has moved on from the board a link opened at.
        leaveBoardLink.current();
      },
    };
  }, [artboardId]);
};
