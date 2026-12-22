import { createReplica } from 'local-replica/react';

import { defineReplica, replicaSWRDriver } from '@/libs/replica';
import { type SlidesDeck, slidesService, type SlidesVersion } from '@/services/slides';

/**
 * Memory only: a deck carries a signed link that expires, and opening it needs
 * the network anyway.
 */
export const deckReplica = createReplica(
  defineReplica<string, SlidesDeck>({
    fetcher: (fileId) => slidesService.getDeck(fileId),
    key: (fileId) => fileId,
    name: 'slidesDeck',
    storage: 'memory',
    version: 1,
  }),
  { driver: replicaSWRDriver },
);

export const deckVersionsReplica = createReplica(
  defineReplica<string, SlidesVersion[]>({
    fetcher: (fileId) => slidesService.listVersions(fileId),
    key: (fileId) => fileId,
    name: 'slidesDeckVersions',
    storage: 'memory',
    version: 1,
  }),
  { driver: replicaSWRDriver },
);
