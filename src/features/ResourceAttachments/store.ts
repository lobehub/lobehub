import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import type { AttachmentCategory, AttachmentCounts } from '@/database/repositories/fileAttachments';
import {
  createReplicaSlice,
  createReplicaState,
  recordLens,
  type ReplicaState,
  type ReplicaSyncResult,
} from '@/libs/replica';
import { fileService } from '@/services/file';
import { createDevtools } from '@/store/middleware/createDevtools';

import {
  ATTACHMENT_COUNTS_KEY,
  attachmentCountsResource,
  type AttachmentListData,
  attachmentListResource,
} from './projection';

export interface AttachmentStoreState {
  /** Category → file count and storage. */
  countsMap: Record<string, AttachmentCounts>;
  countsReplica: ReplicaState<AttachmentCounts>;
  /** Category → its loaded pages. */
  listMap: Record<string, AttachmentListData>;
  listReplica: ReplicaState<AttachmentListData>;
}

const initialState: AttachmentStoreState = {
  countsMap: {},
  countsReplica: createReplicaState(),
  listMap: {},
  listReplica: createReplicaState(),
};

export const useAttachmentStore = createWithEqualityFn<AttachmentStoreState>()(
  createDevtools('fileAttachments')(() => initialState),
  shallow,
);

const listSlice = createReplicaSlice(attachmentListResource, {
  actionPrefix: 'fileAttachments/list',
  fetcher: async ({ category }, cursor?: string) => {
    const { items, nextCursor } = await fileService.listAttachments({ category, cursor });
    return { items, nextCursor };
  },
  get: useAttachmentStore.getState,
  set: useAttachmentStore.setState,
  stateKey: 'listReplica',
  view: recordLens<AttachmentStoreState, AttachmentListData>('listMap'),
});

const countsSlice = createReplicaSlice(attachmentCountsResource, {
  actionPrefix: 'fileAttachments/counts',
  fetcher: () => fileService.getAttachmentCounts(),
  get: useAttachmentStore.getState,
  set: useAttachmentStore.setState,
  stateKey: 'countsReplica',
  view: recordLens<AttachmentStoreState, AttachmentCounts>('countsMap'),
});

/** Syncs one category's list; read it with {@link attachmentSelectors.list}. */
export const useFetchAttachments = (category: AttachmentCategory): ReplicaSyncResult =>
  listSlice.useSync({ category });

/** Syncs the per-category counts; read them with {@link attachmentSelectors.counts}. */
export const useFetchAttachmentCounts = (): ReplicaSyncResult => countsSlice.useSync({});

export const loadMoreAttachments = (category: AttachmentCategory) =>
  listSlice.loadMore(category, { category });

/**
 * After files leave 附件与生成 (saved to the Drive or deleted): drop their rows
 * from every loaded list at once, then refetch the lists and the counts.
 */
export const forgetAttachments = async (ids: string[]) => {
  for (const id of ids) listSlice.updateEntity(id, () => undefined);
  await Promise.all([listSlice.revalidate(), countsSlice.revalidate()]);
};

export const attachmentSelectors = {
  counts: (state: AttachmentStoreState) => state.countsMap[ATTACHMENT_COUNTS_KEY],
  list: (category: AttachmentCategory) => (state: AttachmentStoreState) => state.listMap[category],
};
