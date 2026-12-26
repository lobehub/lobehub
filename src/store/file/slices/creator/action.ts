import type { ResourceCreators } from '@lobechat/types';

import { createReplicaSlice, recordLens, type ReplicaSyncResult } from '@/libs/replica';
import { fileService } from '@/services/file';
import type { FileStore } from '@/store/file/store';
import type { StoreSetter } from '@/store/types';
import { setNamespace } from '@/utils/storeDebug';

import { type ResourceCreatorsParams, resourceCreatorsResource } from './projection';

const n = setNamespace('resourceCreator');

export class ResourceCreatorActionImpl {
  readonly #creators;

  constructor(set: StoreSetter<FileStore>, get: () => FileStore, _api?: unknown) {
    void _api;
    this.#creators = createReplicaSlice(resourceCreatorsResource, {
      actionPrefix: n('creators'),
      fetcher: ({ filesOnly, libraryId }) =>
        fileService.getResourceCreators({ filesOnly, knowledgeBaseId: libraryId }),
      get,
      set,
      stateKey: 'resourceCreatorsReplica',
      view: recordLens<FileStore, ResourceCreators>('resourceCreatorsMap'),
    });
  }

  /** Options of the creator filters. Read them with `resourceCreatorSelectors.creators`. */
  useFetchResourceCreators = (
    params: ResourceCreatorsParams,
    enabled: boolean,
  ): ReplicaSyncResult => this.#creators.useSync(params, { enabled });
}

export type ResourceCreatorAction = Pick<
  ResourceCreatorActionImpl,
  keyof ResourceCreatorActionImpl
>;
