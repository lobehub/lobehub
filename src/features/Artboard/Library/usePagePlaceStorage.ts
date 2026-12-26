import { ARTBOARD_BOARD_PARAM } from '@lobechat/types';
import { useMemo } from 'react';

import type { SavedPlace } from '../Canvas/place';
import type { PlaceStorage } from '../Canvas/PlaceStorage';

const PAGE_PARAM = 'page';
const VIEW_PARAM = 'view';

const readPlace = (search: string): SavedPlace | null => {
  const params = new URLSearchParams(search);
  const page = params.get(PAGE_PARAM);
  return page ? { page, view: params.get(VIEW_PARAM) ?? undefined } : null;
};

const writePlace = (search: string, place: SavedPlace | null) => {
  const params = new URLSearchParams(search);
  // The view has moved on from the board a link opened at.
  for (const key of [ARTBOARD_BOARD_PARAM, PAGE_PARAM, VIEW_PARAM]) params.delete(key);
  if (place) params.set(PAGE_PARAM, place.page);
  if (place?.view) params.set(VIEW_PARAM, place.view);
  return params.toString();
};

/**
 * Keeps an artboard page's place in the address (`?page=…&view=…`), so a reload or a
 * copied address opens the same view.
 *
 * It writes with `history.replaceState` instead of the router's navigation: that would
 * render everything that reads the location, right when the user may move again.
 */
export const usePagePlaceStorage = (artboardId: string | undefined): PlaceStorage =>
  useMemo(() => {
    const { pathname } = window.location;
    return {
      read: () => readPlace(window.location.search),
      write: (place) => {
        const { hash, pathname: current, search } = window.location;
        // The address already belongs to the next page while this one is still on screen.
        if (current !== pathname) return;
        const next = writePlace(search, place);
        window.history.replaceState(
          window.history.state,
          '',
          `${current}${next && `?${next}`}${hash}`,
        );
      },
    };
    // A new artboard has its own address.
  }, [artboardId]);
