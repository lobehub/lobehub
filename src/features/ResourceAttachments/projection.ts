import type {
  AttachmentCategory,
  AttachmentCounts,
  AttachmentListItem,
} from '@/database/repositories/fileAttachments';
import { definePagedReplica, defineReplica, type ReplicaPagedData } from '@/libs/replica';

export interface AttachmentListParams {
  category: AttachmentCategory;
}

export type AttachmentListData = ReplicaPagedData<AttachmentListItem, string>;

/**
 * One 附件与生成 list per category (`listMap[category]`), newest first. The
 * server pages by an opaque cursor over `(created_at, id)`. A 全部 section and
 * its tab read the same entry, so opening 查看全部 paints at once.
 */
export const attachmentListResource = definePagedReplica<
  AttachmentListParams,
  AttachmentListItem,
  string,
  AttachmentListData
>({
  key: ({ category }) => category,
  name: 'fileAttachments',
  paging: {
    direction: 'forward',
    getId: (item) => item.id,
    mode: 'cursor',
    // A reload repaints what the first network page shows, not a stale tail.
    persist: { pages: 1 },
  },
  storage: 'indexedDB',
  version: 1,
});

export const ATTACHMENT_COUNTS_KEY = 'counts';

/** File count and storage per category: the tab numbers and the section headers. */
export const attachmentCountsResource = defineReplica<Record<string, never>, AttachmentCounts>({
  key: () => ATTACHMENT_COUNTS_KEY,
  name: 'fileAttachmentCounts',
  storage: 'indexedDB',
  version: 1,
});
