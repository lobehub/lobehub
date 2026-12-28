import { createContext, use } from 'react';

import type { SavedPlace } from './place';

/** Where a host keeps the canvas's place, so a reload comes back to it. */
export interface PlaceStorage {
  read: () => SavedPlace | null;
  write: (place: SavedPlace | null) => void;
}

const PlaceStorageContext = createContext<PlaceStorage | null>(null);

export const PlaceStorageProvider = PlaceStorageContext;

/** `null` in hosts that do not survive a reload, such as the side panel. */
export const usePlaceStorage = () => use(PlaceStorageContext);
