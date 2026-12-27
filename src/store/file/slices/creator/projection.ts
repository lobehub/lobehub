import type { ResourceCreators } from '@lobechat/types';

import { defineReplica, stableQueryKey } from '@/libs/replica';

/** Which listing the creators belong to: a library, the drive, or everything outside a library. */
export interface ResourceCreatorsParams {
  /** The drive: uploaded files and their folders. */
  filesOnly?: boolean;
  libraryId?: string;
}

/** Members and agents that made something in a listing: the options of its creator filters. */
export const resourceCreatorsResource = defineReplica<ResourceCreatorsParams, ResourceCreators>({
  key: ({ filesOnly, libraryId }) => stableQueryKey({ filesOnly: Boolean(filesOnly), libraryId }),
  name: 'resourceCreators',
  storage: 'localStorage',
  version: 1,
});
