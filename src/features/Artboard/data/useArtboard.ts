import { createContext, use } from 'react';

import { mutate, useClientDataSWR } from '@/libs/swr';
import { artboardService, type ArtboardView } from '@/services/artboard';

import { useArtboardFeature } from '../useArtboardFeature';

export const artboardSWRKey = (id: string) => ['artboard', id] as const;

export interface ArtboardSource {
  /** Tells apart who reads the board, so a cached one never answers for somebody else's access. */
  key: string;
  read: (id: string) => Promise<ArtboardView>;
}

/**
 * Where boards below are read from when they are not the viewer's own, such as a board a shared
 * Agent made for its visitor. The viewer's own feature flag does not matter for those.
 */
export const ArtboardSourceContext = createContext<ArtboardSource | null>(null);

export const useCanReadArtboards = () => {
  const { enabled } = useArtboardFeature();
  return !!use(ArtboardSourceContext) || enabled;
};

export const useArtboard = (id: string | undefined) => {
  const canRead = useCanReadArtboards();
  const source = use(ArtboardSourceContext);
  return useClientDataSWR<ArtboardView>(
    canRead && id ? (source ? [...artboardSWRKey(id), source.key] : artboardSWRKey(id)) : null,
    () => (source ? source.read(id!) : artboardService.get(id!)),
  );
};

export const mutateArtboard = (id: string, data?: ArtboardView) =>
  data ? mutate(artboardSWRKey(id), data, { revalidate: false }) : mutate(artboardSWRKey(id));
